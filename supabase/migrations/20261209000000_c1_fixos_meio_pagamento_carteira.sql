-- ============================================================================
-- C1-parte 3c — Fixos (recorrentes) com carteira + item genérico fora do Pago com
-- ============================================================================
-- 1) series_lancamentos.meio_pagamento_id — carteira da SÉRIE fixa
-- 2) criar_serie_fixa_rpc — persiste a carteira na série e nas ocorrências
-- 3) alterar_fixo_escopo_rpc — persiste a carteira (escopos este/todos/este_e_proximos)
--
-- Regras intactas: saldo derivado por meio_pagamento_id (pago, não-excluído);
-- DINHEIRO sem meio_pagamento_id não entra em saldo de carteira;
-- decomposição carteira:${id} → meio DINHEIRO + meio_pagamento_id: id,
-- e dinheiro:principal → meio_pagamento_id NULL (legado fora de saldo).
-- RADIX intocado; captura, RLS, saldo derivado e lista de Lançamentos intocados.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Coluna da série mestre
-- ----------------------------------------------------------------------------
ALTER TABLE public.series_lancamentos
  ADD COLUMN IF NOT EXISTS meio_pagamento_id uuid
  REFERENCES public.meios_pagamento(id) ON DELETE SET NULL;

-- ----------------------------------------------------------------------------
-- 2) DROP TOTAL das assinaturas vigentes (regra 20261203004800: CREATE OR REPLACE
--    recria overload; a limpeza é dinâmica via pg_proc, sem marcadores)
-- ----------------------------------------------------------------------------
DO $drop_all$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid,
      array_to_string(ARRAY(
        SELECT format('%s %s', t.typname,
          CASE WHEN t.typcategory = 'P' OR proargmodes IS NOT NULL THEN '' ELSE '' END)
        FROM unnest(p.proargtypes::regtype[]) t(typname)
      ), ', ') AS ident
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('criar_serie_fixa_rpc', 'alterar_fixo_escopo_rpc')
  LOOP
    EXECUTE format('DROP FUNCTION public.%I(%s)', r.proname, r.ident);
  END LOOP;
END
$drop_all$;

-- ----------------------------------------------------------------------------
-- 3) criar_serie_fixa_rpc — cópia fiel da vigente (20261204020000) + carteira
-- ----------------------------------------------------------------------------

