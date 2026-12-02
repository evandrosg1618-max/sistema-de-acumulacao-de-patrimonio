import type { Fatura } from '@/types/sap'

// Item 2 (0.0.166): utilitários de competência (YYYY-MM) para o carregamento
// SOB DEMANDA do histórico de faturas em CartoesPage. Apenas utilitários de
// data — nenhuma semântica financeira.

export function deslocarCompetencia(competencia: string, deltaMeses: number): string {
  const [anoStr, mesStr] = competencia.split('-')
  let a = parseInt(anoStr, 10)
  let m = parseInt(mesStr, 10) + deltaMeses
  while (m > 12) {
    m -= 12
    a += 1
  }
  while (m < 1) {
    m += 12
    a -= 1
  }
  return `${a}-${String(m).padStart(2, '0')}`
}

export type RecorteHistoricoFaturas = {
  compInicial: string
  compFinal: string
  anterior: string | null
  proxima: string | null
}

/**
 * Faixa padrão: fatura ANTERIOR e PRÓXIMA em relação à competência em exibição.
 * `lista` são as faturas JÁ CARREGADAS do cartão (as que chegaram em buscas
 * anteriores não são refetchadas — a faixa cobre apenas o que falta).
 * `anterior`/`proxima` = competências existentes fora da faixa carregada
 * (virada de ano tratada pela aritmética de strings YYYY-MM).
 */
export function calcularFaixaPadrao(
  competenciaAtual: string,
  lista: Fatura[],
): RecorteHistoricoFaturas {
  const comps = Array.from(new Set(lista.map((f) => f.competencia))).sort()
  const anteriores = comps.filter((c) => c < competenciaAtual)
  const proximas = comps.filter((c) => c > competenciaAtual)

  const compAnterior = anteriores.length > 0 ? anteriores[anteriores.length - 1] : null
  const compProxima = proximas.length > 0 ? proximas[0] : null

  // Faixa de BUSCA [anterior..próxima] sempre inclui a competência atual
  const compInicial = deslocarCompetencia(competenciaAtual, -1)
  const compFinal = deslocarCompetencia(competenciaAtual, 1)

  return {
    compInicial,
    compFinal,
    anterior: compAnterior && compAnterior < compInicial ? compAnterior : null,
    proxima: compProxima && compProxima > compFinal ? compProxima : null,
  }
}
