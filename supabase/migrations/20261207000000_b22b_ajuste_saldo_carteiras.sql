-- Build B2.2b — Parte 1 (backend): ajuste de saldo de CARTEIRAS
-- Versão: 20261207000000
--
-- Objetivo: estender as RPCs de ajuste de saldo para aceitar carteiras
-- (meios_pagamento tipo DINHEIRO, saldo DERIVADO = valor_inicial ± lançamentos),
-- habilitando a interface (parte 2) depois. O fluxo bancário (contas) fica
-- INTOCADO: mesma assinatura posicional anterior, mesmo contrato de retorno,
-- mesmas mensagens e mesma chave de idempotência por conciliação.
--
-- Padrão da migration 20261203004800: DROP TOTAL de TODAS as assinaturas
-- (pg_proc, sem marcadores) + CREATE puro — CREATE OR REPLACE recria overload.
--
-- Modelo da carteira (fonte única de verdade para a parte 2):
--   saldo_carteira = COALESCE(meios_pagamento.valor_inicial, 0)
--     + Σ( lancamentos atribuídos à carteira:
--           meio_pagamento_id = carteira,
--           deleted_at IS NULL,
--           status_pagamento <> 'cancelado',
--           receita soma, despesa subtrai )
--   Lançamento do ajuste de carteira:
--     tipo = 'receita' | 'despesa' (a DIREÇÃO vive no tipo — carteira não tem
--            movimentacoes_conta), valor = |ajuste|, meio_pagamento_tipo='DINHEIRO',
--            meio_pagamento_id = carteira, subtipo_ajuste = 'ajuste_saldo_conta',
--            afeta_resultado = false, afeta_orcamento = false, sem categoria,
--            sem cartão, regime 'unico', status 'pago',
--            idempotency_key com índice único (workspace_id, idempotency_key).
--   O ajuste de carteira é NEUTRO em Resultado/Orçamento, exatamente como o
--   ajuste bancário. Data vem do cliente (frontend em America/Manaus, UTC−4).
--
-- Estorno (assinatura preservada: p_workspace_id, p_lancamento_id, p_user_id):
--   Para lançamento de carteira, marca status 'cancelado' + deleted_at — o efeito
--   sai do saldo DERIVADO (a soma deixa de contar o lançamento) e as movimentações
--   posteriores da carteira permanecem (cada lançamento é independente). Para
--   lançamento bancário, comportamento atual preservado linha a linha.
--
-- Idempotência da carteira: chave determinística
--   'ajuste_saldo_carteira:' || carteira || ':' || data || ':' || ajuste
--   (duplo clique devolve 'duplicado' sem criar lançamento; protegida também
--   pelo índice único em caso de corrida).

-- ---------------------------------------------------------------------------
-- 1) Nova coluna de atribuição: a qual carteira (meio DINHEIRO) o lançamento pertence
-- ---------------------------------------------------------------------------
ALTER TABLE public.lancamentos
  ADD COLUMN IF NOT EXISTS meio_pagamento_id uuid
  REFERENCES public.meios_pagamento(id)
  ON DELETE SET NULL;

COMMENT ON COLUMN public.lancamentos.meio_pagamento_id IS
  'Build B2.2b: carteira (meios_pagamento tipo DINHEIRO) à qual o lançamento está atribuído — base do saldo derivado da carteira. Nulo = não atribuído (legado).';

CREATE INDEX IF NOT EXISTS idx_lancamentos_ws_meio_pagamento
  ON public.lancamentos (workspace_id, meio_pagamento_id)
  WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- 2) DROP TOTAL das assinaturas existentes (sem marcadores de overload)
-- ---------------------------------------------------------------------------
-- Assinatura conhecida primeiro; o drop sem argumentos remove qualquer
-- overload remanescente (se houver mais de um, este é o que sobrou).
DROP FUNCTION IF EXISTS public.registrar_ajuste_saldo_rpc(uuid, uuid, numeric, date, text, uuid);
DROP FUNCTION IF EXISTS public.registrar_ajuste_saldo_rpc;

