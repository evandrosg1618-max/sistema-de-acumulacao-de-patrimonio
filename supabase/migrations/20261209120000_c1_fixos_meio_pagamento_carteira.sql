-- ============================================================================
-- C1-parte 3c — Fixos (recorrentes) com carteira individual.
--
-- O QUE ESTA MIGRATION FAZ:
--   1) Coluna nova series_lancamentos.meio_pagamento_id (FK → meios_pagamento,
--      ON DELETE SET NULL, espelhando lancamentos.meio_pagamento_id);
--   2) Recriação de public.criar_serie_fixa_rpc e public.alterar_fixo_escopo_rpc
--      com parâmetro opcional p_meio_pagamento_id:
--      • DROP TOTAL de TODAS as assinaturas vivas via pg_proc (regra das
--        migrations 20261203004800/20261204000000 — CREATE OR REPLACE recria
--        overload estrutural, nunca usar);
--      • TODA função derrubada é REcriada na MESMA migration;
--      • corpo = cópia INTEGRAL do corpo VIGENTE (criar_serie_fixa_rpc:
--        20261204020000; alterar_fixo_escopo_rpc: 20261204000000), lido por
--        inteiro do arquivo, mudando APENAS:
--        (a) novo parâmetro p_meio_pagamento_id (DEFAULT NULL) no fim;
--        (b) a série passa a gravar meio_pagamento_id quando o meio for
--            DINHEIRO (regra C1-3b: só DINHEIRO carrega carteira; CONTA/
--            CARTAO sempre null);
--        (c) as ocorrências geradas/recriadas propagam o vínculo na coluna
--            lancamentos.meio_pagamento_id.
--      O saldo da carteira é DERIVADO por lancamentos.meio_pagamento_id —
--      nenhuma tabela de saldo é tocada; alterar_fixo_escopo_rpc não faz
--      movimentação de saldo (pagos bloqueiam), logo nada mais muda.
--
-- NADA MAIS MUDA: excluir_fixo_escopo_rpc, materializar_fixos_pendentes_rpc,
--   renovar_projecao_fixo_rpc, editar_lancamento_atomico_rpc, índices, RLS,
--   captura — intatos.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Coluna nova na série mestre
-- ----------------------------------------------------------------------------
ALTER TABLE public.series_lancamentos
  ADD COLUMN IF NOT EXISTS meio_pagamento_id uuid
  REFERENCES public.meios_pagamento(id)
  ON DELETE SET NULL;

-- ----------------------------------------------------------------------------
-- 2) DROP TOTAL das assinaturas vivas (pg_proc, sem marcadores)
-- ----------------------------------------------------------------------------
DO $drop_all$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.proname,
           pg_get_function_identity_arguments(p.oid) AS ident
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('criar_serie_fixa_rpc', 'alterar_fixo_escopo_rpc')
      AND p.prokind = 'f'
  LOOP
    EXECUTE format('DROP FUNCTION public.%I(%s)', r.proname, r.ident);
  END LOOP;
END
$drop_all$;

