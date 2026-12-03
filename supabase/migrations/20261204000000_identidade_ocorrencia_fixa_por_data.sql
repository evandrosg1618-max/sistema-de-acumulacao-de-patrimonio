-- ============================================================================
-- Build 2 (recorrentes) — correção estrutural: identidade de ocorrência de
-- série fixa passa a ser a DATA (não a competência).
--
-- CONTEXTO (homologação em device, PDF "Teste em lançamento recorrente 3"):
--   • Editar "Apenas este" na 2ª ocorrência com troca cartão→conta dá erro de
--     violação de índice único;
--   • Editar "Este e os próximos" cartão→conta apaga a ocorrência escolhida e
--     NÃO a recria (buraco na série), mudando só as subsequentes.
-- CAUSA: a competência depende do meio de pagamento (cartão desloca +1 mês
--   pelo fechamento) e era usada como chave:
--     • índice único uq_lancamentos_workspace_serie_comp (workspace_id,
--       serie_id, competencia);
--     • guarda v_ja_pago da regeneração (EXISTS por competencia).
--   Ao trocar cartão→conta as competências deslocam e colidem com as
--   ocorrências preservadas.
--
-- O QUE ESTA MIGRATION FAZ:
--   1) Dedupe idempotente por (workspace_id, serie_id, data): se houver duas
--      ocorrências ativas na mesma data (resíduo dos testes), soft-deleta a
--      mais antiga e mantém a mais recente;
--   2) DROP do índice uq_lancamentos_workspace_serie_comp (competência);
--   3) CREATE UNIQUE INDEX uq_lancamentos_workspace_serie_data
--      (workspace_id, serie_id, data) WHERE serie_id IS NOT NULL AND
--      deleted_at IS NULL — a nova identidade da ocorrência;
--   4) Recriação de public.materializar_fixos_pendentes_rpc (DROP TOTAL +
--      CREATE PURO — NUNCA CREATE OR REPLACE ao mudar estrutura) com o corpo
--      atual da 20261020101500 e o dedupe/loop convertidos para data;
--   5) Recriação de public.alterar_fixo_escopo_rpc (DROP TOTAL via pg_proc,
--      regra do topo da 20261203004800) com a MESMA assinatura de 18 args e
--      o corpo vigente de 20261203004800, com as mudanças:
--      (a) ramo 'este': recomputa a competência conforme o novo meio (já
--          feito na versão vigente) — com o índice por DATA o UPDATE não
--          colide mais;
--      (b) regeneração: guarda v_ja_pago trocada de "EXISTS ocorrência ativa
--          na mesma competencia" para "EXISTS ocorrência ATIVA PAGA na mesma
--          DATA" (preserva pagos; ocorrências não pagas preservadas não pulam
--          a recriação);
--      (c) ON CONFLICT do loop de regeneração apontando para o índice novo
--          (workspace_id, serie_id, data);
--      (d) pós-condição auto-contida: 1 assinatura de cada RPC + índice novo
--          presente (RAISE EXCEPTION caso contrário).
--   excluir_fixo_escopo_rpc NÃO muda (não usa ON CONFLICT); é apenas
--   verificada pela pós-condição.
--
-- NOTA DE DADOS: as séries poluídas pelos testes ("Pedágio" e afins) NÃO são
--   migradas além do dedupe do item 1 — o usuário recriará séries novas na
--   homologação.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) DEDUPE por (workspace_id, serie_id, data) — mantém a MAIS RECENTE
--    (idempotente: só age quando existe duplicidade ativa)
-- ----------------------------------------------------------------------------
WITH duplicadas AS (
  SELECT l.id,
         ROW_NUMBER() OVER (
           PARTITION BY l.workspace_id, l.serie_id, l.data
           ORDER BY l.created_at DESC NULLS LAST, l.id DESC
         ) AS rn,
         count(*) OVER (PARTITION BY l.workspace_id, l.serie_id, l.data) AS total
  FROM public.lancamentos l
  WHERE l.serie_id IS NOT NULL
    AND l.deleted_at IS NULL
)
UPDATE public.lancamentos alvo
SET deleted_at = NOW(),
    status_pagamento = 'cancelado',
    updated_at = NOW()
FROM duplicadas d
WHERE alvo.id = d.id
  AND d.total > 1
  AND d.rn > 1;

-- ----------------------------------------------------------------------------
-- 2) TROCA DO ÍNDICE: competência → DATA
-- ----------------------------------------------------------------------------
DROP INDEX IF EXISTS public.uq_lancamentos_workspace_serie_comp;