DROP FUNCTION IF EXISTS public.estornar_ajuste_saldo_rpc(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.estornar_ajuste_saldo_rpc;

-- ---------------------------------------------------------------------------
-- 3) registrar_ajuste_saldo_rpc — banco (inalterado) + carteira (novo caminho)
--    Assinatura anterior preservada: novos parâmetros vão no FIM com DEFAULT.
--    Contrato de retorno preservado:
--      {sucesso, sem_ajuste | duplicado | lancamento_id, ajuste, saldo_novo}
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.registrar_ajuste_saldo_rpc(
  p_workspace_id uuid,
  p_conta_id uuid,
  p_saldo_real numeric,
  p_data date,
  p_observacao text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL,
  p_meio_pagamento_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_conta RECORD;
  v_carteira RECORD;
  v_saldo_atual numeric;
  v_ajuste numeric;
  v_ajuste_abs numeric;
  v_direcao text;
  v_lancamento_id uuid;
  v_competencia text;
  v_idem text;
  v_obs text;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Usuário não é membro do workspace');
  END IF;

  IF p_saldo_real IS NULL THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Saldo real é obrigatório');
  END IF;

  v_competencia := TO_CHAR(p_data, 'YYYY-MM');
  v_obs := NULLIF(TRIM(COALESCE(p_observacao, '')), '');

  -- =======================================================================
  -- CAMINHO CARTEIRA (meios_pagamento tipo DINHEIRO, saldo derivado)
  -- =======================================================================
  IF p_meio_pagamento_id IS NOT NULL THEN
    IF p_conta_id IS NOT NULL THEN
      RETURN jsonb_build_object('sucesso', false, 'mensagem',
        'Informe apenas um alvo: conta bancária OU carteira — nunca os dois.');
    END IF;

    SELECT * INTO v_carteira
    FROM public.meios_pagamento
    WHERE id = p_meio_pagamento_id
      AND workspace_id = p_workspace_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Carteira não encontrada');
    END IF;

    IF v_carteira.tipo <> 'DINHEIRO' THEN
      RETURN jsonb_build_object('sucesso', false, 'mensagem',
        'Meio de pagamento não é uma carteira (dinheiro em espécie)');
    END IF;

    IF v_carteira.ativo IS NOT TRUE THEN
      RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Carteira inativa');
    END IF;

    -- Saldo derivado da carteira (travada acima): valor_inicial ± lançamentos atribuídos
    v_saldo_atual := ROUND(COALESCE(v_carteira.valor_inicial, 0) + COALESCE((
      SELECT SUM(CASE l.tipo WHEN 'receita' THEN l.valor WHEN 'despesa' THEN -l.valor ELSE 0 END)
      FROM public.lancamentos l
      WHERE l.workspace_id = p_workspace_id
        AND l.meio_pagamento_id = v_carteira.id
        AND l.deleted_at IS NULL
        AND l.status_pagamento <> 'cancelado'
        AND l.tipo IN ('receita', 'despesa')
    ), 0), 2);

    v_ajuste := ROUND(p_saldo_real - v_saldo_atual, 2);

    -- Ajuste zero: nada a registrar (o saldo informado já é o saldo derivado)
    IF v_ajuste = 0 THEN
      RETURN jsonb_build_object(
        'sucesso', true,
        'sem_ajuste', true,
        'mensagem', 'O saldo informado já corresponde ao saldo registrado da carteira. Nenhum ajuste foi necessário.',
        'saldo_atual', v_saldo_atual
      );
    END IF;

    v_ajuste_abs := ABS(v_ajuste);
    -- A direção vive no tipo do lançamento (carteira não tem movimentacoes_conta)
    v_direcao := CASE WHEN v_ajuste > 0 THEN 'receita' ELSE 'despesa' END;
    v_idem := 'ajuste_saldo_carteira:' || v_carteira.id::text
              || ':' || TO_CHAR(p_data, 'YYYY-MM-DD')
              || ':' || v_ajuste::text;

    -- Idempotência: mesma carteira / mesma data / mesmo ajuste já registrado
    PERFORM 1
    FROM public.lancamentos
    WHERE workspace_id = p_workspace_id
      AND idempotency_key = v_idem
      AND deleted_at IS NULL
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'sucesso', true,
        'duplicado', true,
        'mensagem', 'Ajuste já registrado anteriormente. Nenhum lançamento duplicado.'
      );
    END IF;

    BEGIN
      INSERT INTO public.lancamentos (
        workspace_id, tipo, regime, data, competencia, descricao, valor,
        meio_pagamento_tipo, meio_pagamento_id, conta_origem_id, cartao_id,
        categoria_id, subcategoria_id, status_pagamento, data_pagamento,
        observacao, idempotency_key, created_by,
        afeta_resultado, afeta_orcamento, subtipo_ajuste, efeito_fatura
      ) VALUES (
        p_workspace_id, v_direcao, 'unico', p_data, v_competencia, 'Ajuste do saldo da carteira',
        v_ajuste_abs, 'DINHEIRO', v_carteira.id, NULL, NULL,
        NULL, NULL, 'pago', p_data,
        v_obs, v_idem, p_user_id,
        false, false, 'ajuste_saldo_conta', NULL
      )
      RETURNING id INTO v_lancamento_id;
    EXCEPTION WHEN unique_violation THEN
      -- Rede de proteção contra corrida: o índice único segurou o duplo clique
      RETURN jsonb_build_object(
        'sucesso', true,
        'duplicado', true,
        'mensagem', 'Ajuste já registrado anteriormente. Nenhum lançamento duplicado.'
      );
    END;

    -- Auditoria (trilha por usuário + workspace; saldo é derivado — nada a persistir)
    INSERT INTO public.auditoria_operacoes (
      workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, idempotency_key, created_by
    ) VALUES (
      p_workspace_id, 'meios_pagamento', v_carteira.id, 'ajuste_saldo',
      jsonb_build_object('saldo_derivado', v_saldo_atual),
      jsonb_build_object('saldo_novo', v_saldo_atual + v_ajuste, 'ajuste', v_ajuste,
                         'lancamento_id', v_lancamento_id, 'subtipo_ajuste', 'ajuste_saldo_conta',
                         'direcao', v_direcao),
      v_idem, p_user_id
    );

    RETURN jsonb_build_object(
      'sucesso', true,
      'lancamento_id', v_lancamento_id,
      'ajuste', v_ajuste,
      'saldo_novo', ROUND(v_saldo_atual + v_ajuste, 2),
      'meio_pagamento_id', v_carteira.id
    );
  END IF;

  -- =======================================================================
  -- CAMINHO BANCÁRIO (contas) — comportamento vigente preservado
  -- =======================================================================
  IF p_conta_id IS NULL THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem',
      'Informe a conta bancária ou a carteira a ser ajustada');
  END IF;

  -- Trava transacional da conta (FOR UPDATE): o ajuste é SEMPRE calculado sobre o
  -- saldo atual travado no banco — protege contra duplo clique e requisição
  -- concorrente e recalcula se o saldo mudou entre a abertura da tela e a
  -- confirmação.
  SELECT * INTO v_conta
  FROM public.contas
  WHERE id = p_conta_id
    AND workspace_id = p_workspace_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Conta não encontrada');
  END IF;

  v_ajuste := ROUND(p_saldo_real - COALESCE(v_conta.saldo_atual, 0), 2);

  -- Ajuste zero: nada a registrar (saldo informado já é igual ao saldo registrado)
  IF v_ajuste = 0 THEN
    RETURN jsonb_build_object(
      'sucesso', true,
      'sem_ajuste', true,
      'mensagem', 'O saldo informado já corresponde ao saldo registrado. Nenhum ajuste foi necessário.',
      'saldo_atual', v_conta.saldo_atual
    );
  END IF;

  v_ajuste_abs := ABS(v_ajuste);
  v_direcao := CASE WHEN v_ajuste > 0 THEN 'entrada' ELSE 'saida' END;

  -- Ajustes SUCESSIVOS são permitidos: não existe bloqueio por ajuste anterior.
  -- A chave de idempotência amarra a conciliação ATIVA da conta (uma conciliação
  -- só gera um lançamento); ajustes anteriores já efetivados ficam fora do
  -- escopo porque sua conciliação está inativa ou sem valor remanescente.
  v_idem := 'ajuste_saldo:' || p_conta_id::text || ':' || COALESCE(
    (SELECT c.id::text
     FROM public.conciliacoes_conta c
     WHERE c.workspace_id = p_workspace_id
       AND c.conta_id = p_conta_id
       AND c.ajustado = true
       AND c.lancamento_ajuste_id IS NULL
     ORDER BY c.created_at DESC
     LIMIT 1),
    'livre:' || TO_CHAR(NOW() AT TIME ZONE 'utc', 'YYYYMMDDHH24MISSUS')
  );

  PERFORM 1
  FROM public.lancamentos
  WHERE workspace_id = p_workspace_id
    AND idempotency_key = v_idem
    AND deleted_at IS NULL
  LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'sucesso', true,
      'duplicado', true,
      'mensagem', 'Ajuste já registrado anteriormente. Nenhum lançamento duplicado.'
    );
  END IF;

  BEGIN
    INSERT INTO public.lancamentos (
      workspace_id, tipo, regime, data, competencia, descricao, valor,
      meio_pagamento_tipo, conta_origem_id, cartao_id, categoria_id, subcategoria_id,
      status_pagamento, data_pagamento, observacao, idempotency_key, created_by,
      afeta_resultado, afeta_orcamento, subtipo_ajuste, efeito_fatura
    ) VALUES (
      p_workspace_id, 'ajuste', 'unico', p_data, v_competencia, 'Ajuste do saldo da conta',
      v_ajuste_abs, 'CONTA', p_conta_id, NULL, NULL, NULL,
      'pago', p_data, v_obs, v_idem, p_user_id,
      false, false, 'ajuste_saldo_conta', NULL
    )
    RETURNING id INTO v_lancamento_id;
  EXCEPTION WHEN unique_violation THEN
    -- Rede de proteção contra corrida: o índice único segurou o duplo clique
    RETURN jsonb_build_object(
      'sucesso', true,
      'duplicado', true,
      'mensagem', 'Ajuste já registrado anteriormente. Nenhum lançamento duplicado.'
    );
  END;

  -- Histórico de movimentação da conta (valor sempre positivo + direção)
  INSERT INTO public.movimentacoes_conta (
    workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, idempotency_key, created_by
  ) VALUES (
    p_workspace_id, p_conta_id, v_lancamento_id, v_direcao, v_ajuste_abs, p_data,
    'Ajuste do saldo da conta', v_idem, p_user_id
  );

  -- Novo saldo = consequência do lançamento (saldo travado + ajuste)
  UPDATE public.contas
  SET saldo_atual = saldo_atual + v_ajuste,
      updated_at = NOW()
  WHERE id = p_conta_id AND workspace_id = p_workspace_id;

  -- Registro da conciliação (fonte do histórico da Central)
  INSERT INTO public.conciliacoes_conta (
    workspace_id, conta_id, data_extrato, saldo_sistema, saldo_extrato,
    divergencia, ajustado, lancamento_ajuste_id, observacao, created_by
  ) VALUES (
    p_workspace_id, p_conta_id, p_data, v_conta.saldo_atual, ROUND(p_saldo_real, 2),
    v_ajuste, true, v_lancamento_id, v_obs, p_user_id
  );

  -- Auditoria
  INSERT INTO public.auditoria_operacoes (
    workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, idempotency_key, created_by
  ) VALUES (
    p_workspace_id, 'contas', p_conta_id, 'ajuste_saldo',
    jsonb_build_object('saldo_atual', v_conta.saldo_atual),
    jsonb_build_object('saldo_novo', v_conta.saldo_atual + v_ajuste, 'ajuste', v_ajuste,
                       'lancamento_id', v_lancamento_id, 'subtipo_ajuste', 'ajuste_saldo_conta'),
    v_idem, p_user_id
  );

  RETURN jsonb_build_object(
    'sucesso', true,
    'lancamento_id', v_lancamento_id,
    'ajuste', v_ajuste,
    'saldo_novo', v_conta.saldo_atual + v_ajuste
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4) estornar_ajuste_saldo_rpc — assinatura preservada; novo caminho p/ carteira
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.estornar_ajuste_saldo_rpc(
  p_workspace_id uuid,
  p_lancamento_id uuid,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_lanc RECORD;
  v_mov RECORD;
  v_conta_id uuid;
  v_saldo_antes numeric;
  v_ja_estornado boolean := false;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Usuário não é membro do workspace');
  END IF;

  SELECT * INTO v_lanc
  FROM public.lancamentos
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não encontrado');
  END IF;

  IF v_lanc.tipo <> 'ajuste' OR v_lanc.subtipo_ajuste <> 'ajuste_saldo_conta' THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não é um ajuste de saldo da conta');
  END IF;

  -- Idempotência: já estornado/excluído (status 'cancelado' é a marca do estorno;
  -- a movimentação correspondente já foi apagada na primeira reversão).
  IF v_lanc.deleted_at IS NOT NULL OR v_lanc.status_pagamento = 'cancelado' THEN
    RETURN jsonb_build_object('sucesso', true, 'ja_estornado', true);
  END IF;

  -- =======================================================================
  -- CAMINHO CARTEIRA: o lançamento do ajuste de carteira é receita/despesa
  -- (tipo <> 'ajuste') com meio_pagamento_id preenchido. O efeito sai do
  -- saldo DERIVADO cancelando/inativando o lançamento — movimentações
  -- posteriores da carteira permanecem (cada lançamento é independente).
  -- =======================================================================
  IF v_lanc.meio_pagamento_tipo = 'DINHEIRO' AND v_lanc.meio_pagamento_id IS NOT NULL THEN
    UPDATE public.lancamentos
    SET status_pagamento = 'cancelado',
        deleted_at = NOW(),
        updated_at = NOW()
    WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

    INSERT INTO public.auditoria_operacoes (
      workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, created_by
    ) VALUES (
      p_workspace_id, 'lancamentos', p_lancamento_id, 'estorno_ajuste_saldo',
      jsonb_build_object('valor_ajuste', v_lanc.valor,
                         'meio_pagamento_id', v_lanc.meio_pagamento_id,
                         'saldo_antes_estorno', NULL),
      jsonb_build_object('status', 'cancelado', 'deleted_at', true),
      p_user_id
    );

    RETURN jsonb_build_object('sucesso', true, 'estornado', true, 'carteira', true);
  END IF;

  -- =======================================================================
  -- CAMINHO BANCÁRIO — comportamento vigente preservado
  -- =======================================================================
  -- Prova de que o saldo foi movido: existe movimentacoes_conta deste lançamento.
  SELECT * INTO v_mov
  FROM public.movimentacoes_conta
  WHERE lancamento_id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE
  LIMIT 1;

  IF FOUND THEN
    v_ja_estornado := false;
    v_conta_id := COALESCE(v_mov.conta_id, v_lanc.conta_origem_id);
  ELSE
    v_ja_estornado := true;
    v_conta_id := v_lanc.conta_origem_id;
  END IF;

  IF v_ja_estornado THEN
    -- Sem movimentação = o saldo nunca foi movido ou já foi revertido.
    -- Apenas sela o lançamento como cancelado (sem tocar no saldo).
    UPDATE public.lancamentos
    SET status_pagamento = 'cancelado', updated_at = NOW()
    WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

    INSERT INTO public.auditoria_operacoes (
      workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, created_by
    ) VALUES (
      p_workspace_id, 'lancamentos', p_lancamento_id, 'estorno_ajuste_saldo',
      jsonb_build_object('saldo_antes_estorno', NULL, 'valor_ajuste', v_lanc.valor,
                         'direcao', NULL, 'sem_movimentacao', true),
      jsonb_build_object('status', 'cancelado'),
      p_user_id
    );

    RETURN jsonb_build_object('sucesso', true, 'estornado', true, 'sem_movimentacao', true);
  END IF;

  -- Reverte o efeito no saldo: entrada somou, saída subtraiu.
  IF v_conta_id IS NOT NULL THEN
    SELECT saldo_atual INTO v_saldo_antes
    FROM public.contas
    WHERE id = v_conta_id AND workspace_id = p_workspace_id
    FOR UPDATE;

    IF v_mov.tipo = 'entrada' THEN
      UPDATE public.contas
      SET saldo_atual = saldo_atual - v_lanc.valor, updated_at = NOW()
      WHERE id = v_conta_id AND workspace_id = p_workspace_id;
    ELSE
      UPDATE public.contas
      SET saldo_atual = saldo_atual + v_lanc.valor, updated_at = NOW()
      WHERE id = v_conta_id AND workspace_id = p_workspace_id;
    END IF;
  END IF;

  DELETE FROM public.movimentacoes_conta
  WHERE lancamento_id = p_lancamento_id AND workspace_id = p_workspace_id;

  UPDATE public.lancamentos
  SET status_pagamento = 'cancelado',
      updated_at = NOW()
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

  INSERT INTO public.auditoria_operacoes (
    workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, created_by
  ) VALUES (
    p_workspace_id, 'lancamentos', p_lancamento_id, 'estorno_ajuste_saldo',
    jsonb_build_object('saldo_antes_estorno', v_saldo_antes, 'valor_ajuste', v_lanc.valor,
                       'direcao', COALESCE(v_mov.tipo, NULL)),
    jsonb_build_object('status', 'cancelado'),
    p_user_id
  );

  RETURN jsonb_build_object('sucesso', true, 'estornado', true);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5) Grants explícitos (default privileges já cobre; explícito por segurança)
