-- ============================================================================
-- Correção do erro "there is no unique or exclusion constraint matching the
-- ON CONFLICT specification" ao SALVAR lançamento fixo novo (conta E cartão).
--
-- CAUSA: a migration 20261204000000 trocou a identidade da ocorrência fixa de
--   COMPETÊNCIA para DATA (derrubou uq_lancamentos_workspace_serie_comp e
--   criou uq_lancamentos_workspace_serie_data), e recriou
--   alterar_fixo_escopo_rpc com o ON CONFLICT novo. Mas duas funções vivas
--   ficaram de fora e ainda usam ON CONFLICT (workspace_id, serie_id,
--   competencia) — alvo que não existe mais:
--     1. public.criar_serie_fixa_rpc    (salvar lançamento fixo novo — erro
--                                        visível na tela);
--     2. public.renovar_projecao_fixo_rpc (renovação de projeção de fixo).
--   (materializar_fixos_pendentes_rpc NÃO tem ON CONFLICT conflitante —
--   intocada.)
--
-- O QUE ESTA MIGRATION FAZ:
--   1) Recriação das duas funções com DROP TOTAL de todas as suas assinaturas
--      via pg_proc (DO block iterando pg_proc +
--      pg_get_function_identity_arguments) seguido de CREATE FUNCTION puro —
--      NUNCA CREATE OR REPLACE ao mudar algo estrutural (regra já documentada
--      no topo das migrations 20261203004800 e 20261204000000). Corpo: cópia
--      INTEGRAL do corpo atual de cada função (pg_get_functiondef no banco;
--      fonte-arquivo: 20261020110000 e 20261020101500, conferidas linha a
--      linha contra o banco), mudando APENAS o alvo do ON CONFLICT de
--      (workspace_id, serie_id, competencia) para (workspace_id, serie_id,
--      data) WHERE serie_id IS NOT NULL AND deleted_at IS NULL. Nenhuma das
--      duas tem outra guarda/dedupe de idempotência baseada em competência
--      (a checagem de fatura paga por competência não é chave de inserção e
--      permanece). A competência continua sendo calculada pelo meio de
--      pagamento — ela só deixa de ser chave.
--   2) Pós-condição auto-contida: (a) nenhuma função do esquema public cujo
--      corpo ainda insira em lancamentos com ON CONFLICT por competência —
--      em particular criar_serie_fixa_rpc e renovar_projecao_fixo_rpc;
--      (b) exatamente 1 assinatura de cada uma das duas funções.
--
-- NADA MAIS MUDA: alterar_fixo_escopo_rpc, excluir_fixo_escopo_rpc,
--   materializar_fixos_pendentes_rpc, índices, tabelas e front ficam intatos.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) DROP TOTAL das assinaturas vivas (regra das migrations 20261203004800 e
--    20261204000000 — CREATE OR REPLACE recriaria overload estrutural)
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
      AND p.proname IN ('criar_serie_fixa_rpc', 'renovar_projecao_fixo_rpc')
      AND p.prokind = 'f'
  LOOP
    EXECUTE format('DROP FUNCTION public.%I(%s)', r.proname, r.ident);
  END LOOP;
END
$drop_all$;

