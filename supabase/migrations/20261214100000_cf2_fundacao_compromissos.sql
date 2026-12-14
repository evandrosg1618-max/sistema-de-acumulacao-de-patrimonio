-- ============================================================
-- BUILD CF2 — Fundação de dados do módulo Compromissos Financeiros
-- Design travado pelo usuário:
--   1. Parcelas = previsto; efetivação nasce só no pagamento.
--      • Parcela de CARTEIRA paga → lançamento idempotente (lancamentos.idempotency_key)
--      • Parcela de CONTA paga  → grava em movimentacoes_conta (saldo persistido)
--   2. Lançamento PAI guarda o Valor Total (soma das parcelas).
--   3. Data de vencimento da 1ª parcela é OBRIGATÓRIA (validada na RPC).
-- Não altera RPCs vigentes (toggle_pago_lancamento_rpc, transferências 0.0.238/0.0.242,
-- registrar/excluir_ajuste_saldo_rpc, parcelado de CARTÃO).
-- Regra de migrations vigente: DROP TOTAL de TODAS as assinaturas via pg_proc
-- (sem marcadores) + CREATE puro, na MESMA migration. Nunca CREATE OR REPLACE.
-- ============================================================

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS assinatura
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'criar_parcelamento_nao_cartao_rpc',
        'efetivar_pagamento_parcela_rpc',
        'desfazer_efetivacao_parcela_rpc',
        'editar_parcelamento_nao_cartao_rpc',
        'excluir_parcelamento_nao_cartao_rpc',
        'cf2_inserir_movimento_parcela'
      )
  LOOP
    EXECUTE format('DROP FUNCTION %s', r.assinatura);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- Criação de parcelamento em CONTA / CARTEIRA (nunca cartão)
