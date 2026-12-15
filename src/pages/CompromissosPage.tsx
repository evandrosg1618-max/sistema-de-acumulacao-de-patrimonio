import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  CalendarIcon,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Search,
  Wallet,
  X,
} from 'lucide-react'
import { supabase as db } from '@/lib/supabase/client'
import { useAuth } from '@/hooks/use-auth'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Calendar } from '@/components/ui/calendar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ModalModoVisualizacao, ModoVisualizacao } from '@/components/ModalModoVisualizacao'
import { toast } from 'sonner'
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
import { lancamentoService, meioPagamentoService } from '@/services/sap'
import { formatMoneyBRL, formatAnoMesPT, getCurrentAnoMes } from '@/lib/formatters'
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

  // CF3-v3a — Navegação de período com a MESMA ENGENHARIA de LancamentosPage:
  // 'mes' | 'hoje' | 'esta_semana' | 'periodo' + dataInicio/dataFim.
  const [filtroPeriodoTipo, setFiltroPeriodoTipo] = useState<
    'hoje' | 'esta_semana' | 'este_mes' | 'periodo' | 'mes'
  >('mes')
  const [anoMes, setAnoMes] = useState(getCurrentAnoMes())
  const [dataInicio, setDataInicio] = useState('')
  const [dataFim, setDataFim] = useState('')
  const [calendarioPopoverOpen, setCalendarioPopoverOpen] = useState(false)

  // Seletor de Modo de Visualização — mesma janela de Lançamentos. Nesta build só
  // o Regime de Competência Integral calcula; os demais mantêm o padrão.
  const [modoVisualizacao, setModoVisualizacao] = useState<ModoVisualizacao>('competencia_integral')
  const [modalModoVisualizacaoOpen, setModalModoVisualizacaoOpen] = useState(false)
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

  // CF3-v3b — Resumo do Período na Competência Integral: MESMA RPC da aba
  // Lançamentos (calcular_regime_competencia_integral_rpc), com a JANELA DESTA
  // ABA (fórmulas independentes: não lê o filtro de data de Lançamentos). A RPC
  // já soma apenas quem afeta resultado e entra o PARCELADO pelo PAI (na Data),
  // nunca pelas parcelas — exatamente o que a homologação pede.
  const [resumoIntegral, setResumoIntegral] = useState<any | null>(null)
  const [resumoIntegralErro, setResumoIntegralErro] = useState(false)

  useScrollRestauracaoMenu({ pronto: !loading })

  // Janela efetiva do período — mesma regra de LancamentosPage: 'mes' usa o mês de
  // referência (dia 1 a último dia); os demais tipos usam dataInicio/dataFim.
  const janela = useMemo(() => {
    if (filtroPeriodoTipo === 'mes' || filtroPeriodoTipo === 'este_mes') {
      return limitesDoMes(anoMes)
    }
    return {
      inicio: dataInicio || limitesDoMes(anoMes).inicio,
      fim: dataFim || limitesDoMes(anoMes).fim,
    }
  }, [filtroPeriodoTipo, anoMes, dataInicio, dataFim])

  // ---------------- CARGA DE DADOS (somente leitura, por workspace) ----------
  useEffect(() => {
    if (!wsId) return
    let vivo = true
    setLoading(true)

    const carregar = async () => {
      const inicio = janela.inicio
      const fim = janela.fim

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

    // CF3-v3b — RPC de Competência Integral com a JANELA DESTA ABA (independente
    // de Lançamentos). É a MESMA função da aba Lançamentos: soma só quem afeta
    // resultado e entra o parcelado pelo PAI (na Data), nunca pelas parcelas.
    lancamentoService
      .calcularCompetenciaIntegral(wsId, janela.inicio, janela.fim)
      .then((res) => {
        if (vivo) {
          setResumoIntegral(res)
          setResumoIntegralErro(false)
        }
      })
      .catch(() => {
        if (vivo) setResumoIntegralErro(true)
      })

    carregar().catch(() => {
      if (vivo) setLoading(false)
    })
    return () => {
      vivo = false
    }
  }, [wsId, janela.inicio, janela.fim])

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
    if (resumoIntegral) {
      return {
        prevEntradas: resumoIntegral.entradas_previstas,
        prevSaidas: resumoIntegral.saidas_previstas,
        prevResultado: resumoIntegral.resultado_previsto,
        efeEntradas: resumoIntegral.entradas_efetivadas,
        efeSaidas: resumoIntegral.saidas_efetivadas,
        efeResultado: resumoIntegral.resultado_efetivado,
      }
    }
    // Fallback (RPC indisponível): soma local pelos compromissos da própria janela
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
  }, [itens, resumoIntegral])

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

  // Navegação de período — cópia da engenharia de LancamentosPage: as setas
  // deslocam o período CONFORME O TIPO DE FILTRO ATUAL:
  //   hoje        → ±1 dia | esta_semana → ±7 dias (domingo como 1º dia)
  //   periodo     → desloca AMBAS as datas pelo tamanho do intervalo
  //   mes         → ±1 mês em anoMes (virada de ano inclusa)
  const isoDeData = (dt: Date) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`

  const navegarMes = (direcao: number) => {
    if (filtroPeriodoTipo === 'hoje') {
      if (!dataInicio) return
      const [y, m, d] = dataInicio.split('-').map(Number)
      const dt = new Date(y, m - 1, d + direcao)
      const iso = isoDeData(dt)
      setDataInicio(iso)
      setDataFim(iso)
      return
    }
    if (filtroPeriodoTipo === 'esta_semana') {
      const iniStr =
        dataInicio ||
        (() => {
          const hoje = new Date()
          const primeiro = new Date(hoje)
          primeiro.setDate(hoje.getDate() - hoje.getDay())
          return isoDeData(primeiro)
        })()
      const [y, m, d] = iniStr.split('-').map(Number)
      const novoInicio = new Date(y, m - 1, d + direcao * 7)
      const novoFim = new Date(novoInicio)
      novoFim.setDate(novoInicio.getDate() + 6)
      setDataInicio(isoDeData(novoInicio))
      setDataFim(isoDeData(novoFim))
      return
    }
    if (filtroPeriodoTipo === 'periodo') {
      if (!dataInicio || !dataFim) return
      const [ya, ma, da] = dataInicio.split('-').map(Number)
      const [yb, mb, db] = dataFim.split('-').map(Number)
      const dias = Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86400000) + 1
      const desloca = (isoStr: string) => {
        const [y, m, d] = isoStr.split('-').map(Number)
        return isoDeData(new Date(y, m - 1, d + direcao * dias))
      }
      setDataInicio(desloca(dataInicio))
      setDataFim(desloca(dataFim))
      return
    }
    // 'mes' / 'este_mes': desloca o mês de referência (virada de ano inclusa)
    const [a, m] = anoMes.split('-').map(Number)
    const d = new Date(a, m - 1 + direcao, 1)
    const novoAno = d.getFullYear()
    const novoMes = String(d.getMonth() + 1).padStart(2, '0')
    setAnoMes(`${novoAno}-${novoMes}`)
    setFiltroPeriodoTipo('mes')
  }

  const aplicarFiltroRapido = (tipo: 'hoje' | 'esta_semana' | 'este_mes' | 'periodo') => {
    const hoje = new Date()
    const hojeStr = hoje.toISOString().slice(0, 10)
    setFiltroPeriodoTipo(tipo)

    if (tipo === 'hoje') {
      setDataInicio(hojeStr)
      setDataFim(hojeStr)
    } else if (tipo === 'esta_semana') {
      const diaSemana = hoje.getDay() // 0 = domingo
      const primeiro = new Date(hoje)
      primeiro.setDate(hoje.getDate() - diaSemana)
      const ultimo = new Date(primeiro)
      ultimo.setDate(primeiro.getDate() + 6)
      setDataInicio(primeiro.toISOString().slice(0, 10))
      setDataFim(ultimo.toISOString().slice(0, 10))
    } else if (tipo === 'este_mes') {
      setAnoMes(getCurrentAnoMes())
      setFiltroPeriodoTipo('mes')
    } else if (tipo === 'periodo') {
      if (!dataInicio) setDataInicio(hojeStr)
      if (!dataFim) setDataFim(hojeStr)
    }
  }

  // Data atual do período para inicializar o calendário do Popover (como em Lançamentos)
  const dataReferenciaCalendario = (() => {
    if (dataInicio) {
      const [y, m, d] = dataInicio.split('-').map(Number)
      if (y && m && d) return new Date(y, m - 1, d)
    }
    const [y, m] = anoMes.split('-').map(Number)
    if (y && m) return new Date(y, m - 1, 1)
    return new Date()
  })()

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
      {/* 1. CABEÇALHO */}
      <div className="py-0.5">
        <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
          <CalendarIcon className="w-5 h-5 text-teal-600" />
          Compromissos Financeiros
        </h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Somente leitura — pagar, editar e excluir chegam na CF4. Data do compromisso = vencimento.
        </p>
      </div>

      {/* 1.1 NAVEGAÇÃO DE PERÍODO — MESMA ENGENHARIA DE LANÇAMENTOS (CF3-v3a):
          setas deslocam o período conforme o tipo de filtro; o botão do calendário
          abre o CALENDÁRIO DE DATAS; o rótulo da competência abre o dropdown
          Hoje / Esta semana / Este mês / Escolher período (com campos de/até). */}
      <div className="bg-white rounded-2xl p-3 sm:p-4 border border-slate-200/80 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs font-semibold text-slate-600 mr-1">Período</span>

          {/* Seta anterior */}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navegarMes(-1)}
            className="h-8 w-8 text-slate-700 hover:bg-slate-100 rounded-lg"
            title="Período anterior"
            aria-label="Período anterior"
          >
            <ChevronLeft className="w-4 h-4" />
          </Button>

          {/* Dropdown com opções de período (idêntico a Lançamentos) */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="px-2.5 py-1 text-xs sm:text-sm font-bold text-slate-800 hover:bg-slate-100 rounded-lg flex items-center gap-1 transition select-none"
              >
                <span>
                  {filtroPeriodoTipo === 'mes'
                    ? formatAnoMesPT(anoMes)
                    : filtroPeriodoTipo === 'hoje'
                      ? (dataInicio || '').split('-').reverse().join('/')
                      : `${(dataInicio || '').split('-').reverse().join('/')} até ${(dataFim || '').split('-').reverse().join('/')}`}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48 text-xs bg-white border-slate-200">
              <DropdownMenuItem
                onClick={() => aplicarFiltroRapido('hoje')}
                className="cursor-pointer font-medium"
              >
                Hoje
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => aplicarFiltroRapido('esta_semana')}
                className="cursor-pointer font-medium"
              >
                Esta semana
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => aplicarFiltroRapido('este_mes')}
                className="cursor-pointer font-medium"
              >
                Este mês
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => aplicarFiltroRapido('periodo')}
                className="cursor-pointer font-medium"
              >
                Escolher período
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Botão do calendário abre o CALENDÁRIO DE DATAS (mesmo componente de Lançamentos) */}
          <Popover open={calendarioPopoverOpen} onOpenChange={setCalendarioPopoverOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-slate-600 hover:bg-slate-100 hover:text-slate-900 rounded-lg"
                title="Abrir calendário para escolher data/competência"
                aria-label="Abrir calendário para escolher data"
              >
                <CalendarIcon className="w-4 h-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="center"
              className="w-auto p-0 bg-white border-slate-200 shadow-lg"
            >
              <div className="p-3">
                <Calendar
                  mode="single"
                  selected={dataReferenciaCalendario}
                  onSelect={(date) => {
                    if (date) {
                      const y = date.getFullYear()
                      const m = String(date.getMonth() + 1).padStart(2, '0')
                      const d = String(date.getDate()).padStart(2, '0')
                      const iso = `${y}-${m}-${d}`
                      setAnoMes(`${y}-${m}`)
                      setDataInicio(iso)
                      setDataFim(iso)
                      setFiltroPeriodoTipo('periodo')
                      setCalendarioPopoverOpen(false)
                    }
                  }}
                  initialFocus
                />
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[11px] text-slate-500"
                    onClick={() => {
                      aplicarFiltroRapido('este_mes')
                      setCalendarioPopoverOpen(false)
                    }}
                  >
                    Mês Atual
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-[11px] text-slate-500"
                    onClick={() => setCalendarioPopoverOpen(false)}
                  >
                    Fechar
                  </Button>
                </div>
              </div>
            </PopoverContent>
          </Popover>

          {/* Seta próximo */}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => navegarMes(1)}
            className="h-8 w-8 text-slate-700 hover:bg-slate-100 rounded-lg"
            title="Próximo período"
            aria-label="Próximo período"
          >
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Caixa de período customizado quando 'periodo' estiver ativo (como em Lançamentos) */}
      {filtroPeriodoTipo === 'periodo' && (
        <div className="bg-white rounded-xl p-2.5 px-3 border border-slate-200 flex flex-wrap items-center gap-2.5 text-xs">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-slate-500 font-medium shrink-0">De:</span>
            <Input
              type="date"
              value={dataInicio}
              onChange={(e) => setDataInicio(e.target.value)}
              className="w-full min-w-0 sm:w-36 text-xs h-7"
              aria-label="Data inicial do período"
            />
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-slate-500 font-medium shrink-0">Até:</span>
            <Input
              type="date"
              value={dataFim}
              onChange={(e) => setDataFim(e.target.value)}
              className="w-full min-w-0 sm:w-36 text-xs h-7"
              aria-label="Data final do período"
            />
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFiltroPeriodoTipo('mes')}
            className="h-7 text-xs text-slate-500 hover:text-slate-800"
          >
            <X className="w-3.5 h-3.5 mr-1" />
            Voltar para mês
          </Button>
        </div>
      )}

      {/* 2. RESUMO DO PERÍODO — 1 único card com 4 colunas, fiel a Lançamentos
          (CF3-v3a: apenas a FORMA visual; números/consistência vêm na CF3-v3b) */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 mb-2.5">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-700">
            Resumo do Período
          </div>

          {/* Regime de — seletor idêntico ao de Lançamentos (quadradinho com 2 linhas) */}
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-slate-500 font-medium">Regime de</span>
            <span className="text-xs font-bold text-slate-800">Competência Integral</span>

            <TooltipProvider delayDuration={150}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => setModalModoVisualizacaoOpen(true)}
                    aria-label="Modo de Visualização"
                    className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center transition shadow-2xs hover:border-slate-300"
                  >
                    {/* Ícone de quadradinho com 2 linhas */}
                    <svg
                      className="w-3.5 h-3.5 text-slate-700"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="3" y="3" width="18" height="18" rx="3" ry="3" />
                      <line x1="7" y1="9" x2="17" y2="9" />
                      <line x1="7" y1="15" x2="17" y2="15" />
                    </svg>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="text-xs font-medium">
                  Modo de Visualização
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="text-xs w-full text-right border-collapse">
            <thead>
              <tr className="text-[11px] uppercase tracking-wider font-semibold">
                <th className="text-left pr-4 w-28"></th>
                <th className="px-3 text-[#16A34A]">Entradas</th>
                <th className="px-3 text-[#DC2626]">Saídas</th>
                <th className="pl-3">Resultado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {/* Linha 1: Previsto (intensidade suavizada 40-60%) */}
              <tr>
                <td className="text-left pr-4 py-1.5 font-medium text-slate-500 text-[11px]">
                  Previsto
                </td>
                <td className="px-3 py-1.5 font-semibold text-[#16A34A]/60">
                  {formatMoneyBRL(resumo.prevEntradas)}
                </td>
                <td className="px-3 py-1.5 font-semibold text-[#DC2626]/60">
                  {formatMoneyBRL(resumo.prevSaidas)}
                </td>
                <td
                  className={`pl-3 py-1.5 font-semibold ${
                    resumo.prevResultado >= 0 ? 'text-[#2563EB]/60' : 'text-[#EA580C]/60'
                  }`}
                >
                  {formatMoneyBRL(resumo.prevResultado)}
                </td>
              </tr>

              {/* Linha 2: Efetivado (intensidade cheia 100%) */}
              <tr>
                <td className="text-left pr-4 py-1.5 font-bold text-slate-700 text-[11px]">
                  Efetivado
                </td>
                <td className="px-3 py-1.5 font-bold text-[#16A34A]">
                  {formatMoneyBRL(resumo.efeEntradas)}
                </td>
                <td className="px-3 py-1.5 font-bold text-[#DC2626]">
                  {formatMoneyBRL(resumo.efeSaidas)}
                </td>
                <td
                  className={`pl-3 py-1.5 font-bold ${
                    resumo.efeResultado >= 0 ? 'text-[#2563EB]' : 'text-[#EA580C]'
                  }`}
                >
                  {formatMoneyBRL(resumo.efeResultado)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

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
                      {nome} | FATURA {formatoCompetencia(fatura?.competencia ?? anoMes)}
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
                        Valor do lançamento pai:{' '}
                        <strong>
                          {formatMoneyBRL(
                            // CF3-v3b (homologação): o pai guarda o VALOR ORIGINAL do
                            // lançamento (100,00 em 5x → 100,00). NUNCA multiplicar
                            // pela quantidade de parcelas (gerava 500,00).
                            Number(
                              (pai as any).valor_total != null
                                ? (pai as any).valor_total
                                : (pai as any).valor,
                            ),
                          )}
                        </strong>
                      </p>
                      <p className="text-slate-500 text-xs">
                        {String((pai as any).tipo === 'receita' ? 'Receita' : 'Despesa')} parcelada
                        em {Number(parcela?.total_parcelas || 1)}x — o pai impacta resultado e
                        orçamento na Competência Integral, pela Data do lançamento.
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

      {/* MODAL DO SELETOR DE MODO DE VISUALIZAÇÃO (3 MODOS) — MESMA JANELA DE LANÇAMENTOS.
          Nesta build só o Competência Integral calcula; os demais mantêm o padrão. */}
      <ModalModoVisualizacao
        open={modalModoVisualizacaoOpen}
        onOpenChange={setModalModoVisualizacaoOpen}
        modoAtual={modoVisualizacao}
        onSelecionarModo={(novoModo) => {
          if (novoModo === 'competencia_integral') {
            setModoVisualizacao('competencia_integral')
            toast.success('Visualização definida para Regime de Competência Integral.')
          } else {
            // Modos 2 e 3 em breve
            toast.info(
              'Este modo estará disponível em breve com o Orçamento. O modo padrão (Competência Integral) foi mantido.',
            )
          }
        }}
      />
    </div>
  )
}
