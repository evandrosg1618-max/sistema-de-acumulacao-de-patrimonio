import { useEffect, useRef, useState } from 'react'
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
  const updates = idsEmOrdem.map((id, indice) =>
    db
      .from(tabela)
      .update({ ordem: indice + 1, updated_at: new Date().toISOString() })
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
  await db
    .from(tabela)
    .update({ ordem, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('workspace_id', workspaceId)
}

type UseOrdenacaoMenuParams<T> = {
  tabela: 'contas' | 'cartoes' | 'meios_pagamento'
  workspaceId?: string
  lista: T[]
  /** Após salvar com sucesso (ex.: recarregar a lista do service). */
  onPersistido?: (idsEmOrdem: string[]) => void | Promise<void>
}

/**
 * Hook de reordenação por arraste com handle (sanduíche). O arraste só começa
 * quando o usuário segura o handle do item (mouse ou toque). Ao soltar, grava a
 * nova ordem automaticamente (sem botão salvar).
 */
export function useOrdenacaoMenu<T extends ItemComOrdem>({
  tabela,
  workspaceId,
  lista,
  onPersistido,
}: UseOrdenacaoMenuParams<T>) {
  const [ordemLocal, setOrdemLocal] = useState<T[]>([])
  const [arrastandoId, setArrastandoId] = useState<string | null>(null)
  const [salvandoOrdem, setSalvandoOrdem] = useState(false)
  const listaAssinatura = lista.map((i) => i.id).join('|')
  const ordemLocalRef = useRef(ordemLocal)
  ordemLocalRef.current = ordemLocal

  // A lista externa (carregada do banco) alimenta a ordem local; a ordem manual
  // em curso (durante o arraste) não é sobrescrita.
  useEffect(() => {
    if (!arrastandoId) {
      setOrdemLocal(lista)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listaAssinatura])

  const comecarArraste = (id: string) => setArrastandoId(id)

  // Soltar fora de outra alça (ou cancelamento do toque) também finaliza.
  useEffect(() => {
    if (!arrastandoId) return
    const encerrar = () => finalizarArraste()
    window.addEventListener('pointerup', encerrar)
    window.addEventListener('pointercancel', encerrar)
    return () => {
      window.removeEventListener('pointerup', encerrar)
      window.removeEventListener('pointercancel', encerrar)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrastandoId])

  const finalizarArraste = async () => {
    const atual = ordemLocalRef.current
    setArrastandoId(null)
    if (!workspaceId) return
    setSalvandoOrdem(true)
    try {
      await persistirOrdem(
        tabela,
        workspaceId,
        atual.map((i) => i.id),
      )
      await onPersistido?.(atual.map((i) => i.id))
    } catch (err: any) {
      console.error('Falha ao salvar a nova ordem:', err?.message)
      setOrdemLocal(lista)
    } finally {
      setSalvandoOrdem(false)
    }
  }

  /** Mover o item `id` para a posição do item `idRef` (troca de posição). */
  const moverAte = (id: string, idRef: string) => {
    setOrdemLocal((atual) => {
      const origem = atual.findIndex((i) => i.id === id)
      const destino = atual.findIndex((i) => i.id === idRef)
      if (origem < 0 || destino < 0 || origem === destino) return atual
      const copia = [...atual]
      const [item] = copia.splice(origem, 1)
      copia.splice(destino, 0, item)
      return copia
    })
  }

  return {
    listaExibida: ordenarPorOrdem(ordemLocal.length > 0 ? ordemLocal : lista),
    arrastandoId,
    salvandoOrdem,
    comecarArraste,
    moverAte,
    finalizarArraste,
    garantirOrdemInicial: (id: string) =>
      workspaceId ? garantirOrdemInicial(tabela, workspaceId, id) : Promise.resolve(),
  }
}

/**
 * Ícone sanduíche (grip) que aparece ao pairar/servir de handle no mobile.
 * Encapsula o comportamento de arraste (pointer events + teclado acessível).
 */
export function AlcaArraste({
  idItem,
  onComecar,
  onMoverAte,
  onFinalizar,
  rotulo,
  visivel,
  ativo,
}: {
  idItem: string
  onComecar: () => void
  onMoverAte: () => void
  onFinalizar: () => void
  rotulo: string
  visivel: boolean
  ativo: boolean
}) {
  return (
    <button
      type="button"
      data-alca-ordem={idItem}
      aria-label={rotulo}
      title={rotulo}
      className={`shrink-0 cursor-grab touch-none text-slate-400 hover:text-slate-700 transition-opacity rounded p-0.5 focus-visible:outline-2 focus-visible:outline-emerald-500 ${
        ativo ? 'opacity-100 text-emerald-600' : visivel ? 'opacity-100' : 'opacity-0'
      }`}
      onPointerDown={(e) => {
        // Em toque, o navegador captura o pointer para o alvo inicial; liberar a
        // captura permite o pointerenter nas alças seguintes (arraste mobile).
        try {
          ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
        } catch {
          /* sem captura ativa — segue */
        }
        e.preventDefault()
        onComecar()
      }}
      onPointerEnter={onMoverAte}
      onPointerUp={onFinalizar}
    >
      <svg viewBox="0 0 20 20" className="w-4 h-4 fill-current" aria-hidden="true">
        <circle cx="7" cy="4" r="1.6" />
        <circle cx="13" cy="4" r="1.6" />
        <circle cx="7" cy="10" r="1.6" />
        <circle cx="13" cy="10" r="1.6" />
        <circle cx="7" cy="16" r="1.6" />
        <circle cx="13" cy="16" r="1.6" />
      </svg>
    </button>
  )
}
