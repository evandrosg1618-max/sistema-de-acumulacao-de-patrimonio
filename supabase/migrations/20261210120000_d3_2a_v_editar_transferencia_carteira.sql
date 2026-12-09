-- =====================================================================
-- D3-parte 2a-v — Editar transferência com troca de pontas carteira
-- (extensão da RPC editar_lancamento_atomico_rpc)
--
-- BUG homologado: EDITAR transferência trocando pontas para/de carteira
-- (conta↔conta → carteira↔conta, ou → carteira↔carteira) falhava com
-- "new row violates check constraint chk_transferencia_contas".
--
-- CAUSA: a RPC regravava só as pontas de conta (conta_origem_id/
-- conta_destino_id) e não conhecia meio_pagamento_id/meio_pagamento_destino_id
-- — o UPDATE dela deixava a linha num estado intermediário que violava a
-- constraint ANTES do update complementar do client rodar.
--
-- CORREÇÃO: dois parâmetros novos p_meio_pagamento_id /
-- p_meio_pagamento_destino_id (default null) gravados NO MESMO UPDATE das
-- pontas de conta quando o lançamento é transferência — a constraint é
-- avaliada já sobre o estado final. Todo o resto do comportamento da RPC
-- (cartões, faturas, parcelas, ajustes) permanece intacto.
--
-- Normalização dos slots (mesma fórmula do client, D3-2a-iv):
--   conta ↔ conta ........... meio_pagamento_id/meio_pagamento_destino_id NULL
--   carteira ↔ conta ........ meio_pagamento_id = carteira origem
--   conta ↔ carteira ........ meio_pagamento_id = carteira destino
--   carteira ↔ carteira ..... meio_pagamento_id = origem +
--                             meio_pagamento_destino_id = destino (distintas)
-- Chamada sem nenhum slot repassado preserva os vínculos existentes
-- (compatível com chamadores antigos).
--
-- REGRA DO PROJETO: DROP TOTAL de TODAS as assinaturas via pg_proc
-- (sem marcadores de versão) + CREATE puro na MESMA migration.
-- =====================================================================

DO $drop_total$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid,
           pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'editar_lancamento_atomico_rpc'
  LOOP
    EXECUTE format('DROP FUNCTION public.editar_lancamento_atomico_rpc(%s)', r.args);
  END LOOP;
END $drop_total$;