CREATE FUNCTION public.criar_serie_fixa_rpc(
  p_workspace_id uuid,
  p_tipo text,
  p_descricao text,
  p_valor numeric,
  p_data date,
  p_meio_pagamento_tipo text,
  p_periodicidade text,
  p_quantidade_total integer DEFAULT NULL,
  p_prazo text DEFAULT 'indeterminado',
  p_categoria_id uuid DEFAULT NULL,
  p_subcategoria_id uuid DEFAULT NULL,
  p_conta_origem_id uuid DEFAULT NULL,
  p_conta_destino_id uuid DEFAULT NULL,
  p_cartao_id uuid DEFAULT NULL,
  p_observacao text DEFAULT NULL,
  p_criar_primeira_ocr boolean DEFAULT true,
  p_user_id uuid DEFAULT NULL,
  p_meio_pagamento_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_serie_id uuid;
  v_comp_primeira text;
  v_comp_cur text;
  v_data_cur date;
  v_data_limite date;
  v_total_alvo int;
  v_periodicidade text;
  v_qtd_total int;
  v_passo int := 1;
  v_dia_fech int := 10;
  v_dia_venc int := 20;
  v_cartao RECORD;
  v_primeiro_pago boolean;
  v_deve_materializar boolean;
  v_natureza_prev boolean;
  v_status_primeiro text;
  v_lanc_criado RECORD;
  v_meio_pagamento_id uuid;
  v_pagamento_em_aberto boolean;
BEGIN
  -- carteira: só faz sentido no meio DINHEIRO
  v_meio_pagamento_id := CASE WHEN p_meio_pagamento_tipo = 'DINHEIRO' THEN p_meio_pagamento_id ELSE NULL END;

  -- 0. Não permitir nova série se já existe pagamento em aberto (regra vigente)
  IF p_meio_pagamento_tipo = 'CARTAO' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.faturas f
      WHERE f.cartao_id = p_cartao_id
        AND f.workspace_id = p_workspace_id
        AND f.status IN ('aberta','parcial')
    ) INTO v_pagamento_em_aberto;
    IF v_pagamento_em_aberto THEN
      RAISE EXCEPTION 'Não é possível criar série recorrente: existe fatura em aberto/parcial para este cartão.';
    END IF;
  END IF;

  -- 1. Periodicidade e quantidade
  v_periodicidade := COALESCE(p_periodicidade, 'mensal');
  v_qtd_total := CASE WHEN p_prazo = 'determinado' THEN COALESCE(p_quantidade_total, 12) ELSE NULL END;

  -- 2. Competência inicial e janela de criação
  IF p_meio_pagamento_tipo = 'CARTAO' THEN
    SELECT COALESCE(dia_fechamento, 10), COALESCE(dia_vencimento, 20)
      INTO v_dia_fech, v_dia_venc
    FROM public.cartoes
    WHERE id = p_cartao_id AND workspace_id = p_workspace_id;

    v_comp_primeira := public.calcular_competencia_cartao(p_data, v_dia_fech, v_dia_venc);
    v_data_limite := public.calcular_limite_projecao_fixo(p_data);
    v_total_alvo := 9999;
  ELSE
    v_comp_primeira := TO_CHAR(p_data, 'YYYY-MM');
    v_data_limite := public.calcular_limite_projecao_fixo(p_data);
    v_total_alvo := 9999;
  END IF;

  -- 3. INSERT da série mestre — C1-parte 3c: + meio_pagamento_id
  INSERT INTO public.series_lancamentos (
    workspace_id, tipo, descricao, valor, data_inicio, dia_vencimento,
    meio_pagamento_tipo, meio_pagamento_id, cartao_id,
    conta_origem_id, conta_destino_id,
    periodicidade, prazo, quantidade_total, data_limite_projecao,
    categoria_id, subcategoria_id, observacao, ativo,
    ocorrencias_geradas, proxima_competencia, created_by
  ) VALUES (
    p_workspace_id, p_tipo, p_descricao, p_valor, p_data, EXTRACT(DAY FROM p_data)::int,
    p_meio_pagamento_tipo, v_meio_pagamento_id, p_cartao_id,
    p_conta_origem_id, p_conta_destino_id,
    v_periodicidade, p_prazo, v_qtd_total, v_data_limite,
    p_categoria_id, p_subcategoria_id, p_observacao, true,
    0, v_comp_primeira, p_user_id
  )
  RETURNING id INTO v_serie_id;

  -- 4. Gerar ocorrências
  v_data_cur := p_data;
  WHILE v_passo <= v_total_alvo AND v_data_cur <= v_data_limite LOOP
    IF p_meio_pagamento_tipo = 'CARTAO' THEN
      v_comp_cur := public.calcular_competencia_cartao(v_data_cur, v_dia_fech, v_dia_venc);
    ELSE
      v_comp_cur := TO_CHAR(v_data_cur, 'YYYY-MM');
    END IF;

    v_deve_materializar := (v_data_cur <= CURRENT_DATE);
    v_natureza_prev := NOT v_deve_materializar;

    v_primeiro_pago := (v_passo = 1 AND p_criar_primeira_ocr);
    v_status_primeiro := CASE
      WHEN v_primeiro_pago AND p_meio_pagamento_tipo <> 'CARTAO' THEN 'pago'
      ELSE 'pendente'
    END;

    INSERT INTO public.lancamentos (
      workspace_id, tipo, regime, serie_id, data, competencia, descricao, valor,
      meio_pagamento_tipo, meio_pagamento_id, conta_origem_id, conta_destino_id, cartao_id,
      categoria_id, subcategoria_id, status_pagamento, data_pagamento, observacao,
      quantidade_parcelas, numero_parcela, total_parcelas, natureza_previsao,
      eh_excecao, conciliado, created_by
    ) VALUES (
      p_workspace_id, p_tipo, 'fixo', v_serie_id, v_data_cur, v_comp_cur, p_descricao, p_valor,
      p_meio_pagamento_tipo, v_meio_pagamento_id, p_conta_origem_id, p_conta_destino_id, p_cartao_id,
      p_categoria_id, p_subcategoria_id, v_status_primeiro,
      (CASE WHEN v_status_primeiro = 'pago' THEN v_data_cur ELSE NULL END),
      p_observacao,
      1, v_passo,
      (CASE WHEN p_prazo = 'determinado' THEN v_qtd_total ELSE NULL END),
      v_natureza_prev, false, false, p_user_id
    )
    ON CONFLICT (workspace_id, serie_id, data) WHERE serie_id IS NOT NULL AND deleted_at IS NULL
    DO UPDATE SET
      valor = EXCLUDED.valor,
      descricao = EXCLUDED.descricao,
      meio_pagamento_tipo = EXCLUDED.meio_pagamento_tipo,
      meio_pagamento_id = EXCLUDED.meio_pagamento_id,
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
      IF v_status_primeiro = 'pago' AND p_meio_pagamento_tipo <> 'CARTAO' THEN
        IF p_tipo = 'despesa' AND p_conta_origem_id IS NOT NULL THEN
          UPDATE public.contas
          SET saldo_atual = saldo_atual - p_valor, updated_at = NOW()
          WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;
          INSERT INTO public.movimentacoes_conta (
            workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
          ) VALUES (
            p_workspace_id, p_conta_origem_id, v_lanc_criado.id, 'saida', p_valor, v_data_cur, p_descricao, p_user_id
          );
        ELSIF p_tipo = 'receita' AND p_conta_origem_id IS NOT NULL THEN
          UPDATE public.contas
          SET saldo_atual = saldo_atual + p_valor, updated_at = NOW()
          WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;
          INSERT INTO public.movimentacoes_conta (
            workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
          ) VALUES (
            p_workspace_id, p_conta_origem_id, v_lanc_criado.id, 'entrada', p_valor, v_data_cur, p_descricao, p_user_id
          );
        ELSIF p_tipo = 'transferencia' AND p_conta_origem_id IS NOT NULL AND p_conta_destino_id IS NOT NULL THEN
          UPDATE public.contas
          SET saldo_atual = saldo_atual - p_valor, updated_at = NOW()
          WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;
          UPDATE public.contas
          SET saldo_atual = saldo_atual + p_valor, updated_at = NOW()
          WHERE id = p_conta_destino_id AND workspace_id = p_workspace_id;

          DECLARE
            v_c_orig RECORD;
            v_c_dest RECORD;
          BEGIN
            SELECT nome INTO v_c_dest FROM public.contas WHERE id = p_conta_destino_id;
            SELECT nome INTO v_c_orig FROM public.contas WHERE id = p_conta_origem_id;
            INSERT INTO public.movimentacoes_conta (
              workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
            ) VALUES
            (p_workspace_id, p_conta_origem_id, v_lanc_criado.id, 'transferencia_saida', p_valor, v_data_cur, 'Transf. saída para ' || COALESCE(v_c_dest.nome, 'Conta destino'), p_user_id),
            (p_workspace_id, p_conta_destino_id, v_lanc_criado.id, 'transferencia_entrada', p_valor, v_data_cur, 'Transf. entrada de ' || COALESCE(v_c_orig.nome, 'Conta origem'), p_user_id);
          END;
        END IF;
      END IF;

      UPDATE public.series_lancamentos
      SET ocorrencias_geradas = ocorrencias_geradas + 1,
          updated_at = NOW()
      WHERE id = v_serie_id;
    END IF;

    v_data_cur := public.avancar_data_periodicidade(p_data, v_periodicidade, v_passo);
    v_passo := v_passo + 1;
  END LOOP;

  -- 5. Recalcular fatura da competência inicial (cartão)
  IF p_meio_pagamento_tipo = 'CARTAO' THEN
    PERFORM public.recalcular_fatura_rpc(p_workspace_id, p_cartao_id, v_comp_primeira);
  END IF;

  RETURN v_serie_id;
END;
$$;
