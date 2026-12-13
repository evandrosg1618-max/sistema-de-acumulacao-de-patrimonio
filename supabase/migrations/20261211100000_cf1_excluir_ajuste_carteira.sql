-- Migration: CF1 — exclusão de ajuste de saldo de CARTEIRA em excluir_ajuste_saldo_rpc
-- Versão: 20261211100000
--
-- BUG PROVADO NO BANCO: a excluir_ajuste_saldo_rpc validava o subtipo mas não
-- tinha ramo para carteira — excluída sempre pelo caminho de CONTA (mexe
-- contas.saldo_atual + movimentacoes_conta). Ajustes de CARTEIRA são
-- receita/despesa com meio_pagamento_id preenchido (mesmo subtipo
-- 'ajuste_saldo_conta'), então caíam no caminho de conta e a UI devolvia
-- "lançamento não é um ajuste de saldo da conta".
--
-- Novo ramo CARTEIRA: exclusão = SOFT DELETE do lançamento de ajuste
-- (deleted_at + status_pagamento='cancelado'). O saldo da carteira é DERIVADO
-- (fórmula única — valor_inicial ± lançamentos pagos atribuídos), e lançamentos
-- excluídos/cancelados já saem da fórmula: o saldo volta ao valor anterior sem
-- tocar em contas.saldo_atual/movimentacoes_conta. Retorna saldo_novo (derivado,
-- recalculado na RPC) para a UI atualizar em memória sem F5.
--
-- CONTA: comportamento idêntico ao vigente (20261125020000), nada muda.
-- Regra de migrations vigente: DROP TOTAL de todas as assinaturas via pg_proc
-- (sem marcadores) + CREATE puro, na MESMA migration; SET search_path fixo.

DO $mig$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'excluir_ajuste_saldo_rpc'
  LOOP
    EXECUTE format(
      'DROP FUNCTION public.excluir_ajuste_saldo_rpc(%s)',
      pg_get_function_identity_arguments(r.oid)
    );
  END LOOP;
END $mig$;

