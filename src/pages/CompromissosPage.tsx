import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  CalendarIcon,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Search,
  Wallet,
} from 'lucide-react'
import { supabase as db } from '@/lib/supabase/client'
import { useAuth } from '@/hooks/use-auth'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { renderIconePorId } from '@/components/SeletorVisualIconeCor'
import { meioPagamentoService } from '@/services/sap'
import { formatMoneyBRL, getCurrentAnoMes } from '@/lib/formatters'
import { useScrollRestauracaoMenu } from '@/hooks/useScrollRestauracaoMenu'

// BUILD CF3-v2 — Tela "Compromissos Financeiros" (réplica de Lançamentos,
// SOMENTE LEITURA). Nenhuma ação mutante nesta página: toggle pago, editar,
// excluir e novo lançamento chegam na CF4. LançamentosPage permanece intocada.

type KindCompromisso = 'parcela' | 'fixo' | 'unico' | 'transferencia' | 'fatura'

type CompromissoItem = {
  idChave: string
  kind: KindCompromisso
  lancamentoId?: string | null
  data: string // vencimento (YYYY-MM-DD)
  valor: number
  pago: boolean
  tipo: 'despesa' | 'receita' | 'transferencia' | 'fatura'
  descricao: string
  categoriaNome?: string | null
  categoriaCor?: string | null
  subcategoriaNome?: string | null
  subcategoriaCor?: string | null
  subcategoriaIcone?: string | null
  meioLabel: string
  origemIds: string[] // contas + carteiras (+ cartão, nas faturas)
  badge?: string | null
  detalhe?: Record<string, unknown>
}

type FaturaLinha = {
  id: string
  cartao_id: string | null
  competencia: string | null
  data_vencimento: string | null
  status: string | null
  valor_total: number | null
  valor_pago: number | null
  saldo_pendente: number | null
}

function limitesDoMes(anoMes: string): { inicio: string; fim: string } {
  const [y, m] = anoMes.split('-').map(Number)
  const ultimoDia = new Date(y, m, 0).getDate()
  return {
    inicio: `${anoMes}-01`,
    fim: `${anoMes}-${String(ultimoDia).padStart(2, '0')}`,
  }
}

// Parse manual (sem Date("YYYY-MM-DD")) — data UTC cairia no dia anterior em
// fuso UTC−4 (Manaus).
function partesData(iso: string): { y: number; m: number; d: number } {
  const [y, m, d] = iso.split('-').map(Number)
  return { y, m, d }
}

function formatarDataGrupo(iso: string): string {
  const { y, m, d } = partesData(iso)
  const dt = new Date(y, m - 1, d)
  const semana = dt.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')
  const capitalizado = semana.charAt(0).toUpperCase() + semana.slice(1)
  return `${capitalizado}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`
}

function formatoCompetencia(competencia: string | null | undefined): string {
  if (!competencia) return ''
  const [y, m] = competencia.split('-')
  return `${y}/${m}`
}

