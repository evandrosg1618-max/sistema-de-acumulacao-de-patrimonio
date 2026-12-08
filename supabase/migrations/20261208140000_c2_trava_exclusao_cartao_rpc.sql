-- =====================================================================
-- C2-parte 2 — Trava de exclusão de cartão NO BANCO (consistência p/
-- workspaces de terceiros: a trava nunca pode depender só da UI).
--
-- 1) verificar_pode_excluir_cartao_rpc(p_workspace_id, p_cartao_id):
--    checagem para a UI, padrão idêntico a verificar_pode_excluir_conta_rpc
--    → {pode_excluir, motivo, total_lancamentos}. Conta lançamentos com
--    deleted_at is null vinculados por cartao_id E por meio_pagamento_id
--    dos meios_pagamento tipo CARTAO do cartão.
-- 2) excluir_cartao_rpc(p_workspace_id, p_cartao_id, p_user_id):
--    exclusão efetiva (soft delete) no SERVIDOR — recusa quando houver
--    lançamentos; a checagem é refeita aqui (transacional), nunca confiando
--    na checagem prévia do cliente.
-- Arquivar/desarquivar NÃO é alterado: segue update direto do flag ativo
-- (regra mestra: arquivar não altera nenhum número).
-- =====================================================================

-- ---------- 1) Verificação (para a UI) ----------
DROP FUNCTION IF EXISTS public.verificar_pode_excluir_cartao_rpc(uuid, uuid);
CREATE FUNCTION public.verificar_pode_excluir_cartao_rpc(
  p_workspace_id uuid,
  p_cartao_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_total_lancamentos INT := 0;
BEGIN
  IF p_workspace_id IS NULL OR p_cartao_id IS NULL THEN
    RAISE EXCEPTION 'Workspace e cartão são obrigatórios.';
  END IF;

  -- Lançamentos não excluídos vinculados por cartao_id direto,
  -- OU pelo meio de pagamento CARTAO do cartão (fonte da verdade do
  -- vínculo por meio = meios_pagamento.cartao_id).
  SELECT COUNT(*) INTO v_total_lancamentos
  FROM public.lancamentos l
  WHERE l.workspace_id = p_workspace_id
    AND l.deleted_at IS NULL
    AND (
      l.cartao_id = p_cartao_id
      OR l.meio_pagamento_id IN (
        SELECT mp.id
        FROM public.meios_pagamento mp
        WHERE mp.workspace_id = p_workspace_id
          AND mp.cartao_id = p_cartao_id
      )
    );

  IF v_total_lancamentos > 0 THEN
    RETURN jsonb_build_object(
      'pode_excluir', FALSE,
      'motivo', 'Esse cartão possui lançamentos registrados. Não pode ser excluído. Deseja arquivá-lo?',
      'total_lancamentos', v_total_lancamentos
    );
  END IF;

  RETURN jsonb_build_object(
    'pode_excluir', TRUE,
    'motivo', NULL,
    'total_lancamentos', 0
  );
END;
$function$;

-- ---------- 2) Exclusão efetiva no servidor (soft delete transacional) ----------
DROP FUNCTION IF EXISTS public.excluir_cartao_rpc(uuid, uuid, uuid);
CREATE FUNCTION public.excluir_cartao_rpc(
  p_workspace_id uuid,
  p_cartao_id uuid,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_cartao RECORD;
  v_total_lancamentos INT := 0;
BEGIN
  IF p_workspace_id IS NULL OR p_cartao_id IS NULL THEN
    RAISE EXCEPTION 'Workspace e cartão são obrigatórios.';
  END IF;

  SELECT * INTO v_cartao
  FROM public.cartoes
  WHERE id = p_cartao_id
    AND workspace_id = p_workspace_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'sucesso', FALSE,
      'codigo', 'nao_encontrado',
      'mensagem', 'Cartão não encontrado neste workspace.'
    );
  END IF;

  -- TRAVA no banco: recontagem transacional (não confia na checagem do cliente).
  SELECT COUNT(*) INTO v_total_lancamentos
  FROM public.lancamentos l
  WHERE l.workspace_id = p_workspace_id
    AND l.deleted_at IS NULL
    AND (
      l.cartao_id = p_cartao_id
      OR l.meio_pagamento_id IN (
        SELECT mp.id
        FROM public.meios_pagamento mp
        WHERE mp.workspace_id = p_workspace_id
          AND mp.cartao_id = p_cartao_id
      )
    );

  IF v_total_lancamentos > 0 THEN
    RETURN jsonb_build_object(
      'sucesso', FALSE,
      'codigo', 'possui_lancamentos',
      'mensagem', 'Esse cartão possui lançamentos registrados. Não pode ser excluído. Deseja arquivá-lo?',
      'total_lancamentos', v_total_lancamentos
    );
  END IF;

  UPDATE public.cartoes
  SET deleted_at = NOW(),
      ativo = FALSE,
      updated_at = NOW()
  WHERE id = p_cartao_id
    AND workspace_id = p_workspace_id;

  UPDATE public.meios_pagamento
  SET ativo = FALSE
  WHERE workspace_id = p_workspace_id
    AND cartao_id = p_cartao_id;

  INSERT INTO public.auditoria_operacoes (
    workspace_id, entidade, entidade_id, acao, estado_anterior, created_by
  ) VALUES (
    p_workspace_id,
    'cartoes',
    p_cartao_id,
    'delete',
    to_jsonb(v_cartao),
    p_user_id
  );

  RETURN jsonb_build_object(
    'sucesso', TRUE,
    'codigo', 'excluido',
    'cartao_id', p_cartao_id
  );
END;
$function$;