-- ---------------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION public.registrar_ajuste_saldo_rpc(uuid, uuid, numeric, date, text, uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.estornar_ajuste_saldo_rpc(uuid, uuid, uuid) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6) Pós-condições auto-contidas: se algo falhar, a migration FALHA (não silencia)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_count integer;
BEGIN
  -- Exatamente UMA assinatura de cada função (sem overloads remanescentes)
  SELECT count(*) INTO v_count FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'registrar_ajuste_saldo_rpc';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pós-condição falhou: registrar_ajuste_saldo_rpc tem % assinaturas (esperado 1)', v_count;
  END IF;

  SELECT count(*) INTO v_count FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'estornar_ajuste_saldo_rpc';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pós-condição falhou: estornar_ajuste_saldo_rpc tem % assinaturas (esperado 1)', v_count;
  END IF;

  -- A assinatura do registrar aceita o parâmetro de carteira (no fim, com default)
  IF pg_get_function_identity_arguments(
       (SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'registrar_ajuste_saldo_rpc')
     ) NOT LIKE '%p_meio_pagamento_id uuid%' THEN
    RAISE EXCEPTION 'Pós-condição falhou: registrar_ajuste_saldo_rpc sem p_meio_pagamento_id';
  END IF;

  -- Compatibilidade retroativa: os 6 primeiros parâmetros mantêm NOMES e ORDEM
  -- da assinatura anterior (chamadas posicionais do frontend continuam válidas)
  -- e a carteira entra como 7º parâmetro.
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'registrar_ajuste_saldo_rpc'
      AND p.proargnames[1:6] = ARRAY['p_workspace_id','p_conta_id','p_saldo_real',
                                     'p_data','p_observacao','p_user_id']
      AND p.proargnames[7] = 'p_meio_pagamento_id'
  ) THEN
    RAISE EXCEPTION 'Pós-condição falhou: assinatura do registrar não preserva os 6 parâmetros bancários na ordem anterior';
  END IF;

  -- Coluna de atribuição existe
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'lancamentos'
      AND column_name = 'meio_pagamento_id'
  ) THEN
    RAISE EXCEPTION 'Pós-condição falhou: lancamentos.meio_pagamento_id inexistente';
  END IF;
END;
$$;
