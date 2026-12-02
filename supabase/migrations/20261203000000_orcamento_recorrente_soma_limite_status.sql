-- =============================================================================
-- SAP — Módulo Orçamento: correções e melhorias (Itens B/D e C)
-- 1) obter_orcamento_consolidado_rpc:
--    - valor_recorrente_periodo: AVG -> SUM dos lançamentos recorrentes da
--      subcategoria na competência (Kumon 2x355 = 710; Plano saúde família
--      15,00+1.307,26+93,93 = 1.419,19).
--    - Novo limite efetivo: quando limite_definido = 0 e houver recorrente,
--      o limite da subcategoria passa a ser o recorrente já confirmado —
--      conta em despesas_limite, tem_limites, barra geral e na categoria.
-- 2) calcular_meta_poupanca_rpc: Orçamento Total passa a somar o limite
--    efetivo (limite definido, ou recorrente quando limite = 0) — entra no
--    Orçamento planejado da Meta de Poupança.
-- 3) listar_lancamentos_periodo_anterior_rpc: retorna status_pagamento de
--    cada lançamento (modal exibe Pago/Não pago real).
-- NENHUM overload novo: DROP + CREATE com a MESMA assinatura (função única).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1) obter_orcamento_consolidado_rpc(uuid, text) — assinatura inalterada
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.obter_orcamento_consolidado_rpc(uuid, text);