-- ----------------------------------------------------------------------------
-- 2a) public.criar_serie_fixa_rpc — corpo vigente (20261204020000) por inteiro,
--     único ajuste: p_meio_pagamento_id gravado na série e nas ocorrências.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.criar_serie_fixa_rpc(
  p_workspace_id uuid,
  p_tipo text,
  p_descricao text,
  p_valor numeric,
  p_data_inicio date,
  p_prazo text, -- 'indeterminado' | 'determinado'
  p_periodicidade text, -- 'mensal' | 'semestral' | 'anual'
  p_quantidade_total integer DEFAULT NULL,
  p_meio_pagamento_tipo text DEFAULT 'CONTA',
  p_conta_origem_id uuid DEFAULT NULL,
  p_conta_destino_id uuid DEFAULT NULL,
  p_cartao_id uuid DEFAULT NULL,
  p_categoria_id uuid DEFAULT NULL,
  p_subcategoria_id uuid DEFAULT NULL,
  p_observacao text DEFAULT NULL,
  p_pago_primeira boolean DEFAULT false,
  p_user_id uuid DEFAULT NULL,
  p_meio_pagamento_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_serie_id uuid;
  v_data_limite date;
  v_data_cur date;
  v_comp_cur text;
  v_cartao RECORD;
  v_dia_fech int := 10;
  v_dia_venc int := 20;
  v_passo int := 1;
  v_total_alvo int;
  v_primeira boolean := true;
  v_deve_materializar boolean;
  v_hoje date := CURRENT_DATE;
  v_natureza_prev boolean;
  v_status_pagamento text;
  v_data_pagamento date;
  v_lanc_criado RECORD;
  v_ocorrencias_geradas int := 0;
  v_proxima_comp text := NULL;
  v_faturas_afetadas text[] := ARRAY[]::text[];
  v_fatura_paga RECORD;
  -- C1-parte 3c: carteira só existe quando o meio é DINHEIRO
  v_meio_pagamento_id uuid := CASE WHEN p_meio_pagamento_tipo = 'DINHEIRO' THEN p_meio_pagamento_id ELSE NULL END;
BEGIN
  -- Validações básicas
  IF p_valor <= 0 THEN
    RAISE EXCEPTION 'O valor do lançamento deve ser maior que zero.';
  END IF;

  IF p_prazo = 'determinado' AND (p_quantidade_total IS NULL OR p_quantidade_total < 1) THEN
    RAISE EXCEPTION 'Para prazo determinado, especifique a quantidade de ocorrências.';
  END IF;

  -- HARDENING 1: Exclusividade de meio — recusar série com conta_origem_id e cartao_id simultâneos
  IF p_conta_origem_id IS NOT NULL AND p_cartao_id IS NOT NULL THEN
    RAISE EXCEPTION 'Exclusividade de meio violada: não é permitido informar conta de origem e cartão de crédito simultaneamente para a série.';
  END IF;

  -- HARDENING 2: Transferência fixa — exigir conta_origem_id e conta_destino_id preenchidos e diferentes
  IF p_tipo = 'transferencia' THEN
    IF p_conta_origem_id IS NULL OR p_conta_destino_id IS NULL THEN
      RAISE EXCEPTION 'Transferência fixa exige conta de origem e conta de destino preenchidas.';
    END IF;

    IF p_conta_origem_id = p_conta_destino_id THEN
      RAISE EXCEPTION 'Transferência fixa exige que a conta de origem seja diferente da conta de destino.';
    END IF;

    IF p_cartao_id IS NOT NULL THEN
      RAISE EXCEPTION 'Transferências financeiras ocorrem exclusivamente entre contas bancárias, não em cartão de crédito.';
    END IF;
  END IF;

  IF p_meio_pagamento_tipo = 'CARTAO' AND p_cartao_id IS NOT NULL THEN
    SELECT * INTO v_cartao FROM public.cartoes WHERE id = p_cartao_id AND workspace_id = p_workspace_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cartão não encontrado.';
    END IF;
    v_dia_fech := COALESCE(v_cartao.dia_fechamento, 10);
    v_dia_venc := COALESCE(v_cartao.dia_vencimento, 20);
  END IF;

  -- Definir data limite de projeção
  IF p_prazo = 'indeterminado' THEN
    v_data_limite := public.calcular_limite_projecao_fixo(p_data_inicio);
    v_total_alvo := 9999;
  ELSE
    v_total_alvo := p_quantidade_total;
    v_data_limite := MAKE_DATE(2099, 12, 31);
  END IF;

  -- Criar registro mestre na tabela series_lancamentos
  INSERT INTO public.series_lancamentos (
    workspace_id,
    descricao,
    tipo,
    periodicidade,
    prazo,
    quantidade_total,
    ocorrencias_geradas,
    proxima_competencia,
    ativo,
    data_inicio,
    dia_vencimento,
    valor,
    meio_pagamento_tipo,
    meio_pagamento_id,
    conta_origem_id,
    conta_destino_id,
    cartao_id,
    categoria_id,
    subcategoria_id,
    observacao,
    data_limite_projecao,
    created_by
  ) VALUES (
    p_workspace_id,
    p_descricao,
    p_tipo,
    p_periodicidade,
    p_prazo,
    p_quantidade_total,
    0,
    TO_CHAR(p_data_inicio, 'YYYY-MM'),
    true,
    p_data_inicio,
    EXTRACT(DAY FROM p_data_inicio)::int,
    p_valor,
    p_meio_pagamento_tipo,
    v_meio_pagamento_id,
    p_conta_origem_id,
    p_conta_destino_id,
    p_cartao_id,
    p_categoria_id,
    p_subcategoria_id,
    p_observacao,
    v_data_limite,
    p_user_id
  )
  RETURNING id INTO v_serie_id;

  -- Gerar as ocorrências (materializadas se data <= hoje, senão projeções)
  v_data_cur := p_data_inicio;
  WHILE v_passo <= v_total_alvo AND v_data_cur <= v_data_limite LOOP
    -- Competência: se cartão, usa regra de vencimento/fechamento; se conta/dinheiro, YYYY-MM da data
    IF p_meio_pagamento_tipo = 'CARTAO' THEN
      v_comp_cur := public.calcular_competencia_cartao(v_data_cur, v_dia_fech, v_dia_venc);
    ELSE
      v_comp_cur := TO_CHAR(v_data_cur, 'YYYY-MM');
    END IF;

    -- Se for cartão e a competência já estiver numa fatura PAGA, para e bloqueia
    IF p_meio_pagamento_tipo = 'CARTAO' THEN
      FOR v_fatura_paga IN
        SELECT competencia FROM public.faturas
        WHERE workspace_id = p_workspace_id
          AND cartao_id = p_cartao_id
          AND competencia = v_comp_cur
          AND status = 'paga'
      LOOP
        RAISE EXCEPTION 'A fatura de % já está paga. Não é possível criar lançamentos fixos incidentes em fatura já quitada.',
          v_fatura_paga.competencia;
      END LOOP;
    END IF;

    -- Materialização: se a data do lançamento já chegou (v_data_cur <= v_hoje) OU se é a 1ª ocorrência criada no app
    IF v_data_cur <= v_hoje THEN
      v_deve_materializar := true;
    ELSE
      v_deve_materializar := false;
    END IF;

    -- Natureza previsional: se não materializou, é previsão (natureza_previsao = true)
    v_natureza_prev := NOT v_deve_materializar;

    -- Regra de pagamento da 1ª ocorrência:
    -- Se marcado pago_primeira e for meio conta/dinheiro:
    IF v_primeira AND p_pago_primeira AND p_meio_pagamento_tipo <> 'CARTAO' THEN
      v_status_pagamento := 'pago';
      v_data_pagamento := v_data_cur;
      v_natureza_prev := false; -- pagamento torna realizado
      v_deve_materializar := true;
    ELSE
      v_status_pagamento := 'pendente';
      v_data_pagamento := NULL;
    END IF;

    -- Inserir na tabela lancamentos de forma idempotente (ON CONFLICT DO NOTHING).
    -- Identidade da ocorrência = DATA (índice uq_lancamentos_workspace_serie_data);
    -- a competência segue sendo calculada pelo meio, mas não é mais chave.
    INSERT INTO public.lancamentos (
      workspace_id,
      tipo,
      regime,
      serie_id,
      data,
      competencia,
      descricao,
      valor,
      meio_pagamento_tipo,
      meio_pagamento_id,
      conta_origem_id,
      conta_destino_id,
      cartao_id,
      categoria_id,
      subcategoria_id,
      status_pagamento,
      data_pagamento,
      observacao,
      quantidade_parcelas,
      numero_parcela,
      total_parcelas,
      natureza_previsao,
      eh_excecao,
      conciliado,
      created_by
    ) VALUES (
      p_workspace_id,
      p_tipo,
      'fixo',
      v_serie_id,
      v_data_cur,
      v_comp_cur,
      p_descricao,
      p_valor,
      p_meio_pagamento_tipo,
      v_meio_pagamento_id,
      p_conta_origem_id,
      p_conta_destino_id,
      p_cartao_id,
      p_categoria_id,
      p_subcategoria_id,
      v_status_pagamento,
      v_data_pagamento,
      p_observacao,
      1,
      v_passo,
      (CASE WHEN p_prazo = 'determinado' THEN p_quantidade_total ELSE NULL END),
      v_natureza_prev,
      false,
      false,
      p_user_id
    )
    ON CONFLICT (workspace_id, serie_id, data) WHERE serie_id IS NOT NULL AND deleted_at IS NULL
    DO NOTHING
    RETURNING * INTO v_lanc_criado;

    IF v_lanc_criado.id IS NOT NULL THEN
      v_ocorrencias_geradas := v_ocorrencias_geradas + 1;

      -- Se materializado no cartão, recalcular fatura aberta
      IF p_meio_pagamento_tipo = 'CARTAO' AND NOT v_natureza_prev THEN
        IF NOT (v_comp_cur = ANY(v_faturas_afetadas)) THEN
          v_faturas_afetadas := array_append(v_faturas_afetadas, v_comp_cur);
        END IF;
      END IF;

      -- Se foi pago na 1ª ocorrência, aplicar movimentação de saldo
      IF v_status_pagamento = 'pago' AND p_conta_origem_id IS NOT NULL THEN
        IF p_tipo = 'despesa' THEN
          UPDATE public.contas
          SET saldo_atual = saldo_atual - p_valor, updated_at = NOW()
          WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;

          INSERT INTO public.movimentacoes_conta (
            workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
          ) VALUES (
            p_workspace_id, p_conta_origem_id, v_lanc_criado.id, 'saida', p_valor, v_data_cur, p_descricao, p_user_id
          );
        ELSIF p_tipo = 'receita' THEN
          UPDATE public.contas
          SET saldo_atual = saldo_atual + p_valor, updated_at = NOW()
          WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;

          INSERT INTO public.movimentacoes_conta (
            workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
          ) VALUES (
            p_workspace_id, p_conta_origem_id, v_lanc_criado.id, 'entrada', p_valor, v_data_cur, p_descricao, p_user_id
          );
        ELSIF p_tipo = 'transferencia' AND p_conta_destino_id IS NOT NULL THEN
          UPDATE public.contas
          SET saldo_atual = saldo_atual - p_valor, updated_at = NOW()
          WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;

          UPDATE public.contas
          SET saldo_atual = saldo_atual + p_valor, updated_at = NOW()
          WHERE id = p_conta_destino_id AND workspace_id = p_workspace_id;

          INSERT INTO public.movimentacoes_conta (
            workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
          ) VALUES
            (p_workspace_id, p_conta_origem_id, v_lanc_criado.id, 'transferencia_saida', p_valor, v_data_cur, p_descricao, p_user_id),
            (p_workspace_id, p_conta_destino_id, v_lanc_criado.id, 'transferencia_entrada', p_valor, v_data_cur, p_descricao, p_user_id);
        END IF;
      END IF;
    END IF;

    -- Próxima competência da série
    v_data_cur := public.avancar_data_periodicidade(p_data_inicio, p_periodicidade, v_passo);
    v_passo := v_passo + 1;
    v_primeira := false;
  END LOOP;

  -- Próxima competência a materializar
  SELECT competencia INTO v_proxima_comp
  FROM public.lancamentos
  WHERE serie_id = v_serie_id AND workspace_id = p_workspace_id AND natureza_previsao = true AND deleted_at IS NULL
  ORDER BY data ASC LIMIT 1;

  IF v_proxima_comp IS NULL THEN
    v_proxima_comp := TO_CHAR(v_data_cur, 'YYYY-MM');
  END IF;

  -- Atualizar mestre
  UPDATE public.series_lancamentos
  SET ocorrencias_geradas = v_ocorrencias_geradas,
      proxima_competencia = v_proxima_comp,
      updated_at = NOW()
  WHERE id = v_serie_id;

  -- Recalcular faturas impactadas
  IF p_meio_pagamento_tipo = 'CARTAO' AND p_cartao_id IS NOT NULL THEN
    DECLARE
      v_c text;
    BEGIN
      FOREACH v_c IN ARRAY v_faturas_afetadas LOOP
        PERFORM public.recalcular_fatura_rpc(p_workspace_id, p_cartao_id, v_c);
      END LOOP;
    END;
  END IF;

  -- Auditoria da criação
  INSERT INTO public.auditoria_series (
    workspace_id,
    serie_id,
    evento,
    escopo,
    detalhes,
    created_by
  ) VALUES (
    p_workspace_id,
    v_serie_id,
    'criacao_serie_fixa',
    'todos',
    jsonb_build_object(
      'descricao', p_descricao,
      'tipo', p_tipo,
      'valor', p_valor,
      'periodicidade', p_periodicidade,
      'prazo', p_prazo,
      'ocorrencias_geradas', v_ocorrencias_geradas,
      'data_limite_projecao', v_data_limite,
      'meio_pagamento_id', v_meio_pagamento_id
    ),
    p_user_id
  );

  RETURN jsonb_build_object(
    'sucesso', true,
    'serie_id', v_serie_id,
    'ocorrencias_geradas', v_ocorrencias_geradas,
    'data_limite_projecao', v_data_limite,
    'proxima_competencia', v_proxima_comp
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2b) public.alterar_fixo_escopo_rpc — corpo vigente (20261204000000) por
--     inteiro, único ajuste: p_meio_pagamento_id gravado na série e nas
--     ocorrências (só quando o meio resolvido for DINHEIRO).
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.alterar_fixo_escopo_rpc(
  p_workspace_id uuid,
  p_lancamento_id uuid,
  p_escopo text DEFAULT 'todos',
  p_novo_valor numeric DEFAULT NULL,
  p_nova_data date DEFAULT NULL,
  p_nova_descricao text DEFAULT NULL,
  p_novo_meio_pagamento_tipo text DEFAULT NULL,
  p_novo_cartao_id uuid DEFAULT NULL,
  p_novo_prazo text DEFAULT NULL,
  p_nova_periodicidade text DEFAULT NULL,
  p_nova_quantidade_total integer DEFAULT NULL,
  p_nova_categoria_id uuid DEFAULT NULL,
  p_nova_subcategoria_id uuid DEFAULT NULL,
  p_nova_observacao text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL,
  p_nova_conta_origem_id uuid DEFAULT NULL,
  p_nova_conta_destino_id uuid DEFAULT NULL,
  p_pago_primeira boolean DEFAULT false,
  p_meio_pagamento_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_lanc RECORD;
  v_serie RECORD;
  v_cartao RECORD;
  v_ids_nao_pagos uuid[] := ARRAY[]::uuid[];
  v_ids_pagos uuid[] := ARRAY[]::uuid[];
  v_datas_pagas text[] := ARRAY[]::text[];
  v_faturas_afetadas_antigas text[] := ARRAY[]::text[];
  v_faturas_afetadas_novas text[] := ARRAY[]::text[];
  v_antigo_cartao_id uuid;
  v_novo_cartao_id uuid;
  v_antigo_meio text;
  v_novo_meio text;
  v_antiga_conta_origem uuid;
  v_nova_conta_origem uuid;
  v_antiga_conta_destino uuid;
  v_nova_conta_destino uuid;
  v_prazo text;
  v_qtd_total int;
  v_periodicidade text;
  v_data_limite date;
  v_total_alvo int;
  v_data_cur date;
  v_passo int := 1;
  v_dia_fech int := 10;
  v_dia_venc int := 20;
  v_comp_cur text;
  v_comp_primeira text;
  v_c text;
  v_ja_pago boolean;
  v_lanc_criado RECORD;
  v_novos_criados int := 0;
  v_total_ativas_pos int := 0;
  v_hoje date := CURRENT_DATE;
  v_deve_materializar boolean;
  v_natureza_prev boolean;
  v_primeiro_criado_id uuid;
  v_status_primeiro text;
  v_c_orig RECORD;
  v_c_dest RECORD;
  v_data_alvo date;
  v_data_corte date;
  v_pagos_no_trecho int := 0;
  v_alterar_todos boolean := false;
  v_lanc_editado RECORD;
  -- C1-parte 3c: carteira resolvida após v_novo_meio (só DINHEIRO carrega)
  v_meio_pagamento_id uuid;
BEGIN
  -- 1. Buscar lançamento base com lock
  SELECT * INTO v_lanc
  FROM public.lancamentos
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lançamento não encontrado.';
  END IF;

  IF v_lanc.serie_id IS NULL THEN
    RAISE EXCEPTION 'O lançamento não pertence a uma série recorrente fixa.';
  END IF;

  SELECT * INTO v_serie
  FROM public.series_lancamentos
  WHERE id = v_lanc.serie_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Série recorrente não encontrada.';
  END IF;

  v_data_alvo := v_lanc.data;
  v_alterar_todos := (p_escopo = 'todos');
  -- Corte do trecho: para 'este_e_proximos' e 'todos' (que altera a série inteira),
  -- o trecho "pagos que bloqueiam" é a partir da ocorrência escolhida
  v_data_corte := CASE WHEN p_escopo IN ('este', 'este_e_proximos') THEN v_data_alvo ELSE NULL END;

  -- 2. Guardar referências antigas para recálculo
  v_antigo_meio := v_serie.meio_pagamento_tipo;
  v_antigo_cartao_id := v_serie.cartao_id;
  v_antiga_conta_origem := v_serie.conta_origem_id;
  v_antiga_conta_destino := v_serie.conta_destino_id;

  -- 3. Resolver novos valores definidos pelo usuário
  v_novo_meio := COALESCE(p_novo_meio_pagamento_tipo, v_serie.meio_pagamento_tipo, 'CONTA');
  IF v_novo_meio = 'CARTAO' THEN
    v_novo_cartao_id := COALESCE(p_novo_cartao_id, v_serie.cartao_id);
    v_nova_conta_origem := NULL;
    v_nova_conta_destino := NULL;
  ELSE
    v_novo_cartao_id := NULL;
    v_nova_conta_origem := COALESCE(p_nova_conta_origem_id, v_serie.conta_origem_id);
    v_nova_conta_destino := CASE WHEN v_serie.tipo = 'transferencia' THEN COALESCE(p_nova_conta_destino_id, v_serie.conta_destino_id) ELSE NULL END;
  END IF;

  -- C1-parte 3c: carteira — só DINHEIRO carrega meio_pagamento_id; se o
  -- parâmetro veio, vale o que veio (inclusive null p/ dinheiro genérico);
  -- se não veio, herda o da série (mantém o vínculo na edição de outros campos).
  v_meio_pagamento_id := CASE
    WHEN v_novo_meio <> 'DINHEIRO' THEN NULL
    WHEN p_novo_meio_pagamento_tipo IS NOT NULL THEN p_meio_pagamento_id
    ELSE COALESCE(p_meio_pagamento_id, v_serie.meio_pagamento_id)
  END;

  v_prazo := COALESCE(p_novo_prazo, v_serie.prazo, 'indeterminado');
  v_qtd_total := CASE
    WHEN v_prazo = 'determinado' THEN COALESCE(p_nova_quantidade_total, v_serie.quantidade_total, 12)
    ELSE NULL
  END;
  v_periodicidade := COALESCE(p_nova_periodicidade, v_serie.periodicidade, 'mensal');

  IF v_novo_meio = 'CARTAO' AND v_novo_cartao_id IS NOT NULL THEN
    SELECT * INTO v_cartao FROM public.cartoes WHERE id = v_novo_cartao_id AND workspace_id = p_workspace_id;
    IF FOUND THEN
      v_dia_fech := COALESCE(v_cartao.dia_fechamento, 10);
      v_dia_venc := COALESCE(v_cartao.dia_vencimento, 20);
    END IF;
  END IF;

  -- Competência da 1ª ocorrência a ser gerada
  IF v_novo_meio = 'CARTAO' THEN
    v_comp_primeira := public.calcular_competencia_cartao(p_nova_data, v_dia_fech, v_dia_venc);
  ELSE
    v_comp_primeira := TO_CHAR(p_nova_data, 'YYYY-MM');
  END IF;

  -- 4. Identificar lançamentos do ESCOPO: não pagos (alvo) x pagos (bloqueiam)
  SELECT
    ARRAY_AGG(id) FILTER (WHERE NOT pago),
    ARRAY_AGG(id) FILTER (WHERE pago),
    COALESCE(ARRAY_AGG(TO_CHAR(data, 'YYYY-MM-DD') ORDER BY data) FILTER (WHERE pago), ARRAY[]::text[])
  INTO v_ids_nao_pagos, v_ids_pagos, v_datas_pagas
  FROM (
    SELECT l.id, l.data,
      (
        (l.status_pagamento = 'pago' AND l.meio_pagamento_tipo <> 'CARTAO')
        OR (l.meio_pagamento_tipo = 'CARTAO' AND EXISTS (
          SELECT 1 FROM public.faturas f
          WHERE f.cartao_id = l.cartao_id
            AND f.competencia = l.competencia
            AND f.workspace_id = l.workspace_id
            AND f.status = 'paga'
        ))
      ) AS pago
    FROM public.lancamentos l
    WHERE l.serie_id = v_serie.id
      AND l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND (v_data_corte IS NULL OR l.data >= v_data_corte)
      AND (p_escopo <> 'este' OR l.id = v_lanc.id)
  ) esc;

  -- Proteção de pagos: bloquear a operação INTEIRA, nada parcial
  IF v_ids_pagos IS NOT NULL AND array_length(v_ids_pagos, 1) > 0 THEN
    RETURN jsonb_build_object(
      'sucesso', false,
      'bloqueado', true,
      'datas_pagamento', v_datas_pagas,
      'faturas_pagas', v_datas_pagas,
      'mensagem', 'Alteração bloqueada: existem ocorrências pagas no trecho escolhido (' ||
        array_to_string(v_datas_pagas, ', ') || '). Desfaça os pagamentos antes de alterar — nada foi alterado.'
    );
  END IF;

  -- 5. 'este': edição direta SOMENTE na ocorrência escolhida, sem propagar nada.
  --    Exceção real: a série passa a carregar eh_excecao = true naquela data.
  --    Resolução do meio de pagamento usa a PRÓPRIA ocorrência como base (não a
  --    série), com a MESMA regra COALESCE do bloco 3 — trocar conta→cartão zera
  --    contas; cartão→conta zera cartão — e as faturas ANTIGA e NOVA são
  --    recalculadas quando o meio/competência muda.
  --    Com o índice único por (workspace_id, serie_id, DATA) este UPDATE não
  --    colide mais quando a competência desloca na troca de meio.
  IF p_escopo = 'este' THEN
    v_novo_meio := COALESCE(p_novo_meio_pagamento_tipo, v_lanc.meio_pagamento_tipo, 'CONTA');
    IF v_novo_meio = 'CARTAO' THEN
      v_novo_cartao_id := COALESCE(p_novo_cartao_id, v_lanc.cartao_id);
      v_nova_conta_origem := NULL;
      v_nova_conta_destino := NULL;
      IF v_novo_cartao_id IS NOT NULL THEN
        SELECT * INTO v_cartao FROM public.cartoes
        WHERE id = v_novo_cartao_id AND workspace_id = p_workspace_id;
        v_dia_fech := COALESCE(v_cartao.dia_fechamento, 10);
        v_dia_venc := COALESCE(v_cartao.dia_vencimento, 20);
      END IF;
    ELSE
      v_novo_cartao_id := NULL;
      v_nova_conta_origem := COALESCE(p_nova_conta_origem_id, v_lanc.conta_origem_id);
      v_nova_conta_destino := CASE WHEN v_serie.tipo = 'transferencia'
        THEN COALESCE(p_nova_conta_destino_id, v_lanc.conta_destino_id) ELSE NULL END;
    END IF;

    -- C1-parte 3c: carteira da ocorrência — só DINHEIRO; parâmetro presente vale
    -- o que veio (inclusive null), ausente herda a carteira da própria ocorrência.
    v_meio_pagamento_id := CASE
      WHEN v_novo_meio <> 'DINHEIRO' THEN NULL
      WHEN p_novo_meio_pagamento_tipo IS NOT NULL THEN p_meio_pagamento_id
      ELSE COALESCE(p_meio_pagamento_id, v_lanc.meio_pagamento_id)
    END;

    -- Fatura ANTIGA (antes da mudança de meio/competência) para recálculo
    IF v_lanc.meio_pagamento_tipo = 'CARTAO' AND v_lanc.cartao_id IS NOT NULL AND v_lanc.competencia IS NOT NULL THEN
      v_faturas_afetadas_antigas := ARRAY[v_lanc.competencia];
    END IF;

    UPDATE public.lancamentos
    SET descricao = COALESCE(p_nova_descricao, descricao),
        valor = COALESCE(p_novo_valor, valor),
        data = COALESCE(p_nova_data, data),
        categoria_id = COALESCE(p_nova_categoria_id, categoria_id),
        subcategoria_id = COALESCE(p_nova_subcategoria_id, subcategoria_id),
        observacao = COALESCE(p_nova_observacao, observacao),
        meio_pagamento_tipo = v_novo_meio,
        meio_pagamento_id = v_meio_pagamento_id,
        cartao_id = v_novo_cartao_id,
        conta_origem_id = v_nova_conta_origem,
        conta_destino_id = v_nova_conta_destino,
        competencia = CASE
          WHEN v_novo_meio = 'CARTAO' AND v_novo_cartao_id IS NOT NULL
            THEN public.calcular_competencia_cartao(COALESCE(p_nova_data, data), v_dia_fech, v_dia_venc)
          ELSE TO_CHAR(COALESCE(p_nova_data, data), 'YYYY-MM')
        END,
        status_pagamento = CASE WHEN v_novo_meio = 'CARTAO' THEN 'pendente' ELSE status_pagamento END,
        data_pagamento = CASE WHEN v_novo_meio = 'CARTAO' THEN NULL ELSE data_pagamento END,
        eh_excecao = true,
        updated_at = NOW()
    WHERE id = v_lanc.id AND workspace_id = p_workspace_id
    RETURNING * INTO v_lanc_editado;

    -- Fatura NOVA (após a mudança de meio/competência) para recálculo
    IF v_lanc_editado.meio_pagamento_tipo = 'CARTAO' AND v_lanc_editado.cartao_id IS NOT NULL AND v_lanc_editado.competencia IS NOT NULL THEN
      v_faturas_afetadas_novas := ARRAY[v_lanc_editado.competencia];
    END IF;

    -- Recalcular faturas antiga e nova afetadas
    IF v_faturas_afetadas_antigas IS NOT NULL THEN
      FOREACH v_c IN ARRAY v_faturas_afetadas_antigas LOOP
        PERFORM public.recalcular_fatura_rpc(p_workspace_id, v_lanc.cartao_id, v_c);
      END LOOP;
    END IF;
    IF v_faturas_afetadas_novas IS NOT NULL THEN
      FOREACH v_c IN ARRAY v_faturas_afetadas_novas LOOP
        PERFORM public.recalcular_fatura_rpc(p_workspace_id, v_lanc_editado.cartao_id, v_c);
      END LOOP;
    END IF;

    INSERT INTO public.auditoria_series (
      workspace_id, serie_id, evento, escopo, detalhes, created_by
    ) VALUES (
      p_workspace_id, v_serie.id, 'alteracao_fixo_este', 'este',
      jsonb_build_object(
        'lancamento_id', v_lanc.id,
        'novo_valor', p_novo_valor,
        'nova_data', TO_CHAR(COALESCE(p_nova_data, v_lanc.data), 'YYYY-MM-DD'),
        'meio_anterior', v_lanc.meio_pagamento_tipo,
        'meio_novo', v_novo_meio,
        'cartao_id', v_novo_cartao_id,
        'conta_origem_id', v_nova_conta_origem,
        'meio_pagamento_id', v_meio_pagamento_id
      ),
      p_user_id
    );

    RETURN jsonb_build_object(
      'sucesso', true,
      'bloqueado', false,
      'alterados', 1,
      'pagas_preservadas', 0,
      'faturas_recalculadas', ARRAY_CAT(COALESCE(v_faturas_afetadas_antigas, ARRAY[]::text[]), COALESCE(v_faturas_afetadas_novas, ARRAY[]::text[]))
    );
  END IF;

  -- 6. 'este_e_proximos' / 'todos': regeneração a partir da nova data.
  --    Estornar pagos que a regeneração vai recriar? NÃO HÁ — pagos bloqueiam
  --    (regra desta build): nenhum lançamento pago entra no conjunto recriado.

  -- Coletar faturas antigas que podem perder lançamentos para posterior recálculo
  IF v_antigo_cartao_id IS NOT NULL AND v_ids_nao_pagos IS NOT NULL THEN
    SELECT ARRAY_AGG(DISTINCT competencia) INTO v_faturas_afetadas_antigas
    FROM public.lancamentos
    WHERE id = ANY(v_ids_nao_pagos) AND cartao_id = v_antigo_cartao_id;
  END IF;

  -- 7. EXCLUIR SOMENTE as ocorrências NÃO PAGAS do trecho (soft-delete seguro)
  IF v_ids_nao_pagos IS NOT NULL AND array_length(v_ids_nao_pagos, 1) > 0 THEN
    UPDATE public.lancamentos
    SET deleted_at = NOW(),
        status_pagamento = 'cancelado',
        updated_at = NOW()
    WHERE id = ANY(v_ids_nao_pagos) AND workspace_id = p_workspace_id;
  END IF;

  -- 8. Atualizar a definição mestre na tabela series_lancamentos
  IF v_prazo = 'indeterminado' THEN
    v_data_limite := public.calcular_limite_projecao_fixo(p_nova_data);
    v_total_alvo := 9999;
  ELSE
    v_total_alvo := v_qtd_total;
    v_data_limite := MAKE_DATE(2099, 12, 31);
  END IF;

  UPDATE public.series_lancamentos
  SET descricao = COALESCE(p_nova_descricao, descricao),
      valor = COALESCE(p_novo_valor, valor),
      meio_pagamento_tipo = v_novo_meio,
      meio_pagamento_id = v_meio_pagamento_id,
      cartao_id = v_novo_cartao_id,
      conta_origem_id = v_nova_conta_origem,
      conta_destino_id = v_nova_conta_destino,
      prazo = v_prazo,
      quantidade_total = v_qtd_total,
      periodicidade = v_periodicidade,
      categoria_id = COALESCE(p_nova_categoria_id, categoria_id),
      subcategoria_id = COALESCE(p_nova_subcategoria_id, subcategoria_id),
      observacao = COALESCE(p_nova_observacao, observacao),
      data_inicio = p_nova_data,
      dia_vencimento = EXTRACT(DAY FROM p_nova_data)::int,
      data_limite_projecao = v_data_limite,
      ativo = true,
      updated_at = NOW()
  WHERE id = v_serie.id AND workspace_id = p_workspace_id;

  -- 9. RECRIAR as recorrências a partir da nova data inicial.
  --    Identidade da ocorrência = DATA: o ON CONFLICT aponta para o índice
  --    uq_lancamentos_workspace_serie_data (workspace_id, serie_id, data) e a
  --    guarda v_ja_pago procura ocorrência ATIVA PAGA na MESMA DATA (não mais
  --    por competência, que desloca na troca de meio) — ocorrências não pagas
  --    preservadas NÃO pulam a recriação (sem buraco na série).
  v_data_cur := p_nova_data;
  v_passo := 1;

  WHILE v_passo <= v_total_alvo AND v_data_cur <= v_data_limite LOOP
    IF v_novo_meio = 'CARTAO' THEN
      v_comp_cur := public.calcular_competencia_cartao(v_data_cur, v_dia_fech, v_dia_venc);
    ELSE
      v_comp_cur := TO_CHAR(v_data_cur, 'YYYY-MM');
    END IF;

    -- Não recriar se já existe ocorrência ATIVA PAGA preservada nesta DATA
    SELECT EXISTS (
      SELECT 1 FROM public.lancamentos
      WHERE serie_id = v_serie.id
        AND workspace_id = p_workspace_id
        AND data = v_data_cur
        AND deleted_at IS NULL
        AND (
          (status_pagamento = 'pago' AND meio_pagamento_tipo <> 'CARTAO')
          OR (meio_pagamento_tipo = 'CARTAO' AND EXISTS (
            SELECT 1 FROM public.faturas f
            WHERE f.cartao_id = lancamentos.cartao_id
              AND f.competencia = lancamentos.competencia
              AND f.workspace_id = lancamentos.workspace_id
              AND f.status = 'paga'
          ))
        )
    ) INTO v_ja_pago;

    IF NOT v_ja_pago THEN
      v_deve_materializar := (v_data_cur <= v_hoje);
      v_natureza_prev := NOT v_deve_materializar;

      IF v_passo = 1 AND p_pago_primeira AND v_novo_meio <> 'CARTAO' THEN
        v_status_primeiro := 'pago';
      ELSE
        v_status_primeiro := 'pendente';
      END IF;

      INSERT INTO public.lancamentos (
        workspace_id, tipo, regime, serie_id, data, competencia, descricao, valor,
        meio_pagamento_tipo, meio_pagamento_id, conta_origem_id, conta_destino_id, cartao_id,
        categoria_id, subcategoria_id, status_pagamento, data_pagamento, observacao,
        quantidade_parcelas, numero_parcela, total_parcelas, natureza_previsao,
        eh_excecao, conciliado, created_by
      ) VALUES (
        p_workspace_id, v_serie.tipo, 'fixo', v_serie.id, v_data_cur, v_comp_cur,
        COALESCE(p_nova_descricao, v_serie.descricao), COALESCE(p_novo_valor, v_serie.valor),
        v_novo_meio, v_meio_pagamento_id, v_nova_conta_origem, v_nova_conta_destino, v_novo_cartao_id,
        COALESCE(p_nova_categoria_id, v_serie.categoria_id),
        COALESCE(p_nova_subcategoria_id, v_serie.subcategoria_id),
        v_status_primeiro,
        (CASE WHEN v_status_primeiro = 'pago' THEN v_data_cur ELSE NULL END),
        COALESCE(p_nova_observacao, v_serie.observacao),
        1, v_passo,
        (CASE WHEN v_prazo = 'determinado' THEN v_qtd_total ELSE NULL END),
        v_natureza_prev, false, false, p_user_id
      )
      ON CONFLICT (workspace_id, serie_id, data) WHERE serie_id IS NOT NULL AND deleted_at IS NULL
      DO UPDATE SET
        valor = EXCLUDED.valor,
        descricao = EXCLUDED.descricao,
        meio_pagamento_tipo = EXCLUDED.meio_pagamento_tipo,
        meio_pagamento_id = EXCLUDED.meio_pagamento_id,
        conta_destino_id = EXCLUDED.conta_destino_id,
        cartao_id = EXCLUDED.cartao_id,
        categoria_id = EXCLUDED.categoria_id,
        subcategoria_id = EXCLUDED.subcategoria_id,
        status_pagamento = EXCLUDED.status_pagamento,
        data_pagamento = EXCLUDED.data_pagamento,
        observacao = EXCLUDED.observacao,
        natureza_previsao = EXCLUDED.natureza_previsao,
        numero_parcela = EXCLUDED.numero_parcela,
        total_parcelas = EXCLUDED.total_parcelas,
        updated_at = NOW()
      RETURNING * INTO v_lanc_criado;

      IF v_lanc_criado.id IS NOT NULL THEN
        v_novos_criados := v_novos_criados + 1;
        IF v_passo = 1 THEN
          v_primeiro_criado_id := v_lanc_criado.id;

          IF v_status_primeiro = 'pago' AND v_novo_meio <> 'CARTAO' THEN
            IF v_serie.tipo = 'despesa' AND v_nova_conta_origem IS NOT NULL THEN
              UPDATE public.contas
              SET saldo_atual = saldo_atual - p_novo_valor, updated_at = NOW()
              WHERE id = v_nova_conta_origem AND workspace_id = p_workspace_id;
              INSERT INTO public.movimentacoes_conta (
                workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
              ) VALUES (
                p_workspace_id, v_nova_conta_origem, v_lanc_criado.id, 'saida', p_novo_valor, v_data_cur, COALESCE(p_nova_descricao, v_serie.descricao), p_user_id
              );
            ELSIF v_serie.tipo = 'receita' AND v_nova_conta_origem IS NOT NULL THEN
              UPDATE public.contas
              SET saldo_atual = saldo_atual + p_novo_valor, updated_at = NOW()
              WHERE id = v_nova_conta_origem AND workspace_id = p_workspace_id;
              INSERT INTO public.movimentacoes_conta (
                workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
              ) VALUES (
                p_workspace_id, v_nova_conta_origem, v_lanc_criado.id, 'entrada', p_novo_valor, v_data_cur, COALESCE(p_nova_descricao, v_serie.descricao), p_user_id
              );
            ELSIF v_serie.tipo = 'transferencia' AND v_nova_conta_origem IS NOT NULL AND v_nova_conta_destino IS NOT NULL THEN
              UPDATE public.contas
              SET saldo_atual = saldo_atual - p_novo_valor, updated_at = NOW()
              WHERE id = v_nova_conta_origem AND workspace_id = p_workspace_id;
              UPDATE public.contas
              SET saldo_atual = saldo_atual + p_novo_valor, updated_at = NOW()
              WHERE id = v_nova_conta_destino AND workspace_id = p_workspace_id;

              SELECT nome INTO v_c_dest FROM public.contas WHERE id = v_nova_conta_destino;
              SELECT nome INTO v_c_orig FROM public.contas WHERE id = v_nova_conta_origem;
              INSERT INTO public.movimentacoes_conta (
                workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
              ) VALUES
              (p_workspace_id, v_nova_conta_origem, v_lanc_criado.id, 'transferencia_saida', p_novo_valor, v_data_cur, 'Transf. saída para ' || COALESCE(v_c_dest.nome, 'Conta destino'), p_user_id),
              (p_workspace_id, v_nova_conta_destino, v_lanc_criado.id, 'transferencia_entrada', p_novo_valor, v_data_cur, 'Transf. entrada de ' || COALESCE(v_c_orig.nome, 'Conta origem'), p_user_id);
            END IF;
          END IF;
        END IF;

        IF v_novo_meio = 'CARTAO' THEN
          v_faturas_afetadas_novas := array_append(COALESCE(v_faturas_afetadas_novas, ARRAY[]::text[]), v_comp_cur);
        END IF;
      END IF;
    END IF;

    v_data_cur := public.avancar_data_periodicidade(p_nova_data, v_periodicidade, v_passo);
    v_passo := v_passo + 1;
  END LOOP;

  -- 10. Verificação de estado
  SELECT COUNT(*) INTO v_total_ativas_pos
  FROM public.lancamentos
  WHERE serie_id = v_serie.id
    AND workspace_id = p_workspace_id
    AND deleted_at IS NULL;

  IF v_novos_criados = 0 AND (v_ids_nao_pagos IS NOT NULL AND array_length(v_ids_nao_pagos, 1) > 0) THEN
    RAISE EXCEPTION 'Não foi possível regenerar as novas ocorrências da série recorrente no período especificado.';
  END IF;

  -- 11. Recalcular faturas antigas e novas afetadas se envolveu cartão
  IF v_antigo_cartao_id IS NOT NULL AND v_faturas_afetadas_antigas IS NOT NULL THEN
    FOREACH v_c IN ARRAY v_faturas_afetadas_antigas LOOP
      PERFORM public.recalcular_fatura_rpc(p_workspace_id, v_antigo_cartao_id, v_c);
    END LOOP;
  END IF;

  IF v_novo_cartao_id IS NOT NULL AND v_faturas_afetadas_novas IS NOT NULL THEN
    FOREACH v_c IN ARRAY v_faturas_afetadas_novas LOOP
      PERFORM public.recalcular_fatura_rpc(p_workspace_id, v_novo_cartao_id, v_c);
    END LOOP;
  END IF;

  -- 12. Atualizar proxima_competencia da série
  UPDATE public.series_lancamentos
  SET ocorrencias_geradas = v_total_ativas_pos,
      proxima_competencia = COALESCE(
        (SELECT competencia FROM public.lancamentos
          WHERE serie_id = v_serie.id AND workspace_id = p_workspace_id
            AND natureza_previsao = true AND deleted_at IS NULL
          ORDER BY data ASC LIMIT 1),
        proxima_competencia
      ),
      updated_at = NOW()
  WHERE id = v_serie.id;

  -- 13. Auditoria
  INSERT INTO public.auditoria_operacoes (
    workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, created_by
  ) VALUES (
    p_workspace_id, 'series_lancamentos', v_serie.id, 'update_series_scope',
    to_jsonb(v_serie),
    jsonb_build_object(
      'escopo', p_escopo,
      'data_alvo', TO_CHAR(v_data_alvo, 'YYYY-MM-DD'),
      'nova_data_base', TO_CHAR(p_nova_data, 'YYYY-MM-DD'),
      'novos_criados', v_novos_criados,
      'total_ativas', v_total_ativas_pos,
      'pago_primeira', p_pago_primeira,
      'primeiro_criado_id', v_primeiro_criado_id,
      'meio_pagamento_id', v_meio_pagamento_id
    ),
    p_user_id
  );

  RETURN jsonb_build_object(
    'sucesso', true,
    'bloqueado', false,
    'alterados', v_novos_criados,
    'total_ativas', v_total_ativas_pos,
    'pagas_preservadas', COALESCE(array_length(v_ids_pagos, 1), 0),
    'faturas_recalculadas', ARRAY_CAT(COALESCE(v_faturas_afetadas_antigas, ARRAY[]::text[]), COALESCE(v_faturas_afetadas_novas, ARRAY[]::text[]))
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 3) PÓS-CONDIÇÃO AUTO-CONTIDA: cada função recriada com exatamente 1 assinatura
-- ----------------------------------------------------------------------------
DO $pos_condicao$
DECLARE
  v_qtd_criar int;
  v_qtd_alterar int;
BEGIN
  SELECT count(*) INTO v_qtd_criar
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'criar_serie_fixa_rpc'
    AND p.prokind = 'f';

  SELECT count(*) INTO v_qtd_alterar
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'alterar_fixo_escopo_rpc'
    AND p.prokind = 'f';

  IF v_qtd_criar <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: public.criar_serie_fixa_rpc deve ter exatamente 1 assinatura, encontradas %', v_qtd_criar;
  END IF;

  IF v_qtd_alterar <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: public.alterar_fixo_escopo_rpc deve ter exatamente 1 assinatura, encontradas %', v_qtd_alterar;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'series_lancamentos'
      AND column_name = 'meio_pagamento_id'
  ) THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: coluna series_lancamentos.meio_pagamento_id não existe';
  END IF;

  RAISE NOTICE 'PÓS-CONDIÇÃO OK: criar_serie_fixa_rpc = % assinatura(s); alterar_fixo_escopo_rpc = % assinatura(s); coluna meio_pagamento_id presente', v_qtd_criar, v_qtd_alterar;
END
$pos_condicao$;
