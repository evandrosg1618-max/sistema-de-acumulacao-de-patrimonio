-- =====================================================================
-- OTIMIZAÇÃO 0.0.169: RPC ÚNICA DE RESUMO DA FATURA — public.resumo_fatura
-- =====================================================================
-- Objetivo: reduzir o carregamento do resumo de fatura de 6+ consultas
-- sequenciais no front (faturaService.getResumoFaturaCompetencia,
-- src/services/sap.ts) para UMA chamada ao banco.
--
-- REGRA DA CASA (lição 0.0.168 — "Fatura Paga — Operação Bloqueada"):
-- função ÚNICA, nome NOVO, SEM overload e SEM DROP de nenhuma função
-- existente. Nenhuma função existente é criada, alterada ou removida
-- por esta migration — em particular permanecem INTOCADAS:
--   recalcular_fatura_rpc, pagar_fatura_rpc, estornar_fatura_rpc,
--   editar_lancamento_atomico_rpc, fatura_total_regra_c3,
--   obter_cartoes_consolidado_rpc, somar_meses_competencia.
-- Apenas CHAMA recalcular_fatura_rpc (mesmo passo que o service faz hoje,
-- para sincronizar valor_total/valor_pago/saldo_pendente e criar a fatura
-- caso não exista) — nenhuma alteração em sua definição.
--
-- SECURITY INVOKER: roda com o papel do usuário autenticado; as políticas
-- de RLS (is_member_of_workspace) de lancamentos, parcelas, faturas,
-- pagamentos_fatura, categorias e subcategorias se aplicam naturalmente
-- a todas as leituras diretas desta função.
--
-- Regras replicadas EXATAMENTE do service atual (sap.ts):
--   • P1: data do item = data ORIGINAL da compra (lancamentos.data do pai);
--   • Exclusão estrita de pais parcelados (cotas vêm só da tabela parcelas);
--   • C3: recorrente (regime='fixo' OU serie_id) soma só quando l.data <= hoje
--     (fuso UTC−4, America/Porto_Velho); antes disso é "previsão" e não soma;
--   • Assinatura econômica: despesa soma; receita subtrai; ajuste conforme
--     efeito_fatura ('aumenta' soma, 'reduz' subtrai);
--   • total_compras = GREATEST(soma, 0);
--   • somaFiltrada/somas_por_classe calculadas sobre os ITENS exibidos,
--     arredondadas a 2 casas;
--   • sort ÚNICO por data original DESC + descrição (pt-BR) + id;
--   • status dinâmico: paga / pago_parcial / faturas.status (BLOCO 2:
--     pagamento parcial ≠ quitação);
--   • exibição Aberta/Fechada/Paga/Pago parcial + tarja Atrasada por UTC−4;
--   • saldo_anterior_transportado = saldo_pendente (ou valor_total) da
--     fatura da competência −1, nunca negativo.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.resumo_fatura(
  p_workspace_id uuid,
  p_cartao_id uuid,
  p_competencia text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
AS $fn$
DECLARE
  v_fatura          public.faturas%ROWTYPE;
  v_hoje            date := (now() AT TIME ZONE 'America/Porto_Velho')::date;
  v_hoje_txt        text := to_char((now() AT TIME ZONE 'America/Porto_Velho')::date, 'YYYY-MM-DD');
  v_comp_ante       text;
  v_fatura_anterior record;
  v_saldo_anterior  numeric := 0;
  v_total_compras   numeric := 0;
  v_total_pago      numeric := 0;
  v_saldo_devedor   numeric := 0;
  v_pago_parcial    boolean := false;
  v_fatura_paga     boolean := false;
  v_status_dinamico text;
  v_status_exibicao text;
  v_is_atrasada     boolean := false;
  v_itens           jsonb;
  v_soma_todas      numeric := 0;
  v_soma_avista     numeric := 0;
  v_soma_parceladas numeric := 0;
  v_soma_fixos      numeric := 0;
  v_fech_ref        text;
  v_venc_ref        text;
BEGIN
  ------------------------------------------------------------------
  -- Passo 0 — mesma preparação que o service faz hoje:
  -- recalcular_fatura_rpc sincroniza valor_total/valor_pago/saldo_pendente
  -- e cria a fatura caso ela ainda não exista (função intocada, apenas
  -- chamada; roda como SECURITY DEFINER, igual à chamada atual do front).
  -- Tolerância IDÊNTICA à do service: se a sincronização falhar por
  -- qualquer motivo, o service apenas avisa e segue com os valores
  -- persistidos — a RPC faz o mesmo.
  ------------------------------------------------------------------
  BEGIN
    PERFORM public.recalcular_fatura_rpc(p_workspace_id, p_cartao_id, p_competencia);
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'resumo_fatura: recalcular_fatura_rpc falhou (%), seguindo com valores persistidos', SQLERRM;
  END;

  SELECT * INTO v_fatura
  FROM public.faturas
  WHERE workspace_id = p_workspace_id
    AND cartao_id = p_cartao_id
    AND competencia = p_competencia;

  IF NOT FOUND THEN
    -- Sem fatura no workspace do chamador (RLS) → o front usa o fallback.
    RETURN jsonb_build_object('erro', 'fatura_nao_encontrada');
  END IF;

  ------------------------------------------------------------------
  -- Passo 1 — ITENS: parcelas da competência + lançamentos do cartão
  -- (à vista / recorrentes / ajustes), num único conjunto ordenado
  -- (P2: sort unificado por data original DESC + descrição + id).
  ------------------------------------------------------------------
  WITH itens_raw AS (
    -- (a) Parcelas da tabela 'parcelas' — classe 'parcelada'
    SELECT jsonb_build_object(
             'id', p.id,
             'parcela_id', p.id,
             'lancamento_id', p.lancamento_id,
             'lancamento_pai_id', p.lancamento_id,
             'descricao', COALESCE(l.descricao, 'Despesa no Cartão'),
             'valor', p.valor,
             -- P1: data original da compra (pai); fallbacks idênticos ao service
             'data', COALESCE(l.data::text, p.data_vencimento::text, p.competencia),
             'data_exibicao', COALESCE(l.data::text, p.data_vencimento::text, p.competencia),
             'data_vencimento_parcela', p.data_vencimento,
             'competencia', p.competencia,
             'tipo', 'despesa',
             'meio_pagamento_tipo', 'CARTAO',
             'cartao_id', p.cartao_id,
             'numero_parcela', p.numero_parcela,
             'total_parcelas', p.total_parcelas,
             'quantidade_parcelas', p.total_parcelas,
             'classe_item', 'parcelada',
             'status_pagamento', COALESCE(p.status, 'pendente'),
             'observacao', l.observacao,
             'modalidade_saida', COALESCE(l.modalidade_saida, 'compra_propria'),
             'categoria_id', l.categoria_id,
             'subcategoria_id', l.subcategoria_id,
             'categorias', CASE WHEN l.categoria_id IS NULL THEN NULL ELSE
               jsonb_build_object('id', c.id, 'nome', c.nome, 'cor', c.cor, 'icone', c.icone)
             END,
             'subcategorias', CASE WHEN l.subcategoria_id IS NULL THEN NULL ELSE
               jsonb_build_object('id', sc.id, 'nome', sc.nome)
             END
           ) AS item,
           COALESCE(l.data::text, p.data_vencimento::text, p.competencia) AS key_data,
           COALESCE(l.descricao, 'Despesa no Cartão')                     AS key_desc,
           p.id::text                                                     AS key_id
    FROM public.parcelas p
    JOIN public.lancamentos l
      ON l.id = p.lancamento_id AND l.deleted_at IS NULL
    LEFT JOIN public.categorias c ON c.id = l.categoria_id
    LEFT JOIN public.subcategorias sc ON sc.id = l.subcategoria_id
    WHERE p.workspace_id = p_workspace_id
      AND p.cartao_id = p_cartao_id
      AND p.competencia = p_competencia

    UNION ALL

    -- (b) Lançamentos do cartão na competência, EXCETO pais parcelados
    --     (exclusão estrita: nada que seja pai de parcelas ou regime
    --     'parcelado' entra na listagem ou na soma)
    SELECT jsonb_build_object(
             'id', l.id,
             'descricao', l.descricao,
             'valor', l.valor,
             'data', l.data::text,
             'data_exibicao', l.data::text,
             'competencia', l.competencia,
             'tipo', l.tipo,
             'regime', l.regime,
             'serie_id', l.serie_id,
             'natureza_previsao', CASE
               WHEN (l.regime = 'fixo' OR l.serie_id IS NOT NULL) AND l.data > v_hoje
                 THEN true
               ELSE l.natureza_previsao
             END,
             'meio_pagamento_tipo', l.meio_pagamento_tipo,
             'cartao_id', l.cartao_id,
             'conta_origem_id', l.conta_origem_id,
             'categoria_id', l.categoria_id,
             'subcategoria_id', l.subcategoria_id,
             'numero_parcela', l.numero_parcela,
             'total_parcelas', l.total_parcelas,
             'quantidade_parcelas', l.quantidade_parcelas,
             'lancamento_pai_id', l.lancamento_pai_id,
             'status_pagamento', l.status_pagamento,
             'observacao', l.observacao,
             'modalidade_saida', l.modalidade_saida,
             'subtipo_ajuste', l.subtipo_ajuste,
             'efeito_fatura', l.efeito_fatura,
             'afeta_resultado', l.afeta_resultado,
             'afeta_orcamento', l.afeta_orcamento,
             'classe_item', CASE
               WHEN (l.regime = 'fixo' OR l.serie_id IS NOT NULL) THEN 'recorrente'
               WHEN l.tipo = 'ajuste' THEN 'ajuste'
               ELSE 'avista'
             END,
             'categorias', CASE WHEN l.categoria_id IS NULL THEN NULL ELSE
               jsonb_build_object('id', c.id, 'nome', c.nome, 'cor', c.cor, 'icone', c.icone)
             END,
             'subcategorias', CASE WHEN l.subcategoria_id IS NULL THEN NULL ELSE
               jsonb_build_object('id', sc.id, 'nome', sc.nome)
             END
           )
           -- C3: recorrente futuro recebe 'natureza' = 'previsao' (chave só
           -- existe nesse caso, como no service)
           || CASE
                WHEN (l.regime = 'fixo' OR l.serie_id IS NOT NULL) AND l.data > v_hoje
                  THEN jsonb_build_object('natureza', 'previsao')
                ELSE '{}'::jsonb
              END AS item,
           l.data::text AS key_data,
           l.descricao  AS key_desc,
           l.id::text   AS key_id
    FROM public.lancamentos l
    LEFT JOIN public.categorias c ON c.id = l.categoria_id
    LEFT JOIN public.subcategorias sc ON sc.id = l.subcategoria_id
    WHERE l.workspace_id = p_workspace_id
      AND l.cartao_id = p_cartao_id
      AND l.competencia = p_competencia
      AND l.deleted_at IS NULL
      AND l.regime <> 'parcelado'
      AND NOT EXISTS (SELECT 1 FROM public.parcelas pc WHERE pc.lancamento_id = l.id)
  )
  -- Desempate por descrição usa a collation padrão do banco: este Postgres
  -- não possui a collation nomeada "pt-BR" (o localeCompare('pt-BR') do JS
  -- não tem equivalente aqui). Divergência só é possível entre itens com a
  -- MESMA data original; o fallback JS mantém localeCompare('pt-BR').
  SELECT COALESCE(
           jsonb_agg(item ORDER BY key_data DESC, key_desc, key_id),
           '[]'::jsonb
         )
  INTO v_itens
  FROM itens_raw;

  ------------------------------------------------------------------
  -- Passo 2 — TOTAL DE COMPRAS (mesma fórmula do service, sobre as
  -- tabelas-base; assinatura econômica + C3 para recorrentes)
  ------------------------------------------------------------------
  v_total_compras :=
    COALESCE((
      SELECT SUM(p.valor)
      FROM public.parcelas p
      JOIN public.lancamentos l ON l.id = p.lancamento_id AND l.deleted_at IS NULL
      WHERE p.workspace_id = p_workspace_id
        AND p.cartao_id = p_cartao_id
        AND p.competencia = p_competencia
    ), 0)
    + COALESCE((
      SELECT SUM(
        CASE
          WHEN l.tipo = 'despesa' THEN l.valor
          WHEN l.tipo = 'receita' THEN -l.valor
          WHEN l.tipo = 'ajuste' THEN
            CASE
              WHEN l.efeito_fatura = 'aumenta' THEN l.valor
              WHEN l.efeito_fatura = 'reduz' THEN -l.valor
              ELSE 0
            END
          ELSE 0
        END
      )
      FROM public.lancamentos l
      WHERE l.workspace_id = p_workspace_id
        AND l.cartao_id = p_cartao_id
        AND l.competencia = p_competencia
        AND l.deleted_at IS NULL
        AND l.regime <> 'parcelado'
        AND NOT EXISTS (SELECT 1 FROM public.parcelas pc WHERE pc.lancamento_id = l.id)
        AND (
          -- não-recorrente: sempre entra
          NOT (l.regime = 'fixo' OR l.serie_id IS NOT NULL)
          -- C3: recorrente soma apenas se a recorrência já venceu (UTC−4)
          OR l.data <= v_hoje
        )
    ), 0);

  v_total_compras := GREATEST(COALESCE(v_total_compras, 0), 0);

  ------------------------------------------------------------------
  -- Passo 3 — SOMAS POR CLASSE (P4): calculadas sobre os ITENS exibidos,
  -- mesma assinatura econômica do service, arredondadas a 2 casas
  ------------------------------------------------------------------
  SELECT
    ROUND(COALESCE(SUM(
      CASE
        WHEN it->>'tipo' = 'receita' THEN -((it->>'valor')::numeric)
        WHEN it->>'tipo' = 'ajuste' AND it->>'efeito_fatura' = 'reduz' THEN -((it->>'valor')::numeric)
        ELSE (it->>'valor')::numeric
      END
    ), 0), 2),
    ROUND(COALESCE(SUM(
      CASE
        WHEN it->>'tipo' = 'receita' THEN -((it->>'valor')::numeric)
        WHEN it->>'tipo' = 'ajuste' AND it->>'efeito_fatura' = 'reduz' THEN -((it->>'valor')::numeric)
        ELSE (it->>'valor')::numeric
      END
    ) FILTER (WHERE it->>'classe_item' = 'avista'), 0), 2),
    ROUND(COALESCE(SUM(
      CASE
        WHEN it->>'tipo' = 'receita' THEN -((it->>'valor')::numeric)
        WHEN it->>'tipo' = 'ajuste' AND it->>'efeito_fatura' = 'reduz' THEN -((it->>'valor')::numeric)
        ELSE (it->>'valor')::numeric
      END
    ) FILTER (WHERE it->>'classe_item' = 'parcelada'), 0), 2),
    ROUND(COALESCE(SUM(
      CASE
        WHEN it->>'tipo' = 'receita' THEN -((it->>'valor')::numeric)
        WHEN it->>'tipo' = 'ajuste' AND it->>'efeito_fatura' = 'reduz' THEN -((it->>'valor')::numeric)
        ELSE (it->>'valor')::numeric
      END
    ) FILTER (WHERE it->>'classe_item' = 'recorrente'), 0), 2)
  INTO v_soma_todas, v_soma_avista, v_soma_parceladas, v_soma_fixos
  FROM jsonb_array_elements(v_itens) AS it;

  ------------------------------------------------------------------
  -- Passo 4 — Pagamentos efetivados e saldo devedor
  ------------------------------------------------------------------
  v_total_pago := COALESCE((
    SELECT SUM(pg.valor)
    FROM public.pagamentos_fatura pg
    WHERE pg.fatura_id = v_fatura.id
      AND pg.status = 'efetivado'
  ), 0);

  v_saldo_devedor := GREATEST(v_total_compras - v_total_pago, 0);

  ------------------------------------------------------------------
  -- Passo 5 — STATUS DINÂMICO (BLOCO 2: pagamento parcial ≠ quitação)
  ------------------------------------------------------------------
  v_pago_parcial := v_total_pago > 0 AND v_total_pago < v_total_compras;
  v_fatura_paga :=
    (v_total_compras > 0 AND v_total_pago >= v_total_compras)
    OR (v_fatura.status = 'paga' AND v_saldo_devedor <= 0);

  v_status_dinamico :=
    CASE
      WHEN v_fatura_paga THEN 'paga'
      WHEN v_pago_parcial THEN 'pago_parcial'
      ELSE v_fatura.status::text
    END;

  ------------------------------------------------------------------
  -- Passo 6 — Exibição Aberta/Fechada/Paga/Pago parcial + tarja Atrasada
  -- (comparações por TEXTO sobre 'YYYY-MM-DD', como o service, UTC−4)
  ------------------------------------------------------------------
  v_fech_ref := COALESCE(v_fatura.data_fechamento::text, p_competencia || '-01');
  v_venc_ref := COALESCE(v_fatura.data_vencimento::text, p_competencia || '-28');

  IF v_status_dinamico = 'paga' THEN
    v_status_exibicao := 'Paga';
  ELSIF v_status_dinamico = 'pago_parcial' THEN
    v_status_exibicao := 'Pago parcial';
    IF v_hoje_txt >= v_fech_ref AND v_hoje_txt > v_venc_ref THEN
      v_is_atrasada := true;
    END IF;
  ELSE
    IF v_hoje_txt >= v_fech_ref THEN
      v_status_exibicao := 'Fechada';
      IF v_hoje_txt > v_venc_ref THEN
        v_is_atrasada := true;
      END IF;
    ELSE
      v_status_exibicao := 'Aberta';
    END IF;
  END IF;

  ------------------------------------------------------------------
  -- Passo 7 — Saldo anterior transportado (competência −1)
  ------------------------------------------------------------------
  v_comp_ante := public.somar_meses_competencia(p_competencia, -1);

  SELECT valor_total, saldo_pendente
  INTO v_fatura_anterior
  FROM public.faturas
  WHERE workspace_id = p_workspace_id
    AND cartao_id = p_cartao_id
    AND competencia = v_comp_ante;

  IF FOUND THEN
    v_saldo_anterior := GREATEST(
      COALESCE(v_fatura_anterior.saldo_pendente, COALESCE(v_fatura_anterior.valor_total, 0)),
      0
    );
  END IF;

  ------------------------------------------------------------------
  -- Passo 8 — Montagem do jsonb de retorno
  -- (timestamps de fatura normalizados para ISO, como o PostgREST devolve)
  ------------------------------------------------------------------
  RETURN jsonb_build_object(
    'fatura', jsonb_set(
                jsonb_set(
                  to_jsonb(v_fatura),
                  '{created_at}',
                  CASE WHEN v_fatura.created_at IS NULL THEN 'null'::jsonb
                       ELSE to_jsonb(to_char(v_fatura.created_at AT TIME ZONE 'UTC',
                             'YYYY-MM-DD"T"HH24:MI:SS.MS"+00:00"'))
                  END
                ),
                '{updated_at}',
                CASE WHEN v_fatura.updated_at IS NULL THEN 'null'::jsonb
                     ELSE to_jsonb(to_char(v_fatura.updated_at AT TIME ZONE 'UTC',
                           'YYYY-MM-DD"T"HH24:MI:SS.MS"+00:00"'))
                END
              ),
    'total_compras', v_total_compras,
    'total_pago', v_total_pago,
    'saldo_devedor', v_saldo_devedor,
    'status_dinamico', v_status_dinamico,
    'status_exibicao', v_status_exibicao,
    'is_atrasada', v_is_atrasada,
    'saldo_anterior_transportado', v_saldo_anterior,
    'total_com_saldo_anterior', v_total_compras + v_saldo_anterior,
    'soma_filtrada', v_soma_todas,
    'somas_por_classe', jsonb_build_object(
      'todas',      v_soma_todas,
      'avista',     v_soma_avista,
      'parceladas', v_soma_parceladas,
      'fixos',      v_soma_fixos
    ),
    'itens', v_itens
  );
END;
$fn$;

-- Execução para usuários autenticados (RLS continua valendo: SECURITY INVOKER)
GRANT EXECUTE ON FUNCTION public.resumo_fatura(uuid, uuid, text) TO authenticated;

COMMENT ON FUNCTION public.resumo_fatura(uuid, uuid, text) IS
'RPC única de resumo da fatura (0.0.169, SECURITY INVOKER, RLS aplicada). Espelha faturaService.getResumoFaturaCompetencia: P1 (data original da compra), exclusão estrita de pais parcelados, C3 (recorrente soma na data da recorrência, UTC-4), assinatura econômica por classe, sort único por data+descrição+id, status dinâmico paga/pago_parcial/status e exibição Aberta/Fechada/Atrasada. Chama recalcular_fatura_rpc (intocada) como passo 0, igual ao service. Nenhuma função existente é alterada por esta migration.';

-- ----------------------------------------------------------------------------
-- Pós-condição: exatamente UMA versão da função no banco (lição 0.0.168 —
-- nunca permitir overload/resolução ambígua). Falha o apply se violado.
-- ----------------------------------------------------------------------------
DO $pc$
DECLARE
  v_qtd int;
BEGIN
  SELECT count(*) INTO v_qtd
  FROM pg_proc
  WHERE proname = 'resumo_fatura'
    AND pronamespace = 'public'::regnamespace;

  IF v_qtd <> 1 THEN
    RAISE EXCEPTION 'PÓS-CONDIÇÃO VIOLADA: esperada exatamente 1 versão de public.resumo_fatura, encontradas %', v_qtd;
  END IF;
  RAISE NOTICE 'PÓS-CONDIÇÃO OK: public.resumo_fatura existe em exatamente 1 versão (sem overload)';
END $pc$;
