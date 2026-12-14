-- Migration: CF1-c — unicidade PARCIAL do idempotency_key + reviver de ajuste
-- de CARTEIRA soft-deleted.
-- Versão: 20261213100000
--
-- BUG PROVADO NO BANCO (0.0.254, /contas):
-- 1) O índice único uq_lancamentos_workspace_idempotency_key é GLOBAL
--    (WHERE idempotency_key IS NOT NULL, sem filtro de deleted_at). Ajustes de
--    carteira excluídos (soft delete) mantêm a chave
--    "ajuste_saldo_carteira:<carteira>:<data>:<valor>" e BLOQUEIAM um novo
--    ajuste do mesmo valor na mesma data (ex.: -852,00) com erro "duplicado",
--    porque o INSERT colide com a linha excluída.
-- 2) Correção em duas partes:
--    a) unicidade PARCIAL: índice único apenas para linhas VIVAS
--       (deleted_at IS NULL). Linhas excluídas não bloqueiam novas.
--    b) a registrar_ajuste_saldo_rpc, ao colidir apenas com linha
--       soft-deleted, REVIVE o ajuste: remove o soft delete e atualiza
--       valor/data/tipo/observação (UPDATE), em vez de retornar duplicado.
--       A proteção anti-duplicidade para ajustes VIVOS é mantida.
-- 3) O ramo CONTA (bancário) fica INTACTO linha a linha, e as RPCs de
--    transferência (0.0.238/0.0.242) e de exclusão de ajuste (CF1,
--    20261211100000) não são tocadas. contas.saldo_atual segue persistido.
-- 4) Saldo derivado da carteira (listDinheiroComSaldo e a própria RPC) já filtra
--    deleted_at IS NULL: o ajuste revivido volta a contar EXATAMENTE uma vez.

-- ===========================================================================
-- 1) Índice único GLOBAL → PARCIAL (só linhas vivas)
-- ===========================================================================
DROP INDEX IF EXISTS public.uq_lancamentos_workspace_idempotency_key;

CREATE UNIQUE INDEX uq_lancamentos_workspace_idempotency_key
  ON public.lancamentos (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND deleted_at IS NULL;

-- ===========================================================================
-- 2) registrar_ajuste_saldo_rpc — ramo carteira ganha o REVIVER;
--    ramo conta intocado. Padrão: DROP TOTAL de TODAS as assinaturas via
--    pg_proc (sem marcadores) + CREATE puro na MESMA migration.
-- ===========================================================================
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT 'DROP FUNCTION public.registrar_ajuste_saldo_rpc('
           || pg_get_function_identity_arguments(p.oid) || ')' AS stmt
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'registrar_ajuste_saldo_rpc'
  LOOP
    EXECUTE r.stmt;
  END LOOP;
