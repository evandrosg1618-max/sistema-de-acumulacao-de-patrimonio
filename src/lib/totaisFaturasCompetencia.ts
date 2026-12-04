// Build C — helper COMPARTILHADO Início ⇄ Cartões.
// Fonte única: resumo por cartão da competência
// (faturaService.getResumoFaturaCompetencia), o mesmo objeto usado pelas duas
// telas. Nenhuma tela calcula mais isso por conta própria.

export type ResumoFaturaCompetencia = {
  status?: string
  statusExibicao?: string
  totalPago?: number | null
  saldoDevedor?: number | null
  valor_total?: number | null
  [k: string]: unknown
}

// Totais "Total pago" / "Total a pagar" da competência do título:
// - "Total pago" soma totalPago das faturas com status Paga;
// - "Total a pagar" soma o saldoDevedor das pendentes (aberta/fechada/
//   pago_parcial), herdando a regra homologada de pendência parcial.
// Recarrega junto com a página (pagar/estornar atualizam o resumo).
export function calcularTotaisFaturasCompetencia(
  cartoes: { id: string }[],
  resumosFatura: Record<string, ResumoFaturaCompetencia | undefined>,
): { totalPago: number; totalAPagar: number } {
  const totalPago = cartoes.reduce((acc, c) => {
    const r = resumosFatura[c.id]
    if (!r || r.status !== 'paga') return acc
    return acc + Number(r.totalPago ?? 0)
  }, 0)
  const totalAPagar = cartoes.reduce((acc, c) => {
    const r = resumosFatura[c.id]
    if (!r || r.status === 'paga') return acc
    return acc + Number(r.saldoDevedor ?? 0)
  }, 0)
  return { totalPago, totalAPagar }
}

// Build C (reparo) — assinatura ÚNICA usada pelas duas telas:
// somarTotaisFaturas(resumos) → { totalPago, totalAPagar }.
// - Aceita um objeto por cartão { [cartaoId]: resumo } (CartoesPage) OU a tupla
//   (cartoes, resumosFatura) usada no Início; centraliza a MESMA regra sem
//   duplicar cálculo.
// - "Total pago" soma totalPago das faturas PAGAS (status dinâmico "paga",
//   incluindo a variante statusExibicao "Paga");
// - "Total a pagar" soma o saldoDevedor das pendentes (aberta/fechada/
//   pago_parcial), herdando a regra homologada de pendência parcial.
export function somarTotaisFaturas(
  resumosOuCartoes: Record<string, any> | { id: string }[],
  resumosFatura?: Record<string, any>,
): { totalPago: number; totalAPagar: number } {
  const pares: any[] = []
  if (Array.isArray(resumosOuCartoes)) {
    const listaCartoes = resumosOuCartoes as { id: string }[]
    const mapa = resumosFatura ?? {}
    for (const c of listaCartoes) {
      const r = mapa[c.id]
      if (r) pares.push(r)
    }
  } else {
    const mapa = resumosOuCartoes as Record<string, any>
    for (const id of Object.keys(mapa)) {
      const r = mapa[id]
      if (r) pares.push(r)
    }
  }

  let totalPago = 0
  let totalAPagar = 0
  for (const r of pares) {
    const statusPaga = r.status === 'paga' || r.statusExibicao === 'Paga'
    if (statusPaga) {
      totalPago += Number(r.totalPago ?? 0)
    } else {
      totalAPagar += Number(r.saldoDevedor ?? 0)
    }
  }
  return { totalPago, totalAPagar }
}

// Valor exibido por cartão na competência — CAUSA do zero em faturas pagas no
// Início: a linha exibia saldoDevedor para TODOS os status, e uma fatura Paga
// tem saldoDevedor = 0. Correção na origem: fatura Paga mostra o valor
// EFETIVAMENTE pago (totalPago); demais statuses mostram o saldo pendente.
// O status Paga é preservado (badge continua vindo do resumo).
export function valorFaturaExibido(
  resumo: ResumoFaturaCompetencia | undefined,
  fallback = 0,
): number {
  if (!resumo) return fallback
  if (resumo.status === 'paga') {
    const pago = Number(resumo.totalPago ?? 0)
    return pago > 0 ? pago : fallback
  }
  const dev = Number(resumo.saldoDevedor ?? 0)
  return dev > 0 ? dev : fallback
}