-- ------------------------------------------------------------
CREATE FUNCTION public.criar_parcelamento_nao_cartao_rpc(
  p_workspace_id uuid,
  p_tipo text,
  p_descricao text,
  p_valor_total numeric,
  p_data_primeira date,
  p_quantidade integer,
  p_meio_pagamento_tipo text,
  p_conta_id uuid DEFAULT NULL,
  p_meio_pagamento_id uuid DEFAULT NULL,
  p_categoria_id uuid DEFAULT NULL,
  p_subcategoria_id uuid DEFAULT NULL,
  p_observacao text DEFAULT NULL,
  p_primeira_paga boolean DEFAULT false,
  p_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_parcelas jsonb := '[]'::jsonb;
  v_pai_id uuid;
  v_n integer;
  v_valor_base numeric;
  v_valor_ultimo numeric;
  v_i integer;
  v_data_n date;
  v_ano int;
  v_mes int;
  v_dia int;
  v_competencia text;
  v_valor_n numeric;
  v_parcela1_id uuid;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RAISE EXCEPTION 'Sem permissão neste workspace.';
  END IF;

  IF p_tipo NOT IN ('despesa', 'receita') THEN
    RAISE EXCEPTION 'Tipo inválido para parcelamento (use despesa ou receita).';
  END IF;
  IF p_meio_pagamento_tipo NOT IN ('CONTA', 'DINHEIRO') THEN
    RAISE EXCEPTION 'Parcelamento não-cartão aceita apenas Conta Movimento ou Carteira.';
  END IF;
  IF p_meio_pagamento_tipo = 'CONTA' AND p_conta_id IS NULL THEN
    RAISE EXCEPTION 'Informe a conta movimento do parcelamento.';
  END IF;
  IF p_meio_pagamento_tipo = 'DINHEIRO' AND p_meio_pagamento_id IS NULL THEN
    RAISE EXCEPTION 'Informe a carteira do parcelamento.';
  END IF;
  -- Design CF2 item 3: vencimento da 1ª parcela OBRIGATÓRIO
  IF p_data_primeira IS NULL THEN
    RAISE EXCEPTION 'A data de vencimento da 1ª parcela é obrigatória.';
  END IF;
  IF p_quantidade IS NULL OR p_quantidade < 2 OR p_quantidade > 240 THEN
    RAISE EXCEPTION 'Quantidade de parcelas deve estar entre 2 e 240.';
  END IF;
  IF p_valor_total IS NULL OR p_valor_total <= 0 THEN
    RAISE EXCEPTION 'Valor Total deve ser maior que zero.';
  END IF;
  IF COALESCE(btrim(p_descricao), '') = '' THEN
    RAISE EXCEPTION 'Descrição é obrigatória.';
  END IF;

  v_n := p_quantidade;
  v_valor_base := round(p_valor_total / v_n, 2);
  v_valor_ultimo := round(p_valor_total - (v_valor_base * (v_n - 1)), 2);

  -- PAI guarda o Valor Total (design CF2 item 2)
  INSERT INTO public.lancamentos (
    workspace_id, tipo, regime, data, competencia, descricao, valor,
    meio_pagamento_tipo, conta_origem_id, meio_pagamento_id, cartao_id,
    categoria_id, subcategoria_id, status_pagamento, quantidade_parcelas,
    numero_parcela, total_parcelas, observacao, created_by
  ) VALUES (
    p_workspace_id, p_tipo, 'parcelado', p_data_primeira,
    to_char(p_data_primeira, 'YYYY-MM'), btrim(p_descricao), p_valor_total,
    p_meio_pagamento_tipo,
    CASE WHEN p_meio_pagamento_tipo = 'CONTA' THEN p_conta_id END,
    CASE WHEN p_meio_pagamento_tipo = 'DINHEIRO' THEN p_meio_pagamento_id END,
    NULL, p_categoria_id, p_subcategoria_id, 'pendente', v_n, 1, v_n,
    NULLIF(btrim(COALESCE(p_observacao, '')), ''), p_user_id
  ) RETURNING id INTO v_pai_id;

  v_i := 0;
  WHILE v_i < v_n LOOP
    v_i := v_i + 1;
    v_ano := date_part('year', p_data_primeira)::int;
    v_mes := date_part('month', p_data_primeira)::int + (v_i - 1);
    v_ano := v_ano + ((v_mes - 1) / 12);
    v_mes := ((v_mes - 1) % 12) + 1;
    v_dia := date_part('day', p_data_primeira)::int;
    v_data_n := make_date(
      v_ano,
      v_mes,
      least(v_dia, date_part('day', (make_date(v_ano, v_mes, 1) + interval '1 month - 1 day')::date)::int)
    );
    v_competencia := to_char(v_data_n, 'YYYY-MM');
    v_valor_n := CASE WHEN v_i = v_n THEN v_valor_ultimo ELSE v_valor_base END;

    INSERT INTO public.parcelas (
      workspace_id, lancamento_id, numero_parcela, total_parcelas,
      valor, competencia, data_vencimento, status, cartao_id, fatura_id
    ) VALUES (
      p_workspace_id, v_pai_id, v_i, v_n, v_valor_n, v_competencia,
      v_data_n, 'pendente', NULL, NULL
    );

    v_parcelas := v_parcelas || jsonb_build_object(
      'numero_parcela', v_i, 'valor', v_valor_n, 'data_vencimento', v_data_n
    );
  END LOOP;

  -- 1ª parcela capturada pelo índice único (lancamento_id, numero_parcela)
  SELECT id INTO v_parcela1_id
    FROM public.parcelas
    WHERE lancamento_id = v_pai_id AND numero_parcela = 1;

  INSERT INTO public.auditoria_operacoes (workspace_id, entidade, entidade_id, acao, estado_posterior, created_by)
  VALUES (p_workspace_id, 'lancamentos', v_pai_id, 'cf2_criar_parcelamento', jsonb_build_object(
    'valor_total', p_valor_total, 'quantidade', v_n,
    'meio_pagamento_tipo', p_meio_pagamento_tipo, 'primeira_paga', p_primeira_paga
  ), p_user_id);

  -- Primeira parcela nasce paga → efetivação pela ÚNICA via (idempotente)
  IF COALESCE(p_primeira_paga, false) THEN
    PERFORM public.efetivar_pagamento_parcela_rpc(
      p_workspace_id, v_parcela1_id, p_data_primeira, p_user_id
    );
  END IF;

  RETURN jsonb_build_object('sucesso', true, 'lancamento_id', v_pai_id, 'parcelas', v_parcelas);
END;
$fn$;

-- ------------------------------------------------------------
-- Efetivação de parcela: carteira = lançamento idempotente;
-- conta = movimentacoes_conta (saldo persistido)
-- ------------------------------------------------------------
CREATE FUNCTION public.efetivar_pagamento_parcela_rpc(
  p_workspace_id uuid,
  p_parcela_id uuid,
  p_data_pagamento date,
  p_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_parc public.parcelas%ROWTYPE;
  v_pai public.lancamentos%ROWTYPE;
  v_key text;
  v_lanc_id uuid;
  v_mov_id uuid;
  v_tipo_mov text;
  v_saldo_delta numeric;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RAISE EXCEPTION 'Sem permissão neste workspace.';
  END IF;
  IF p_data_pagamento IS NULL THEN
    RAISE EXCEPTION 'Data de pagamento é obrigatória.';
  END IF;

  SELECT * INTO v_parc FROM public.parcelas WHERE id = p_parcela_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parcela não encontrada.';
  END IF;

  SELECT * INTO v_pai FROM public.lancamentos
    WHERE id = v_parc.lancamento_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lançamento pai do parcelamento não encontrado.';
  END IF;
  IF v_pai.meio_pagamento_tipo = 'CARTAO' THEN
    RAISE EXCEPTION 'Parcelas de cartão são quitadas pelo pagamento da fatura.';
  END IF;

  -- Idempotência: parcela já efetivada → nada a fazer
  IF v_parc.status = 'paga' THEN
    RETURN jsonb_build_object('sucesso', true, 'ja_paga', true);
  END IF;

  v_key := 'cf2:parcela:' || v_parc.lancamento_id || ':' || v_parc.numero_parcela;
  v_tipo_mov := CASE WHEN v_pai.tipo = 'receita' THEN 'entrada' ELSE 'saida' END;
  v_saldo_delta := CASE WHEN v_pai.tipo = 'receita' THEN v_parc.valor ELSE -v_parc.valor END;

  IF v_pai.meio_pagamento_tipo = 'DINHEIRO' THEN
    -- CARTEIRA: lançamento idempotente (saldo é derivado — nunca persistido)
    INSERT INTO public.lancamentos (
      workspace_id, tipo, regime, data, competencia, descricao, valor,
      meio_pagamento_tipo, meio_pagamento_id, categoria_id, subcategoria_id,
      status_pagamento, data_pagamento, numero_parcela, total_parcelas,
      lancamento_pai_id, observacao, idempotency_key, modalidade_saida,
      valor_proprio, valor_terceiros, afeta_resultado, afeta_orcamento, created_by
    ) VALUES (
      v_pai.workspace_id, v_pai.tipo, 'unico', p_data_pagamento,
      to_char(p_data_pagamento, 'YYYY-MM'),
      v_pai.descricao || ' (' || v_parc.numero_parcela || '/' || v_parc.total_parcelas || ')',
      v_parc.valor, 'DINHEIRO', v_pai.meio_pagamento_id,
      v_pai.categoria_id, v_pai.subcategoria_id, 'pago', p_data_pagamento,
      v_parc.numero_parcela, v_parc.total_parcelas, v_pai.id,
      v_pai.observacao, v_key, v_pai.modalidade_saida,
      v_pai.valor_proprio, v_pai.valor_terceiros,
      v_pai.afeta_resultado, v_pai.afeta_orcamento, p_user_id
    )
    ON CONFLICT (idempotency_key) WHERE deleted_at IS NULL DO NOTHING
    RETURNING id INTO v_lanc_id;

    IF v_lanc_id IS NULL THEN
      SELECT id INTO v_lanc_id FROM public.lancamentos WHERE idempotency_key = v_key;
    END IF;
  ELSE
    -- CONTA MOVIMENTO: movimentacoes_conta + saldo persistido
    v_mov_id := public.cf2_inserir_movimento_parcela(v_pai.workspace_id, v_pai.conta_origem_id, v_pai.id, v_parc.numero_parcela, v_key, v_tipo_mov, v_parc.valor, p_data_pagamento, v_pai, p_user_id);
    IF v_mov_id IS NOT NULL THEN
      UPDATE public.contas SET saldo_atual = saldo_atual + v_saldo_delta, updated_at = now()
        WHERE id = v_pai.conta_origem_id AND workspace_id = v_pai.workspace_id;
    END IF;
  END IF;

  UPDATE public.parcelas SET status = 'paga', updated_at = now() WHERE id = v_parc.id;

  INSERT INTO public.auditoria_operacoes (workspace_id, entidade, entidade_id, acao, estado_posterior, created_by)
  VALUES (p_workspace_id, 'parcelas', v_parc.id, 'cf2_efetivar_parcela', jsonb_build_object(
    'pai_id', v_parc.lancamento_id, 'numero_parcela', v_parc.numero_parcela,
    'valor', v_parc.valor, 'meio_pagamento_tipo', v_pai.meio_pagamento_tipo,
    'lancamento_efetivado', v_lanc_id, 'movimentacao_id', v_mov_id
  ), p_user_id);

  RETURN jsonb_build_object('sucesso', true, 'ja_paga', false,
    'lancamento_efetivado', v_lanc_id, 'movimentacao_id', v_mov_id);
END;
$fn$;

-- ------------------------------------------------------------
-- Helper interno da efetivação em conta (guarda de idempotência por chave)
-- ------------------------------------------------------------
CREATE FUNCTION public.cf2_inserir_movimento_parcela(
  p_workspace_id uuid,
  p_conta_id uuid,
  p_pai_id uuid,
  p_numero_parcela integer,
  p_key text,
  p_tipo_mov text,
  p_valor numeric,
  p_data_pagamento date,
  p_pai public.lancamentos,
  p_user_id uuid
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_mov_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.movimentacoes_conta WHERE idempotency_key = p_key) THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.movimentacoes_conta (
    workspace_id, conta_id, lancamento_id, tipo, valor, data,
    descricao, idempotency_key, created_by
  ) VALUES (
    p_workspace_id, p_conta_id, p_pai_id, p_tipo_mov, p_valor, p_data_pagamento,
    p_pai.descricao || ' (' || p_numero_parcela || '/' || p_pai.total_parcelas || ')',
    p_key, p_user_id
  ) RETURNING id INTO v_mov_id;
  RETURN v_mov_id;
END;
$fn$;

-- ------------------------------------------------------------
-- Desfazer efetivação da ÚLTIMA parcela paga (toggle pago → pendente)
-- ------------------------------------------------------------
CREATE FUNCTION public.desfazer_efetivacao_parcela_rpc(
  p_workspace_id uuid,
  p_pai_id uuid,
  p_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_parc public.parcelas%ROWTYPE;
  v_pai public.lancamentos%ROWTYPE;
  v_key text;
  v_saldo_delta numeric;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RAISE EXCEPTION 'Sem permissão neste workspace.';
  END IF;

  SELECT * INTO v_pai FROM public.lancamentos
    WHERE id = p_pai_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parcelamento não encontrado.';
  END IF;
  IF v_pai.meio_pagamento_tipo = 'CARTAO' THEN
    RAISE EXCEPTION 'Parcelas de cartão são geridas pelo pagamento da fatura.';
  END IF;

  SELECT * INTO v_parc FROM public.parcelas
    WHERE lancamento_id = v_pai.id AND status = 'paga'
    ORDER BY numero_parcela DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', true, 'ja_no_estado', true);
  END IF;

  v_key := 'cf2:parcela:' || v_pai.id || ':' || v_parc.numero_parcela;
  v_saldo_delta := CASE WHEN v_pai.tipo = 'receita' THEN -v_parc.valor ELSE v_parc.valor END;

  IF v_pai.meio_pagamento_tipo = 'DINHEIRO' THEN
    UPDATE public.lancamentos
      SET deleted_at = now(), updated_at = now()
      WHERE idempotency_key = v_key AND deleted_at IS NULL;
  ELSE
    DELETE FROM public.movimentacoes_conta WHERE idempotency_key = v_key;
    UPDATE public.contas SET saldo_atual = saldo_atual + v_saldo_delta, updated_at = now()
      WHERE id = v_pai.conta_origem_id AND workspace_id = v_pai.workspace_id;
  END IF;

  UPDATE public.parcelas SET status = 'pendente', updated_at = now() WHERE id = v_parc.id;

  INSERT INTO public.auditoria_operacoes (workspace_id, entidade, entidade_id, acao, estado_posterior, created_by)
  VALUES (p_workspace_id, 'parcelas', v_parc.id, 'cf2_desfazer_parcela', jsonb_build_object(
    'pai_id', v_pai.id, 'numero_parcela', v_parc.numero_parcela, 'valor', v_parc.valor
  ), p_user_id);

  RETURN jsonb_build_object('sucesso', true, 'numero_parcela', v_parc.numero_parcela);
END;
$fn$;

-- ------------------------------------------------------------
-- Edição do parcelamento (só enquanto NADA foi efetivado)
-- ------------------------------------------------------------
CREATE FUNCTION public.editar_parcelamento_nao_cartao_rpc(
  p_workspace_id uuid,
  p_pai_id uuid,
  p_novo_valor_total numeric,
  p_nova_data_primeira date,
  p_nova_quantidade integer,
  p_descricao text,
  p_categoria_id uuid DEFAULT NULL,
  p_subcategoria_id uuid DEFAULT NULL,
  p_observacao text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_pai public.lancamentos%ROWTYPE;
  v_n integer;
  v_valor_base numeric;
  v_valor_ultimo numeric;
  v_i integer;
  v_data_n date;
  v_ano int;
  v_mes int;
  v_dia int;
  v_valor_n numeric;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RAISE EXCEPTION 'Sem permissão neste workspace.';
  END IF;

  SELECT * INTO v_pai FROM public.lancamentos
    WHERE id = p_pai_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parcelamento não encontrado.';
  END IF;
  IF v_pai.meio_pagamento_tipo = 'CARTAO' THEN
    RAISE EXCEPTION 'Edição de parcelado de cartão não passa por aqui.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.parcelas WHERE lancamento_id = v_pai.id AND status = 'paga') THEN
    RAISE EXCEPTION 'Não é possível editar: já existem parcelas efetivadas. Desfaça o pagamento antes de alterar.';
  END IF;

  IF p_nova_data_primeira IS NULL THEN
    RAISE EXCEPTION 'A data de vencimento da 1ª parcela é obrigatória.';
  END IF;
  IF p_nova_quantidade IS NULL OR p_nova_quantidade < 2 OR p_nova_quantidade > 240 THEN
    RAISE EXCEPTION 'Quantidade de parcelas deve estar entre 2 e 240.';
  END IF;
  IF p_novo_valor_total IS NULL OR p_novo_valor_total <= 0 THEN
    RAISE EXCEPTION 'Valor Total deve ser maior que zero.';
  END IF;

  v_n := p_nova_quantidade;
  v_valor_base := round(p_novo_valor_total / v_n, 2);
  v_valor_ultimo := round(p_novo_valor_total - (v_valor_base * (v_n - 1)), 2);

  UPDATE public.lancamentos SET
    descricao = btrim(p_descricao),
    valor = p_novo_valor_total,
    data = p_nova_data_primeira,
    competencia = to_char(p_nova_data_primeira, 'YYYY-MM'),
    quantidade_parcelas = v_n,
    total_parcelas = v_n,
    categoria_id = COALESCE(p_categoria_id, categoria_id),
    subcategoria_id = COALESCE(p_subcategoria_id, subcategoria_id),
    observacao = NULLIF(btrim(COALESCE(p_observacao, '')), observacao),
    updated_at = now()
  WHERE id = v_pai.id;

  DELETE FROM public.parcelas WHERE lancamento_id = v_pai.id;

  v_i := 0;
  WHILE v_i < v_n LOOP
    v_i := v_i + 1;
    v_ano := date_part('year', p_nova_data_primeira)::int;
    v_mes := date_part('month', p_nova_data_primeira)::int + (v_i - 1);
    v_ano := v_ano + ((v_mes - 1) / 12);
    v_mes := ((v_mes - 1) % 12) + 1;
    v_dia := date_part('day', p_nova_data_primeira)::int;
    v_data_n := make_date(
      v_ano,
      v_mes,
      least(v_dia, date_part('day', (make_date(v_ano, v_mes, 1) + interval '1 month - 1 day')::date)::int)
    );
    v_valor_n := CASE WHEN v_i = v_n THEN v_valor_ultimo ELSE v_valor_base END;
    INSERT INTO public.parcelas (
      workspace_id, lancamento_id, numero_parcela, total_parcelas,
      valor, competencia, data_vencimento, status
    ) VALUES (
      v_pai.workspace_id, v_pai.id, v_i, v_n, v_valor_n,
      to_char(v_data_n, 'YYYY-MM'), v_data_n, 'pendente'
    );
  END LOOP;

  INSERT INTO public.auditoria_operacoes (workspace_id, entidade, entidade_id, acao, estado_posterior, created_by)
  VALUES (p_workspace_id, 'lancamentos', v_pai.id, 'cf2_editar_parcelamento', jsonb_build_object(
    'valor_total', p_novo_valor_total, 'quantidade', v_n, 'data_primeira', p_nova_data_primeira
  ), p_user_id);

  RETURN jsonb_build_object('sucesso', true);
END;
$fn$;

-- ------------------------------------------------------------
-- Exclusão do parcelamento (bloqueada se houver parcela paga)
-- ------------------------------------------------------------
CREATE FUNCTION public.excluir_parcelamento_nao_cartao_rpc(
  p_workspace_id uuid,
  p_pai_id uuid,
  p_user_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_pai public.lancamentos%ROWTYPE;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RAISE EXCEPTION 'Sem permissão neste workspace.';
  END IF;

  SELECT * INTO v_pai FROM public.lancamentos
    WHERE id = p_pai_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parcelamento não encontrado.';
  END IF;
  IF v_pai.meio_pagamento_tipo = 'CARTAO' THEN
    RAISE EXCEPTION 'Exclusão de parcelado de cartão não passa por aqui.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.parcelas WHERE lancamento_id = v_pai.id AND status = 'paga') THEN
    RAISE EXCEPTION 'Não é possível excluir: já existem parcelas efetivadas. Desfaça os pagamentos antes de excluir.';
  END IF;

  DELETE FROM public.parcelas WHERE lancamento_id = v_pai.id;

  UPDATE public.lancamentos
    SET deleted_at = now(), status_pagamento = 'cancelado', updated_at = now()
    WHERE id = v_pai.id;

  INSERT INTO public.auditoria_operacoes (workspace_id, entidade, entidade_id, acao, estado_posterior, created_by)
  VALUES (p_workspace_id, 'lancamentos', v_pai.id, 'cf2_excluir_parcelamento',
    jsonb_build_object('descricao', v_pai.descricao, 'valor_total', v_pai.valor), p_user_id);

  RETURN jsonb_build_object('sucesso', true);
END;
$fn$;