CREATE OR REPLACE FUNCTION public.obter_orcamento_consolidado_rpc(p_workspace_id uuid, p_competencia text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_ano INT;
  v_mes INT;
  v_comp_anterior TEXT;
  v_ano_ant INT;
  v_mes_ant INT;
  v_data_inicio DATE;
  v_data_fim DATE;
  v_data_inicio_ant DATE;
  v_data_fim_ant DATE;
  v_tem_limites BOOLEAN := false;
  v_tem_limites_anterior BOOLEAN := false;
  v_total_efetivado NUMERIC := 0.00;
  v_total_limite NUMERIC := 0.00;
  v_categorias_json JSONB := '[]'::jsonb;
BEGIN
  IF p_workspace_id IS NULL OR p_competencia IS NULL THEN
    RETURN jsonb_build_object(
      'competencia', p_competencia,
      'competencia_anterior', '',
      'tem_limites', false,
      'tem_limites_anterior', false,
      'despesas_efetivado', 0.00,
      'despesas_limite', 0.00,
      'categorias', '[]'::jsonb
    );
  END IF;

  v_ano := split_part(p_competencia, '-', 1)::INT;
  v_mes := split_part(p_competencia, '-', 2)::INT;
  v_data_inicio := make_date(v_ano, v_mes, 1);
  v_data_fim := (v_data_inicio + interval '1 month - 1 day')::date;

  -- Calcular competência anterior e suas datas
  IF v_mes = 1 THEN
    v_ano_ant := v_ano - 1;
    v_mes_ant := 12;
  ELSE
    v_ano_ant := v_ano;
    v_mes_ant := v_mes - 1;
  END IF;
  v_comp_anterior := v_ano_ant || '-' || lpad(v_mes_ant::text, 2, '0');
  v_data_inicio_ant := make_date(v_ano_ant, v_mes_ant, 1);
  v_data_fim_ant := (v_data_inicio_ant + interval '1 month - 1 day')::date;

  -- Verificar limites
  SELECT EXISTS(
    SELECT 1 FROM public.orcamento_limites
    WHERE workspace_id = p_workspace_id
      AND competencia = p_competencia
      AND limite_definido > 0
  ) INTO v_tem_limites;

  -- Item B/D: limite efetivo também existe quando não há limite definido,
  -- mas há lançamento recorrente da subcategoria na competência
  IF NOT v_tem_limites THEN
    SELECT EXISTS(
      SELECT 1
      FROM public.lancamentos l
      JOIN public.subcategorias s ON s.id = l.subcategoria_id
      JOIN public.categorias c ON c.id = s.categoria_id AND c.tipo = 'despesa'
      WHERE l.workspace_id = p_workspace_id
        AND l.deleted_at IS NULL
        AND l.tipo = 'despesa'
        AND l.status_pagamento != 'cancelado'
        AND l.serie_id IS NOT NULL
        AND (l.lancamento_pai_id IS NULL OR l.lancamento_pai_id = l.id)
        AND COALESCE(l.afeta_orcamento, true) = true
        AND COALESCE(l.valor_proprio, l.valor) > 0
        AND l.data >= v_data_inicio
        AND l.data <= v_data_fim
    ) INTO v_tem_limites;
  END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.orcamento_limites
    WHERE workspace_id = p_workspace_id
      AND competencia = v_comp_anterior
      AND limite_definido > 0
  ) INTO v_tem_limites_anterior;

  -- Total limites definidos
  SELECT COALESCE(SUM(limite_definido), 0.00) INTO v_total_limite
  FROM public.orcamento_limites
  WHERE workspace_id = p_workspace_id
    AND competencia = p_competencia;

  -- Montagem CTE das agregações de gastos e categorias/subcategorias
  WITH cte_gastos_atual AS (
    SELECT
      l.subcategoria_id,
      COALESCE(SUM(COALESCE(l.valor_proprio, l.valor)), 0.00) as gasto
    FROM public.lancamentos l
    WHERE l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND l.tipo = 'despesa'
      AND l.status_pagamento != 'cancelado'
      AND (l.lancamento_pai_id IS NULL OR l.lancamento_pai_id = l.id)
      AND COALESCE(l.afeta_orcamento, true) = true
      AND COALESCE(l.valor_proprio, l.valor) > 0
      AND l.data >= v_data_inicio
      AND l.data <= v_data_fim
    GROUP BY l.subcategoria_id
  ),
  cte_gastos_anterior AS (
    SELECT
      l.subcategoria_id,
      COALESCE(SUM(COALESCE(l.valor_proprio, l.valor)), 0.00) as gasto
    FROM public.lancamentos l
    WHERE l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND l.tipo = 'despesa'
      AND l.status_pagamento != 'cancelado'
      AND (l.lancamento_pai_id IS NULL OR l.lancamento_pai_id = l.id)
      AND COALESCE(l.afeta_orcamento, true) = true
      AND COALESCE(l.valor_proprio, l.valor) > 0
      AND l.data >= v_data_inicio_ant
      AND l.data <= v_data_fim_ant
    GROUP BY l.subcategoria_id
  ),
  cte_recorrentes_periodo AS (
    SELECT
      l.subcategoria_id,
      -- Item B/D: SOMA (não média) dos lançamentos recorrentes da subcategoria
      -- na competência (Kumon 2x355 = 710; Plano de saúde família = 1.419,19)
      COALESCE(SUM(COALESCE(l.valor_proprio, l.valor)), 0.00) as valor_recorrente
    FROM public.lancamentos l
    WHERE l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND l.tipo = 'despesa'
      AND l.status_pagamento != 'cancelado'
      AND l.serie_id IS NOT NULL
      AND (l.lancamento_pai_id IS NULL OR l.lancamento_pai_id = l.id)
      AND COALESCE(l.afeta_orcamento, true) = true
      AND l.data >= v_data_inicio
      AND l.data <= v_data_fim
    GROUP BY l.subcategoria_id
  ),
  subcat_calc AS (
    SELECT
      s.id,
      s.categoria_id,
      s.nome,
      s.classificacao,
      s.natureza,
      COALESCE(ol.limite_definido, 0.00) as limite_definido,
      -- Item B/D: limite efetivo — quando não há limite definido e há
      -- recorrente, o recorrente (soma) vira limite já confirmado
      CASE
        WHEN COALESCE(ol.limite_definido, 0.00) > 0 THEN COALESCE(ol.limite_definido, 0.00)
        ELSE COALESCE(rec.valor_recorrente, 0.00)
      END as limite_efetivo,
      COALESCE(ga.gasto, 0.00) as valor_efetivado,
      COALESCE(gant.gasto, 0.00) as gasto_periodo_anterior,
      COALESCE(rec.valor_recorrente, 0.00) as valor_recorrente_periodo
    FROM public.subcategorias s
    JOIN public.categorias c ON c.id = s.categoria_id AND c.tipo = 'despesa'
    LEFT JOIN public.orcamento_limites ol ON ol.subcategoria_id = s.id AND ol.competencia = p_competencia AND ol.workspace_id = p_workspace_id
    LEFT JOIN cte_gastos_atual ga ON ga.subcategoria_id = s.id
    LEFT JOIN cte_gastos_anterior gant ON gant.subcategoria_id = s.id
    LEFT JOIN cte_recorrentes_periodo rec ON rec.subcategoria_id = s.id
    WHERE s.workspace_id = p_workspace_id
      AND s.ativo = true
      AND s.deleted_at IS NULL
      AND (s.arquivado = false OR ol.limite_definido > 0 OR ga.gasto > 0)
    ORDER BY s.nome ASC
  ),
  cat_agg AS (
    SELECT
      c.id,
      c.nome,
      c.cor,
      c.icone,
      -- Item B/D: categoria soma o LIMITE EFETIVO das subcategorias (inclui recorrentes)
      COALESCE(SUM(sc.limite_efetivo), 0.00) as limite_definido,
      COALESCE(SUM(sc.valor_efetivado), 0.00) as valor_efetivado,
      COALESCE(SUM(sc.gasto_periodo_anterior), 0.00) as gasto_periodo_anterior,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'id', sc.id,
            'nome', sc.nome,
            'classificacao', sc.classificacao,
            'natureza', sc.natureza,
            'limite_definido', sc.limite_definido,
            'valor_efetivado', sc.valor_efetivado,
            'gasto_periodo_anterior', sc.gasto_periodo_anterior,
            'valor_recorrente_periodo', sc.valor_recorrente_periodo
          ) ORDER BY sc.nome ASC
        ) FILTER (WHERE sc.id IS NOT NULL),
        '[]'::jsonb
      ) as subcategorias
    FROM public.categorias c
    LEFT JOIN subcat_calc sc ON sc.categoria_id = c.id
    WHERE c.workspace_id = p_workspace_id
      AND c.tipo = 'despesa'
      AND c.ativo = true
      AND c.deleted_at IS NULL
      AND (c.arquivado = false OR EXISTS (SELECT 1 FROM subcat_calc sc2 WHERE sc2.categoria_id = c.id AND (sc2.limite_definido > 0 OR sc2.valor_efetivado > 0)))
    GROUP BY c.id, c.nome, c.cor, c.icone
    ORDER BY c.nome ASC
  )
  SELECT
    COALESCE(SUM(ca.valor_efetivado), 0.00),
    -- Item B/D: despesas_limite passa a ser a soma dos limites EFETIVOS
    -- (limite definido, ou recorrente somado quando limite = 0)
    COALESCE(SUM(ca.limite_definido), 0.00),
    jsonb_agg(
      jsonb_build_object(
        'id', ca.id,
        'nome', ca.nome,
        'cor', ca.cor,
        'icone', ca.icone,
        'limite_definido', ca.limite_definido,
        'valor_efetivado', ca.valor_efetivado,
        'gasto_periodo_anterior', ca.gasto_periodo_anterior,
        'subcategorias', ca.subcategorias
      ) ORDER BY ca.nome ASC
    )
  INTO v_total_efetivado, v_total_limite, v_categorias_json
  FROM cat_agg ca;

  -- Recomputa o total efetivado exato do mês pelo sum dos gastos
  SELECT COALESCE(SUM(COALESCE(l.valor_proprio, l.valor)), 0.00)
  INTO v_total_efetivado
  FROM public.lancamentos l
  WHERE l.workspace_id = p_workspace_id
    AND l.deleted_at IS NULL
    AND l.tipo = 'despesa'
    AND l.status_pagamento != 'cancelado'
    AND (l.lancamento_pai_id IS NULL OR l.lancamento_pai_id = l.id)
    AND COALESCE(l.afeta_orcamento, true) = true
    AND COALESCE(l.valor_proprio, l.valor) > 0
    AND l.data >= v_data_inicio
    AND l.data <= v_data_fim;

  RETURN jsonb_build_object(
    'competencia', p_competencia,
    'competencia_anterior', v_comp_anterior,
    'tem_limites', v_tem_limites,
    'tem_limites_anterior', v_tem_limites_anterior,
    'despesas_efetivado', v_total_efetivado,
    'despesas_limite', v_total_limite,
    'categorias', COALESCE(v_categorias_json, '[]'::jsonb)
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 2) calcular_meta_poupanca_rpc(uuid, text, uuid[], numeric) — assinatura inalterada
--    Item B/D: Orçamento Total = soma dos limites EFETIVOS (definido, ou
--    recorrente somado quando limite_definido = 0 / sem linha de limite)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.calcular_meta_poupanca_rpc(uuid, text, uuid[], numeric);