CREATE OR REPLACE FUNCTION public.editar_lancamento_atomico_rpc(
  p_workspace_id uuid,
  p_lancamento_id uuid,
  p_descricao text,
  p_valor numeric DEFAULT NULL,
  p_data date DEFAULT NULL,
  p_meio_pagamento_tipo text DEFAULT NULL,
  p_conta_origem_id uuid DEFAULT NULL,
  p_conta_destino_id uuid DEFAULT NULL,
  p_cartao_id uuid DEFAULT NULL,
  p_categoria_id uuid DEFAULT NULL,
  p_subcategoria_id uuid DEFAULT NULL,
  p_status_pagamento text DEFAULT 'pendente',
  p_observacao text DEFAULT NULL,
  p_quantidade_parcelas integer DEFAULT 1,
  p_user_id uuid DEFAULT NULL,
  p_modalidade_saida text DEFAULT 'compra_propria',
  p_valor_proprio numeric DEFAULT NULL,
  p_valor_terceiros numeric DEFAULT NULL,
  p_afeta_resultado boolean DEFAULT NULL,
  p_afeta_orcamento boolean DEFAULT NULL,
  p_subtipo_ajuste text DEFAULT NULL,
  p_efeito_fatura text DEFAULT NULL,
  p_meio_pagamento_id uuid DEFAULT NULL,
  p_meio_pagamento_destino_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  v_antigo RECORD;
  v_cartao RECORD;
  v_novo_valor numeric;
  v_data_final date;
  v_meio_final text;
  v_status_novo text;
  v_competencia_antiga text;  -- competência calculada pela DATA antiga do lançamento
  v_nova_competencia text;    -- competência calculada pela DATA nova (p_data)
  v_fatura_paga boolean;
  v_modalidade text;
  v_valor_proprio_final numeric;
  v_valor_terceiros_final numeric;
  v_afeta_res_final boolean;
  v_afeta_orc_final boolean;
  v_subtipo_ajuste text;
  v_efeito_fatura text;
  v_meio_pagamento_id uuid;
  v_meio_pagamento_destino_id uuid;
BEGIN
  -- 1. Travar o lançamento para leitura/escrita atômica
  SELECT * INTO v_antigo
  FROM public.lancamentos
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não encontrado.');
  END IF;

  IF v_antigo.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento excluído não pode ser alterado.');
  END IF;

  v_novo_valor := COALESCE(p_valor, v_antigo.valor);
  IF v_novo_valor IS NULL OR v_novo_valor <= 0 THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'O valor deve ser maior que zero.');
  END IF;

  v_data_final := COALESCE(p_data, v_antigo.data);
  v_meio_final := COALESCE(p_meio_pagamento_tipo, v_antigo.meio_pagamento_tipo);

  -- D3-parte 2a-v: pontas CARTEIRA da transferência, calculadas junto com as
  -- pontas de conta para serem gravadas NO MESMO UPDATE (a constraint
  -- chk_transferencia_contas é avaliada sobre o estado final da linha — sem
  -- estado intermediário inválido dentro da própria transação).
  v_meio_pagamento_id := v_antigo.meio_pagamento_id;
  v_meio_pagamento_destino_id := v_antigo.meio_pagamento_destino_id;
  IF v_antigo.tipo = 'transferencia' THEN
    IF p_conta_origem_id IS NOT NULL AND p_conta_destino_id IS NOT NULL THEN
      -- conta ↔ conta: nenhum slot carteira
      v_meio_pagamento_id := NULL;
      v_meio_pagamento_destino_id := NULL;
    ELSIF p_meio_pagamento_destino_id IS NOT NULL THEN
      -- carteira ↔ carteira: origem em meio_pagamento_id, destino no slot de destino
      v_meio_pagamento_id := p_meio_pagamento_id;
      v_meio_pagamento_destino_id := p_meio_pagamento_destino_id;
    ELSIF p_meio_pagamento_id IS NOT NULL THEN
      -- mista (carteira→conta ou conta→carteira): a única carteira fica em meio_pagamento_id
      v_meio_pagamento_id := p_meio_pagamento_id;
      v_meio_pagamento_destino_id := NULL;
    END IF;
    -- Sem nenhum slot repassado: preserva os vínculos existentes (chamadas antigas)
  END IF;

  -- Cartão de crédito SEMPRE tem status pendente no lançamento individual (quitado via fatura)
  IF v_meio_final = 'CARTAO' THEN
    v_status_novo := 'pendente';
  ELSE
    v_status_novo := COALESCE(p_status_pagamento, v_antigo.status_pagamento, 'pendente');
  END IF;

  -- 2. REGRÚNICA DE COMPETÊNCIA: calculada pela DATA do lançamento
  --    (dia_fechamento/dia_vencimento do cartão — mesma regra do front e da inclusão)
  v_competencia_antiga := NULL;
  IF v_antigo.cartao_id IS NOT NULL THEN
    SELECT dia_fechamento, dia_vencimento INTO v_cartao
    FROM public.cartoes
    WHERE id = v_antigo.cartao_id AND workspace_id = p_workspace_id;

    IF FOUND THEN
      v_competencia_antiga := public.calcular_competencia_cartao(
        v_antigo.data,
        COALESCE(v_cartao.dia_fechamento, 10),
        COALESCE(v_cartao.dia_vencimento, 20)
      );
    ELSE
      v_competencia_antiga := v_antigo.competencia;
    END IF;
  END IF;

  v_nova_competencia := TO_CHAR(v_data_final, 'YYYY-MM');
  IF v_meio_final = 'CARTAO' AND p_cartao_id IS NOT NULL THEN
    SELECT dia_fechamento, dia_vencimento INTO v_cartao
    FROM public.cartoes
    WHERE id = p_cartao_id AND workspace_id = p_workspace_id;

    IF FOUND THEN
      v_nova_competencia := public.calcular_competencia_cartao(
        v_data_final,
        COALESCE(v_cartao.dia_fechamento, 10),
        COALESCE(v_cartao.dia_vencimento, 20)
      );
    END IF;
  END IF;

  -- 3. BLOQUEIO EXCLUSIVO: somente fatura com pagamento efetivado (status = 'paga')
  --    da fatura CORRETA (cartao_id + competência calculada pela data).
  --    Fatura aberta/fechada/pago_parcial NUNCA bloqueia edição.
  IF v_antigo.cartao_id IS NOT NULL AND v_competencia_antiga IS NOT NULL THEN
    SELECT (status = 'paga') INTO v_fatura_paga
    FROM public.faturas
    WHERE workspace_id = p_workspace_id
      AND cartao_id = v_antigo.cartao_id
      AND competencia = v_competencia_antiga;

    IF v_fatura_paga IS TRUE THEN
      RETURN jsonb_build_object(
        'sucesso', false,
        'fatura_paga', true,
        'competencia', v_competencia_antiga,
        'mensagem', 'A fatura da competência ' || v_competencia_antiga || ' já está com pagamento realizado. Desfaça o pagamento da fatura na tela de Cartões antes de alterar o lançamento.'
      );
    END IF;
  END IF;

  IF v_meio_final = 'CARTAO' AND p_cartao_id IS NOT NULL THEN
    SELECT (status = 'paga') INTO v_fatura_paga
    FROM public.faturas
    WHERE workspace_id = p_workspace_id
      AND cartao_id = p_cartao_id
      AND competencia = v_nova_competencia;

    IF v_fatura_paga IS TRUE THEN
      RETURN jsonb_build_object(
        'sucesso', false,
        'fatura_paga', true,
        'competencia', v_nova_competencia,
        'mensagem', 'A fatura da competência ' || v_nova_competencia || ' já está com pagamento realizado. Desfaça o pagamento da fatura na tela de Cartões antes de alterar o lançamento.'
      );
    END IF;
  END IF;

  -- 4. Dimensões econômicas da saída (mantém regras vigentes de modalidade/ajuste)
  IF v_antigo.tipo = 'ajuste' THEN
    v_subtipo_ajuste := COALESCE(p_subtipo_ajuste, v_antigo.subtipo_ajuste);
    v_efeito_fatura := COALESCE(p_efeito_fatura, v_antigo.efeito_fatura);
    v_modalidade := NULL;
    v_valor_proprio_final := v_novo_valor;
    v_valor_terceiros_final := 0;
    v_afeta_orc_final := false; -- Ajustes NUNCA afetam orçamento
    IF v_subtipo_ajuste = 'ajuste_fatura_banco' THEN
      v_afeta_res_final := true; -- Banco afeta resultado
    ELSE
      v_afeta_res_final := false; -- Técnico NUNCA afeta resultado
    END IF;
  ELSE
    v_subtipo_ajuste := NULL;
    v_efeito_fatura := NULL;
    v_modalidade := COALESCE(p_modalidade_saida, v_antigo.modalidade_saida, 'compra_propria');
    IF v_modalidade = 'compra_terceiros' OR v_modalidade = 'emprestimo_terceiros' THEN
      v_valor_proprio_final := 0.00;
      v_valor_terceiros_final := v_novo_valor;
      v_afeta_res_final := false;
      v_afeta_orc_final := false;
    ELSIF v_modalidade = 'compra_compartilhada' THEN
      v_valor_proprio_final := COALESCE(p_valor_proprio, v_antigo.valor_proprio, v_novo_valor);
      IF v_valor_proprio_final <= 0 OR v_valor_proprio_final >= v_novo_valor THEN
        RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Em compra compartilhada, o valor próprio deve ser maior que zero e menor que o valor total.');
      END IF;
      v_valor_terceiros_final := ROUND((v_novo_valor - v_valor_proprio_final)::numeric, 2);
      v_afeta_res_final := true;
      v_afeta_orc_final := true;
    ELSE
      v_modalidade := 'compra_propria';
      v_valor_proprio_final := v_novo_valor;
      v_valor_terceiros_final := 0.00;
      v_afeta_res_final := COALESCE(p_afeta_resultado, v_antigo.afeta_resultado, true);
      v_afeta_orc_final := COALESCE(p_afeta_orcamento, v_antigo.afeta_orcamento, true);
    END IF;
  END IF;

  -- 5. Reverter movimentações de conta antigas (se estavam pagas, não-cartão e não-ajuste)
  IF v_antigo.status_pagamento = 'pago' AND v_antigo.meio_pagamento_tipo != 'CARTAO' AND v_antigo.tipo != 'ajuste' THEN
    IF v_antigo.tipo = 'despesa' AND v_antigo.conta_origem_id IS NOT NULL THEN
      UPDATE public.contas
      SET saldo_atual = saldo_atual + v_antigo.valor,
          updated_at = NOW()
      WHERE id = v_antigo.conta_origem_id AND workspace_id = p_workspace_id;
    ELSIF v_antigo.tipo = 'receita' AND v_antigo.conta_origem_id IS NOT NULL THEN
      UPDATE public.contas
      SET saldo_atual = saldo_atual - v_antigo.valor,
          updated_at = NOW()
      WHERE id = v_antigo.conta_origem_id AND workspace_id = p_workspace_id;
    ELSIF v_antigo.tipo = 'transferencia' AND v_antigo.conta_origem_id IS NOT NULL AND v_antigo.conta_destino_id IS NOT NULL THEN
      UPDATE public.contas
      SET saldo_atual = saldo_atual + v_antigo.valor,
          updated_at = NOW()
      WHERE id = v_antigo.conta_origem_id AND workspace_id = p_workspace_id;
      UPDATE public.contas
      SET saldo_atual = saldo_atual - v_antigo.valor,
          updated_at = NOW()
      WHERE id = v_antigo.conta_destino_id AND workspace_id = p_workspace_id;
    END IF;
    DELETE FROM public.movimentacoes_conta WHERE lancamento_id = p_lancamento_id;
  END IF;

  -- 6. Atualizar o lançamento (D3-2a-v: os slots carteira entram no MESMO
  --    UPDATE das pontas de conta; para não-transferência são preservados)
  UPDATE public.lancamentos
  SET descricao = TRIM(COALESCE(p_descricao, v_antigo.descricao)),
      valor = v_novo_valor,
      data = v_data_final,
      competencia = v_nova_competencia,
      meio_pagamento_tipo = v_meio_final,
      conta_origem_id = p_conta_origem_id,
      conta_destino_id = p_conta_destino_id,
      meio_pagamento_id = v_meio_pagamento_id,
      meio_pagamento_destino_id = v_meio_pagamento_destino_id,
      cartao_id = p_cartao_id,
      categoria_id = p_categoria_id,
      subcategoria_id = p_subcategoria_id,
      status_pagamento = v_status_novo,
      data_pagamento = CASE WHEN v_status_novo = 'pago' AND v_meio_final != 'CARTAO' THEN v_data_final ELSE NULL END,
      observacao = COALESCE(p_observacao, v_antigo.observacao),
      quantidade_parcelas = COALESCE(p_quantidade_parcelas, v_antigo.quantidade_parcelas, 1),
      modalidade_saida = v_modalidade,
      valor_proprio = v_valor_proprio_final,
      valor_terceiros = v_valor_terceiros_final,
      afeta_resultado = v_afeta_res_final,
      afeta_orcamento = v_afeta_orc_final,
      subtipo_ajuste = v_subtipo_ajuste,
      efeito_fatura = v_efeito_fatura,
      updated_at = NOW()
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

  -- 7. Aplicar novas movimentações de conta (se pago, não-cartão e não-ajuste)
  IF v_status_novo = 'pago' AND v_meio_final != 'CARTAO' AND v_antigo.tipo != 'ajuste' THEN
    IF v_antigo.tipo = 'despesa' AND p_conta_origem_id IS NOT NULL THEN
      UPDATE public.contas
      SET saldo_atual = saldo_atual - v_novo_valor,
          updated_at = NOW()
      WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;

      INSERT INTO public.movimentacoes_conta (
        workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
      ) VALUES (
        p_workspace_id, p_conta_origem_id, p_lancamento_id, 'saida', v_novo_valor, v_data_final, TRIM(COALESCE(p_descricao, v_antigo.descricao)), p_user_id
      );
    ELSIF v_antigo.tipo = 'receita' AND p_conta_origem_id IS NOT NULL THEN
      UPDATE public.contas
      SET saldo_atual = saldo_atual + v_novo_valor,
          updated_at = NOW()
      WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;

      INSERT INTO public.movimentacoes_conta (
        workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
      ) VALUES (
        p_workspace_id, p_conta_origem_id, p_lancamento_id, 'entrada', v_novo_valor, v_data_final, TRIM(COALESCE(p_descricao, v_antigo.descricao)), p_user_id
      );
    ELSIF v_antigo.tipo = 'transferencia' AND p_conta_origem_id IS NOT NULL AND p_conta_destino_id IS NOT NULL THEN
      UPDATE public.contas
      SET saldo_atual = saldo_atual - v_novo_valor,
          updated_at = NOW()
      WHERE id = p_conta_origem_id AND workspace_id = p_workspace_id;

      UPDATE public.contas
      SET saldo_atual = saldo_atual + v_novo_valor,
          updated_at = NOW()
      WHERE id = p_conta_destino_id AND workspace_id = p_workspace_id;

      INSERT INTO public.movimentacoes_conta (
        workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
      ) VALUES
      (p_workspace_id, p_conta_origem_id, p_lancamento_id, 'transferencia_saida', v_novo_valor, v_data_final, TRIM(COALESCE(p_descricao, v_antigo.descricao)), p_user_id),
      (p_workspace_id, p_conta_destino_id, p_lancamento_id, 'transferencia_entrada', v_novo_valor, v_data_final, TRIM(COALESCE(p_descricao, v_antigo.descricao)), p_user_id);
    END IF;
  END IF;

  -- 8. Recalcular faturas afetadas (antiga e nova). NÃO altera a regra da
  --    recalcular_fatura_rpc — apenas garante que ambas as competências sejam recalculadas.
  IF v_antigo.cartao_id IS NOT NULL THEN
    IF v_antigo.competencia IS NOT NULL THEN
      PERFORM public.recalcular_fatura_rpc(p_workspace_id, v_antigo.cartao_id, v_antigo.competencia);
    END IF;
    IF v_competencia_antiga IS NOT NULL AND v_competencia_antiga <> v_antigo.competencia THEN
      PERFORM public.recalcular_fatura_rpc(p_workspace_id, v_antigo.cartao_id, v_competencia_antiga);
    END IF;
  END IF;

  IF v_meio_final = 'CARTAO' AND p_cartao_id IS NOT NULL THEN
    PERFORM public.recalcular_fatura_rpc(p_workspace_id, p_cartao_id, v_nova_competencia);
    IF p_cartao_id IS DISTINCT FROM v_antigo.cartao_id AND v_antigo.competencia IS NOT NULL
       AND v_antigo.competencia <> v_nova_competencia THEN
      PERFORM public.recalcular_fatura_rpc(p_workspace_id, p_cartao_id, v_antigo.competencia);
    END IF;
  END IF;

  -- 9. Auditoria
  INSERT INTO public.auditoria_operacoes (
    workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, created_by
  ) VALUES (
    p_workspace_id,
    'lancamentos',
    p_lancamento_id,
    'update_atomico',
    to_jsonb(v_antigo),
    jsonb_build_object(
      'id', p_lancamento_id,
      'descricao', TRIM(COALESCE(p_descricao, v_antigo.descricao)),
      'valor', v_novo_valor,
      'data', v_data_final,
      'competencia', v_nova_competencia,
      'status_pagamento', v_status_novo,
      'modalidade_saida', v_modalidade,
      'valor_proprio', v_valor_proprio_final,
      'valor_terceiros', v_valor_terceiros_final,
      'afeta_resultado', v_afeta_res_final,
      'afeta_orcamento', v_afeta_orc_final
    ),
    p_user_id
  );

  RETURN jsonb_build_object(
    'sucesso', true,
    'mensagem', 'Lançamento atualizado com sucesso.',
    'id', p_lancamento_id,
    'valor', v_novo_valor,
    'competencia', v_nova_competencia,
    'status_pagamento', v_status_novo
  );
