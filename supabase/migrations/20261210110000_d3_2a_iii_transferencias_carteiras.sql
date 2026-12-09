-- =====================================================================
-- D3-parte 2a-iii — Transferências com carteiras no BANCO
-- (constraint chk_transferencia_contas + RPCs das duas pontas)
--
-- BUG: a check constraint chk_transferencia_contas exigia conta_origem_id
-- E conta_destino_id NOT NULL em toda transferência; qualquer ponta
-- carteira (saldo derivado, sem coluna de saldo) era rejeitada com
-- "violates check constraint chk_transferencia_contas".
--
-- PREMISSA DE SEGURANÇA: a nova constraint é um SUPERCONJUNTO da antiga
-- (aceita tudo que a antiga aceitava — conta↔conta — e passa a aceitar
-- as pontas carteira). Nenhum lançamento existente pode violá-la, pois
-- nenhuma combinação antes válida deixa de ser válida. Verificação
-- embutida na pós-condição no fim do arquivo.
--
-- REGRA DO PROJETO: DROP TOTAL de TODAS as assinaturas via pg_proc
-- (sem marcadores de versão) + CREATE puro na MESMA migration.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Constraint: aceita conta↔conta, conta↔carteira, carteira↔conta e
--    carteira↔carteira, sempre com origem ≠ destino.
--    Convenção de slots (client, D3-2a-i/ii):
--      - conta ↔ conta ................. conta_origem_id + conta_destino_id
--      - carteira → conta .............. meio_pagamento_id = carteira origem
--      - conta → carteira .............. meio_pagamento_id = carteira destino
--      - carteira ↔ carteira ........... meio_pagamento_id = origem +
--                                        meio_pagamento_destino_id = destino
-- ---------------------------------------------------------------------
ALTER TABLE public.lancamentos
  DROP CONSTRAINT IF EXISTS chk_transferencia_contas;

ALTER TABLE public.lancamentos
  ADD CONSTRAINT chk_transferencia_contas CHECK (
    tipo <> 'transferencia' OR (
      -- conta ↔ conta (combinações já válidas antes: preservadas)
      (conta_origem_id IS NOT NULL
       AND conta_destino_id IS NOT NULL
       AND conta_origem_id <> conta_destino_id)
      -- carteira → conta (origem carteira em meio_pagamento_id)
      OR (conta_origem_id IS NULL
          AND conta_destino_id IS NOT NULL
          AND meio_pagamento_id IS NOT NULL
          AND meio_pagamento_destino_id IS NULL)
      -- conta → carteira (destino carteira em meio_pagamento_id)
      OR (conta_origem_id IS NOT NULL
          AND conta_destino_id IS NULL
          AND meio_pagamento_id IS NOT NULL
          AND meio_pagamento_destino_id IS NULL)
      -- carteira ↔ carteira (origem em meio_pagamento_id, destino em
      -- meio_pagamento_destino_id, sempre distintas)
      OR (conta_origem_id IS NULL
          AND conta_destino_id IS NULL
          AND meio_pagamento_id IS NOT NULL
          AND meio_pagamento_destino_id IS NOT NULL
          AND meio_pagamento_id <> meio_pagamento_destino_id)
    )
  );

-- ---------------------------------------------------------------------
-- 2) DROP TOTAL das 3 RPCs de transferência (todas as assinaturas via
--    pg_proc, sem marcadores de versão) — recriadas na sequência.
-- ---------------------------------------------------------------------
DO $drop_total$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT p.proname,
           pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'aplicar_saldo_transferencia_rpc',
        'restaurar_saldo_transferencia_rpc',
        'excluir_transferencia_rpc'
      )
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS public.%I(%s)', f.proname, f.args);
  END LOOP;
END;
$drop_total$;