CREATE OR REPLACE FUNCTION public.calcular_meta_poupanca_rpc(p_workspace_id uuid, p_competencia text, p_subcategorias_ids uuid[] DEFAULT NULL::uuid[], p_percentual_minimo numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_ano INT;
  v_mes INT;
  v_data_inicio DATE;
  v_data_fim DATE;
  v_meta_rec public.orcamento_metas_poupanca%ROWTYPE;
  v_subcats_efetivas UUID[];
  v_salario_subcat_id UUID;
  v_percentual NUMERIC := 10.00;
  v_meta NUMERIC := NULL;
  v_salario_efetivado NUMERIC := 0.00;
  v_renda_considerada NUMERIC := 0.00;
  v_poupanca_minima NUMERIC := 0.00;
  v_orcamento_total NUMERIC := 0.00;
  v_capacidade NUMERIC := 0.00;
  v_situacao TEXT;
  v_titulo_status TEXT;
  v_mensagem_status TEXT;
  v_cor_status TEXT; -- 'verde', 'azul', 'laranja', 'vermelho'
  v_diferenca NUMERIC := 0.00;
  v_receitas_disponiveis JSONB;
  v_subcats_jsonb JSONB;
BEGIN
  IF p_workspace_id IS NULL OR p_competencia IS NULL THEN
    RAISE EXCEPTION 'Workspace e competência são obrigatórios.';
  END IF;

  v_ano := split_part(p_competencia, '-', 1)::INT;
  v_mes := split_part(p_competencia, '-', 2)::INT;
  v_data_inicio := make_date(v_ano, v_mes, 1);
  v_data_fim := (v_data_inicio + interval '1 month' - interval '1 day')::DATE;

  -- Localiza a subcategoria de "Salário" no workspace (tolerante a acentos e maiúsculas/minúsculas)
  SELECT s.id INTO v_salario_subcat_id
  FROM public.subcategorias s
  JOIN public.categorias c ON c.id = s.categoria_id
  WHERE s.workspace_id = p_workspace_id
    AND s.deleted_at IS NULL
    AND c.tipo = 'receita'
    AND (
      lower(s.nome) = 'salario'
      OR lower(s.nome) = 'salário'
      OR lower(s.nome) LIKE '%salario%'
      OR lower(s.nome) LIKE '%salário%'
    )
  ORDER BY (lower(s.nome) = 'salario' OR lower(s.nome) = 'salário') DESC
  LIMIT 1;

  -- Buscar dados gravados para a competência
  SELECT * INTO v_meta_rec
  FROM public.orcamento_metas_poupanca
  WHERE workspace_id = p_workspace_id
    AND competencia = p_competencia;

  IF FOUND THEN
    v_meta := v_meta_rec.meta_poupanca;
    v_percentual := COALESCE(p_percentual_minimo, v_meta_rec.percentual_minimo, 10.00);
  ELSE
    v_percentual := COALESCE(p_percentual_minimo, 10.00);
  END IF;

  -- Determinar subcategorias selecionadas com total tolerância a formatos legados
  IF p_subcategorias_ids IS NOT NULL AND array_length(p_subcategorias_ids, 1) > 0 THEN
    v_subcats_efetivas := p_subcategorias_ids;
  ELSIF FOUND AND v_meta_rec.subcategorias_selecionadas IS NOT NULL THEN
    -- Normalizar v_subcats_jsonb
    IF jsonb_typeof(v_meta_rec.subcategorias_selecionadas) = 'string' THEN
      BEGIN
        v_subcats_jsonb := (v_meta_rec.subcategorias_selecionadas #>> '{}')::jsonb;
      EXCEPTION WHEN OTHERS THEN
        v_subcats_jsonb := '[]'::jsonb;
      END;
    ELSIF jsonb_typeof(v_meta_rec.subcategorias_selecionadas) = 'array' THEN
      v_subcats_jsonb := v_meta_rec.subcategorias_selecionadas;
    ELSE
      v_subcats_jsonb := '[]'::jsonb;
    END IF;

    IF v_subcats_jsonb IS NOT NULL AND jsonb_typeof(v_subcats_jsonb) = 'array' AND jsonb_array_length(v_subcats_jsonb) > 0 THEN
      SELECT array_agg(value::text::uuid)
      INTO v_subcats_efetivas
      FROM jsonb_array_elements_text(v_subcats_jsonb)
      WHERE value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    END IF;
  END IF;

  -- Se após avaliação v_subcats_efetivas for nulo ou vazio, usar padrão: Salário
  IF v_subcats_efetivas IS NULL OR coalesce(array_length(v_subcats_efetivas, 1), 0) = 0 THEN
    IF v_salario_subcat_id IS NOT NULL THEN
      v_subcats_efetivas := ARRAY[v_salario_subcat_id];
    ELSE
      v_subcats_efetivas := ARRAY[]::UUID[];
    END IF;
  END IF;

  -- 1) Buscar Salário efetivamente recebido na competência (status_pagamento = 'pago')
  IF v_salario_subcat_id IS NOT NULL THEN
    SELECT COALESCE(SUM(valor), 0.00)
    INTO v_salario_efetivado
    FROM public.lancamentos
    WHERE workspace_id = p_workspace_id
      AND deleted_at IS NULL
      AND tipo = 'receita'
      AND status_pagamento = 'pago'
      AND subcategoria_id = v_salario_subcat_id
      AND (
        competencia = p_competencia
        OR (competencia IS NULL AND data >= v_data_inicio AND data <= v_data_fim)
      );
  END IF;

  -- 2) Renda Considerada = soma das receitas SELECIONADAS e EFETIVADAS (status_pagamento = 'pago')
  IF v_subcats_efetivas IS NOT NULL AND array_length(v_subcats_efetivas, 1) > 0 THEN
    SELECT COALESCE(SUM(valor), 0.00)
    INTO v_renda_considerada
    FROM public.lancamentos
    WHERE workspace_id = p_workspace_id
      AND deleted_at IS NULL
      AND tipo = 'receita'
      AND status_pagamento = 'pago'
      AND subcategoria_id = ANY(v_subcats_efetivas)
      AND (
        competencia = p_competencia
        OR (competencia IS NULL AND data >= v_data_inicio AND data <= v_data_fim)
      );
  ELSE
    v_renda_considerada := 0.00;
  END IF;

  -- 3) Poupança Mínima = SALARIO_EFETIVADO * (percentual / 100)
  IF v_salario_efetivado > 0 THEN
    v_poupanca_minima := ROUND(v_salario_efetivado * (v_percentual / 100.0), 2);
  ELSE
    v_poupanca_minima := 0.00;
  END IF;

  -- 4) Orçamento Total de Despesas
  --    Item B/D: soma dos limites EFETIVOS da competência — limite definido
  --    quando > 0; senão a SOMA dos recorrentes da subcategoria (mesma regra
  --    do consolidado), incluindo subcategorias sem linha em orcamento_limites
  SELECT COALESCE(SUM(
    CASE
      WHEN COALESCE(ol.limite_definido, 0.00) > 0 THEN COALESCE(ol.limite_definido, 0.00)
      ELSE COALESCE(rec.valor_recorrente, 0.00)
    END
  ), 0.00)
  INTO v_orcamento_total
  FROM public.subcategorias s
  JOIN public.categorias c ON c.id = s.categoria_id AND c.tipo = 'despesa' AND c.deleted_at IS NULL
  LEFT JOIN public.orcamento_limites ol
    ON ol.workspace_id = p_workspace_id
   AND ol.subcategoria_id = s.id
   AND ol.competencia = p_competencia
  LEFT JOIN (
    SELECT l.subcategoria_id,
           SUM(COALESCE(l.valor_proprio, l.valor)) AS valor_recorrente
    FROM public.lancamentos l
    WHERE l.workspace_id = p_workspace_id
      AND l.deleted_at IS NULL
      AND l.tipo = 'despesa'
      AND l.status_pagamento != 'cancelado'
      AND l.serie_id IS NOT NULL
      AND (l.lancamento_pai_id IS NULL OR l.lancamento_pai_id = l.id)
      AND COALESCE(l.afeta_orcamento, true) = true
      AND l.data >= v_data_inicio
      AND l.data <= v_data_fim
    GROUP BY l.subcategoria_id
  ) rec ON rec.subcategoria_id = s.id
  WHERE s.workspace_id = p_workspace_id
    AND s.deleted_at IS NULL;

  -- 5) Capacidade de Poupança = RENDA_CONSIDERADA - ORCAMENTO_TOTAL_DESPESAS
  v_capacidade := v_renda_considerada - v_orcamento_total;

  -- 6) Status e Comparação conforme 9.5 e 9.6
  -- Regra 9.6 (Prioritária): Orçamento superior à renda
  IF v_orcamento_total > v_renda_considerada THEN
    v_situacao := 'orcamento_excedente';
    v_cor_status := 'vermelho';
    v_diferenca := v_orcamento_total - v_renda_considerada;
    v_titulo_status := 'Orçamento excedente: R$ ' || to_char(v_diferenca, 'FM999G999G990D00');
    v_mensagem_status := 'O orçamento planejado supera a renda considerada em R$ ' ||
      to_char(v_diferenca, 'FM999G999G990D00') || ' antes mesmo da formação da poupança.';

  -- Regra 9.3: Se não houver meta cadastrada (meta is NULL)
  ELSIF v_meta IS NULL THEN
    v_situacao := 'sem_meta';
    v_cor_status := 'azul';
    v_diferenca := 0.00;
    v_titulo_status := 'Defina uma Meta de Poupança';
    v_mensagem_status := 'Defina uma Meta de Poupança para comparar com a capacidade do orçamento.';

  -- Regra 9.5 A: Capacidade < Meta
  ELSIF v_capacidade < v_meta THEN
    v_situacao := 'capacidade_menor_meta';
    v_cor_status := 'laranja';
    v_diferenca := v_meta - v_capacidade;
    v_titulo_status := 'Ajuste necessário no orçamento: R$ ' || to_char(v_diferenca, 'FM999G999G990D00');
    v_mensagem_status := 'Para atingir a Meta de Poupança, será necessário reduzir R$ ' ||
      to_char(v_diferenca, 'FM999G999G990D00') || ' do orçamento planejado.';

  -- Regra 9.5 B: Capacidade = Meta
  ELSIF v_capacidade = v_meta THEN
    v_situacao := 'capacidade_igual_meta';
    v_cor_status := 'azul';
    v_diferenca := 0.00;
    v_titulo_status := 'Meta compatível com o orçamento';
    v_mensagem_status := 'O orçamento planejado permite atingir exatamente a Meta de Poupança estabelecida.';

  -- Regra 9.5 C: Capacidade > Meta
  ELSE
    v_situacao := 'capacidade_maior_meta';
    v_cor_status := 'verde';
    v_diferenca := v_capacidade - v_meta;
    v_titulo_status := 'Potencial acima da meta: R$ ' || to_char(v_diferenca, 'FM999G999G990D00');
    v_mensagem_status := 'Seu orçamento permite uma poupança de até R$ ' ||
      to_char(v_capacidade, 'FM999G999G990D00') || ', correspondente ao valor da Capacidade de Poupança.';
  END IF;

  -- Lista de todas as subcategorias de receita para o seletor visual
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'nome', s.nome,
        'categoria_id', s.categoria_id,
        'categoria_nome', c.nome,
        'icone', c.icone,
        'cor', c.cor,
        'is_salario', (s.id = v_salario_subcat_id),
        'selecionada', (s.id = ANY(COALESCE(v_subcats_efetivas, ARRAY[]::UUID[]))),
        'total_efetivado', COALESCE(ef.total, 0.00)
      )
      ORDER BY (s.id = v_salario_subcat_id) DESC, s.nome ASC
    ),
    '[]'::jsonb
  )
  INTO v_receitas_disponiveis
  FROM public.subcategorias s
  JOIN public.categorias c ON c.id = s.categoria_id
  LEFT JOIN (
    SELECT subcategoria_id, SUM(valor) as total
    FROM public.lancamentos
    WHERE workspace_id = p_workspace_id
      AND deleted_at IS NULL
      AND tipo = 'receita'
      AND status_pagamento = 'pago'
      AND (
        competencia = p_competencia
        OR (competencia IS NULL AND data >= v_data_inicio AND data <= v_data_fim)
      )
    GROUP BY subcategoria_id
  ) ef ON ef.subcategoria_id = s.id
  WHERE s.workspace_id = p_workspace_id
    AND s.deleted_at IS NULL
    AND c.tipo = 'receita'
    AND c.deleted_at IS NULL;

  RETURN jsonb_build_object(
    'competencia', p_competencia,
    'renda_considerada', v_renda_considerada,
    'salario_subcategoria_id', v_salario_subcat_id,
    'salario_efetivado', v_salario_efetivado,
    'poupanca_minima', v_poupanca_minima,
    'percentual_minimo', v_percentual,
    'meta_poupanca', v_meta,
    'orcamento_total_despesas', v_orcamento_total,
    'capacidade_poupanca', v_capacidade,
    'situacao', v_situacao,
    'status_cor', v_cor_status,
    'status_titulo', v_titulo_status,
    'status_mensagem', v_mensagem_status,
    'status_diferenca', v_diferenca,
    'subcategorias_selecionadas_ids', COALESCE(v_subcats_efetivas, ARRAY[]::UUID[]),
    'receitas_disponiveis', v_receitas_disponiveis
  );