END;
$$;

-- Grants (o DROP TOTAL removeu os grants das assinaturas anteriores)
REVOKE ALL ON FUNCTION public.editar_lancamento_atomico_rpc(uuid, uuid, text, numeric, date, text, uuid, uuid, uuid, uuid, uuid, text, text, integer, uuid, text, numeric, numeric, boolean, boolean, text, text, uuid, uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.editar_lancamento_atomico_rpc(uuid, uuid, text, numeric, date, text, uuid, uuid, uuid, uuid, uuid, text, text, integer, uuid, text, numeric, numeric, boolean, boolean, text, text, uuid, uuid) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Pós-condição auto-contida: a função única existe com os dois parâmetros
-- novos de ponta carteira.
-- ---------------------------------------------------------------------
DO $pos_condicao$
DECLARE
  v_args text;
  v_overloads int;
BEGIN
  SELECT count(*) INTO v_overloads
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'editar_lancamento_atomico_rpc';

  IF v_overloads <> 1 THEN
    RAISE EXCEPTION 'Pós-condição falhou: editar_lancamento_atomico_rpc tem % sobrecarga(s), esperado 1', v_overloads;
  END IF;

  SELECT pg_get_function_arguments(p.oid) INTO v_args
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'editar_lancamento_atomico_rpc';

  IF v_args IS NULL
     OR position('p_meio_pagamento_id' in v_args) = 0
     OR position('p_meio_pagamento_destino_id' in v_args) = 0 THEN
    RAISE EXCEPTION 'Pós-condição falhou: editar_lancamento_atomico_rpc sem os parâmetros de ponta carteira';
  END IF;
END;
$pos_condicao$;
