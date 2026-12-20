-- ============================================================
-- BUILD CF3-v3b-2 (parte 1/3) — Desacoplar "Data" do vencimento
-- da 1ª parcela no parcelado CONTA/CARTEIRA (banco).
--
-- Regra do usuário (vinculante): o PAI do parcelamento é gravado
-- com a "Data" do lançamento (data que gerou o compromisso — é ela
-- que afeta o resultado na Competência Integral), NUNCA com a data
-- de vencimento da 1ª parcela. Na edição, a alteração prevalece:
-- o pai recebe a nova "Data"; a série não paga é recriada pelos
-- novos VENCIMENTOS (venc. 1ª parcela + meses seguintes) — sem
-- forçar data = vencimento; parcelas pagas intocadas.
--
-- Compatibilidade: os novos parâmetros têm DEFAULT NULL, tratado
-- como fallback para o comportamento antigo, até o client (sap.ts /
-- ModalLancamento) passar a repassá-los na build seguinte.
--
-- Regra de migrations vigente: DROP TOTAL de TODAS as assinaturas
-- via pg_proc (sem marcadores) + CREATE puro, na MESMA migration.
-- Nunca CREATE OR REPLACE. Nenhuma outra função é tocada.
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
        'editar_parcelamento_nao_cartao_rpc'
      )
  LOOP
    EXECUTE format('DROP FUNCTION %s', r.assinatura);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- Criação de parcelamento em CONTA / CARTEIRA (nunca cartão)
-- NOVO: p_data_lancamento — "Data" do lançamento pai.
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
  p_user_id uuid DEFAULT NULL,
  p_data_lancamento date DEFAULT NULL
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
  v_data_pai date;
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

  -- "Data" do pai: parâmetro novo; fallback = vencimento 1ª parcela
  -- (comportamento antigo) enquanto o client não repassa o parâmetro.
  v_data_pai := COALESCE(p_data_lancamento, p_data_primeira);

  v_n := p_quantidade;
  v_valor_base := round(p_valor_total / v_n, 2);
  v_valor_ultimo := round(p_valor_total - (v_valor_base * (v_n - 1)), 2);

  -- PAI guarda o Valor Total (design CF2 item 2) e a "Data" do
  -- lançamento (CF3-v3b-2) — NUNCA a data de vencimento da 1ª parcela.
  INSERT INTO public.lancamentos (
    workspace_id, tipo, regime, data, competencia, descricao, valor,
    meio_pagamento_tipo, conta_origem_id, meio_pagamento_id, cartao_id,
    categoria_id, subcategoria_id, status_pagamento, quantidade_parcelas,
    numero_parcela, total_parcelas, observacao, created_by
  ) VALUES (
    p_workspace_id, p_tipo, 'parcelado', v_data_pai,
    to_char(v_data_pai, 'YYYY-MM'), btrim(p_descricao), p_valor_total,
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
    'meio_pagamento_tipo', p_meio_pagamento_tipo, 'primeira_paga', p_primeira_paga,
    'data_lancamento', v_data_pai, 'data_primeira', p_data_primeira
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
-- Edição do parcelamento (só enquanto NADA foi efetivado)
-- NOVO: p_nova_data_lancamento — nova "Data" do lançamento pai.
-- A série não paga é recriada pelos novos VENCIMENTOS; a coluna
-- data das parcelas NÃO é mais forçada = novo vencimento.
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
  p_user_id uuid DEFAULT NULL,
  p_nova_data_lancamento date DEFAULT NULL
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
  v_data_pai date;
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

  -- "Data" do pai: parâmetro novo; fallback = vencimento 1ª parcela
  -- (comportamento antigo) enquanto o client não repassa o parâmetro.
  v_data_pai := COALESCE(p_nova_data_lancamento, p_nova_data_primeira);

  v_n := p_nova_quantidade;
  v_valor_base := round(p_novo_valor_total / v_n, 2);
  v_valor_ultimo := round(p_novo_valor_total - (v_valor_base * (v_n - 1)), 2);

  UPDATE public.lancamentos SET
    descricao = btrim(p_descricao),
    valor = p_novo_valor_total,
    data = v_data_pai,
    competencia = to_char(v_data_pai, 'YYYY-MM'),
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
    'valor_total', p_novo_valor_total, 'quantidade', v_n, 'data_primeira', p_nova_data_primeira,
    'data_lancamento', v_data_pai
  ), p_user_id);

  RETURN jsonb_build_object('sucesso', true);
END;
$fn$;
