-- Build B2 (0.0.202) — Carteiras: ícone, cor e valor inicial
-- Adiciona a meios_pagamento (tipo DINHEIRO) os mesmos atributos visuais que
-- contas/cartoes já têm (cor/icone) e o valor inicial do dinheiro em espécie.
-- Enxuta: só colunas; sem mudança de dados além do default de cor.

alter table public.meios_pagamento
  add column if not exists icone text,
  add column if not exists cor text default '#10B981',
  add column if not exists valor_inicial numeric not null default 0;

comment on column public.meios_pagamento.icone is 'Build B2: id do ícone ou logo institucional da carteira (padrão vazio = ícone padrão Wallet)';
comment on column public.meios_pagamento.cor is 'Build B2: cor hex do círculo da carteira (default verde esmeralda do dinheiro em espécie)';
comment on column public.meios_pagamento.valor_inicial is 'Build B2: valor inicial do dinheiro em espécie da carteira, somado ao saldo derivado de lançamentos';

-- Carteiras existentes ganham a cor padrão (novas já nascem com o default).
update public.meios_pagamento set cor = '#10B981' where tipo = 'DINHEIRO' and cor is null;
