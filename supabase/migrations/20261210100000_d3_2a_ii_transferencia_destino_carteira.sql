-- D3-parte 2a-ii: ponta destino de transferência carteira↔carteira.
-- Semântica de slots (fixada):
--   origem carteira      -> lancamentos.meio_pagamento_id = carteira de origem
--   só destino carteira  -> lancamentos.meio_pagamento_id = carteira de destino
--   ambas as carteiras   -> meio_pagamento_id = origem, meio_pagamento_destino_id = destino
-- Saldo de carteira é derivado (listDinheiroComSaldo); nenhuma coluna de saldo.
-- Nenhuma função é alterada nesta migration.

ALTER TABLE public.lancamentos
  ADD COLUMN IF NOT EXISTS meio_pagamento_destino_id uuid
  REFERENCES public.meios_pagamento(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_lancamentos_meio_pagamento_destino_id
  ON public.lancamentos (meio_pagamento_destino_id)
  WHERE meio_pagamento_destino_id IS NOT NULL;
