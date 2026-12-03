-- Fixar search_path das funções do schema public com proconfig NULL (search_path mutável).
-- Segurança: ALTER FUNCTION ... SET search_path = 'public, extensions' — o mesmo caminho
-- que essas funções resolvem hoje, garantindo comportamento idêntico.
-- NÃO usa DROP FUNCTION, não recria funções, não altera corpos, assinaturas, plano ou grants.

-- 1. alterar_fixo_escopo_rpc (1 assinatura)
ALTER FUNCTION public.alterar_fixo_escopo_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_escopo text, p_novo_valor numeric, p_nova_data date, p_nova_descricao text, p_novo_meio_pagamento_tipo text, p_novo_cartao_id uuid, p_novo_prazo text, p_nova_periodicidade text, p_nova_quantidade_total integer, p_nova_categoria_id uuid, p_nova_subcategoria_id uuid, p_nova_observacao text, p_user_id uuid, p_nova_conta_origem_id uuid, p_nova_conta_destino_id uuid, p_pago_primeira boolean) SET search_path = public, extensions;

-- 2. aplicar_saldo_transferencia_rpc
ALTER FUNCTION public.aplicar_saldo_transferencia_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 3. arquivar_categoria_rpc
ALTER FUNCTION public.arquivar_categoria_rpc(p_workspace_id uuid, p_categoria_id uuid, p_arquivar boolean, p_arquivar_subcategorias boolean, p_user_id uuid) SET search_path = public, extensions;

-- 4. arquivar_subcategoria_rpc
ALTER FUNCTION public.arquivar_subcategoria_rpc(p_workspace_id uuid, p_subcategoria_id uuid, p_arquivar boolean, p_user_id uuid) SET search_path = public, extensions;

-- 5. atualizar_fechamento_cartao_rpc
ALTER FUNCTION public.atualizar_fechamento_cartao_rpc(p_workspace_id uuid, p_cartao_id uuid, p_novo_dia_fechamento integer, p_novo_dia_vencimento integer, p_user_id uuid) SET search_path = public, extensions;

-- 6. avancar_data_periodicidade
ALTER FUNCTION public.avancar_data_periodicidade(p_data date, p_periodicidade text, p_passos integer) SET search_path = public, extensions;

-- 7. calcular_competencia_cartao (2 assinaturas / sobrecargas)
ALTER FUNCTION public.calcular_competencia_cartao(p_data date, p_dia_fechamento integer) SET search_path = public, extensions;
ALTER FUNCTION public.calcular_competencia_cartao(p_data date, p_dia_fechamento integer, p_dia_vencimento integer) SET search_path = public, extensions;

-- 8. calcular_limite_projecao_fixo
ALTER FUNCTION public.calcular_limite_projecao_fixo(p_data_inicio date) SET search_path = public, extensions;

-- 9. calcular_meta_poupanca_rpc
ALTER FUNCTION public.calcular_meta_poupanca_rpc(p_workspace_id uuid, p_competencia text, p_subcategorias_ids uuid[], p_percentual_minimo numeric) SET search_path = public, extensions;

-- 10. calcular_regime_competencia_integral_rpc
ALTER FUNCTION public.calcular_regime_competencia_integral_rpc(p_workspace_id uuid, p_data_inicio date, p_data_fim date) SET search_path = public, extensions;

-- 11. converter_regime_lancamento_rpc (2 assinaturas / sobrecargas)
ALTER FUNCTION public.converter_regime_lancamento_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_novo_regime text, p_nova_descricao text, p_novo_valor numeric, p_nova_data date, p_novo_meio_pagamento text, p_nova_conta_origem uuid, p_nova_conta_destino uuid, p_novo_cartao_id uuid, p_nova_categoria_id uuid, p_nova_subcategoria_id uuid, p_nova_observacao text, p_nova_quantidade_parcelas integer, p_novo_prazo text, p_nova_periodicidade text, p_novo_total_ocorrencias integer, p_pago_primeira boolean, p_user_id uuid) SET search_path = public, extensions;
ALTER FUNCTION public.converter_regime_lancamento_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_novo_regime text, p_nova_descricao text, p_novo_valor numeric, p_nova_data date, p_novo_meio_pagamento text, p_nova_conta_origem uuid, p_nova_conta_destino uuid, p_novo_cartao_id uuid, p_nova_categoria_id uuid, p_nova_subcategoria_id uuid, p_nova_observacao text, p_nova_quantidade_parcelas integer, p_novo_prazo text, p_nova_periodicidade text, p_novo_total_ocorrencias integer, p_user_id uuid) SET search_path = public, extensions;

