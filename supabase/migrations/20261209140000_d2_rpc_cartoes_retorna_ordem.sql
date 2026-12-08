-- Build D2-parte 4a — a RPC consolidada de cartões passa a RETORNAR a coluna
-- `ordem integer` (ordem manual de exibição). Sem ela, o cliente não vê a ordem
-- salva e o fallback por nome "desaparece" com a reordenação após recarregar.
-- A ordenação vigente (`order by c.ordem asc nulls last, c.nome asc`) é mantida.
-- Regra vigente de overload: DROP TOTAL de TODAS as assinaturas via pg_proc
-- (sem marcadores) + CREATE puro na MESMA migration.

do $$
declare
  v_existe boolean;
begin
  select exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'obter_cartoes_consolidado_rpc'
  ) into v_existe;
  if not v_existe then
    raise exception 'D2: obter_cartoes_consolidado_rpc não encontrada para dropar';
  end if;
end
$$;

drop function if exists public.obter_cartoes_consolidado_rpc(uuid, boolean);

create function public.obter_cartoes_consolidado_rpc(p_workspace_id uuid, p_incluir_inativos boolean default false)
returns table(id uuid, workspace_id uuid, nome text, bandeira text, dia_fechamento integer, dia_vencimento integer, limite numeric, cor text, icone text, ativo boolean, pontos_por_dolar numeric, fatura_atual numeric, total_comprometido numeric, ordem integer)
language plpgsql
security definer
set search_path = 'public', 'extensions'
as $function$
begin
  return query
  with faturas_cartao as (
    select
      f.*,
      coalesce(pg.total_pago, 0) as pago_efetivado
    from public.faturas f
    left join (
      select fatura_id, sum(valor) as total_pago
      from public.pagamentos_fatura
      where status = 'efetivado'
      group by fatura_id
    ) pg on pg.fatura_id = f.id
    where f.workspace_id = p_workspace_id
  ),
  resumo_por_cartao as (
    select
      fc.cartao_id,
      (select f2.valor_total - f2.pago_efetivado
       from faturas_cartao f2
       where f2.cartao_id = fc.cartao_id
         and (f2.valor_total - f2.pago_efetivado) > 0
       order by f2.competencia desc
       limit 1) as saldo_fatura_atual,
      sum(
        case
          when fc.status = 'paga' then 0
          else greatest(
            public.fatura_total_regra_c3(fc.workspace_id, fc.cartao_id, fc.competencia)
              - fc.pago_efetivado,
            0
          )
        end
      ) as total_comprometido
    from faturas_cartao fc
    group by fc.cartao_id
  )
  select
    c.id,
    c.workspace_id,
    c.nome,
    c.bandeira,
    c.dia_fechamento,
    c.dia_vencimento,
    c.limite,
    c.cor,
    c.icone,
    c.ativo,
    coalesce(c.pontos_por_dolar, 0.0) as pontos_por_dolar,
    coalesce(r.saldo_fatura_atual, 0.00) as fatura_atual,
    coalesce(r.total_comprometido, 0.00) as total_comprometido,
    c.ordem
  from public.cartoes c
  left join resumo_por_cartao r on r.cartao_id = c.id
  where c.workspace_id = p_workspace_id
    and c.deleted_at is null
    and (p_incluir_inativos or c.ativo)
  order by c.ordem asc nulls last, c.nome asc;
end;
$function$;

-- Pós-condição auto-contida: a assinatura vigente retorna `ordem integer` e a
-- ordenação pela coluna ordem continua presente
do $$
declare
  v_resultado text;
  v_def text;
begin
  select pg_get_function_result(p.oid) into v_resultado
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'obter_cartoes_consolidado_rpc';
  if v_resultado is null then
    raise exception 'D2: RPC consolidada de cartões não encontrada após CREATE';
  end if;
  if position('ordem integer' in lower(v_resultado)) = 0 then
    raise exception 'D2: RPC consolidada de cartões sem coluna ordem no RETURNS TABLE';
  end if;
  select pg_get_functiondef(p.oid) into v_def
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'obter_cartoes_consolidado_rpc';
  if position('c.ordem asc nulls last' in lower(v_def)) = 0 then
    raise exception 'D2: RPC consolidada de cartões sem ordenação por ordem asc nulls last';
  end if;
end
$$;
