import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'

/**
 * D2-parte 4b — rolagem estável nos menus (estilo Organizze).
 *
 * - SALVAR: durante toda a vida da rota, a posição do scroll (window.scrollY)
 *   é gravada em sessionStorage com chave por rota. A gravação é throttled
 *   (~200ms) e também acontece no pagehide — assim o F5 guarda a última
 *   posição exata, mesmo que o throttle esteja no meio do intervalo.
 * - RESTAURAR: assim que o componente é montado, um loop curto tenta
 *   restaurar window.scrollY à posição salva. O loop cobre o atraso natural
 *   do carregamento de dados ( skeletons/listas condicionais): enquanto a
 *   página é mais curta que a posição salva, o scroll fica preso (clamped) e
 *   o loop re-tenta, até a página crescer ou o tempo esgotar.
 * - LIMPAR: ao sair da rota, o registro só é apagado se a saída NÃO for
 *   recarga (performance.navigation.type legado / PerformanceNavigationTiming
 *   !== 'reload'); se for reload, mantém para a remontagem em seguida.
 * - Sem rolagem forçada durante a sessão: só restaura na remontagem da rota.
 */

const PREFIXO = 'arkad-scroll:'

function chaveDaRota(pathname: string): string {
  return `${PREFIXO}${pathname}`
}

function tipoNavegacaoAtual(): string | null {
  const entries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[] | []
  return entries.length > 0 ? entries[0].type : null
}

type Params = {
  /** Dados essenciais já carregados (quando informado, restaura só depois). */
  pronto?: boolean
}

export function useScrollRestauracaoMenu({ pronto = true }: Params = {}): void {
  const location = useLocation()
  const chave = chaveDaRota(location.pathname)
  const prontoRef = useRef(pronto)
  prontoRef.current = pronto

  // SALVAR — listener global de scroll com throttle, ativo enquanto a rota
  // existe (o efeito re-cria o listener se a rota mudar, mas o hook é usado
  // 1× por página, então na prática é o ciclo de vida da rota).
  useEffect(() => {
    let ultimaGravacao = 0
    let timer: number | null = null

    const gravar = () => {
      ultimaGravacao = Date.now()
      try {
        sessionStorage.setItem(chave, String(Math.max(0, window.scrollY)))
      } catch {
        /* sessionStorage indisponível — ignora */
      }
    }

    const aoRolar = () => {
      if (Date.now() - ultimaGravacao < 200) {
        if (timer == null) {
          timer = window.setTimeout(() => {
            timer = null
            gravar()
          }, 200)
        }
        return
      }
      gravar()
    }

    const aoEsconder = () => gravar() // pagehide: F5 guarda a posição exata

    window.addEventListener('scroll', aoRolar, { passive: true })
    window.addEventListener('pagehide', aoEsconder)
    return () => {
      window.removeEventListener('scroll', aoRolar)
      window.removeEventListener('pagehide', aoEsconder)
      if (timer != null) window.clearTimeout(timer)
    }
  }, [chave])

  // RESTAURAR — uma vez por montagem da rota (ref para não re-executar).
  const restaurouRef = useRef(false)
  useEffect(() => {
    if (restaurouRef.current) return
    if (!prontoRef.current) return // espera os dados essenciais carregarem
    restaurouRef.current = true

    try {
      const bruto = sessionStorage.getItem(chave)
      if (!bruto) return
      const alvo = Number(bruto)
      if (!Number.isFinite(alvo) || alvo <= 0) return

      // Loop de acomodação: a página pode ainda ser curta (listas carregando).
      // Enquanto estiver, o scroll fica no máximo possível; re-tenta até a
      // página crescer (ou o tempo esgotar). Sem animação — salto seco, para
      // o usuário parecer que nunca saiu do lugar.
      const inicio = Date.now()
      const PASSO_MS = 120
      const TEMPO_LIMITE_MS = 3000
      const tentar = () => {
        const maximo = document.documentElement.scrollHeight - window.innerHeight
        const destino = Math.min(alvo, maximo)
        window.scrollTo(0, destino)
        if (destino < alvo && Date.now() - inicio < TEMPO_LIMITE_MS) {
          window.setTimeout(tentar, PASSO_MS)
        }
      }
      tentar()
    } catch {
      /* sessionStorage indisponível — ignora */
    }
  }, [pronto, chave])

  // LIMPAR — na saída da rota (unmount), apaga o registro, a menos que a
  // navegação em curso seja uma recarga (reload): nesse caso o registro fica
  // para a remontagem que segue o F5.
  useEffect(() => {
    return () => {
      if (tipoNavegacaoAtual() === 'reload') return // F5: mantém para remontar
      try {
        sessionStorage.removeItem(chave)
      } catch {
        /* ignore */
      }
    }
  }, [chave])
}