-- 12. copiar_limites_periodo_anterior_rpc
ALTER FUNCTION public.copiar_limites_periodo_anterior_rpc(p_workspace_id uuid, p_competencia_origem text, p_competencia_destino text, p_user_id uuid) SET search_path = public, extensions;

-- 13. criar_serie_fixa_rpc
ALTER FUNCTION public.criar_serie_fixa_rpc(p_workspace_id uuid, p_tipo text, p_descricao text, p_valor numeric, p_data_inicio date, p_prazo text, p_periodicidade text, p_quantidade_total integer, p_meio_pagamento_tipo text, p_conta_origem_id uuid, p_conta_destino_id uuid, p_cartao_id uuid, p_categoria_id uuid, p_subcategoria_id uuid, p_observacao text, p_pago_primeira boolean, p_user_id uuid) SET search_path = public, extensions;

-- 14. editar_ajuste_saldo_rpc
ALTER FUNCTION public.editar_ajuste_saldo_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_novo_saldo_real numeric, p_data date, p_observacao text, p_user_id uuid) SET search_path = public, extensions;

-- 15. estornar_ajuste_saldo_rpc
ALTER FUNCTION public.estornar_ajuste_saldo_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 16. estornar_fatura_rpc
ALTER FUNCTION public.estornar_fatura_rpc(p_workspace_id uuid, p_fatura_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 17. excluir_ajuste_saldo_rpc
ALTER FUNCTION public.excluir_ajuste_saldo_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 18. excluir_fixo_escopo_rpc
ALTER FUNCTION public.excluir_fixo_escopo_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_escopo text, p_user_id uuid) SET search_path = public, extensions;