CREATE FUNCTION public.excluir_ajuste_saldo_rpc(
  p_workspace_id uuid,
  p_lancamento_id uuid,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_lanc RECORD;
  v_conta RECORD;
  v_conta_encontrada boolean := false;
  v_mov RECORD;
  v_saldo_novo numeric;
BEGIN
  IF NOT public.is_member_of_workspace(p_workspace_id) THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Usuário não é membro do workspace');
  END IF;

  SELECT * INTO v_lanc
  FROM public.lancamentos
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não encontrado');
  END IF;

  IF v_lanc.subtipo_ajuste <> 'ajuste_saldo_conta' THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não é um ajuste de saldo');
  END IF;

  -- Idempotência: já excluído → confirma sem tocar de novo no saldo
  IF v_lanc.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('sucesso', true, 'ja_excluido', true);
  END IF;

  -- ============================================================
  -- CF1 — RAMO CARTEIRA: ajuste de carteira é receita/despesa
  -- atribuída à carteira (meio_pagamento_id preenchido, sem conta).
  -- ============================================================
  IF v_lanc.meio_pagamento_id IS NOT NULL AND v_lanc.conta_origem_id IS NULL THEN
    IF v_lanc.tipo NOT IN ('receita', 'despesa') THEN
      RETURN jsonb_build_object('sucesso', false, 'mensagem',
        'Lançamento não é um ajuste de saldo de carteira');
    END IF;

    UPDATE public.lancamentos
    SET deleted_at = NOW(),
        status_pagamento = 'cancelado',
        updated_at = NOW()
    WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

    -- Saldo DERIVADO da carteira após a exclusão (fórmula única — a mesma de
    -- listDinheiroComSaldo): valor_inicial ± lançamentos pagos atribuídos
    -- (receita soma, despesa subtrai; transferência com carteira nas pontas
    -- entra pelo meio_pagamento_id / meio_pagamento_destino_id). Linhas
    -- excluídas/canceladas NÃO entram — por isso o saldo volta ao anterior.
    SELECT ROUND(COALESCE(m.valor_inicial, 0) + COALESCE(SUM(
      CASE
        WHEN l.tipo = 'receita' THEN l.valor
        WHEN l.tipo = 'despesa' THEN -l.valor
        WHEN l.tipo = 'transferencia' THEN
          CASE
            WHEN l.conta_origem_id IS NULL AND l.meio_pagamento_destino_id IS NOT NULL THEN
              CASE
                WHEN l.meio_pagamento_id = m.id THEN -l.valor
                WHEN l.meio_pagamento_destino_id = m.id THEN l.valor
                ELSE 0
              END
            WHEN l.conta_origem_id IS NULL THEN -l.valor
            ELSE l.valor
          END
        ELSE 0
      END), 0), 2) INTO v_saldo_novo
    FROM public.meios_pagamento m
    LEFT JOIN public.lancamentos l
      ON l.workspace_id = p_workspace_id
     AND l.deleted_at IS NULL
     AND l.status_pagamento = 'pago'
     AND l.tipo IN ('receita', 'despesa', 'transferencia')
     AND (l.meio_pagamento_id = m.id OR l.meio_pagamento_destino_id = m.id)
    WHERE m.id = v_lanc.meio_pagamento_id AND m.workspace_id = p_workspace_id
    GROUP BY m.id, m.valor_inicial;

    v_saldo_novo := COALESCE(v_saldo_novo, 0);

    INSERT INTO public.auditoria_operacoes (
      workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, created_by
    ) VALUES (
      p_workspace_id, 'lancamentos', p_lancamento_id, 'exclusao_ajuste_saldo_carteira',
      jsonb_build_object('valor_ajuste', v_lanc.valor, 'meio_pagamento_id', v_lanc.meio_pagamento_id),
      jsonb_build_object('status', 'excluido', 'deleted_at', true, 'saldo_novo', v_saldo_novo),
      p_user_id
    );

    RETURN jsonb_build_object(
      'sucesso', true,
      'excluido', true,
      'carteira', true,
      'saldo_novo', v_saldo_novo
    );
  END IF;

  -- ============================================================
  -- RAMO CONTA BANCÁRIA — idêntico ao vigente (20261125020000)
  -- ============================================================
  IF v_lanc.tipo <> 'ajuste' THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não é um ajuste de saldo da conta');
  END IF;

  -- Movimentação DESTE lançamento: se existir, é o efeito a retirar do saldo
  SELECT * INTO v_mov
  FROM public.movimentacoes_conta
  WHERE lancamento_id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE
  LIMIT 1;

  IF FOUND THEN
    SELECT * INTO v_conta
    FROM public.contas
    WHERE id = COALESCE(v_mov.conta_id, v_lanc.conta_origem_id)
      AND workspace_id = p_workspace_id
      AND deleted_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Conta não encontrada');
    END IF;
    v_conta_encontrada := true;

    -- Retira SÓ o efeito deste ajuste (entrada somou → subtrai; saída subtraiu → soma).
    -- As movimentações POSTERIORES permanecem compostas no saldo.
    IF v_mov.tipo = 'entrada' THEN
      v_saldo_novo := ROUND(COALESCE(v_conta.saldo_atual, 0) - v_mov.valor, 2);
    ELSE
      v_saldo_novo := ROUND(COALESCE(v_conta.saldo_atual, 0) + v_mov.valor, 2);
    END IF;

    UPDATE public.contas
    SET saldo_atual = v_saldo_novo,
        updated_at = NOW()
    WHERE id = v_conta.id AND workspace_id = p_workspace_id;
  ELSE
    -- Sem movimentação (caso do registro antigo travado): o efeito já não está
    -- no saldo — nada a reverter, evita REVERSÃO DUPLA.
    -- Blindagem E3: resolve v_conta com segurança (pela conta de origem do
    -- lançamento) para a auditoria/RETURN não referenciarem RECORD vazio.
    v_saldo_novo := NULL;
    IF v_lanc.conta_origem_id IS NOT NULL THEN
      SELECT * INTO v_conta
      FROM public.contas
      WHERE id = v_lanc.conta_origem_id
        AND workspace_id = p_workspace_id
        AND deleted_at IS NULL
      FOR UPDATE;
      v_conta_encontrada := FOUND;
    END IF;
  END IF;

  -- Remove a movimentação do ajuste (o histórico do saldo volta ao estado sem ele)
  DELETE FROM public.movimentacoes_conta
  WHERE lancamento_id = p_lancamento_id AND workspace_id = p_workspace_id;

  -- Soft delete da arquitetura vigente: registro fica como histórico inativo
  UPDATE public.lancamentos
  SET deleted_at = NOW(),
      status_pagamento = 'cancelado',
      updated_at = NOW()
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

  -- Histórico da conciliação passa a refletir a exclusão
  UPDATE public.conciliacoes_conta
  SET ajustado = false
  WHERE lancamento_ajuste_id = p_lancamento_id AND workspace_id = p_workspace_id;

  -- Auditoria — sempre usa COALESCE para não depender de v_conta atribuído
  INSERT INTO public.auditoria_operacoes (
    workspace_id, entidade, entidade_id, acao, estado_anterior, estado_posterior, created_by
  ) VALUES (
    p_workspace_id, 'lancamentos', p_lancamento_id, 'exclusao_ajuste_saldo',
    jsonb_build_object('valor_ajuste', v_lanc.valor,
                       'direcao', COALESCE(v_mov.tipo, NULL),
                       'saldo_antes', CASE WHEN v_conta_encontrada THEN v_conta.saldo_atual END),
    jsonb_build_object('status', 'excluido', 'deleted_at', true,
                       'saldo_novo', COALESCE(v_saldo_novo,
                         CASE WHEN v_conta_encontrada THEN v_conta.saldo_atual END)),
    p_user_id
  );

  RETURN jsonb_build_object(
    'sucesso', true,
    'excluido', true,
    'saldo_novo', COALESCE(v_saldo_novo,
      CASE WHEN v_conta_encontrada THEN v_conta.saldo_atual END)
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.excluir_ajuste_saldo_rpc(uuid, uuid, uuid) TO anon, authenticated, service_role;

-- Pós-condição: exatamente UMA assinatura no banco
DO $pos$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'excluir_ajuste_saldo_rpc';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Pós-condição falhou: excluir_ajuste_saldo_rpc tem % assinaturas (esperado 1)', v_count;
  END IF;
END $pos$;
