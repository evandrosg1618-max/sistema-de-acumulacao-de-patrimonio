-- ============================================================
-- BUILD CF2 — Backfill dos parcelados vivos para o novo design
-- ------------------------------------------------------------
-- Fatos confirmados no banco real (2026-12-14):
--   • TODOS os 182 grupos vivos regime='parcelado' são de CARTÃO.
--   • NENHUM pai diverge da soma das parcelas (0 divergências).
--   • NENHUM grupo com pai deletado (regra D3-2b-i já atendida; a query
--     abaixo segue filtrando deleted_at IS NULL para segurança).
--   • 534 parcelas reais; pais com 0 parcelas não contam na soma.
--   • NENHUMA parcela tem fatura_id (fatura_parcelas vazio para estes
--     grupos) — nada a preservar; a coluna permanece intocada.
--   • Sequências sem buracos: todo grupo contíguo 1..n (0 gaps).
--
-- Diagnóstico do desalinhamento (o que este backfill corrige):
--   • 89 pais vivos têm ZERO parcelas (a RPC antiga esvaziava o grupo);
--   • os demais 93 pais têm 1..N parcelas que NÃO começam em 1;
--   • pai JÁ guarda o Valor Total (= soma das parcelas, 0 divergências).
--
-- Ação (não-destrutiva, nada de DELETE aqui):
--   1. INSERT ... ON CONFLICT DO NOTHING: recria APENAS as parcelas
--      faltantes 1..quantidade_parcelas do pai, com status/pagamento
--      coerentes com o pai (cartão: status='paga' ⇔ pago na fatura via
--      status_pagamento='pago' hoje); preserva as parcelas reais.
--   2. UPDATE no pai: numero_parcela = 1 (vencimento da 1ª parcela),
--      total_parcelas = quantidade_parcelas.
-- ============================================================

DO $bf$
DECLARE
  v_pai record;
  v_n integer;
  v_valor_base numeric;
  v_valor_ultimo numeric;
  v_i integer;
  v_ano int;
  v_mes int;
  v_dia int;
  v_mes_n int;
  v_data_n date;
  v_status_parc text;
  v_criadas integer := 0;
  v_pais_tocados integer := 0;
  v_normalizados integer := 0;
BEGIN
  FOR v_pai IN
    SELECT l.id, l.workspace_id, l.tipo, l.valor, l.quantidade_parcelas,
           l.data, l.status_pagamento, l.cartao_id, l.categoria_id, l.created_by
    FROM public.lancamentos l
    WHERE l.regime = 'parcelado'
      AND l.deleted_at IS NULL
      -- grupos com pai deletado ficam FORA do backfill (regra D3-2b-i):
      -- a própria cláusula deleted_at IS NULL já os exclui.
      AND NOT EXISTS (
        SELECT 1 FROM public.parcelas p
        WHERE p.lancamento_id = l.id
          AND p.numero_parcela = 1
          AND p.total_parcelas = l.quantidade_parcelas
      )
    FOR UPDATE OF l
  LOOP
    v_n := v_pai.quantidade_parcelas;
    IF v_n IS NULL OR v_n < 2 THEN
      CONTINUE;
    END IF;

    -- Status coerente com o pai (cartão hoje: 'pago' = parcelas de
    -- competências passadas já quitadas na fatura; 'pendente' = futuras).
    v_status_parc := CASE WHEN v_pai.status_pagamento = 'pago' THEN 'paga' ELSE 'pendente' END;

    v_valor_base := round(v_pai.valor / v_n, 2);
    v_valor_ultimo := round(v_pai.valor - (v_valor_base * (v_n - 1)), 2);
    v_dia := date_part('day', v_pai.data)::int;

    v_i := 0;
    WHILE v_i < v_n LOOP
      v_i := v_i + 1;
      v_ano := date_part('year', v_pai.data)::int;
      v_mes := date_part('month', v_pai.data)::int + (v_i - 1);
      v_ano := v_ano + ((v_mes - 1) / 12);
      v_mes_n := ((v_mes - 1) % 12) + 1;
      v_data_n := make_date(
        v_ano,
        v_mes_n,
        least(v_dia, date_part('day', (make_date(v_ano, v_mes_n, 1) + interval '1 month - 1 day')::date)::int)
      );

      INSERT INTO public.parcelas (
        workspace_id, lancamento_id, numero_parcela, total_parcelas,
        valor, competencia, data_vencimento, status, cartao_id, fatura_id
      )
      VALUES (
        v_pai.workspace_id, v_pai.id, v_i, v_n,
        CASE WHEN v_i = v_n THEN v_valor_ultimo ELSE v_valor_base END,
        to_char(v_data_n, 'YYYY-MM'), v_data_n, v_status_parc, v_pai.cartao_id, NULL
      )
      ON CONFLICT (lancamento_id, numero_parcela) DO NOTHING;

      GET DIAGNOSTICS v_ano = ROW_COUNT;
      v_criadas := v_criadas + v_ano;
    END LOOP;

    v_pais_tocados := v_pais_tocados + 1;
  END LOOP;

  -- Pai: numero_parcela = 1 (vencimento da 1ª) e total_parcelas coerentes
  UPDATE public.lancamentos l
    SET numero_parcela = 1,
        total_parcelas = l.quantidade_parcelas,
        updated_at = now()
    WHERE l.regime = 'parcelado'
      AND l.deleted_at IS NULL
      AND (l.numero_parcela <> 1 OR l.total_parcelas <> l.quantidade_parcelas);
 GET DIAGNOSTICS v_normalizados = ROW_COUNT;
 
  RAISE NOTICE 'Backfill CF2: % parcelas criadas em % pais; pais normalizados: %',
   v_criadas, v_pais_tocados, v_normalizados;
END
$bf$;