CREATE UNIQUE INDEX IF NOT EXISTS uq_lancamentos_workspace_serie_data
  ON public.lancamentos (workspace_id, serie_id, data)
  WHERE serie_id IS NOT NULL AND deleted_at IS NULL;

-- ----------------------------------------------------------------------------
-- 3) RECRIAÇÃO de public.materializar_fixos_pendentes_rpc
--    DROP TOTAL (pg_proc) + CREATE PURO. Corpo-base: 20261020101500, com
--    dedupe/loop convertidos para a identidade por DATA.
-- ----------------------------------------------------------------------------
DO $drop_all$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid,
           pg_get_function_identity_arguments(p.oid) AS ident
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'materializar_fixos_pendentes_rpc'
      AND p.prokind = 'f'
  LOOP
    EXECUTE format('DROP FUNCTION public.materializar_fixos_pendentes_rpc(%s)', r.ident);
  END LOOP;
END
$drop_all$;

CREATE FUNCTION public.materializar_fixos_pendentes_rpc(
  p_workspace_id uuid,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
DECLARE
  v_lanc RECORD;
  v_materializados int := 0;
  v_faturas_cartao text[] := ARRAY[]::text[];
  v_cartao_id uuid;
  v_c text;
  v_hoje date := CURRENT_DATE;
BEGIN
  -- Percorre com FOR UPDATE ocorrências previsionais cuja data já chegou
  FOR v_lanc IN
    SELECT l.*
    FROM public.lancamentos l
    JOIN public.series_lancamentos s ON s.id = l.serie_id
    WHERE l.workspace_id = p_workspace_id
      AND l.regime = 'fixo'
      AND l.natureza_previsao = true
      AND l.deleted_at IS NULL
      AND l.data <= v_hoje
      AND s.ativo = true
    ORDER BY l.data ASC
    FOR UPDATE OF l
  LOOP
    -- Converte a ocorrência para realizada (materializada)
    UPDATE public.lancamentos
    SET natureza_previsao = false,
        updated_at = NOW()
    WHERE id = v_lanc.id;

    v_materializados := v_materializados + 1;

    -- Se for no cartão, registra a FATURA (via data da ocorrência) para recálculo
    IF v_lanc.meio_pagamento_tipo = 'CARTAO' AND v_lanc.cartao_id IS NOT NULL THEN
      v_cartao_id := v_lanc.cartao_id;
      IF NOT (TO_CHAR(v_lanc.data, 'YYYY-MM') = ANY(v_faturas_cartao)) THEN
        v_faturas_cartao := array_append(v_faturas_cartao, TO_CHAR(v_lanc.data, 'YYYY-MM'));
      END IF;
    END IF;

    -- Atualiza proxima_competencia no registro da série
    UPDATE public.series_lancamentos
    SET proxima_competencia = (
      SELECT COALESCE(
        (SELECT competencia FROM public.lancamentos
         WHERE serie_id = v_lanc.serie_id AND workspace_id = p_workspace_id AND natureza_previsao = true AND deleted_at IS NULL
         ORDER BY data ASC LIMIT 1),
        public.somar_meses_competencia(TO_CHAR(v_lanc.data, 'YYYY-MM'), 1)
      )
    ),
    updated_at = NOW()
    WHERE id = v_lanc.serie_id;

    -- Registrar auditoria de operação
    INSERT INTO public.auditoria_operacoes (
      workspace_id,
      entidade,
      entidade_id,
      acao,
      estado_anterior,
      estado_posterior,
      created_by
    ) VALUES (
      p_workspace_id,
      'lancamentos',
      v_lanc.id,
      'materializar_ocorrencia_fixa',
      jsonb_build_object('natureza_previsao', true, 'data', v_lanc.data),
      jsonb_build_object('natureza_previsao', false, 'data', v_lanc.data),
      p_user_id
    );
  END LOOP;

  -- Recalcular faturas de cartão impactadas
  IF v_cartao_id IS NOT NULL AND array_length(v_faturas_cartao, 1) > 0 THEN
    FOREACH v_c IN ARRAY v_faturas_cartao LOOP
      PERFORM public.recalcular_fatura_rpc(p_workspace_id, v_cartao_id, v_c);
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'sucesso', true,
    'materializados', v_materializados,
    'faturas_recalculadas', v_faturas_cartao
  );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 4) RECRIAÇÃO de public.alterar_fixo_escopo_rpc — DROP TOTAL + CREATE PURO