-- 19. excluir_lancamento_parcelado_rpc
ALTER FUNCTION public.excluir_lancamento_parcelado_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 20. excluir_subcategoria_rpc
ALTER FUNCTION public.excluir_subcategoria_rpc(p_workspace_id uuid, p_subcategoria_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 21. excluir_transferencia_rpc
ALTER FUNCTION public.excluir_transferencia_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 22. executar_bateria_testes_e_f_g_h_rpc
ALTER FUNCTION public.executar_bateria_testes_e_f_g_h_rpc(p_workspace_id uuid) SET search_path = public, extensions;

-- 23. fatura_total_regra_c3
ALTER FUNCTION public.fatura_total_regra_c3(p_workspace_id uuid, p_cartao_id uuid, p_competencia text) SET search_path = public, extensions;

-- 24. gravar_limite_subcategoria_rpc
ALTER FUNCTION public.gravar_limite_subcategoria_rpc(p_workspace_id uuid, p_subcategoria_id uuid, p_competencia text, p_limite numeric, p_user_id uuid) SET search_path = public, extensions;

-- 25. gravar_meta_poupanca_rpc
ALTER FUNCTION public.gravar_meta_poupanca_rpc(p_workspace_id uuid, p_competencia text, p_meta_poupanca numeric, p_percentual_minimo numeric, p_subcategorias_selecionadas jsonb, p_user_id uuid) SET search_path = public, extensions;

-- 26. handle_new_user (trigger on_auth_user_created em auth.users aponta para esta função — ALTER não a dropa)
ALTER FUNCTION public.handle_new_user() SET search_path = public, extensions;

-- 27. is_admin_of_workspace
ALTER FUNCTION public.is_admin_of_workspace(ws_id uuid) SET search_path = public, extensions;

-- 28. is_member_of_workspace
ALTER FUNCTION public.is_member_of_workspace(ws_id uuid) SET search_path = public, extensions;

-- 29. materializar_fixos_pendentes_rpc
ALTER FUNCTION public.materializar_fixos_pendentes_rpc(p_workspace_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 30. obter_cartoes_consolidado_rpc
ALTER FUNCTION public.obter_cartoes_consolidado_rpc(p_workspace_id uuid, p_incluir_inativos boolean) SET search_path = public, extensions;

-- 31. obter_orcamento_consolidado_rpc
ALTER FUNCTION public.obter_orcamento_consolidado_rpc(p_workspace_id uuid, p_competencia text) SET search_path = public, extensions;

-- 32. obter_status_serie_fixa_rpc
ALTER FUNCTION public.obter_status_serie_fixa_rpc(p_workspace_id uuid, p_lancamento_id uuid) SET search_path = public, extensions;

-- 33. pagar_fatura_rpc
ALTER FUNCTION public.pagar_fatura_rpc(p_workspace_id uuid, p_fatura_id uuid, p_conta_id uuid, p_valor numeric, p_data_pagamento date, p_user_id uuid) SET search_path = public, extensions;

-- 34. recalcular_fatura_rpc
ALTER FUNCTION public.recalcular_fatura_rpc(p_workspace_id uuid, p_cartao_id uuid, p_competencia text) SET search_path = public, extensions;

-- 35. reconciliar_saldos_contas_rpc
ALTER FUNCTION public.reconciliar_saldos_contas_rpc(p_workspace_id uuid) SET search_path = public, extensions;

-- 36. regenerar_parcelas_lancamento (3 assinaturas / sobrecargas)
ALTER FUNCTION public.regenerar_parcelas_lancamento(p_workspace_id uuid, p_lancamento_id uuid, p_novo_valor numeric, p_nova_data date, p_nova_quantidade_parcelas integer, p_nova_descricao text, p_categoria_id uuid, p_subcategoria_id uuid, p_observacao text, p_user_id uuid) SET search_path = public, extensions;
ALTER FUNCTION public.regenerar_parcelas_lancamento(p_workspace_id uuid, p_lancamento_id uuid, p_novo_valor numeric, p_nova_data date, p_nova_quantidade_parcelas integer, p_nova_descricao text, p_categoria_id uuid, p_subcategoria_id uuid, p_observacao text, p_user_id uuid, p_novo_cartao_id uuid) SET search_path = public, extensions;
ALTER FUNCTION public.regenerar_parcelas_lancamento(p_workspace_id uuid, p_lancamento_id uuid, p_novo_valor numeric, p_nova_data date, p_nova_quantidade_parcelas integer, p_nova_descricao text, p_categoria_id uuid, p_subcategoria_id uuid, p_novo_cartao_id uuid, p_nova_observacao text, p_novo_valor_proprio numeric, p_novo_valor_terceiros numeric, p_modalidade_saida text) SET search_path = public, extensions;

-- 37. registrar_ajuste_saldo_rpc
ALTER FUNCTION public.registrar_ajuste_saldo_rpc(p_workspace_id uuid, p_conta_id uuid, p_saldo_real numeric, p_data date, p_observacao text, p_user_id uuid) SET search_path = public, extensions;

-- 38. renovar_projecao_fixo_rpc
ALTER FUNCTION public.renovar_projecao_fixo_rpc(p_workspace_id uuid, p_serie_id uuid, p_novo_valor numeric, p_nova_data_base date, p_nova_categoria_id uuid, p_user_id uuid) SET search_path = public, extensions;

-- 39. restaurar_saldo_transferencia_rpc
ALTER FUNCTION public.restaurar_saldo_transferencia_rpc(p_workspace_id uuid, p_lancamento_id uuid) SET search_path = public, extensions;

-- 40. resumo_fatura
ALTER FUNCTION public.resumo_fatura(p_workspace_id uuid, p_cartao_id uuid, p_competencia text) SET search_path = public, extensions;

-- 41. somar_meses_competencia
ALTER FUNCTION public.somar_meses_competencia(p_competencia text, p_meses integer) SET search_path = public, extensions;

-- 42. toggle_pago_lancamento_rpc
ALTER FUNCTION public.toggle_pago_lancamento_rpc(p_workspace_id uuid, p_lancamento_id uuid, p_pago boolean, p_user_id uuid) SET search_path = public, extensions;

-- 43. unaccent, unaccent_init e unaccent_lexize NÃO foram alteradas: são funções da
-- extensão unaccent (owner = supabase_admin) e o ALTER falha com "must be owner of
-- function public.unaccent". Sem CASCADE permitido — permanecem como estão.

-- 46. verificar_pode_desativar_cartao_rpc
ALTER FUNCTION public.verificar_pode_desativar_cartao_rpc(p_workspace_id uuid, p_cartao_id uuid) SET search_path = public, extensions;

-- 47. verificar_pode_excluir_categoria_rpc
ALTER FUNCTION public.verificar_pode_excluir_categoria_rpc(p_workspace_id uuid, p_categoria_id uuid) SET search_path = public, extensions;

-- 48. verificar_pode_excluir_conta_rpc
ALTER FUNCTION public.verificar_pode_excluir_conta_rpc(p_workspace_id uuid, p_conta_id uuid) SET search_path = public, extensions;

-- 49. verificar_pode_excluir_subcategoria_rpc
ALTER FUNCTION public.verificar_pode_excluir_subcategoria_rpc(p_workspace_id uuid, p_subcategoria_id uuid) SET search_path = public, extensions;