END;
$function$;

-- -----------------------------------------------------------------------------
-- 3) listar_lancamentos_periodo_anterior_rpc — Item C: retorna status_pagamento
--    (mesma assinatura de parâmetros; coluna nova no fim do RETURNS TABLE)
-- -----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.listar_lancamentos_periodo_anterior_rpc(uuid, text, uuid, uuid, text);

CREATE OR REPLACE FUNCTION public.listar_lancamentos_periodo_anterior_rpc(p_workspace_id uuid, p_competencia text, p_categoria_id uuid DEFAULT NULL::uuid, p_subcategoria_id uuid DEFAULT NULL::uuid, p_modo text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, descricao text, data date, valor numeric, categoria_nome text, subcategoria_nome text, meio_pagamento_tipo text, observacao text, status_pagamento text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_data_inicio date;
  v_data_fim date;
begin
  -- Janela pela DATA da compra, igual ao consolidado (mês da competência pedida)
  v_data_inicio := make_date(
    split_part(p_competencia, '-', 1)::int,
    split_part(p_competencia, '-', 2)::int,
    1
  );
  v_data_fim := (v_data_inicio + interval '1 month - 1 day')::date;

  return query
  select
    l.id,
    l.descricao,
    l.data,
    -- Mesma base de valor do consolidado: COALESCE(valor_proprio, valor)
    coalesce(l.valor_proprio, l.valor) as valor,
    c.nome as categoria_nome,
    sc.nome as subcategoria_nome,
    l.meio_pagamento_tipo::text,
    l.observacao,
    -- Item C: status real de pagamento (modal exibe Pago/Não pago como no menu Lançamentos)
    l.status_pagamento::text
  from public.lancamentos l
  left join public.categorias c on c.id = l.categoria_id
  left join public.subcategorias sc on sc.id = l.subcategoria_id
  where l.workspace_id = p_workspace_id
    and l.deleted_at is null
    and l.tipo = 'despesa'
    and l.status_pagamento != 'cancelado'
    and (l.lancamento_pai_id is null or l.lancamento_pai_id = l.id)
    and coalesce(l.afeta_orcamento, true) = true
    and coalesce(l.valor_proprio, l.valor) > 0
    -- MESMO critério do consolidado: por DATA da compra (não por competência)
    and l.data >= v_data_inicio
    and l.data <= v_data_fim
    and (p_categoria_id is null or l.categoria_id = p_categoria_id)
    and (p_subcategoria_id is null or l.subcategoria_id = p_subcategoria_id)
  order by l.data asc, l.created_at asc;
end;
$function$;
