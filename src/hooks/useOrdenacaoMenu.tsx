import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { supabase } from '@/lib/supabase/client'

const db = supabase as any

/**
 * Build D2 — utilitários de ordenação manual dos menus Contas / Carteiras /
 * Cartões (e Página Inicial). Sem RPC: persistência por updates diretos nas
 * tabelas, sempre com escopo por workspace.
 */

export type ItemComOrdem = {
  id: string
  ordem?: number | null
  nome?: string
}

/** Ordenação exibida: ordem ASC, nulls por último, empate por nome. */
export function ordenarPorOrdem<T extends ItemComOrdem>(lista: T[]): T[] {
  return [...lista].sort((a, b) => {
    const oa = a.ordem ?? Number.POSITIVE_INFINITY
    const ob = b.ordem ?? Number.POSITIVE_INFINITY
    if (oa !== ob) return oa - ob
    return (a.nome || '').localeCompare(b.nome || '', 'pt-BR')
  })
}

/** Atribui ordem inicial (fim da lista) a um registro novo do workspace. */
async function proximaOrdem(tabela: 'contas' | 'cartoes' | 'meios_pagamento', workspaceId: string) {
  const { data, error } = await db
    .from(tabela)
    .select('ordem')
    .eq('workspace_id', workspaceId)
    .order('ordem', { ascending: false, nullsFirst: false })
    .limit(1)
  if (error) throw error
  const maior = data && data.length > 0 ? Number(data[0].ordem ?? 0) : 0
  return maior + 1
}

/** Tabelas de destino que possuem a coluna updated_at (meios_pagamento não tem). */
const TABELAS_COM_UPDATED_AT = new Set(['contas', 'cartoes'])

/**
 * Persiste a nova posição: escreve `ordem` em cada registro da lista na ordem
 * informada (updates diretos, 1 por item, escopo por workspace). Ítens que não
 * vieram na lista (ex.: inseridos por outro caminho) ficam com nulls por último.
 */
async function persistirOrdem(
  tabela: 'contas' | 'cartoes' | 'meios_pagamento',
  workspaceId: string,
  idsEmOrdem: string[],
): Promise<void> {
  // D2-parte 4a: meios_pagamento NÃO tem updated_at — enviar a coluna para ela
  // fazia TODO update falhar silenciosamente (bug confirmado no banco vivo).
  const enviarUpdatedAt = TABELAS_COM_UPDATED_AT.has(tabela)
  const updates = idsEmOrdem.map((id, indice) =>
    db
      .from(tabela)
      .update(
        enviarUpdatedAt
          ? { ordem: indice + 1, updated_at: new Date().toISOString() }
          : { ordem: indice + 1 },
      )
      .eq('id', id)
      .eq('workspace_id', workspaceId),
  )
  const resultados = await Promise.all(updates)
  const falha = resultados.find((r) => r.error)
  if (falha?.error) throw falha.error
}

/** Preenche ordem de registro criado sem ordem (contas/carteiras/cartões). */
export async function garantirOrdemInicial(
  tabela: 'contas' | 'cartoes' | 'meios_pagamento',
  workspaceId: string,
  id: string,
): Promise<void> {
  const ordem = await proximaOrdem(tabela, workspaceId)
  const enviarUpdatedAt = TABELAS_COM_UPDATED_AT.has(tabela)
  const { error } = await db
    .from(tabela)
    .update(enviarUpdatedAt ? { ordem, updated_at: new Date().toISOString() } : { ordem })
    .eq('id', id)
    .eq('workspace_id', workspaceId)
  if (error) throw error
}

type UseOrdenacaoMenuParams<T> = {
  tabela: 'contas' | 'cartoes' | 'meios_pagamento'
  workspaceId?: string
  lista: T[]
  /**
   * D2-parte 4b — obsoleto para recarregar: ao soltar, a ordem LOCAL já é a
   * exibida (nada recarrega, a tela fica estática). Mantido por compatibilidade;
   * nenhum chamador deve mais usá-lo para refetch.
   */
  onPersistido?: (idsEmOrdem: string[]) => void | Promise<void>
}