END $$;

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

    -- FIX B2.2b: ajuste = saldo real informado − saldo derivado atual
    -- (mesma regra do caminho bancário: saldo real − saldo ARKAD)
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

    -- Idempotência VIVA: mesmo ajuste já registrado e ATIVO → nada a fazer
    -- (proteção anti-duplicidade mantida para ajustes vivos).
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

    -- CF1-c — REVIVER: a mesma chave existe em linha SOFT-DELETED (um ajuste
    -- idêntico foi excluído antes). Em vez de colidir com o índice/retornar
    -- "duplicado", o ajuste é revivido: remove o soft delete e atualiza
    -- valor/data/direção/observação. O saldo derivado volta a contá-lo
    -- EXATAMENTE uma vez (as fórmulas filtram deleted_at IS NULL).
    UPDATE public.lancamentos
    SET deleted_at = NULL,
        status_pagamento = 'pago',
        data = p_data,
        competencia = v_competencia,
        data_pagamento = p_data,
        tipo = v_direcao,
        valor = v_ajuste_abs,
        observacao = v_obs,
        updated_at = NOW()
    WHERE workspace_id = p_workspace_id
      AND idempotency_key = v_idem
      AND deleted_at IS NOT NULL
    RETURNING id INTO v_lancamento_id;

    IF v_lancamento_id IS NULL THEN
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
        -- Rede de proteção contra corrida: o índice único segurou o duplo
        -- clique — ou a linha concorrente está viva (duplicado) ou foi
        -- excluída entre a checagem e o INSERT (revive).
        UPDATE public.lancamentos
        SET deleted_at = NULL,
            status_pagamento = 'pago',
            data = p_data,
            competencia = v_competencia,
            data_pagamento = p_data,
            tipo = v_direcao,
            valor = v_ajuste_abs,
            observacao = v_obs,
            updated_at = NOW()
        WHERE workspace_id = p_workspace_id
          AND idempotency_key = v_idem
          AND deleted_at IS NOT NULL
        RETURNING id INTO v_lancamento_id;

        IF v_lancamento_id IS NULL THEN
          RETURN jsonb_build_object(
            'sucesso', true,
            'duplicado', true,
            'mensagem', 'Ajuste já registrado anteriormente. Nenhum lançamento duplicado.'
          );
        END IF;
      END;
    END IF;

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
    RETURN jsonb_build_object(
      'sucesso', true,
      'duplicado', true,
      'mensagem', 'Ajuste já registrado anteriormente. Nenhum lançamento duplicado.'
    );
  END;

  INSERT INTO public.movimentacoes_conta (
    workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, idempotency_key, created_by
  ) VALUES (
    p_workspace_id, p_conta_id, v_lancamento_id, v_direcao, v_ajuste_abs, p_data,
    'Ajuste do saldo da conta', v_idem, p_user_id
  );

  UPDATE public.contas
  SET saldo_atual = saldo_atual + v_ajuste,
      updated_at = NOW()
  WHERE id = p_conta_id AND workspace_id = p_workspace_id;

  INSERT INTO public.conciliacoes_conta (
    workspace_id, conta_id, data_extrato, saldo_sistema, saldo_extrato,
    divergencia, ajustado, lancamento_ajuste_id, observacao, created_by
  ) VALUES (
    p_workspace_id, p_conta_id, p_data, v_conta.saldo_atual, ROUND(p_saldo_real, 2),
    v_ajuste, true, v_lancamento_id, v_obs, p_user_id
  );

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

GRANT EXECUTE ON FUNCTION public.registrar_ajuste_saldo_rpc(uuid, uuid, numeric, date, text, uuid, uuid) TO anon, authenticated, service_role;

-- ===========================================================================
-- Pós-condições auto-contidas: se algo falhar, a migration FALHA (não silencia)
-- ===========================================================================
DO $$
DECLARE
  v_count integer;
  v_indexdef text;
BEGIN
  SELECT count(*) INTO v_count FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'registrar_ajuste_saldo_rpc';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pós-condição falhou: registrar_ajuste_saldo_rpc tem % assinaturas (esperado 1)', v_count;
  END IF;

  SELECT indexdef INTO v_indexdef FROM pg_indexes
  WHERE schemaname = 'public' AND indexname = 'uq_lancamentos_workspace_idempotency_key';
  IF v_indexdef IS NULL THEN
    RAISE EXCEPTION 'Pós-condição falhou: índice único parcial inexistente';
  END IF;
  IF v_indexdef NOT LIKE '%deleted_at IS NULL%' THEN
    RAISE EXCEPTION 'Pós-condição falhou: índice único não é parcial (sem filtro deleted_at IS NULL): %', v_indexdef;
  END IF;

  IF (SELECT pg_get_functiondef(p.oid) FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'registrar_ajuste_saldo_rpc')
     NOT LIKE '%deleted_at IS NOT NULL%' THEN
    RAISE EXCEPTION 'Pós-condição falhou: reviver de ajuste soft-deleted ausente no corpo da RPC';
  END IF;
END;
$$;