--    (mesma regra do topo da migration 20261203004800)
-- ----------------------------------------------------------------------------
DO $drop_all$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid,
           pg_get_function_identity_arguments(p.oid) AS ident
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'alterar_fixo_escopo_rpc'
      AND p.prokind = 'f'
  LOOP
    EXECUTE format('DROP FUNCTION public.alterar_fixo_escopo_rpc(%s)', r.ident);
  END LOOP;
END
$drop_all$;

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
  p_pago_primeira boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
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
        'conta_origem_id', v_nova_conta_origem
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
        meio_pagamento_tipo, conta_origem_id, conta_destino_id, cartao_id,
        categoria_id, subcategoria_id, status_pagamento, data_pagamento, observacao,
        quantidade_parcelas, numero_parcela, total_parcelas, natureza_previsao,
        eh_excecao, conciliado, created_by
      ) VALUES (
        p_workspace_id, v_serie.tipo, 'fixo', v_serie.id, v_data_cur, v_comp_cur,
        COALESCE(p_nova_descricao, v_serie.descricao), COALESCE(p_novo_valor, v_serie.valor),
        v_novo_meio, v_nova_conta_origem, v_nova_conta_destino, v_novo_cartao_id,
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
        conta_origem_id = EXCLUDED.conta_origem_id,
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
      'primeiro_criado_id', v_primeiro_criado_id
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
-- 5) PÓS-CONDIÇÃO AUTO-CONTIDA:
--    • exatamente UMA assinatura de alterar_fixo_escopo_rpc e de
--      excluir_fixo_escopo_rpc;
--    • índice uq_lancamentos_workspace_serie_data presente e o antigo
--      (por competência) ausente;
--    • nenhuma duplicidade ativa por (workspace_id, serie_id, data).
--    A migration só fica aplicada se todas passarem.
-- ----------------------------------------------------------------------------
DO $pos_condicao$
DECLARE
  v_qtd_alterar int;
  v_qtd_excluir int;
  v_qtd_idx_novo int;
  v_qtd_idx_antigo int;
  v_qtd_duplicadas int;
BEGIN
  SELECT count(*) INTO v_qtd_alterar
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'alterar_fixo_escopo_rpc'
    AND p.prokind = 'f';

  SELECT count(*) INTO v_qtd_excluir
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'excluir_fixo_escopo_rpc'
    AND p.prokind = 'f';

  SELECT count(*) INTO v_qtd_idx_novo
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename = 'lancamentos'
    AND indexname = 'uq_lancamentos_workspace_serie_data';

  SELECT count(*) INTO v_qtd_idx_antigo
  FROM pg_indexes
  WHERE schemaname = 'public'
    AND tablename = 'lancamentos'
    AND indexname = 'uq_lancamentos_workspace_serie_comp';

  SELECT count(*) INTO v_qtd_duplicadas
  FROM (
    SELECT 1
    FROM public.lancamentos
    WHERE serie_id IS NOT NULL
      AND deleted_at IS NULL
    GROUP BY workspace_id, serie_id, data
    HAVING count(*) > 1
  ) d;

  IF v_qtd_alterar <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: public.alterar_fixo_escopo_rpc deve ter exatamente 1 assinatura, encontradas %', v_qtd_alterar;
  END IF;

  IF v_qtd_excluir <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: public.excluir_fixo_escopo_rpc deve ter exatamente 1 assinatura, encontradas %', v_qtd_excluir;
  END IF;

  IF v_qtd_idx_novo <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: índice uq_lancamentos_workspace_serie_data deve existir (encontrados %)', v_qtd_idx_novo;
  END IF;

  IF v_qtd_idx_antigo <> 0 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: índice uq_lancamentos_workspace_serie_comp deve ter sido removido (encontrados %)', v_qtd_idx_antigo;
  END IF;

  IF v_qtd_duplicadas <> 0 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: ainda existem % grupos de ocorrências ativas duplicadas por (workspace_id, serie_id, data)', v_qtd_duplicadas;
  END IF;

  RAISE NOTICE 'PÓS-CONDIÇÃO OK: alterar_fixo_escopo_rpc = % assinatura(s); excluir_fixo_escopo_rpc = % assinatura(s); índice por DATA ativo e sem duplicidades', v_qtd_alterar, v_qtd_excluir;
END
$pos_condicao$;