const LIMIAR_MOVIMENTO = 6 // px — abaixo disso é clique, não arraste (mouse)
const ATRASO_SEGURAR_TOQUE = 280 // ms — no toque, "segurar e arrastar"
const LIMIAR_CANCELAMENTO_TOQUE = 12 // px — movimento antes de armar = rolagem

/** Elementos internos da linha que conservam seu próprio clique (não aramam arraste). */
const SELETOR_INTERATIVO = 'button, a, input, select, textarea, label, [role="button"]'

/**
 * D2-parte 3 — arraste estilo Organizze pelo CARD INTEIRO da linha (sem handle):
 * - Desktop (mouse): pointerdown em qualquer lugar da linha arma a tentativa; o
 *   arraste só ativa após ~6px de movimento (clique simples continua navegando).
 *   Durante o arraste, a troca de posição acontece ao pairar sobre a LINHA de
 *   destino inteira (elementFromPoint + atributo data-ordem-id na linha), com a
 *   linha alvo destacada (`alvoId`).
 * - Toque: "segurar e arrastar" — o arraste arma após ~280ms parado; movimento
 *   maior que ~12px antes disso é rolagem (cancela a tentativa). Depois de
 *   armado, o touchmove recebe preventDefault e a página não rola; o menu de
 *   contexto do toque (long-press) é suprimido durante a tentativa.
 * - O clique de navegação disparado logo após um arraste é suprimido (flag
 *   "arrastou" consumida no click); o clique seguinte volta a navegar. A flag é
 *   zerada em TODO pointerdown (inclusive sobre botões internos), então nunca
 *   engole um clique legítimo posterior.
 * A persistência (soltar → salvar) permanece por updates diretos por workspace.
 */