-- ----------------------------------------------------------------------------
-- 1a) public.criar_serie_fixa_rpc — corpo vigente (20261020110000), único
--     ajuste: alvo do ON CONFLICT passa a ser o índice por DATA.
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
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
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
      'data_limite_projecao', v_data_limite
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
-- 1b) public.renovar_projecao_fixo_rpc — corpo vigente (20261020101500), único
--     ajuste: alvo do ON CONFLICT passa a ser o índice por DATA.
-- ----------------------------------------------------------------------------
CREATE FUNCTION public.renovar_projecao_fixo_rpc(
  p_workspace_id uuid,
  p_serie_id uuid,
  p_novo_valor numeric DEFAULT NULL,
  p_nova_data_base date DEFAULT NULL,
  p_nova_categoria_id uuid DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_serie RECORD;
  v_data_limite_atual date;
  v_novo_limite date;
  v_ano_base int;
  v_ultima_data date;
  v_data_cur date;
  v_comp_cur text;
  v_valor_final numeric;
  v_cartao RECORD;
  v_dia_fech int := 10;
  v_dia_venc int := 20;
  v_passo int := 1;
  v_novas_geradas int := 0;
  v_max_passos int := 120;
BEGIN
  SELECT * INTO v_serie
  FROM public.series_lancamentos
  WHERE id = p_serie_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Série fixa não encontrada.';
  END IF;

  IF v_serie.prazo <> 'indeterminado' THEN
    RAISE EXCEPTION 'Apenas séries de prazo indeterminado podem ter sua janela de projeção estendida.';
  END IF;

  v_valor_final := COALESCE(p_novo_valor, v_serie.valor);
  v_data_limite_atual := COALESCE(v_serie.data_limite_projecao, public.calcular_limite_projecao_fixo(v_serie.data_inicio));

  -- Novo limite: estender para 31 de dezembro do próximo ano em relação ao limite atual
  v_ano_base := EXTRACT(YEAR FROM v_data_limite_atual)::int;
  v_novo_limite := MAKE_DATE(v_ano_base + 1, 12, 31);

  -- Buscar a última data de lançamento da série
  SELECT MAX(data) INTO v_ultima_data
  FROM public.lancamentos
  WHERE serie_id = p_serie_id AND workspace_id = p_workspace_id AND deleted_at IS NULL;

  IF v_ultima_data IS NULL THEN
    v_ultima_data := v_serie.data_inicio;
  END IF;

  IF v_serie.meio_pagamento_tipo = 'CARTAO' AND v_serie.cartao_id IS NOT NULL THEN
    SELECT * INTO v_cartao FROM public.cartoes WHERE id = v_serie.cartao_id AND workspace_id = p_workspace_id;
    IF FOUND THEN
      v_dia_fech := COALESCE(v_cartao.dia_fechamento, 10);
      v_dia_venc := COALESCE(v_cartao.dia_vencimento, 20);
    END IF;
  END IF;

  -- Começar a gerar do ponto imediatamente seguinte à última data
  v_data_cur := public.avancar_data_periodicidade(v_ultima_data, v_serie.periodicidade, 1);

  WHILE v_data_cur <= v_novo_limite AND v_passo <= v_max_passos LOOP
    IF v_serie.meio_pagamento_tipo = 'CARTAO' THEN
      v_comp_cur := public.calcular_competencia_cartao(v_data_cur, v_dia_fech, v_dia_venc);
    ELSE
      v_comp_cur := TO_CHAR(v_data_cur, 'YYYY-MM');
    END IF;

    -- Inserir nova ocorrência previsional idempotente.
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
      v_serie.tipo,
      'fixo',
      v_serie.id,
      v_data_cur,
      v_comp_cur,
      v_serie.descricao,
      v_valor_final,
      v_serie.meio_pagamento_tipo,
      v_serie.conta_origem_id,
      v_serie.conta_destino_id,
      v_serie.cartao_id,
      COALESCE(p_nova_categoria_id, v_serie.categoria_id),
      v_serie.subcategoria_id,
      'pendente',
      NULL,
      v_serie.observacao,
      1,
      1,
      NULL,
      true, -- Previsão
      false,
      false,
      p_user_id
    )
    ON CONFLICT (workspace_id, serie_id, data) WHERE serie_id IS NOT NULL AND deleted_at IS NULL
    DO NOTHING;

    v_novas_geradas := v_novas_geradas + 1;
    v_data_cur := public.avancar_data_periodicidade(v_data_cur, v_serie.periodicidade, 1);
    v_passo := v_passo + 1;
  END LOOP;

  -- Atualizar mestre
  UPDATE public.series_lancamentos
  SET data_limite_projecao = v_novo_limite,
      valor = v_valor_final,
      categoria_id = COALESCE(p_nova_categoria_id, categoria_id),
      ocorrencias_geradas = ocorrencias_geradas + v_novas_geradas,
      updated_at = NOW()
  WHERE id = p_serie_id;

  INSERT INTO public.auditoria_series (
    workspace_id,
    serie_id,
    evento,
    escopo,
    detalhes,
    created_by
  ) VALUES (
    p_workspace_id,
    p_serie_id,
    'renovacao_projecao_fixo',
    'todos',
    jsonb_build_object(
      'novo_limite', v_novo_limite,
      'novas_geradas', v_novas_geradas,
      'novo_valor', v_valor_final
    ),
    p_user_id
  );

  RETURN jsonb_build_object(
    'sucesso', true,
    'novo_limite', v_novo_limite,
    'novas_geradas', v_novas_geradas
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2) PÓS-CONDIÇÃO AUTO-CONTIDA:
--    (a) nenhuma função do esquema public cujo corpo ainda insira em
--        lancamentos com ON CONFLICT por (workspace_id, serie_id, competencia)
--        — verificação feita sem espaços em branco para pegar qualquer
--        formatação (específicamente criar_serie_fixa_rpc e
--        renovar_projecao_fixo_rpc);
--    (b) exatamente 1 assinatura de cada uma das duas funções.
--    A migration só fica aplicada se todas passarem.
-- ----------------------------------------------------------------------------
DO $pos_condicao$
DECLARE
  r RECORD;
  v_qtd_criar int;
  v_qtd_renovar int;
  v_corpo_normalizado text;
BEGIN
  -- (a) varredura de TODAS as funções do esquema public: corpo sem espaços
  --     não pode conter o ON CONFLICT antigo por competência em lancamentos
  FOR r IN
    SELECT p.proname,
           lower(regexp_replace(p.prosrc, '\s+', '', 'g')) AS corpo
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prokind = 'f'
  LOOP
    IF r.corpo LIKE '%onconflict(workspace_id,serie_id,competencia)%' THEN
      RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: a função public.% ainda usa ON CONFLICT (workspace_id, serie_id, competencia) — índice antigo (competência) não existe mais.', r.proname;
    END IF;
  END LOOP;

  -- (b) exatamente 1 assinatura de cada função recriada
  SELECT count(*) INTO v_qtd_criar
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'criar_serie_fixa_rpc'
    AND p.prokind = 'f';

  SELECT count(*) INTO v_qtd_renovar
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'renovar_projecao_fixo_rpc'
    AND p.prokind = 'f';

  IF v_qtd_criar <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: public.criar_serie_fixa_rpc deve ter exatamente 1 assinatura, encontradas %', v_qtd_criar;
  END IF;

  IF v_qtd_renovar <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: public.renovar_projecao_fixo_rpc deve ter exatamente 1 assinatura, encontradas %', v_qtd_renovar;
  END IF;

  RAISE NOTICE 'PÓS-CONDIÇÃO OK: criar_serie_fixa_rpc = % assinatura(s); renovar_projecao_fixo_rpc = % assinatura(s); nenhuma função usa ON CONFLICT por competência em lancamentos', v_qtd_criar, v_qtd_renovar;
END
$pos_condicao$;