-- ---------------------------------------------------------------------
-- 2a) aplicar_saldo_transferencia_rpc — EFETIVA a transferência.
--     AJUSTE 2a-iii: as pontas CONTA passam a ser movidas INDEPENDENTEMENTE
--     (antes exigia as duas contas presentes, o que pulava o débito/
--     crédito em transferências mistas conta↔carteira). A ponta CARTEIRA
--     não tem coluna de saldo — é DERIVADA dos vínculos meio_pagamento_id /
--     meio_pagamento_destino_id do próprio lançamento, que permanecem
--     intactos aqui (registrar vínculo = manter os slots gravados pelo
--     client; o status 'pago' é o que entra/sai da fórmula derivada).
-- ---------------------------------------------------------------------
CREATE FUNCTION public.aplicar_saldo_transferencia_rpc(
  p_workspace_id uuid,
  p_lancamento_id uuid,
  p_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_lanc RECORD;
  v_valor numeric;
  v_origem RECORD;
  v_destino RECORD;
BEGIN
  -- Lock exclusivo no lançamento
  SELECT * INTO v_lanc
  FROM public.lancamentos
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não encontrado');
  END IF;

  IF v_lanc.tipo <> 'transferencia' THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não é uma transferência');
  END IF;

  -- IDEMPOTÊNCIA CRÍTICA: Se já estiver pago, não aplicar de novo
  IF v_lanc.status_pagamento = 'pago' THEN
    RETURN jsonb_build_object(
      'sucesso', true,
      'ja_pago', true,
      'mensagem', 'Transferência já está paga. Nenhum saldo duplicado.',
      'valor_aplicado', 0
    );
  END IF;

  v_valor := COALESCE(v_lanc.valor, 0);

  IF v_valor > 0 THEN
    -- Ponta CONTA de origem (se houver). Ponta carteira: saldo derivado,
    -- nada a somar em coluna — o vínculo fica nos slots do lançamento.
    IF v_lanc.conta_origem_id IS NOT NULL THEN
      SELECT * INTO v_origem FROM public.contas
      WHERE id = v_lanc.conta_origem_id AND workspace_id = p_workspace_id
      FOR UPDATE;

      UPDATE public.contas
      SET saldo_atual = saldo_atual - v_valor,
          updated_at = NOW()
      WHERE id = v_lanc.conta_origem_id AND workspace_id = p_workspace_id;
    END IF;

    -- Ponta CONTA de destino (se houver)
    IF v_lanc.conta_destino_id IS NOT NULL THEN
      SELECT * INTO v_destino FROM public.contas
      WHERE id = v_lanc.conta_destino_id AND workspace_id = p_workspace_id
      FOR UPDATE;

      UPDATE public.contas
      SET saldo_atual = saldo_atual + v_valor,
          updated_at = NOW()
      WHERE id = v_lanc.conta_destino_id AND workspace_id = p_workspace_id;
    END IF;

    -- Limpa antigas movimentações se houver
    DELETE FROM public.movimentacoes_conta
    WHERE lancamento_id = p_lancamento_id AND workspace_id = p_workspace_id;

    -- Movimentações por ponta CONTA presente (transferência mista tem só uma)
    IF v_lanc.conta_origem_id IS NOT NULL THEN
      INSERT INTO public.movimentacoes_conta (
        workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
      ) VALUES (
        p_workspace_id, v_lanc.conta_origem_id, p_lancamento_id, 'transferencia_saida',
        v_valor, COALESCE(v_lanc.data, CURRENT_DATE),
        'Transf. saída para ' || COALESCE(v_destino.nome, 'destino'), p_user_id
      );
    END IF;

    IF v_lanc.conta_destino_id IS NOT NULL THEN
      INSERT INTO public.movimentacoes_conta (
        workspace_id, conta_id, lancamento_id, tipo, valor, data, descricao, created_by
      ) VALUES (
        p_workspace_id, v_lanc.conta_destino_id, p_lancamento_id, 'transferencia_entrada',
        v_valor, COALESCE(v_lanc.data, CURRENT_DATE),
        'Transf. entrada de ' || COALESCE(v_origem.nome, 'origem'), p_user_id
      );
    END IF;
  END IF;

  -- Marca como pago (a fórmula derivada do saldo de carteira passa a contar
  -- este lançamento pelas pontas em meio_pagamento_id/meio_pagamento_destino_id)
  UPDATE public.lancamentos
  SET status_pagamento = 'pago',
      data_pagamento = COALESCE(v_lanc.data, CURRENT_DATE),
      updated_at = NOW()
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

  RETURN jsonb_build_object('sucesso', true, 'valor_aplicado', v_valor);
END;
$function$;

-- ---------------------------------------------------------------------
-- 2b) restaurar_saldo_transferencia_rpc — ESTORNA a transferência.
--     Ponta CONTA: saldo volta por lado independente (já era assim).
--     Ponta CARTEIRA: saldo derivado — basta voltar a 'pendente' (a fórmula
--     derivada deixa de contar o lançamento); os slots de vínculo ficam
--     preservados para refazer (aplicar) sem perder as pontas.
-- ---------------------------------------------------------------------
CREATE FUNCTION public.restaurar_saldo_transferencia_rpc(
  p_workspace_id uuid,
  p_lancamento_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_lanc RECORD;
  v_valor numeric;
  v_origem RECORD;
  v_destino RECORD;
BEGIN
  -- Lock exclusivo no lançamento para evitar concorrência
  SELECT * INTO v_lanc
  FROM public.lancamentos
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não encontrado');
  END IF;

  IF v_lanc.tipo <> 'transferencia' THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Lançamento não é uma transferência');
  END IF;

  v_valor := COALESCE(v_lanc.valor, 0);

  -- IDEMPOTÊNCIA CRÍTICA: Se a transferência NÃO estiver com status 'pago', não estornar saldos de novo!
  IF v_lanc.status_pagamento <> 'pago' THEN
    RETURN jsonb_build_object(
      'sucesso', true,
      'ja_desfeito', true,
      'mensagem', 'Transferência já está pendente/desfeita. Nenhum saldo alterado.',
      'valor_restaurado', 0
    );
  END IF;

  IF v_valor > 0 THEN
    -- Lock exclusivo nas contas para evitar corrida (somente pontas CONTA;
    -- a ponta carteira é derivada e não tem coluna a restaurar)
    IF v_lanc.conta_origem_id IS NOT NULL THEN
      SELECT * INTO v_origem FROM public.contas
      WHERE id = v_lanc.conta_origem_id AND workspace_id = p_workspace_id FOR UPDATE;

      UPDATE public.contas
      SET saldo_atual = saldo_atual + v_valor,
          updated_at = NOW()
      WHERE id = v_lanc.conta_origem_id AND workspace_id = p_workspace_id;
    END IF;

    IF v_lanc.conta_destino_id IS NOT NULL THEN
      SELECT * INTO v_destino FROM public.contas
      WHERE id = v_lanc.conta_destino_id AND workspace_id = p_workspace_id FOR UPDATE;

      UPDATE public.contas
      SET saldo_atual = saldo_atual - v_valor,
          updated_at = NOW()
      WHERE id = v_lanc.conta_destino_id AND workspace_id = p_workspace_id;
    END IF;

    -- Remove movimentações
    DELETE FROM public.movimentacoes_conta
    WHERE lancamento_id = p_lancamento_id AND workspace_id = p_workspace_id;
  END IF;

  -- Atualiza o status do lançamento no banco atomicamente (mantém os slots
  -- meio_pagamento_id / meio_pagamento_destino_id para poder refazer)
  UPDATE public.lancamentos
  SET status_pagamento = 'pendente',
      data_pagamento = NULL,
      updated_at = NOW()
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

  RETURN jsonb_build_object('sucesso', true, 'valor_restaurado', v_valor);
END;
$function$;

-- ---------------------------------------------------------------------
-- 2c) excluir_transferencia_rpc — EXCLUI (soft delete) a transferência.
--     Ponta CARTEIRA: o registro sai da fórmula derivada por deleted_at +
--     status 'cancelado'; os slots ficam como histórico (auditoria).
-- ---------------------------------------------------------------------
CREATE FUNCTION public.excluir_transferencia_rpc(
  p_workspace_id uuid,
  p_lancamento_id uuid,
  p_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_lanc RECORD;
  v_valor numeric;
BEGIN
  SELECT * INTO v_lanc
  FROM public.lancamentos
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('sucesso', false, 'mensagem', 'Transferência não encontrada.');
  END IF;

  IF v_lanc.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('sucesso', true, 'ja_excluido', true);
  END IF;

  -- BLOCO B: Bloquear exclusão direta de transferência paga
  IF v_lanc.status_pagamento = 'pago' THEN
    RETURN jsonb_build_object(
      'sucesso', false,
      'bloqueio_pago', true,
      'mensagem', 'Esta transferência está paga/efetivada. Desfaça o pagamento para excluir.'
    );
  END IF;

  -- Remove movimentações (apenas pontas CONTA têm movimentação)
  DELETE FROM public.movimentacoes_conta
  WHERE lancamento_id = p_lancamento_id AND workspace_id = p_workspace_id;

  -- Soft delete (os vínculos de carteira ficam preservados como histórico)
  UPDATE public.lancamentos
  SET deleted_at = NOW(),
      status_pagamento = 'cancelado',
      updated_at = NOW()
  WHERE id = p_lancamento_id AND workspace_id = p_workspace_id;

  INSERT INTO public.auditoria_operacoes (
    workspace_id, entidade, entidade_id, acao, estado_anterior, created_by
  ) VALUES (
    p_workspace_id, 'lancamentos', p_lancamento_id, 'delete_transferencia',
    to_jsonb(v_lanc), p_user_id
  );

  RETURN jsonb_build_object('sucesso', true);
END;
$function$;

-- ---------------------------------------------------------------------
-- 3) Pós-condição auto-contida: falha a migration se a nova constraint
--    não estiver no lugar, se algum lançamento existente violá-la ou se
--    alguma das 3 RPCs não existir.
-- ---------------------------------------------------------------------
DO $pos_condicao$
DECLARE
  v_def text;
  v_violacoes int;
  v_faltando text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def
  FROM pg_constraint
  WHERE conrelid = 'public.lancamentos'::regclass
    AND conname = 'chk_transferencia_contas';

  IF v_def IS NULL THEN
    RAISE EXCEPTION 'Pós-condição falhou: constraint chk_transferencia_contas não existe';
  END IF;

  IF position('meio_pagamento_destino_id' in v_def) = 0 THEN
    RAISE EXCEPTION 'Pós-condição falhou: chk_transferencia_contas não aceita pontas carteira';
  END IF;

  SELECT count(*) INTO v_violacoes
  FROM public.lancamentos
  WHERE tipo = 'transferencia'
    AND NOT (
      (conta_origem_id IS NOT NULL AND conta_destino_id IS NOT NULL AND conta_origem_id <> conta_destino_id)
      OR (conta_origem_id IS NULL AND conta_destino_id IS NOT NULL AND meio_pagamento_id IS NOT NULL AND meio_pagamento_destino_id IS NULL)
      OR (conta_origem_id IS NOT NULL AND conta_destino_id IS NULL AND meio_pagamento_id IS NOT NULL AND meio_pagamento_destino_id IS NULL)
      OR (conta_origem_id IS NULL AND conta_destino_id IS NULL AND meio_pagamento_id IS NOT NULL AND meio_pagamento_destino_id IS NOT NULL AND meio_pagamento_id <> meio_pagamento_destino_id)
    );

  IF v_violacoes > 0 THEN
    RAISE EXCEPTION 'Pós-condição falhou: % transferência(s) existente(s) violariam a nova constraint', v_violacoes;
  END IF;

  SELECT string_agg(f, ', ') INTO v_faltando
  FROM (
    SELECT 'aplicar_saldo_transferencia_rpc' AS f
    UNION ALL SELECT 'restaurar_saldo_transferencia_rpc'
    UNION ALL SELECT 'excluir_transferencia_rpc'
  ) t
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = t.f
  );

  IF v_faltando IS NOT NULL THEN
    RAISE EXCEPTION 'Pós-condição falhou: função(ões) não recriada(s): %', v_faltando;
  END IF;
END;
$pos_condicao$;