export function useOrdenacaoMenu<T extends ItemComOrdem>({
  tabela,
  workspaceId,
  lista,
  onPersistido,
}: UseOrdenacaoMenuParams<T>) {
  const [ordemLocal, setOrdemLocal] = useState<T[]>([])
  const [arrastandoId, setArrastandoId] = useState<string | null>(null)
  const [alvoId, setAlvoId] = useState<string | null>(null)
  const [salvandoOrdem, setSalvandoOrdem] = useState(false)
  const listaAssinatura = lista.map((i) => i.id).join('|')
  const ordemLocalRef = useRef(ordemLocal)
  ordemLocalRef.current = ordemLocal
  // CF1-b — conteúdo da lista mudou (ex.: saldo_atual após ajuste de saldo)
  // mesmo com os MESMOS ids: a listaAssinatura (abaixo) não muda, o efeito de
  // ressincronização não roda e ordemLocal fica com objetos VELHOS — os cards
  // mostravam o saldo antigo até o F5 (consolidado atualizava, card não).
  // Correção: quando a ordem local já está ativa, re-mapeia cada item para o
  // objeto FRESCO da lista — preservando JUNTAS as duas coisas: conteúdo fresco
  // E a ordem LOCAL do arraste (o re-map da 0.0.254 copiava o objeto inteiro,
  // inclusive a `ordem` VELHA do banco — a escrita do soltar é em background e
  // nada recarrega — e `listaExibida` ordena por `ordem`, revertendo o arraste:
  // regressão CF1-c). Sem arraste em curso a fonte é a lista inteira mesmo.
  const conteudoAssinatura = lista.map((i) => `${i.id}:${JSON.stringify(i)}`).join('|')
  useEffect(() => {
    if (arrastandoId || ordemLocal.length === 0) return
    setOrdemLocal((atual) =>
      atual.map((it) => {
        const fresco = lista.find((l) => l.id === it.id)
        // A `ordem` do item local (renumerada ao soltar o arraste) SEMPRE vence:
        // só o conteúdo é atualizado com o objeto fresco.
        return fresco && fresco !== it ? { ...fresco, ordem: it.ordem } : it
      }),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conteudoAssinatura, arrastandoId])

  // Estado da sessão de arraste em curso (refs: leitura estável nos handlers).
  const idRef = useRef<string | null>(null)
  const armadoRef = useRef(false) // arraste efetivamente ativo?
  const inicioRef = useRef({ x: 0, y: 0 })
  const ponteiroRef = useRef<number | null>(null)
  const toqueRef = useRef(false)
  const timerSegurarRef = useRef<number | null>(null)
  const cliqueSuprimidoRef = useRef(false)
  const idsAntesRef = useRef<string | null>(null)

  // A lista externa (carregada do banco) alimenta a ordem local — já ORDENADA,
  // para que o reposicionamento local seja a fonte da ordem exibida. A ordem
  // manual em curso (durante o arraste) não é sobrescrita.
  useEffect(() => {
    if (!arrastandoId) {
      setOrdemLocal(ordenarPorOrdem(lista))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listaAssinatura])

  const limparTimerSegurar = useCallback(() => {
    if (timerSegurarRef.current != null) {
      window.clearTimeout(timerSegurarRef.current)
      timerSegurarRef.current = null
    }
  }, [])

  /**
   * Mover o item `id` para a posição do item `idDestino`. Renumera `ordem` de
   * TODOS os itens pela nova posição do array — sem isso a reordenação visual
   * seria cancelada pelo sort subsequente por `ordem` (bug da 0.0.226, em que
   * "arrastar não funcionava" em nenhum menu).
   */
  const moverAte = useCallback((id: string, idDestino: string) => {
    setOrdemLocal((atual) => {
      const origem = atual.findIndex((i) => i.id === id)
      const destino = atual.findIndex((i) => i.id === idDestino)
      if (origem < 0 || destino < 0 || origem === destino) return atual
      const copia = [...atual]
      const [item] = copia.splice(origem, 1)
      copia.splice(destino, 0, item)
      return copia.map((it, indice) =>
        it.ordem === indice + 1 ? it : { ...it, ordem: indice + 1 },
      )
    })
  }, [])

  /** Linha sob o ponto informado (as linhas carregam data-ordem-id). */
  const linhaNoPonto = useCallback((x: number, y: number): string | null => {
    const alvo = document.elementFromPoint(x, y) as HTMLElement | null
    const linha = alvo?.closest('[data-ordem-id]') as HTMLElement | null
    return linha?.dataset.ordemId ?? null
  }, [])

  const armarArraste = useCallback(() => {
    if (armadoRef.current || idRef.current == null) return
    armadoRef.current = true
    // Após um arraste, o clique sintetizado sobre a linha é suprimido uma vez.
    cliqueSuprimidoRef.current = true
    idsAntesRef.current = ordemLocalRef.current.map((i) => i.id).join('|')
    document.body.style.userSelect = 'none'
    setArrastandoId(idRef.current)
  }, [])

  const cancelarTentativa = useCallback(() => {
    limparTimerSegurar()
    idRef.current = null
    armadoRef.current = false
    ponteiroRef.current = null
    document.body.style.userSelect = ''
    setArrastandoId(null)
    setAlvoId(null)
  }, [limparTimerSegurar])

  const comecarTentativaArraste = useCallback(
    (id: string, ev: React.PointerEvent) => {
      if (ev.button != null && ev.button !== 0) return // só botão principal
      // Um gesto novo começa: o clique anterior (de um arraste antigo) já passou.
      // Zerado ANTES do teste de elemento interativo, para nunca engolir o
      // clique de um botão interno logo após um arraste.
      cliqueSuprimidoRef.current = false
      idRef.current = id
      armadoRef.current = false
      toqueRef.current = ev.pointerType !== 'mouse'
      ponteiroRef.current = ev.pointerId
      inicioRef.current = { x: ev.clientX, y: ev.clientY }
      limparTimerSegurar()
      if (toqueRef.current) {
        // Toque: "segurar e arrastar" — sem segurar, o gesto é rolagem/clique.
        timerSegurarRef.current = window.setTimeout(() => {
          timerSegurarRef.current = null
          armarArraste()
        }, ATRASO_SEGURAR_TOQUE)
      }
    },
    [armarArraste, limparTimerSegurar],
  )

  const finalizarArraste = useCallback(() => {
    limparTimerSegurar()
    const armado = armadoRef.current
    const idsAntes = idsAntesRef.current
    idRef.current = null
    armadoRef.current = false
    ponteiroRef.current = null
    document.body.style.userSelect = ''
    setArrastandoId(null)
    setAlvoId(null)
    if (!armado) return
    const idsDepois = ordemLocalRef.current.map((i) => i.id).join('|')
    if (!workspaceId || idsDepois === idsAntes) return // nada mudou: sem escrita/recarga
    // D2-parte 4b — estilo Organizze: soltar NÃO recarrega nada. A ordem local
    // reordenada já é a fonte visual; a escrita acontece em background ("fire and
    // forget") e só produz efeito visível em caso de ERRO (toast + rollback
    // visual para a ordem carregada do banco). Em sucesso: tela estática.
    const idsParaSalvar = ordemLocalRef.current.map((i) => i.id)
    persistirOrdem(tabela, workspaceId, idsParaSalvar)
      .then(async () => {
        await onPersistido?.(idsParaSalvar)
      })
      .catch((err: any) => {
        console.error('Falha ao salvar a nova ordem:', err?.message)
        // D2-parte 4a: falha de persistência NUNCA é silenciosa para o usuário.
        toast.error('Não foi possível salvar a nova ordem. Tente novamente.')
        // Rollback visual para a última lista vinda do banco (ordem persistida).
        setOrdemLocal(ordenarPorOrdem(lista))
      })
      .finally(() => setSalvandoOrdem(false))
    // Evita recriar os listeners de janela a cada mudança de lista/props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limparTimerSegurar, tabela, workspaceId, onPersistido, lista])
  /* eslint-enable @typescript-eslint/no-unused-vars */

  // Um único listener de window cobre o movimento do ponteiro: arma o arraste
  // (mouse: após o limiar; toque: já armado pelo "segurar") e, com o arraste
  // ativo, troca a posição ao pairar sobre a LINHA de destino inteira,
  // destacando-a (alvoId).
  useEffect(() => {
    const aoMoverPonteiro = (ev: PointerEvent) => {
      if (idRef.current == null || ponteiroRef.current !== ev.pointerId) return
      const dx = ev.clientX - inicioRef.current.x
      const dy = ev.clientY - inicioRef.current.y
      const distancia = Math.hypot(dx, dy)
      if (!armadoRef.current) {
        if (toqueRef.current) {
          // Toque: movimento antes de armar é rolagem — cancela a tentativa
          // (NÃO preventDefault: a página precisa rolar normalmente).
          if (distancia > LIMIAR_CANCELAMENTO_TOQUE) cancelarTentativa()
          return
        }
        if (distancia < LIMIAR_MOVIMENTO) return
        armarArraste()
      }
      if (ev.cancelable) ev.preventDefault() // nada rola durante o arraste
      const idDestino = linhaNoPonto(ev.clientX, ev.clientY)
      const idAtual = idRef.current
      if (idDestino && idAtual) {
        if (idDestino !== idAtual) moverAte(idAtual, idDestino)
        setAlvoId((atual) => (atual === idDestino ? atual : idDestino))
      } else {
        setAlvoId(null)
      }
    }
    window.addEventListener('pointermove', aoMoverPonteiro, { passive: false })
    return () => window.removeEventListener('pointermove', aoMoverPonteiro)
  }, [armarArraste, cancelarTentativa, linhaNoPonto, moverAte])

  // Toque: preventDefault no touchmove enquanto o arraste está ativo — o
  // pointermove sozinho não controla a rolagem. Fora do arraste, o toque rola.
  useEffect(() => {
    const aoMoverToque = (ev: TouchEvent) => {
      if (armadoRef.current && toqueRef.current && ev.cancelable) ev.preventDefault()
    }
    window.addEventListener('touchmove', aoMoverToque, { passive: false })
    return () => window.removeEventListener('touchmove', aoMoverToque)
  }, [])

  // Toque: long-press não abre menu de contexto durante a tentativa de arraste
  // (o "segurar" faz parte do gesto de reordenar).
  useEffect(() => {
    const aoContexto = (ev: MouseEvent) => {
      if (idRef.current != null && toqueRef.current) ev.preventDefault()
    }
    window.addEventListener('contextmenu', aoContexto)
    return () => window.removeEventListener('contextmenu', aoContexto)
  }, [])

  // Soltar (ou cancelar) encerra a sessão: pointerup persiste; pointercancel
  // apenas descarta.
  useEffect(() => {
    const aoSoltar = (ev: PointerEvent) => {
      if (ponteiroRef.current !== ev.pointerId) return
      if (ev.type === 'pointercancel') {
        cancelarTentativa()
        return
      }
      finalizarArraste()
    }
    window.addEventListener('pointerup', aoSoltar)
    window.addEventListener('pointercancel', aoSoltar)
    return () => {
      window.removeEventListener('pointerup', aoSoltar)
      window.removeEventListener('pointercancel', aoSoltar)
    }
  }, [cancelarTentativa, finalizarArraste])

  const consumirCliqueSuprimido = useCallback(() => {
    const suprimido = cliqueSuprimidoRef.current
    cliqueSuprimidoRef.current = false
    return suprimido
  }, [])

  const iniciarArrasteLinha = useCallback(
    (id: string, ev: React.PointerEvent) => {
      // Um gesto novo começa: zera a supressão de clique em TODO pointerdown da
      // linha (inclusive sobre botões internos), para nunca engolir um clique
      // legítimo que venha depois de um arraste.
      cliqueSuprimidoRef.current = false
      // Botões/links/inputs DENTRO da linha conservam o clique próprio: o arraste
      // parte de qualquer outra área do card inteiro.
      const alvo = ev.target as HTMLElement | null
      if (alvo?.closest(SELETOR_INTERATIVO)) return
      comecarTentativaArraste(id, ev)
    },
    [comecarTentativaArraste],
  )

  return {
    listaExibida: ordenarPorOrdem(ordemLocal.length > 0 ? ordemLocal : lista),
    arrastandoId,
    /** Linha de destino destacada durante o arraste (id de data-ordem-id). */
    alvoId,
    salvandoOrdem,
    // Nomes legados (alça) mantidos por compatibilidade de chamadas existentes.
    comecarArraste: iniciarArrasteLinha,
    moverAte,
    finalizarArraste,
    consumirCliqueSuprimido,
    /**
     * Props prontas para a LINHA INTEIRA (estilo Organizze): pointerdown arma a
     * tentativa de arraste em qualquer área do card; o clique de navegação da
     * linha continua funcionando (só é suprimido no gesto que arrastou).
     */
    propsLinhaArraste: (id: string) => ({
      onPointerDown: (ev: React.PointerEvent) => iniciarArrasteLinha(id, ev),
      onClickCapture: (ev: React.MouseEvent) => {
        if (consumirCliqueSuprimido()) {
          ev.preventDefault()
          ev.stopPropagation()
        }
      },
    }),
  }
}

/**
 * Ícone sanduíche (grip) que aparece ao pairar — INDICADOR visual do arraste
 * (o arraste em si parte da linha inteira, via propsLinhaArraste). Sem
 * comportamento próprio: span não interativo para não roubar o clique da linha.
 */
export function AlcaArraste({
  idItem,
  visivel,
  ativo,
  rotulo,
  className,
}: {
  idItem: string
  visivel?: boolean
  ativo?: boolean
  rotulo?: string
  className?: string
}) {
  return (
    <span
      data-alca-ordem={idItem}
      aria-hidden="true"
      title={rotulo}
      className={`shrink-0 text-slate-400 transition-opacity select-none ${
        ativo ? 'opacity-100 text-emerald-600' : visivel ? 'opacity-100' : 'opacity-0'
      } ${className || ''}`}
    >
      <svg viewBox="0 0 20 20" className="w-4 h-4 fill-current" aria-hidden="true">
        <circle cx="7" cy="4" r="1.6" />
        <circle cx="13" cy="4" r="1.6" />
        <circle cx="7" cy="10" r="1.6" />
        <circle cx="13" cy="10" r="1.6" />
        <circle cx="7" cy="16" r="1.6" />
        <circle cx="13" cy="16" r="1.6" />
      </svg>
    </span>
  )
}
