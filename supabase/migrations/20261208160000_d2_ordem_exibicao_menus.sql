-- Build D2 — Ordem de exibição nos menus Contas / Carteiras / Cartões e na
-- Página Inicial. Coluna `ordem integer` (nullable) nas 3 tabelas; RLS intocada
-- (as policies vigentes já cobrem as colunas novas). Ordenação exibida passa a
-- ser `ordem ASC NULLS LAST` com fallback ao critério anterior.
-- Backfill: preserva a ordem de exibição atual de cada tela
--   - contas:        nome ASC
--   - cartoes:       nome ASC
--   - meios_pagamento (carteiras DINHEIRO): created_at ASC

alter table public.contas
  add column if not exists ordem integer;
alter table public.cartoes
  add column if not exists ordem integer;
alter table public.meios_pagamento
  add column if not exists ordem integer;

comment on column public.contas.ordem is
  'D2: ordem manual de exibição nos menus e na Página Inicial (ASC, nulls por último)';
comment on column public.cartoes.ordem is
  'D2: ordem manual de exibição nos menus e na Página Inicial (ASC, nulls por último)';
comment on column public.meios_pagamento.ordem is
  'D2: ordem manual de exibição das carteiras (menus e Página Inicial, ASC, nulls por último)';

-- Backfill preservando a ordem atual de exibição (critério vigente de cada tela),
-- por workspace, só em linhas que ainda não tenham ordem definida.
with ranqueadas as (
  select id, row_number() over (partition by workspace_id order by nome asc) as rn
  from public.contas
  where ordem is null
)
update public.contas c
set ordem = r.rn
from ranqueadas r
where c.id = r.id;

with ranqueadas as (
  select id, row_number() over (partition by workspace_id order by nome asc) as rn
  from public.cartoes
  where ordem is null
)
update public.cartoes c
set ordem = r.rn
from ranqueadas r
where c.id = r.id;

with ranqueadas as (
  select id, row_number() over (partition by workspace_id order by created_at asc) as rn
  from public.meios_pagamento
  where tipo = 'DINHEIRO' and ordem is null
)
update public.meios_pagamento m
set ordem = r.rn
from ranqueadas r
where m.id = r.id;

-- Pós-condição: coluna existe nas 3 tabelas
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'contas' and column_name = 'ordem')
  or not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'cartoes' and column_name = 'ordem')
  or not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'meios_pagamento' and column_name = 'ordem') then
    raise exception 'D2: coluna ordem não criada em contas/cartoes/meios_pagamento';
  end if;
end
$$;