function normalizarTexto(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export default function CompromissosPage() {
  const { currentWorkspace } = useAuth()
  const navigate = useNavigate()
  const wsId = currentWorkspace?.workspace_id

  const [competencia, setCompetencia] = useState<string>(getCurrentAnoMes())
  const [calendarioAberto, setCalendarioAberto] = useState(false)
  const [anoCalendario, setAnoCalendario] = useState<number>(() =>
    Number(getCurrentAnoMes().split('-')[0]),
  )
  const [loading, setLoading] = useState(true)

  const [itens, setItens] = useState<CompromissoItem[]>([])
  const [faturas, setFaturas] = useState<FaturaLinha[]>([])
  const [nomeCartaoPorId, setNomeCartaoPorId] = useState<Record<string, string>>({})
  const [contas, setContas] = useState<any[]>([])
  const [carteiras, setCarteiras] = useState<any[]>([])

  const [saldoVisivel, setSaldoVisivel] = useState<'contas' | 'cartoes'>('contas')
  const [filtroOrigem, setFiltroOrigem] = useState<string>('todas')
  const [filtroTipo, setFiltroTipo] = useState<string>('todos')
  const [filtroStatus, setFiltroStatus] = useState<string>('todos')
  const [busca, setBusca] = useState('')
  const [ordemData, setOrdemData] = useState<'asc' | 'desc'>('desc')
  const [detalhe, setDetalhe] = useState<CompromissoItem | null>(null)

  useScrollRestauracaoMenu({ pronto: !loading })

  // ---------------- CARGA DE DADOS (somente leitura, por workspace) ----------
  useEffect(() => {
    if (!wsId) return
    let vivo = true
    setLoading(true)

    const carregar = async () => {
      const { inicio, fim } = limitesDoMes(competencia)

      const [lancQ, parcQ, fatQ, contasQ, meiosQ, cartoesQ] = await Promise.all([
        db
          .from('lancamentos')
          .select('*, series_lancamentos(periodicidade, prazo, quantidade_total)')
          .eq('workspace_id', wsId)
          .is('deleted_at', null)
          .is('cartao_id', null)
          .neq('tipo', 'ajuste')
          .is('subtipo_ajuste', null)
          .neq('regime', 'parcelado')
          .gte('data', inicio)
          .lte('data', fim),
        db
          .from('parcelas')
          .select(
            'id, lancamento_id, numero_parcela, total_parcelas, valor, data_vencimento, status',
          )
          .eq('workspace_id', wsId)
          .is('cartao_id', null)
          .gte('data_vencimento', inicio)
          .lte('data_vencimento', fim),
        db
          .from('faturas')
          .select(
            'id, cartao_id, competencia, data_vencimento, status, valor_total, valor_pago, saldo_pendente',
          )
          .eq('workspace_id', wsId)
          .gte('data_vencimento', inicio)
          .lte('data_vencimento', fim),
        db
          .from('contas')
          .select('id, nome, tipo, saldo_atual, cor, icone, ativa')
          .eq('workspace_id', wsId)
          .is('deleted_at', null)
          .eq('ativa', true)
          .order('ordem', { ascending: true, nullsFirst: false }),
        // CF3-v2 fix — carteiras com saldo derivado (mesma fórmula da Central de
        // Ajustes e da RPC de ajuste), não o valor_inicial cru.
        meioPagamentoService.listDinheiroComSaldo(wsId),
        db
          .from('cartoes')
          .select('id, nome, cor, ativo')
          .eq('workspace_id', wsId)
          .is('deleted_at', null)
          .eq('ativo', true),
      ])

      if (!vivo) return

      const lancs = (lancQ.data as any[]) || []
      const parcelas = (parcQ.data as any[]) || []
      const faturasMes = (fatQ.data as FaturaLinha[]) || []
      const listaContas = (contasQ.data as any[]) || []
      const meios = (meiosQ as any[]) || []
      const cartoes = (cartoesQ.data as any[]) || []

      // listDinheiroComSaldo já devolve só carteiras (DINHEIRO) ativas, com saldo_atual
      const carteirasMes = meios
      const nomeContaPorId: Record<string, string> = {}
      for (const c of listaContas) nomeContaPorId[c.id] = c.nome
      const nomeCarteiraPorId: Record<string, string> = {}
      for (const c of carteirasMes) nomeCarteiraPorId[c.id] = c.nome
      const nomeCartao: Record<string, string> = {}
      for (const c of cartoes) nomeCartao[c.id] = c.nome

      // Pais das parcelas não-cartão (para descrição/meio/origem e visualização)
      const idsPais = Array.from(
        new Set(parcelas.map((p) => p.lancamento_id).filter(Boolean)),
      ) as string[]
      let paisPorId: Record<string, any> = {}
      if (idsPais.length > 0) {
        const paisQ = await db
          .from('lancamentos')
          .select('*, subcategorias(nome, cor, icone), categorias(nome, cor, icone)')
          .eq('workspace_id', wsId)
          .is('deleted_at', null)
          .in('id', idsPais)
        if (vivo) {
          paisPorId = {}
          for (const p of (paisQ.data as any[]) || []) paisPorId[p.id] = p
        }
      }

      if (!vivo) return

      const meioLabelDe = (l: any): { label: string; ids: string[] } => {
        const ids: string[] = []
        if (l.conta_origem_id) ids.push(l.conta_origem_id)
        if (l.conta_destino_id) ids.push(l.conta_destino_id)
        if (l.meio_pagamento_id) ids.push(l.meio_pagamento_id)
        if (l.meio_pagamento_destino_id) ids.push(l.meio_pagamento_destino_id)
        if (l.tipo === 'transferencia') {
          const origem =
            nomeContaPorId[l.conta_origem_id] ||
            (l.meio_pagamento_id ? nomeCarteiraPorId[l.meio_pagamento_id] : null) ||
            'Origem'
          const destino =
            nomeContaPorId[l.conta_destino_id] ||
            (l.meio_pagamento_destino_id ? nomeCarteiraPorId[l.meio_pagamento_destino_id] : null) ||
            (l.meio_pagamento_id && !l.conta_destino_id
              ? nomeCarteiraPorId[l.meio_pagamento_id]
              : null) ||
            'Destino'
          return { label: `${origem} ➔ ${destino}`, ids }
        }
        if (l.meio_pagamento_id) {
          return {
            label:
              nomeCarteiraPorId[l.meio_pagamento_id] || nomeContaPorId[l.meio_pagamento_id] || '—',
            ids,
          }
        }
        return { label: nomeContaPorId[l.conta_origem_id] || '—', ids }
      }

      const catDe = (l: any) => ({
        categoriaNome: l.categorias?.nome ?? null,
        categoriaCor: l.categorias?.cor ?? null,
        subcategoriaNome: l.subcategorias?.nome ?? null,
        subcategoriaCor: l.subcategorias?.cor ?? null,
        subcategoriaIcone: l.subcategorias?.icone ?? null,
      })

      const lista: CompromissoItem[] = []

      // 1) FIXOS E ÚNICOS EM CONTA/CARTEIRA (o pai do parcelado NÃO vira linha —
      //    cada parcela aparece individualmente pela tabela parcelas)
      for (const l of lancs) {
        if (l.meio_pagamento_tipo === 'CARTAO') continue
        if (l.regime === 'parcelado') continue
        const { label, ids } = meioLabelDe(l)
        const ehFixo = l.regime === 'fixo'
        const seriePrazo = l.series_lancamentos?.prazo
        const totalFixo = l.series_lancamentos?.quantidade_total || 0
        const badge = ehFixo
          ? seriePrazo === 'determinado'
            ? `Fixo ${l.numero_parcela ? `${l.numero_parcela}/` : '1/'}${totalFixo}`
            : 'Fixo'
          : null
        lista.push({
          idChave: `l:${l.id}`,
          kind: l.tipo === 'transferencia' ? 'transferencia' : ehFixo ? 'fixo' : 'unico',
          lancamentoId: l.id,
          data: l.data,
          valor: Number(l.valor),
          pago: l.status_pagamento === 'pago',
          tipo: l.tipo === 'transferencia' ? 'transferencia' : (l.tipo as 'despesa' | 'receita'),
          descricao: l.descricao,
          ...catDe(l),
          meioLabel: label,
          origemIds: ids,
          badge,
          detalhe: { lancamento: l, pai: null, parcela: null },
        })
      }

      // 2) PARCELAS NÃO-CARTÃO — cada parcela é um compromisso no vencimento
      for (const p of parcelas) {
        const pai = paisPorId[p.lancamento_id]
        if (!pai) continue
        if (pai.meio_pagamento_tipo === 'CARTAO' || pai.cartao_id) continue
        if (pai.tipo === 'transferencia') continue
        const { label, ids } = meioLabelDe(pai)
        lista.push({
          idChave: `p:${p.id}`,
          kind: 'parcela',
          lancamentoId: pai.id,
          data: p.data_vencimento,
          valor: Number(p.valor),
          pago: p.status === 'pago',
          tipo: pai.tipo === 'receita' ? 'receita' : 'despesa',
          descricao: pai.descricao,
          ...catDe(pai),
          meioLabel: label,
          origemIds: ids,
          badge: `Parcela ${p.numero_parcela}/${p.total_parcelas}`,
          detalhe: { lancamento: pai, pai: null, parcela: p },
        })
      }

      // 3) FATURA — 1 linha por cartão/mês, na data do vencimento da fatura
      for (const f of faturasMes) {
        if (!f.data_vencimento) continue
        const paga = f.status === 'paga'
        const valorExibido = paga
          ? Number(f.valor_pago ?? f.valor_total ?? 0)
          : Number(
              f.saldo_pendente ??
                Math.max(Number(f.valor_total ?? 0) - Number(f.valor_pago ?? 0), 0),
            )
        lista.push({
          idChave: `f:${f.id}`,
          kind: 'fatura',
          lancamentoId: null,
          data: f.data_vencimento,
          valor: valorExibido,
          pago: paga,
          tipo: 'fatura',
          descricao: `FATURA ${formatoCompetencia(f.competencia)}`,
          categoriaNome: null,
          categoriaCor: null,
          subcategoriaNome: null,
          subcategoriaCor: null,
          subcategoriaIcone: null,
          meioLabel: nomeCartao[f.cartao_id ?? ''] || 'Cartão',
          origemIds: f.cartao_id ? [f.cartao_id] : [],
          badge: 'Fatura',
          detalhe: { fatura: f },
        })
      }

      setItens(lista)
      setFaturas(faturasMes)
      setNomeCartaoPorId(nomeCartao)
      setContas(listaContas)
      setCarteiras(carteirasMes)
      setLoading(false)
    }

    carregar().catch(() => {
      if (vivo) setLoading(false)
    })
    return () => {
      vivo = false
    }
  }, [wsId, competencia])

  // ---------------- FILTROS -------------------------------------------------
  const opcoesOrigem = useMemo(() => {
    const grupos = [
      { titulo: 'Contas', itens: contas.map((c) => ({ id: c.id, nome: c.nome })) },
      {
        titulo: 'Carteiras',
        itens: carteiras.map((c) => ({ id: c.id, nome: c.nome })),
      },
      {
        titulo: 'Cartões',
        itens: Object.entries(nomeCartaoPorId).map(([id, nome]) => ({ id, nome })),
      },
    ]
    return grupos
  }, [contas, carteiras, nomeCartaoPorId])

  const itensFiltrados = useMemo(() => {
    const termo = normalizarTexto(busca)
    return itens.filter((i) => {
      if (filtroOrigem !== 'todas' && !i.origemIds.includes(filtroOrigem)) return false
      if (filtroTipo === 'despesa' && i.tipo !== 'despesa') return false
      if (filtroTipo === 'receita' && i.tipo !== 'receita') return false
      if (filtroTipo === 'transferencia' && i.tipo !== 'transferencia') return false
      if (filtroTipo === 'fatura' && i.tipo !== 'fatura') return false
      if (filtroStatus === 'pago' && !i.pago) return false
      if (filtroStatus === 'a_pagar' && i.pago) return false
      if (termo && !normalizarTexto(i.descricao || '').includes(termo)) return false
      return true
    })
  }, [itens, filtroOrigem, filtroTipo, filtroStatus, busca])

  // Resumo do Período (Competência Integral): previsto = todos os compromissos
  // do período por vencimento; efetivado = apenas os pagos. Transferências não
  // somam (entram e saem no mesmo conjunto de contas).
  const resumo = useMemo(() => {
    let prevEntradas = 0
    let prevSaidas = 0
    let efeEntradas = 0
    let efeSaidas = 0
    for (const i of itens) {
      if (i.tipo === 'transferencia') continue
      if (i.tipo === 'receita') {
        prevEntradas += i.valor
        if (i.pago) efeEntradas += i.valor
      } else {
        prevSaidas += i.valor
        if (i.pago) efeSaidas += i.valor
      }
    }
    return {
      prevEntradas,
      prevSaidas,
      prevResultado: prevEntradas - prevSaidas,
      efeEntradas,
      efeSaidas,
      efeResultado: efeEntradas - efeSaidas,
    }
  }, [itens])

  // Soma dos itens filtrados (transferências não entram no somatório)
  const somaFiltrados = useMemo(() => {
    let entradas = 0
    let saidas = 0
    for (const i of itensFiltrados) {
      if (i.tipo === 'transferencia') continue
      if (i.tipo === 'receita') entradas += i.valor
      else saidas += i.valor
    }
    return { entradas, saidas, resultado: entradas - saidas }
  }, [itensFiltrados])

  // Lista agrupada por data (vencimento) com ordenação Mais antigo/Mais recente
  const datasOrdenadas = useMemo(() => {
    const mapa = new Map<string, CompromissoItem[]>()
    for (const i of itensFiltrados) {
      if (!i.data) continue
      const arr = mapa.get(i.data)
      if (arr) arr.push(i)
      else mapa.set(i.data, [i])
    }
    const chaves = Array.from(mapa.keys()).sort((a, b) =>
      ordemData === 'asc' ? a.localeCompare(b) : b.localeCompare(a),
    )
    return chaves.map((k) => ({ data: k, itens: mapa.get(k)! }))
  }, [itensFiltrados, ordemData])

  // Navegação de período
  const deslocarMes = (delta: number) => {
    const [y, m] = competencia.split('-').map(Number)
    const dt = new Date(y, m - 1 + delta, 1)
    const novo = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`
    setCompetencia(novo)
    setAnoCalendario(dt.getFullYear())
  }

  const [yAtual, mAtual] = competencia.split('-').map(Number)
  const rotuloMes = new Date(yAtual, mAtual - 1, 1).toLocaleDateString('pt-BR', {
    month: 'long',
    year: 'numeric',
  })
  const rotuloMesCap = rotuloMes.charAt(0).toUpperCase() + rotuloMes.slice(1)

  const saldosContas = useMemo(
    () => [
      ...contas.map((c) => ({ id: c.id, nome: c.nome, saldo: Number(c.saldo_atual || 0) })),
      ...carteiras.map((c) => ({
        id: c.id,
        nome: c.nome,
        saldo: Number(c.saldo_atual || 0),
      })),
    ],
    [contas, carteiras],
  )

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-4">
      {/* 1. CABEÇALHO + NAVEGAÇÃO DE PERÍODO */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CalendarIcon className="w-5 h-5 text-teal-600" />
            Compromissos Financeiros
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Somente leitura — pagar, editar e excluir chegam na CF4. Data do compromisso =
            vencimento.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="icon"
            aria-label="Mês anterior"
            onClick={() => deslocarMes(-1)}
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <Popover open={calendarioAberto} onOpenChange={setCalendarioAberto}>
            <PopoverTrigger asChild>
              <Button variant="outline" className="min-w-[150px] text-xs font-semibold">
                <CalendarIcon className="w-3.5 h-3.5 mr-1" />
                {rotuloMesCap}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-64" align="end">
              <div className="flex items-center justify-between mb-2">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  aria-label="Ano anterior"
                  onClick={() => setAnoCalendario((a) => a - 1)}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </Button>
                <span className="text-sm font-bold">{anoCalendario}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  aria-label="Ano seguinte"
                  onClick={() => setAnoCalendario((a) => a + 1)}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {Array.from({ length: 12 }, (_, i) => {
                  const valor = `${anoCalendario}-${String(i + 1).padStart(2, '0')}`
                  const ativo = valor === competencia
                  return (
                    <button
                      key={valor}
                      type="button"
                      onClick={() => {
                        setCompetencia(valor)
                        setCalendarioAberto(false)
                      }}
                      className={`text-xs py-1.5 rounded-md transition ${
                        ativo
                          ? 'bg-teal-600 text-white font-semibold'
                          : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {new Date(anoCalendario, i, 1)
                        .toLocaleDateString('pt-BR', { month: 'short' })
                        .replace('.', '')}
                    </button>
                  )
                })}
              </div>
            </PopoverContent>
          </Popover>
          <Button
            variant="outline"
            size="icon"
            aria-label="Mês seguinte"
            onClick={() => deslocarMes(1)}
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* 2. RESUMO DO PERÍODO (PREVISTO × EFETIVADO) */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Resumo do Período</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-3 text-xs">
          <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-3 space-y-1">
            <p className="font-semibold text-slate-500 uppercase text-[10px] tracking-wider">
              Previsto
            </p>
            <p className="text-emerald-700">
              Entradas: <strong>{formatMoneyBRL(resumo.prevEntradas)}</strong>
            </p>
            <p className="text-rose-700">
              Saídas: <strong>{formatMoneyBRL(resumo.prevSaidas)}</strong>
            </p>
            <p className={resumo.prevResultado >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
              Resultado: <strong>{formatMoneyBRL(resumo.prevResultado)}</strong>
            </p>
          </div>
          <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-3 space-y-1">
            <p className="font-semibold text-slate-500 uppercase text-[10px] tracking-wider">
              Efetivado
            </p>
            <p className="text-emerald-700">
              Entradas: <strong>{formatMoneyBRL(resumo.efeEntradas)}</strong>
            </p>
            <p className="text-rose-700">
              Saídas: <strong>{formatMoneyBRL(resumo.efeSaidas)}</strong>
            </p>
            <p className={resumo.efeResultado >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
              Resultado: <strong>{formatMoneyBRL(resumo.efeResultado)}</strong>
            </p>
          </div>
        </CardContent>
      </Card>

      {/* 3. SALDOS DISPONÍVEIS (CONTAS + CARTEIRAS | CARTÕES/FATURAS) */}
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-center justify-between">
            <CardTitle className="text-sm">Saldos Disponíveis</CardTitle>
            <div className="flex items-center gap-1 bg-slate-100/80 p-0.5 rounded-lg border border-slate-200/60">
              <button
                type="button"
                onClick={() => setSaldoVisivel('contas')}
                className={`px-2.5 py-1 rounded-md text-xs transition flex items-center gap-1 ${
                  saldoVisivel === 'contas'
                    ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Wallet className="w-3.5 h-3.5" /> Contas
              </button>
              <button
                type="button"
                onClick={() => setSaldoVisivel('cartoes')}
                className={`px-2.5 py-1 rounded-md text-xs transition flex items-center gap-1 ${
                  saldoVisivel === 'cartoes'
                    ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" /> Cartões
              </button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {saldoVisivel === 'contas' ? (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
              {saldosContas.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2 text-xs"
                >
                  <span className="truncate text-slate-600">{c.nome}</span>
                  <span className="font-semibold text-slate-900 shrink-0 ml-2">
                    {formatMoneyBRL(c.saldo)}
                  </span>
                </div>
              ))}
              {saldosContas.length === 0 && (
                <p className="text-xs text-slate-400 col-span-full">
                  Nenhuma conta ou carteira cadastrada.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              {Object.entries(nomeCartaoPorId).map(([id, nome]) => {
                const fatura = faturas.find((f) => f.cartao_id === id)
                const paga = fatura?.status === 'paga'
                const valor = fatura
                  ? paga
                    ? Number(fatura.valor_pago ?? fatura.valor_total ?? 0)
                    : Number(
                        fatura.saldo_pendente ??
                          Math.max(
                            Number(fatura.valor_total ?? 0) - Number(fatura.valor_pago ?? 0),
                            0,
                          ),
                      )
                  : 0
                return (
                  <div
                    key={id}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2 text-xs"
                  >
                    <span className="truncate text-slate-600">
                      {nome} | FATURA {formatoCompetencia(fatura?.competencia ?? competencia)}
                    </span>
                    <span className="flex items-center gap-2 shrink-0 ml-2">
                      <span className="font-semibold text-slate-900">{formatMoneyBRL(valor)}</span>
                      <Badge
                        variant="outline"
                        className={
                          paga
                            ? 'text-emerald-700 border-emerald-200 bg-emerald-50'
                            : 'text-amber-700 border-amber-200 bg-amber-50'
                        }
                      >
                        {paga ? 'paga' : 'a pagar'}
                      </Badge>
                    </span>
                  </div>
                )
              })}
              {Object.keys(nomeCartaoPorId).length === 0 && (
                <p className="text-xs text-slate-400">Nenhum cartão cadastrado.</p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 4. BARRA DE FILTROS */}
      <Card>
        <CardContent className="flex flex-col md:flex-row md:items-center gap-2 pt-4">
          <Select value={filtroOrigem} onValueChange={setFiltroOrigem}>
            <SelectTrigger className="w-full md:w-[190px] text-xs" aria-label="Filtrar por origem">
              <SelectValue placeholder="Origem" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todas">Origem: Todas</SelectItem>
              {opcoesOrigem.map(
                (g) =>
                  g.itens.length > 0 && (
                    <div key={g.titulo}>
                      <p className="px-2 pt-2 pb-1 text-[10px] font-bold uppercase text-slate-400">
                        {g.titulo}
                      </p>
                      {g.itens.map((o) => (
                        <SelectItem key={o.id} value={o.id} className="text-xs">
                          {o.nome}
                        </SelectItem>
                      ))}
                    </div>
                  ),
              )}
            </SelectContent>
          </Select>

          <Select value={filtroTipo} onValueChange={setFiltroTipo}>
            <SelectTrigger className="w-full md:w-[170px] text-xs" aria-label="Filtrar por tipo">
              <SelectValue placeholder="Tipo" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Tipo: Todos</SelectItem>
              <SelectItem value="despesa">Despesas</SelectItem>
              <SelectItem value="receita">Receitas</SelectItem>
              <SelectItem value="transferencia">Transferências</SelectItem>
              <SelectItem value="fatura">Faturas</SelectItem>
            </SelectContent>
          </Select>

          <Select value={filtroStatus} onValueChange={setFiltroStatus}>
            <SelectTrigger className="w-full md:w-[150px] text-xs" aria-label="Filtrar por status">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">Status: Todos</SelectItem>
              <SelectItem value="a_pagar">A pagar</SelectItem>
              <SelectItem value="pago">Pagos</SelectItem>
            </SelectContent>
          </Select>

          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
            <Input
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar por descrição..."
              className="pl-8 h-9 text-xs"
              aria-label="Buscar por descrição"
            />
          </div>
        </CardContent>
      </Card>

      {/* 5. SOMA DOS ITENS FILTRADOS */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 px-1">
        <span className="font-semibold uppercase text-[10px] tracking-wider text-slate-400">
          Soma dos itens filtrados
        </span>
        <span className="text-emerald-700">
          Entradas: <strong>{formatMoneyBRL(somaFiltrados.entradas)}</strong>
        </span>
        <span className="text-rose-700">
          Saídas: <strong>{formatMoneyBRL(somaFiltrados.saidas)}</strong>
        </span>
        <span className={somaFiltrados.resultado >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
          Resultado: <strong>{formatMoneyBRL(somaFiltrados.resultado)}</strong>
        </span>
      </div>

      {/* 6. LISTA AGRUPADA POR VENCIMENTO */}
      <div className="space-y-4">
        <div className="flex items-center justify-between pt-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Compromissos
            </span>
            <span className="text-[11px] text-slate-400">
              ({itensFiltrados.length} {itensFiltrados.length === 1 ? 'registro' : 'registros'})
            </span>
          </div>
          <div className="flex items-center gap-1 bg-slate-100/80 p-0.5 rounded-lg border border-slate-200/60">
            <button
              type="button"
              onClick={() => setOrdemData('asc')}
              className={`p-1 rounded-md text-xs transition flex items-center gap-1 ${
                ordemData === 'asc'
                  ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
              title="Ordenar do mais antigo para o mais recente"
            >
              <ArrowUp className="w-3.5 h-3.5" />
              <span className="text-[10px] hidden sm:inline">Mais antigo</span>
            </button>
            <button
              type="button"
              onClick={() => setOrdemData('desc')}
              className={`p-1 rounded-md text-xs transition flex items-center gap-1 ${
                ordemData === 'desc'
                  ? 'bg-white text-slate-900 shadow-2xs font-semibold'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
              title="Ordenar do mais recente para o mais antigo (padrão)"
            >
              <ArrowDown className="w-3.5 h-3.5" />
              <span className="text-[10px] hidden sm:inline">Mais recente</span>
            </button>
          </div>
        </div>

        {loading ? (
          <div className="bg-white rounded-2xl p-12 text-center text-xs text-slate-400 space-y-2 border border-slate-100 shadow-xs">
            <div className="w-6 h-6 border-2 border-teal-500 border-t-transparent rounded-full animate-spin mx-auto" />
            <p>Carregando compromissos...</p>
          </div>
        ) : datasOrdenadas.length === 0 ? (
          <div className="bg-white rounded-2xl p-12 text-center space-y-3 border border-slate-100 shadow-xs">
            <div className="w-14 h-14 rounded-full bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
              <CalendarIcon className="w-7 h-7" />
            </div>
            <div className="text-sm font-semibold text-slate-800">
              Nenhum compromisso encontrado para os filtros selecionados
            </div>
            <p className="text-xs text-slate-400 max-w-sm mx-auto">
              Parcelas, fixos, únicos em conta/carteira e faturas do período aparecem aqui por
              vencimento.
            </p>
          </div>
        ) : (
          datasOrdenadas.map(({ data, itens: doDia }) => (
            <div key={data} className="space-y-1.5">
              <div className="pt-2 pb-1 border-b border-slate-200/70">
                <span className="text-xs font-bold text-slate-500 tracking-wide">
                  {formatarDataGrupo(data)}
                </span>
              </div>
              <div className="space-y-1">
                {doDia.map((i) => {
                  const isDespesa = i.tipo === 'despesa' || i.tipo === 'fatura'
                  const isReceita = i.tipo === 'receita'
                  const isTransf = i.tipo === 'transferencia'
                  const corIcone =
                    i.subcategoriaCor ||
                    i.categoriaCor ||
                    (isTransf
                      ? '#059669'
                      : isDespesa
                        ? '#EF4444'
                        : isReceita
                          ? '#10B981'
                          : '#0F766E')
                  const iconeId = i.tipo === 'fatura' ? 'credit-card' : i.subcategoriaIcone || 'tag'
                  return (
                    <div
                      key={i.idChave}
                      role="button"
                      tabIndex={0}
                      aria-label={`Detalhes de ${i.descricao}`}
                      onClick={() => setDetalhe(i)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setDetalhe(i)
                        }
                      }}
                      className="p-2 px-3 sm:p-3 sm:px-3.5 rounded-xl grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[minmax(0,1fr)_180px_130px_36px] items-center gap-2.5 sm:gap-3 transition group hover:bg-slate-50 active:bg-slate-100/70 border border-slate-100/70 shadow-2xs cursor-pointer bg-white"
                    >
                      <div className="flex items-start gap-3 min-w-0 pr-2">
                        <div
                          className="w-9 h-9 rounded-full flex items-center justify-center text-white shrink-0 mt-0.5 shadow-2xs"
                          style={{ backgroundColor: corIcone }}
                        >
                          {isTransf ? (
                            <ArrowLeftRight className="w-4 h-4" />
                          ) : (
                            renderIconePorId(iconeId, 'w-4 h-4')
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            {i.descricao}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {i.subcategoriaNome || i.categoriaNome || 'Sem categoria'}
                          </p>
                          {i.badge && (
                            <span className="inline-block mt-0.5 text-[10px] font-semibold text-teal-700 bg-teal-50 border border-teal-100 rounded px-1.5 py-0.5">
                              {i.badge}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="hidden sm:block text-[11px] text-slate-500 truncate">
                        {i.meioLabel}
                      </div>

                      <div className="hidden sm:flex flex-col items-end">
                        <span
                          className={`text-sm font-bold ${
                            isReceita
                              ? 'text-emerald-600'
                              : isTransf
                                ? 'text-slate-700'
                                : 'text-rose-600'
                          }`}
                        >
                          {isReceita ? '+' : isTransf ? '' : '−'}
                          {formatMoneyBRL(i.valor).replace('R$', '').trim()}
                        </span>
                        <span
                          className={`text-[10px] font-semibold ${
                            i.pago ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {i.pago ? 'Pago' : 'A pagar'}
                        </span>
                      </div>

                      <div className="sm:hidden text-right">
                        <span
                          className={`text-sm font-bold ${
                            isReceita
                              ? 'text-emerald-600'
                              : isTransf
                                ? 'text-slate-700'
                                : 'text-rose-600'
                          }`}
                        >
                          {isReceita ? '+' : isTransf ? '' : '−'}
                          {formatMoneyBRL(i.valor).replace('R$', '').trim()}
                        </span>
                        <span
                          className={`block text-[10px] font-semibold ${
                            i.pago ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {i.pago ? 'Pago' : 'A pagar'}
                        </span>
                      </div>

                      <ChevronRight className="hidden sm:block w-4 h-4 text-slate-300 group-hover:text-slate-500" />
                    </div>
                  )
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 7. VISUALIZAÇÃO DETALHADA (somente leitura) */}
      <Dialog open={!!detalhe} onOpenChange={(aberto) => !aberto && setDetalhe(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-sm">Detalhes do compromisso</DialogTitle>
            <DialogDescription className="text-xs">
              Visualização somente leitura — ações chegam na CF4.
            </DialogDescription>
          </DialogHeader>

          {detalhe && (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Descrição</span>
                <span className="font-semibold text-slate-900">{detalhe.descricao}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Valor</span>
                <span className="font-semibold text-slate-900">
                  {formatMoneyBRL(detalhe.valor)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Vencimento</span>
                <span className="font-semibold text-slate-900">
                  {formatarDataGrupo(detalhe.data)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Situação</span>
                <Badge
                  variant="outline"
                  className={
                    detalhe.pago
                      ? 'text-emerald-700 border-emerald-200 bg-emerald-50'
                      : 'text-amber-700 border-amber-200 bg-amber-50'
                  }
                >
                  {detalhe.pago ? 'Pago' : 'A pagar'}
                </Badge>
              </div>
              {detalhe.tipo !== 'fatura' && (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Origem/Destino</span>
                    <span className="font-semibold text-slate-900">{detalhe.meioLabel}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Categoria</span>
                    <span className="font-semibold text-slate-900">
                      {detalhe.subcategoriaNome || detalhe.categoriaNome || '—'}
                    </span>
                  </div>
                </>
              )}

              {detalhe.kind === 'parcela' &&
                (() => {
                  const pai =
                    (detalhe.detalhe?.parcela as any) && (detalhe.detalhe as any).lancamento
                  const parcela = detalhe.detalhe?.parcela as any
                  return pai ? (
                    <div className="rounded-xl border border-teal-100 bg-teal-50/50 p-3 space-y-1">
                      <p className="font-semibold text-teal-800 text-[11px] uppercase tracking-wider">
                        Lançamento pai (parcelamento)
                      </p>
                      <p className="text-slate-700">
                        {String((pai as any).descricao)} — Parcela {parcela?.numero_parcela}/
                        {parcela?.total_parcelas}
                      </p>
                      <p className="text-slate-700">
                        Valor Total do pai:{' '}
                        <strong>
                          {formatMoneyBRL(
                            Number(
                              (pai as any).valor_total != null
                                ? Number((pai as any).valor_total)
                                : Number((pai as any).valor) * Number(parcela?.total_parcelas || 1),
                            ),
                          )}
                        </strong>
                      </p>
                    </div>
                  ) : null
                })()}

              {detalhe.kind === 'fixo' && (
                <div className="rounded-xl border border-teal-100 bg-teal-50/50 p-3">
                  <p className="text-slate-700">
                    Lançamento fixo — cada ocorrência do período aparece como um compromisso
                    individual, com o status do lançamento correspondente.
                  </p>
                </div>
              )}

              {detalhe.tipo === 'fatura' && (
                <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3 space-y-2">
                  <p className="text-slate-700">
                    Fatura de cartão — 1 compromisso por cartão/mês, no vencimento. Gerencie
                    compras, pagamento e fechamento no módulo Cartões.
                  </p>
                  <Button
                    size="sm"
                    className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
                    onClick={() => {
                      setDetalhe(null)
                      navigate('/cartoes')
                    }}
                  >
                    <CreditCard className="w-3.5 h-3.5 mr-1" /> Gerenciar fatura
                  </Button>
                </div>
              )}

              {detalhe.tipo === 'transferencia' && (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-100 bg-emerald-50/50 p-3">
                  <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-700 mt-0.5 shrink-0" />
                  <p className="text-slate-700">Transferência entre meios — {detalhe.meioLabel}.</p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
