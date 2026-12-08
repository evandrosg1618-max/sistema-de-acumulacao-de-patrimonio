import React, { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'
import { useGlobalLoading } from '@/contexts/LoadingContext'
import {
  cartaoService,
  faturaService,
  contaService,
  lancamentoService,
  categoriaService,
  fixoService,
  meioPagamentoService,
} from '@/services/sap'
import { Cartao, Fatura, Conta, Lancamento, TipoLancamento, MeioPagamento } from '@/types/sap'
import {
  formatMoneyBRL,
  getCurrentAnoMes,
  formatAnoMesPT,
  getTodayDateString,
} from '@/lib/formatters'
import {
  CreditCard,
  Plus,
  Edit2,
  Trash2,
  Calendar,
  AlertCircle,
  Check,
  ShieldCheck,
  Sparkles,
  Receipt,
  CheckCircle2,
  Clock,
  RotateCcw,
  Scale,
  Landmark,
  Filter,
  ChevronRight,
  ChevronDown,
  Layers,
  ChevronLeft,
  RefreshCw,
  AlertTriangle,
  Upload,
  Archive,
  ArchiveRestore,
} from 'lucide-react'
import { BrandLogoPicker, BrandLogoDisplay } from '@/components/BrandLogoPicker'
import { obterInstituicaoPorId } from '@/components/InstituicoesFinanceiras'
import { ModalLancamento } from '@/components/ModalLancamento'
import { ModalPagamentoFatura } from '@/components/ModalPagamentoFatura'
import { ModalEscolhaEscopoSerie, EscopoSerie } from '@/components/ModalEscolhaEscopoSerie'
import { ModalAvisoBloqueioFatura, InfoBloqueioFatura } from '@/components/ModalAvisoBloqueioFatura'
import { ModalConfirmacaoExclusao } from '@/components/ModalConfirmacaoExclusao'
import { ConciliarFaturaModal } from '@/components/ConciliarFaturaModal'
import { CentralAjustesModal } from '@/components/CentralAjustesModal'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { toast } from 'sonner'
import { ModalCapturarImportar } from '@/components/captura/ModalCapturarImportar'
import { valorDeTextoMonetarioBR } from '@/lib/monetario'
import { useRef } from 'react'
import { deslocarCompetencia } from '@/lib/historicoFaturas'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Checkbox } from '@/components/ui/checkbox'
import { somarTotaisFaturas } from '@/lib/totaisFaturasCompetencia'
import { useOrdenacaoMenu, AlcaArraste } from '@/hooks/useOrdenacaoMenu'
// D2-parte 3 — arraste pelo CARD INTEIRO da linha (propsLinhaArraste + data-ordem-id);
// AlcaArraste segue apenas como INDICADOR visual do arraste.

// P3/P2: filtro de classe (estrutura real, nunca texto da descrição) + ordem pela data ORIGINAL.
// Aplicados sobre a coleção já unificada e pré-ordenada pelo service (padrão Data ↓).
type FiltroClasseFatura = 'todas' | 'avista' | 'parceladas' | 'fixos'

function aplicarFiltroClasseEOrdem(
  itens: any[],
  filtro: FiltroClasseFatura,
  ordem: 'desc' | 'asc',
) {
  const filtrados = itens.filter((i) =>
    filtro === 'todas'
      ? true
      : filtro === 'avista'
        ? i.classe_item === 'avista'
        : filtro === 'fixos'
          ? i.classe_item === 'recorrente'
          : i.classe_item === 'parcelada',
  )
  // O service já entrega ordenado por data original (desc) com desempate estável
  // (data → descrição → id técnico). Inverter para Data ↑ mantém os mesmos critérios.
  return ordem === 'asc' ? filtrados.slice().reverse() : filtrados
}

const BANDEIRAS = ['Mastercard', 'Visa', 'Elo', 'American Express', 'Hipercard', 'Outro']

const PALETA_CORES = [
  '#4F46E5', // Indigo
  '#2563EB', // Blue
  '#9333EA', // Purple
  '#DB2777', // Pink
  '#E11D48', // Rose
  '#D97706', // Amber
  '#059669', // Emerald
  '#0891B2', // Cyan
  '#1E293B', // Slate Escuro
]

export default function CartoesPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { currentWorkspace, user } = useAuth()
  const { isProcessing, runWithLock } = useGlobalLoading()
  const [cartoes, setCartoes] = useState<Cartao[]>([])
  const [contas, setContas] = useState<Conta[]>([])
  const [faturasMap, setFaturasMap] = useState<Record<string, Fatura[]>>({})
  const faturasMapRef = useRef<Record<string, Fatura[]>>({})
  faturasMapRef.current = faturasMap
  // Item 2 (0.0.166): indicador de carregamento do histórico sob demanda
  const [carregandoHistorico, setCarregandoHistorico] = useState<Record<string, boolean>>({})
  // (modoHistorico/setModoHistorico declarado UMA única vez no bloco de Gestão de
  // faturas e competências, linha ~142 — a duplicata daqui foi removida p/ corrigir o build)
  const [loading, setLoading] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingCartao, setEditingCartao] = useState<Cartao | null>(null)
  const [saving, setSaving] = useState(false)

  // Gestão de faturas e competências (Build 3)
  const [cartaoExpandido, setCartaoExpandido] = useState<string | null>(null)
  // P2/P3/P7: filtros da seção "Compras e Parcelas" preservados em memória durante operações
  const [filtroClasseFatura, setFiltroClasseFatura] = useState<FiltroClasseFatura>('todas')
  const [ordemItensFatura, setOrdemItensFatura] = useState<'desc' | 'asc'>('desc')
  // Item 2 (0.0.166): modo de exibição do histórico de Outras Competências —
  // 'padrao' = anterior + próxima da competência em exibição; 'expandido' = 12+12
  // (definição movida para cá; a duplicata anterior foi removida para corrigir o build)
  const [modoHistorico, setModoHistorico] = useState<'padrao' | 'expandido'>('padrao')
  // P5: conciliação da fatura (SAP × banco)
  const [modalConciliarOpen, setModalConciliarOpen] = useState(false)
  const [conciliarCartao, setConciliarCartao] = useState<Cartao | null>(null)
  const [faturaParaPagar, setFaturaParaPagar] = useState<Fatura | null>(null)
  const [cartaoFaturaPagar, setCartaoFaturaPagar] = useState<Cartao | null>(null)
  const [modalPagamentoOpen, setModalPagamentoOpen] = useState(false)
  const [lancamentosFatura, setLancamentosFatura] = useState<Record<string, Lancamento[]>>({})
  const [carregandoDetalheFatura, setCarregandoDetalheFatura] = useState<string | null>(null)

  // Categorias para ModalLancamento dentro da fatura
  const [categorias, setCategorias] = useState<any[]>([])
  // C1-parte 3b — carteiras individuais (espécie) para o dropdown "Pago com"
  const [carteirasDinheiro, setCarteirasDinheiro] = useState<MeioPagamento[]>([])

  // Modal de Lançamento direto na fatura
  const [modalLancamentoOpen, setModalLancamentoOpen] = useState(false)
  const [lancamentoFaturaEmEdicao, setLancamentoFaturaEmEdicao] = useState<any>(null)
  const [cartaoIdParaNovoLanc, setCartaoIdParaNovoLanc] = useState<string>('')
  const [dataPadraoParaNovoLanc, setDataPadraoParaNovoLanc] = useState<string>('')

  // Modal de aviso de bloqueio por fatura paga (fecha apenas com botão 'X')
  const [bloqueioFaturaInfo, setBloqueioFaturaInfo] = useState<InfoBloqueioFatura | null>(null)
  const [modalBloqueioOpen, setModalBloqueioOpen] = useState(false)

  // BLOCO 3: Modal unificado AlertDialog para confirmações
  const [modalConfirmacaoExclusaoOpen, setModalConfirmacaoExclusaoOpen] = useState(false)
  const [modalConfirmacaoConfig, setModalConfirmacaoConfig] = useState<{
    title: string
    description: string
    isAlertOnly?: boolean
    confirmText?: string
    cancelText?: string
    onConfirm: () => Promise<void> | void
  }>({
    title: 'Exclusão',
    description: '',
    isAlertOnly: false,
    confirmText: 'OK',
    cancelText: 'Cancelar',
    onConfirm: () => {},
  })

  // Modal de escolha de escopo único "Todos"
  const [modalEscopoOpen, setModalEscopoOpen] = useState(false)
  const [acaoEscopo, setAcaoEscopo] = useState<'editar' | 'excluir'>('excluir')
  const [lancamentoAlvoEscopo, setLancamentoAlvoEscopo] = useState<any>(null)
  const [dadosEdicaoPendentes, setDadosEdicaoPendentes] = useState<any>(null)
  const [processandoEscopo, setProcessandoEscopo] = useState(false)
  const [statusSerieFixa, setStatusSerieFixa] = useState<{
    temPagas: boolean
    competenciasPagas: string[]
  }>({ temPagas: false, competenciasPagas: [] })
  // Build 2 (recorrentes): bloqueio de pagos do trecho (da data escolhida em diante)
  const [dataAlvoPagaEscopo, setDataAlvoPagaEscopo] = useState<boolean>(false)
  const [datasPagasTrechoEscopo, setDatasPagasTrechoEscopo] = useState<string[]>([])

  // Competência selecionada para visualização detalhada em cada cartão
  const [competenciaFiltro, setCompetenciaFiltro] = useState<string>(() => {
    const urlComp = searchParams.get('competencia')
    return urlComp && /^\d{4}-\d{2}$/.test(urlComp) ? urlComp : getCurrentAnoMes()
  })
  const [resumosFatura, setResumosFatura] = useState<Record<string, any>>({})
  const [recalculando, setRecalculando] = useState(false)

  // Build C 3.1 — filtro "Minhas Contas" do menu Cartões: o TÍTULO do card é o
  // próprio filtro (modelo do menu Lançamentos). NENHUMA conta pré-marcada; Set
  // vazio = nenhuma conta visível. NÃO persiste entre acessos (decisão do usuário).
  const [contasMarcadasCartoes, setContasMarcadasCartoes] = useState<Set<string>>(new Set())
  const [popoverContasCartoesOpen, setPopoverContasCartoesOpen] = useState(false)

  // BLOCO 3: Modal Capturar / Importar (Fatura | NFC-e | NF-e Em breve)
  const [modalCapturarAberto, setModalCapturarAberto] = useState(false)

  // Parte B (0.0.152) — Central de Ajustes: Fatura do cartão → "Incluir na Fatura" →
  // botão "Central de Ajustes" do ModalLancamento abre a Central aqui também.
  const [centralAjustesOpen, setCentralAjustesOpen] = useState(false)

  // C4 — card "Ajuste de Fatura" da Central: o ModalLancamento do host da Fatura
  // passa a aceitar tipo 'ajuste' (antes hardcoded "despesa"), para que a Central
  // aberta pela fatura consiga abrir a funcionalidade de Ajuste de Fatura.
  const [tipoModalFatura, setTipoModalFatura] = useState<'despesa' | 'ajuste'>('despesa')

  // Form
  const [nome, setNome] = useState('')
  const [bandeira, setBandeira] = useState('Mastercard')
  const [diaFechamento, setDiaFechamento] = useState('10')
  const [diaVencimento, setDiaVencimento] = useState('20')
  const [limite, setLimite] = useState('5.000,00')
  const [cor, setCor] = useState('#4F46E5')
  const [iconeLogo, setIconeLogo] = useState<string>('')
  const [pontosPorDolar, setPontosPorDolar] = useState<string>('0')

  const wsId =
    currentWorkspace?.workspace_id || localStorage.getItem('sap_active_workspace_id') || undefined

  const carregarCartoes = async () => {
    if (!wsId) return
    // REQUISITO 2: Materialização preguiçosa de fixos pendentes
    try {
      await fixoService.materializarPendentes(wsId, user?.id)
    } catch (matErr) {
      console.warn('Erro silencioso na materialização prévia de fixos:', matErr)
    }

    setLoading(true)
    try {
      // C2 — carrega TAMBÉM os cartões arquivados (inativos): continuam na
      // listagem em baixo contraste, com botão Desarquivar ativo.
      const [data, contasList, catsList, dinList] = await Promise.all([
        cartaoService.list(wsId, true),
        contaService.list(wsId, false),
        categoriaService.listComSubcategorias(wsId),
        meioPagamentoService.listDinheiroComSaldo(wsId, true),
      ])
      setCartoes(data)
      setContas(contasList)
      setCategorias(catsList)
      setCarteirasDinheiro(dinList)

      // Item 2 (0.0.166): carregamento SOB DEMANDA do histórico de faturas.
      // Antes: listFaturasCartao carregava TODAS as competências de cada cartão.
      // Agora: apenas o resumo da competência em exibição é buscado aqui; o
      // histórico (anterior/próxima, e depois 12+12) é carregado sob demanda
      // por expandirFaturasFaixa() — sem alterar totais nem status.
      const t0Faturas = performance.now()
      const resumosTemp: Record<string, any> = {}

      await Promise.all(
        data.map(async (c) => {
          try {
            const resumo = await faturaService.getResumoFaturaCompetencia(
              wsId,
              c.id,
              competenciaFiltro,
            )
            resumosTemp[c.id] = resumo
          } catch (e) {
            console.warn('Erro ao carregar resumo da fatura:', e)
          }
        }),
      )
      setResumosFatura(resumosTemp)

      const tFaturas = Math.round(performance.now() - t0Faturas)
      console.info(`[SAP-perf] CartoesPage: fatura da competência carregada em ${tFaturas}ms`)

      // Histórico padrão (anterior + próxima) em paralelo, sem bloquear a tela
      await Promise.all(
        data.map((c) => expandirFaturasFaixa(c.id, 'padrao', competenciaFiltro, resumosTemp[c.id])),
      )
    } catch (err: any) {
      toast.error('Erro ao carregar cartões: ' + (err.message || 'tente novamente'))
    } finally {
      setLoading(false)
    }
  }

  // Navegar competência (mês anterior/próximo)
  const mudarCompetencia = async (deltaMeses: number) => {
    const [anoStr, mesStr] = competenciaFiltro.split('-')
    let a = parseInt(anoStr, 10)
    let m = parseInt(mesStr, 10) + deltaMeses
    if (m > 12) {
      m = 1
      a += 1
    } else if (m < 1) {
      m = 12
      a -= 1
    }
    const novaComp = `${a}-${String(m).padStart(2, '0')}`
    await selecionarCompetencia(novaComp)
  }

  // Selecionar competência específica (ao clicar em card de fatura em Outras Competências
  // ou ao navegar com as setas). Item 2: recalcula o resumo da competência e garante
  // anterior/próxima carregadas (o que já veio em outra faixa não é refetchado).
  const selecionarCompetencia = async (novaComp: string) => {
    setCompetenciaFiltro(novaComp)
    if (!wsId) return
    setRecalculando(true)
    try {
      const resumosTemp: Record<string, any> = {}
      for (const c of cartoes) {
        const resumo = await faturaService.getResumoFaturaCompetencia(wsId, c.id, novaComp)
        resumosTemp[c.id] = resumo
      }
      setResumosFatura(resumosTemp)
      await Promise.all(
        cartoes.map((c) => expandirFaturasFaixa(c.id, 'padrao', novaComp, resumosTemp[c.id])),
      )
    } finally {
      setRecalculando(false)
    }
  }

  // Item 2 (0.0.166): carregamento SOB DEMANDA do histórico de faturas.
  // modoBusca 'padrao' → apenas ANTERIOR (comp-1) e PRÓXIMA (comp+1) da competência
  // em exibição; 'expandido' → 12 anteriores + 12 posteriores. O que já foi buscado
  // NÃO é refetchado: cada lado só busca a parte da faixa ainda não carregada.
  const expandirFaturasFaixa = async (
    cartaoId: string,
    modoBusca: 'padrao' | 'expandido',
    competenciaAtual: string,
    resumo?: any,
  ) => {
    if (!wsId) return
    const jaCarregadas = faturasMapRef.current[cartaoId] || []
    const compsCarregadas = new Set(jaCarregadas.map((f) => f.competencia))

    // Fatura da competência atual (derivada do resumo) entra na lista também
    const faturaAtual: any | null = resumo?.fatura ? { ...resumo.fatura } : null

    // Faixas-alvo por lado (strings YYYY-MM comparáveis lexicograficamente)
    const alcanceLados = (() => {
      if (modoBusca === 'padrao') {
        return [
          {
            lado: 'ant',
            ini: deslocarCompetencia(competenciaAtual, -1),
            fim: deslocarCompetencia(competenciaAtual, -1),
          },
          {
            lado: 'pos',
            ini: deslocarCompetencia(competenciaAtual, 1),
            fim: deslocarCompetencia(competenciaAtual, 1),
          },
        ]
      }
      return [
        {
          lado: 'ant',
          ini: deslocarCompetencia(competenciaAtual, -12),
          fim: deslocarCompetencia(competenciaAtual, -1),
        },
        {
          lado: 'pos',
          ini: deslocarCompetencia(competenciaAtual, 1),
          fim: deslocarCompetencia(competenciaAtual, 12),
        },
      ]
    })()

    // Só busca o trecho ainda não carregado de cada lado
    const faltantes = alcanceLados
      .map(({ lado, ini, fim }) => {
        const doLado = jaCarregadas.filter((f) => f.competencia >= ini && f.competencia <= fim)
        if (lado === 'ant') {
          // lado anterior: o mais antigo já carregado define a borda superior
          const maisAntigaCarregada = doLado.reduce<string | null>(
            (min, f) => (min === null || f.competencia < min ? f.competencia : min),
            null,
          )
          const fimEfetivo = maisAntigaCarregada
            ? deslocarCompetencia(maisAntigaCarregada, -1)
            : fim
          return fimEfetivo >= ini ? { ini, fim: fimEfetivo } : null
        }
        // lado posterior: o mais recente já carregado define a borda inferior
        const maisRecenteCarregada = doLado.reduce<string | null>(
          (max, f) => (max === null || f.competencia > max ? f.competencia : max),
          null,
        )
        const iniEfetivo = maisRecenteCarregada ? deslocarCompetencia(maisRecenteCarregada, 1) : ini
        return iniEfetivo <= fim ? { ini: iniEfetivo, fim } : null
      })
      .filter((f): f is { ini: string; fim: string } => f !== null)

    if (faltantes.length === 0) {
      // Nada novo a buscar — só garante a fatura atual consolidada na lista
      if (faturaAtual && !compsCarregadas.has(faturaAtual.competencia)) {
        consolidarFaturas(cartaoId, [], faturaAtual)
      }
      return
    }

    setCarregandoHistorico((prev) => ({ ...prev, [cartaoId]: true }))
    try {
      const resultados = await Promise.all(
        faltantes.map(({ ini, fim }) =>
          faturaService.listFaturasCartaoFaixa(wsId, cartaoId, ini, fim),
        ),
      )
      consolidarFaturas(cartaoId, resultados.flat(), faturaAtual)
    } catch (e) {
      console.warn('Erro ao carregar faturas da faixa:', e)
    } finally {
      setCarregandoHistorico((prev) => {
        const copy = { ...prev }
        delete copy[cartaoId]
        return copy
      })
    }
  }

  // Consolida faturas novas + fatura atual no estado, SEM duplicar competência
  const consolidarFaturas = (cartaoId: string, novas: any[], faturaAtual: any | null) => {
    setFaturasMap((prev) => {
      const existentes = (prev[cartaoId] || []).filter(
        (f) =>
          !(faturaAtual && f.id === faturaAtual.id) && f.competencia !== faturaAtual?.competencia,
      )
      const mapa = new Map<string, any>()
      if (faturaAtual) mapa.set(faturaAtual.competencia, faturaAtual)
      for (const f of existentes) mapa.set(f.competencia, f)
      for (const f of novas) if (!mapa.has(f.competencia)) mapa.set(f.competencia, f)
      const lista = Array.from(mapa.values())
      lista.sort((a, b) => a.competencia.localeCompare(b.competencia))
      return { ...prev, [cartaoId]: lista }
    })
  }

  // Forçar recálculo manual caso o usuário solicite
  const forcarRecalculo = async () => {
    if (!wsId) return
    setRecalculando(true)
    try {
      const resumosTemp: Record<string, any> = {}
      for (const c of cartoes) {
        await faturaService.recalcularValorFatura(wsId, c.id, competenciaFiltro)
        const resumo = await faturaService.getResumoFaturaCompetencia(
          wsId,
          c.id,
          competenciaFiltro,
          true,
        )
        resumosTemp[c.id] = resumo
      }
      setResumosFatura(resumosTemp)
      toast.success('Faturas recalculadas e sincronizadas!')
    } catch (e: any) {
      toast.error('Erro ao recalcular: ' + (e.message || ''))
    } finally {
      setRecalculando(false)
    }
  }

  const verLancamentosDaFatura = async (cartaoId: string, faturaId: string, comp: string) => {
    if (!wsId) return
    if (lancamentosFatura[faturaId]) {
      // Toggle
      const copy = { ...lancamentosFatura }
      delete copy[faturaId]
      setLancamentosFatura(copy)
      return
    }

    setCarregandoDetalheFatura(faturaId)
    try {
      const lancs = await lancamentoService.list(wsId, {
        cartaoId: cartaoId,
        competencia: comp,
      })
      setLancamentosFatura((prev) => ({ ...prev, [faturaId]: lancs }))
    } catch (err: any) {
      toast.error('Erro ao carregar compras da fatura')
    } finally {
      setCarregandoDetalheFatura(null)
    }
  }

  const abrirModalPagarFatura = (fatura: Fatura, cartao: Cartao) => {
    setFaturaParaPagar(fatura)
    setCartaoFaturaPagar(cartao)
    setModalPagamentoOpen(true)
  }

  const handlePagarFatura = async (dados: {
    faturaId: string
    contaId: string
    valor: number
    dataPagamento: string
  }) => {
    if (!wsId) return
    await runWithLock(async () => {
      try {
        await faturaService.pagarFatura({
          workspace_id: wsId,
          fatura_id: dados.faturaId,
          conta_id: dados.contaId,
          valor: dados.valor,
          data_pagamento: dados.dataPagamento,
          userId: user?.id,
        })
        toast.success('Fatura quitada com sucesso! Saldo bancário baixado.')
        await carregarCartoes()
      } catch (err: any) {
        toast.error(
          'Não foi possível concluir o pagamento — ' +
            (err.message || 'verifique e clique novamente; se persistir, atualize a página.'),
        )
        throw err
      }
    }, 'Processando pagamento da fatura com segurança no banco...')
  }

  const handleEstornarFatura = async (faturaId: string) => {
    if (!wsId) return
    setModalConfirmacaoConfig({
      title: 'Estornar Pagamento',
      description:
        'Deseja estornar o pagamento desta fatura? O pagamento será desfeito e o saldo bancário recomposto, permitindo alterações na fatura.',
      isAlertOnly: false,
      confirmText: 'OK',
      cancelText: 'Cancelar',
      onConfirm: async () => {
        setModalConfirmacaoExclusaoOpen(false)
        await runWithLock(async () => {
          try {
            await faturaService.estornarPagamentoFatura(faturaId, wsId, user?.id)
            toast.success('Pagamento estornado com sucesso! A fatura pode ser alterada novamente.')
            await carregarCartoes()
          } catch (err: any) {
            toast.error(
              'Não foi possível estornar o pagamento da fatura — ' +
                (err.message || 'verifique e clique novamente; se persistir, atualize a página.'),
            )
          }
        }, 'Estornando pagamento e recompondo saldos das contas...')
      },
    })
    setModalConfirmacaoExclusaoOpen(true)
  }

  // P5: abrir conciliação da fatura (peso visual secundário ao Pagar Fatura)
  const abrirConciliarFatura = (cartao: Cartao) => {
    const resumo = resumosFatura[cartao.id]
    if (!resumo?.fatura) {
      toast.error('Fatura não encontrada para esta competência — não há valor para conciliar.')
      return
    }
    setConciliarCartao(cartao)
    setModalConciliarOpen(true)
  }

  // P5/P6: NUNCA cria o Ajuste automaticamente — apenas abre o formulário EXISTENTE
  // (Novo Lançamento → Ajuste) pré-preenchido; o usuário revisa e confirma.
  const handleCriarAjusteConciliacao = (diferenca: number) => {
    const cartao = conciliarCartao
    const resumo = cartao ? resumosFatura[cartao.id] : undefined
    setModalConciliarOpen(false)
    if (!cartao || !resumo?.fatura) {
      toast.error('Não foi possível identificar a fatura para criar o Ajuste.')
      return
    }
    const compFatura = resumo.fatura.competencia || competenciaFiltro
    // Data dentro da competência conciliada garante o lançamento na fatura correta
    const dataAjuste = resumo.fatura.data_fechamento || `${compFatura}-01`
    setLancamentoFaturaEmEdicao({
      id: undefined,
      tipo: 'ajuste',
      descricao: `Ajuste de conciliação da fatura ${formatAnoMesPT(compFatura)}`,
      valor: Math.abs(Number(diferenca.toFixed(2))),
      data: dataAjuste,
      meio_pagamento_tipo: 'CARTAO',
      cartao_id: cartao.id,
      regime: 'unico',
      status_pagamento: 'pendente',
      subtipo_ajuste: 'ajuste_tecnico_sap',
      efeito_fatura: diferenca > 0 ? 'aumenta' : 'reduz',
      afeta_resultado: false,
      afeta_orcamento: false,
    } as any)
    setCartaoIdParaNovoLanc(cartao.id)
    setModalLancamentoOpen(true)
  }

  // REQUISITOS 2, 3 e 4: Ações de Lançamentos dentro da Fatura
  const abrirNovoLancamentoNaFatura = (cartao: Cartao) => {
    const resumo = resumosFatura[cartao.id]
    // Requisito 2: Bloquear inclusão se a fatura já estiver paga
    if (resumo?.status === 'paga' || (resumo?.fatura && resumo.fatura.status === 'paga')) {
      setBloqueioFaturaInfo({
        competencia: competenciaFiltro,
        acao: 'inclusao',
        detalhes: `A fatura de ${cartao.nome} (${competenciaFiltro}) já foi paga. Desfaça o pagamento para liberar novos lançamentos.`,
      })
      setModalBloqueioOpen(true)
      return
    }

    setLancamentoFaturaEmEdicao(null)
    setCartaoIdParaNovoLanc(cartao.id)

    // Requisito 4: Preencher previamente a data do lançamento com o dia e mês de fechamento
    // correspondentes à competência da fatura que está sendo editada
    const dataFechamentoComp = faturaService.calcularDataFechamentoDaCompetencia(
      competenciaFiltro,
      cartao.dia_fechamento,
      cartao.dia_vencimento,
    )
    setDataPadraoParaNovoLanc(dataFechamentoComp)
    setModalLancamentoOpen(true)
  }

  const abrirEdicaoLancamentoFatura = async (item: any) => {
    const compItem = item.competencia || competenciaFiltro
    const resumo = resumosFatura[item.cartao_id]

    // Item 3 (0.0.166): bloqueio de edição depende EXCLUSIVAMENTE da fatura PAGA
    // da competência correta (calculada pela DATA DO LANÇAMENTO com os
    // dia_fechamento/dia_vencimento do cartão — nunca de fechada/vencida, nunca da
    // competencia da parcela). O resumo só é usado quando sua fatura é a mesma.
    let compDaFaturaDoLancamento = compItem
    const cartaoDoItem = cartoes.find((c) => c.id === item.cartao_id)
    if (item.cartao_id && item.data && cartaoDoItem) {
      compDaFaturaDoLancamento = faturaService.calcularCompetenciaCartao(
        item.data,
        cartaoDoItem.dia_fechamento,
        cartaoDoItem.dia_vencimento,
      )
    }

    const resumoCorrespondente =
      resumo && resumo.fatura?.competencia === compDaFaturaDoLancamento ? resumo : null
    if (
      (resumoCorrespondente && resumoCorrespondente.status === 'paga') ||
      (wsId &&
        item.cartao_id &&
        compDaFaturaDoLancamento &&
        (await faturaService.getFatura(wsId, item.cartao_id, compDaFaturaDoLancamento))?.status ===
          'paga')
    ) {
      setBloqueioFaturaInfo({
        competencia: compDaFaturaDoLancamento,
        acao: 'alteracao',
        detalhes: `A fatura desta compra (${compDaFaturaDoLancamento}) já foi paga. Para alterar, reabra a fatura primeiro.`,
      })
      setModalBloqueioOpen(true)
      return
    }

    // Se o item for uma parcela ou pertencer a um lançamento original (pai),
    // carrega o lançamento original completo para que a edição ocorra exclusivamente sobre o original.
    let alvoParaEdicao = item
    const paiId = item.lancamento_pai_id || item.lancamento_id || item.id
    if (paiId) {
      try {
        const pai = await lancamentoService.getById(paiId)
        if (pai) {
          alvoParaEdicao = pai
        }
      } catch (err) {
        console.warn('Não foi possível obter lançamento original, usando item da fatura:', err)
      }
    }

    setLancamentoFaturaEmEdicao(alvoParaEdicao)
    setCartaoIdParaNovoLanc(alvoParaEdicao.cartao_id || item.cartao_id || '')
    setModalLancamentoOpen(true)
  }

  const handleSalvarLancamentoFatura = async (dados: any, criarOutro = false) => {
    if (!wsId) return

    const regimeAnterior = lancamentoFaturaEmEdicao?.regime || 'unico'
    const regimeNovo = dados.regime || 'unico'
    const houveMudancaRegime = dados.id && regimeAnterior !== regimeNovo

    // Build 2: Interceptar série fixa para escolha de escopo ("Apenas este" / "Este e os próximos" / "Todos")
    if (dados.id && !houveMudancaRegime && (lancamentoFaturaEmEdicao?.serie_id || dados.serie_id)) {
      setDadosEdicaoPendentes(dados)
      setLancamentoAlvoEscopo(lancamentoFaturaEmEdicao)
      setAcaoEscopo('editar')
      setModalLancamentoOpen(false)
      setDataAlvoPagaEscopo(false)
      setDatasPagasTrechoEscopo([])
      try {
        const infoStatus = await fixoService.obterStatusSerieFixa(dados.id, wsId)
        setStatusSerieFixa({
          temPagas: Boolean(infoStatus.tem_pagas),
          competenciasPagas: infoStatus.competencias_pagas || [],
        })
      } catch (e) {
        console.warn('Erro ao obter status da série fixa na fatura:', e)
        setStatusSerieFixa({ temPagas: false, competenciasPagas: [] })
      }

      // Build 2: bloqueio de pagos do trecho (da data escolhida em diante)
      try {
        const bloqueio = await fixoService.calcularBloqueioPagosTrecho(
          lancamentoFaturaEmEdicao || dados,
          wsId,
        )
        setDataAlvoPagaEscopo(bloqueio.dataAlvoPaga)
        setDatasPagasTrechoEscopo(bloqueio.datasPagasTrecho)
      } catch (e) {
        console.warn('Erro ao calcular bloqueio de pagos da série na fatura:', e)
        setDataAlvoPagaEscopo(false)
        setDatasPagasTrechoEscopo([])
      }

      setModalEscopoOpen(true)
      return
    }

    // Revalidação prévia de fatura paga — Item 3 (0.0.166): MESMOS critérios de
    // abrirEdicaoLancamentoFatura: competência calculada pela DATA do lançamento;
    // bloqueio só se a fatura da competência estiver PAGA (não fechada/vencida).
    if (dados.cartao_id && dados.data) {
      const cartaoObj = cartoes.find((c) => c.id === dados.cartao_id)
      if (cartaoObj) {
        const compCalculada = faturaService.calcularCompetenciaCartao(
          dados.data,
          cartaoObj.dia_fechamento,
          cartaoObj.dia_vencimento,
        )
        const fat = await faturaService.getFatura(wsId, dados.cartao_id, compCalculada)
        if (fat && fat.status === 'paga') {
          setBloqueioFaturaInfo({
            competencia: compCalculada,
            acao: dados.id ? 'alteracao' : 'inclusao',
            detalhes: `A fatura de ${compCalculada} já está quitada. Desfaça o pagamento para salvar.`,
          })
          setModalBloqueioOpen(true)
          return
        }
      }
    }

    await runWithLock(async () => {
      try {
        if (dados.id) {
          const ehParcelado =
            (dados.quantidade_parcelas && dados.quantidade_parcelas > 1) ||
            (lancamentoFaturaEmEdicao?.total_parcelas &&
              lancamentoFaturaEmEdicao.total_parcelas > 1) ||
            Boolean(lancamentoFaturaEmEdicao?.lancamento_pai_id)

          if (ehParcelado) {
            // Frente 4: Opera SEMPRE sobre o original, regenerando atomicamente via RPC
            const paiId = lancamentoFaturaEmEdicao?.lancamento_pai_id || dados.id
            await lancamentoService.regenerarCompraParcelada(
              wsId,
              paiId,
              {
                valor: Number(dados.valor),
                data: dados.data,
                quantidade_parcelas: Number(dados.quantidade_parcelas || 1),
                descricao: dados.descricao,
                categoria_id: dados.categoria_id,
                cartao_id: dados.cartao_id,
                subcategoria_id: dados.subcategoria_id,
                observacao: dados.observacao,
                // BLOCO 3 (20261104000000): Valor Próprio/Terceiros da edição —
                // sem reescala proporcional na compra compartilhada parcelada
                valor_proprio:
                  dados.valor_proprio !== undefined && dados.valor_proprio !== null
                    ? Number(dados.valor_proprio)
                    : lancamentoFaturaEmEdicao?.valor_proprio,
                valor_terceiros:
                  dados.valor_terceiros !== undefined && dados.valor_terceiros !== null
                    ? Number(dados.valor_terceiros)
                    : lancamentoFaturaEmEdicao?.valor_terceiros,
                modalidade_saida:
                  dados.modalidade_saida || lancamentoFaturaEmEdicao?.modalidade_saida,
              },
              user?.id,
            )
            toast.success('Compra parcelada regenerada com sucesso!')
          } else {
            await lancamentoService.salvarUnificado(
              {
                ...dados,
                workspace_id: wsId,
              },
              user?.id,
            )
            toast.success('Lançamento atualizado com sucesso!')
          }
        } else {
          // REQUISITO 1: Chamada unificada para criação atômica no cartão (fixos/únicos)
          await lancamentoService.salvarUnificado(
            {
              ...dados,
              workspace_id: wsId,
              created_by: user?.id,
            },
            user?.id,
          )
          toast.success(
            dados.regime === 'fixo'
              ? 'Lançamento fixo e projeções na fatura criados!'
              : 'Compra incluída na fatura do cartão com sucesso!',
          )
        }

        setModalLancamentoOpen(false)
        setLancamentoFaturaEmEdicao(null)
        await carregarCartoes()
      } catch (err: any) {
        if (err.message && err.message.includes('fatura') && err.message.includes('paga')) {
          setBloqueioFaturaInfo({
            competencia: competenciaFiltro,
            acao: dados.id ? 'alteracao' : 'inclusao',
            detalhes: err.message,
          })
          setModalBloqueioOpen(true)
        } else {
          toast.error(
            'Não foi possível concluir — verifique e clique novamente; se persistir, atualize a página.',
          )
        }
        throw err
      }
    }, 'Processando lançamento no cartão...')
  }

  const handleExcluirLancamentoFatura = async (item: any) => {
    if (!wsId) return

    const compItem = item.competencia || competenciaFiltro
    // Item 3 (0.0.166): mesmo critério da edição — competência calculada pela
    // DATA do lançamento; bloqueio somente se a fatura estiver PAGA.
    const cartaoDoItem = cartoes.find((c) => c.id === item.cartao_id)
    const compDaFatura =
      item.cartao_id && item.data && cartaoDoItem
        ? faturaService.calcularCompetenciaCartao(
            item.data,
            cartaoDoItem.dia_fechamento,
            cartaoDoItem.dia_vencimento,
          )
        : compItem
    // Verificar se fatura está paga antes de permitir excluir
    if (item.cartao_id && compDaFatura) {
      const fat = await faturaService.getFatura(wsId, item.cartao_id, compDaFatura)
      if (fat && fat.status === 'paga') {
        setBloqueioFaturaInfo({
          competencia: compDaFatura,
          acao: 'exclusao',
          detalhes: `A fatura de ${compDaFatura} já foi paga. Para excluir, reabra a fatura primeiro.`,
        })
        setModalBloqueioOpen(true)
        return
      }
    }

    // Se o item for uma parcela ou pertencer a um lançamento original (pai),
    // a exclusão deve direcionar e impactar o lançamento original.
    let alvoParaExclusao = item
    const paiId = item.lancamento_pai_id || item.lancamento_id || item.id
    if (paiId) {
      try {
        const pai = await lancamentoService.getById(paiId)
        if (pai) {
          alvoParaExclusao = pai
        }
      } catch (err) {
        console.warn('Não foi possível obter original para exclusão:', err)
      }
    }

    // REQUISITO 2: Se for recorrente com serie_id válida apontando para série existente, abrir modal de escopo único "Todos"
    // Lançamentos órfãos (sem serie_id ou série inexistente) excluem como lançamento único
    if (alvoParaExclusao.serie_id) {
      try {
        const infoStatus = await fixoService.obterStatusSerieFixa(alvoParaExclusao.id, wsId)
        if (infoStatus.encontrado && infoStatus.serie_id) {
          setLancamentoAlvoEscopo(alvoParaExclusao)
          setAcaoEscopo('excluir')
          setStatusSerieFixa({
            temPagas: Boolean(infoStatus.tem_pagas),
            competenciasPagas: infoStatus.competencias_pagas || [],
          })
          setDataAlvoPagaEscopo(false)
          setDatasPagasTrechoEscopo([])
          // Build 2: bloqueio de pagos do trecho (da data em diante) para exclusão
          try {
            const bloqueio = await fixoService.calcularBloqueioPagosTrecho(alvoParaExclusao, wsId)
            setDataAlvoPagaEscopo(bloqueio.dataAlvoPaga)
            setDatasPagasTrechoEscopo(bloqueio.datasPagasTrecho)
          } catch (e) {
            console.warn('Erro ao calcular bloqueio de pagos da série na fatura:', e)
          }
          setModalEscopoOpen(true)
          return
        }
      } catch (e) {
        console.warn('Erro ao obter status da série fixa na fatura:', e)
      }
    }

    const ehParcelado =
      (alvoParaExclusao.total_parcelas && alvoParaExclusao.total_parcelas > 1) ||
      (alvoParaExclusao.quantidade_parcelas && alvoParaExclusao.quantidade_parcelas > 1) ||
      Boolean(alvoParaExclusao.lancamento_pai_id)

    if (ehParcelado) {
      // BLOCO 3.3 Compra parcelada: AlertDialog contendo APENAS:
      // Excluir a compra parcelada "{descrição}"? Todas as parcelas serão removidas e as faturas do cartão recalculadas.
      setModalConfirmacaoConfig({
        title: 'Excluir compra parcelada',
        description: `Excluir a compra parcelada "${alvoParaExclusao.descricao}"? Todas as parcelas serão removidas e as faturas do cartão recalculadas.`,
        isAlertOnly: false,
        confirmText: 'OK',
        cancelText: 'Cancelar',
        onConfirm: async () => {
          setModalConfirmacaoExclusaoOpen(false)
          await runWithLock(async () => {
            try {
              await lancamentoService.excluirCompraParcelada(wsId, alvoParaExclusao.id, user?.id)
              toast.success('Compra parcelada excluída e faturas recalculadas!')
              await carregarCartoes()
            } catch (err: any) {
              toast.error(
                'Não foi possível excluir a compra parcelada — ' +
                  (err.message || 'verifique e tente novamente.'),
              )
            }
          }, 'Excluindo compra parcelada e recalculando faturas...')
        },
      })
      setModalConfirmacaoExclusaoOpen(true)
      return
    }

    const estaPago = alvoParaExclusao.status_pagamento === 'pago'
    if (estaPago) {
      setModalConfirmacaoConfig({
        title: 'Exclusão de Lançamento único em Conta Movimento',
        description:
          'Este lançamento está pago. É necessário desfazer o pagamento para excluir. Desfaça o pagamento no botão da lista antes de excluir.',
        isAlertOnly: true,
        confirmText: 'OK',
        cancelText: 'Cancelar',
        onConfirm: () => {
          setModalConfirmacaoExclusaoOpen(false)
        },
      })
      setModalConfirmacaoExclusaoOpen(true)
      return
    }

    setModalConfirmacaoConfig({
      title: 'Exclusão de Lançamento único em Conta Movimento',
      description: 'Deseja excluir este lançamento ?',
      isAlertOnly: false,
      confirmText: 'OK',
      cancelText: 'Cancelar',
      onConfirm: async () => {
        setModalConfirmacaoExclusaoOpen(false)
        await runWithLock(async () => {
          try {
            await lancamentoService.deleteComEscopo(alvoParaExclusao.id, wsId, 'este', user?.id)
            toast.success('Lançamento excluído e faturas recalculadas!')
            await carregarCartoes()
          } catch (err: any) {
            toast.error(
              'Não foi possível excluir o lançamento — ' +
                (err.message || 'verifique e tente novamente.'),
            )
          }
        }, 'Excluindo lançamento da fatura...')
      },
    })
    setModalConfirmacaoExclusaoOpen(true)
  }

  const handleConfirmarEscopoFatura = async (escopo: EscopoSerie) => {
    if (!wsId || !lancamentoAlvoEscopo) return
    setProcessandoEscopo(true)
    try {
      if (acaoEscopo === 'excluir') {
        if (lancamentoAlvoEscopo?.serie_id) {
          const resFixo = await fixoService.excluirFixoComEscopo(
            lancamentoAlvoEscopo.id,
            wsId,
            escopo,
            user?.id,
          )
          toast.success(
            `${resFixo.excluidos || 1} lançamento(s) recorrente(s) excluído(s). ${
              resFixo.faturas_recalculadas && resFixo.faturas_recalculadas.length > 0
                ? `Faturas recalculadas: ${resFixo.faturas_recalculadas.join(', ')}`
                : ''
            }`,
          )
        } else {
          const res = await lancamentoService.deleteComEscopo(
            lancamentoAlvoEscopo.id,
            wsId,
            escopo,
            user?.id,
          )
          toast.success(
            `${res.excluidos} lançamento(s) excluído(s). ${
              res.faturasRecalculadas.length > 0
                ? `Faturas recalculadas: ${res.faturasRecalculadas.join(', ')}`
                : ''
            }`,
          )
        }
      } else {
        if (lancamentoAlvoEscopo?.serie_id) {
          const resFixo = await fixoService.alterarComEscopo(
            lancamentoAlvoEscopo.id,
            wsId,
            escopo,
            {
              descricao: dadosEdicaoPendentes?.descricao || lancamentoAlvoEscopo.descricao,
              valor: Number(dadosEdicaoPendentes?.valor ?? lancamentoAlvoEscopo.valor),
              data: dadosEdicaoPendentes?.data || lancamentoAlvoEscopo.data,
              categoria_id: dadosEdicaoPendentes?.categoria_id,
              subcategoria_id: dadosEdicaoPendentes?.subcategoria_id,
              observacao: dadosEdicaoPendentes?.observacao,
              prazo: dadosEdicaoPendentes?.fixo?.prazo,
              quantidade_total: dadosEdicaoPendentes?.fixo?.quantidade_total,
              periodicidade: dadosEdicaoPendentes?.fixo?.periodicidade,
              meio_pagamento_tipo: dadosEdicaoPendentes?.meio_pagamento_tipo,
              // C1-parte 3c — carteira da série fixa (DINHEIRO + meio_pagamento_id)
              meio_pagamento_id: dadosEdicaoPendentes?.meio_pagamento_id ?? null,
              conta_origem_id: dadosEdicaoPendentes?.conta_origem_id,
              conta_destino_id: dadosEdicaoPendentes?.conta_destino_id,
              cartao_id: dadosEdicaoPendentes?.cartao_id,
              pago_primeira: Boolean(
                dadosEdicaoPendentes?.fixo?.pago_primeira ??
                dadosEdicaoPendentes?.status_pagamento === 'pago',
              ),
            },
            user?.id,
          )
          toast.success(
            `Série recorrente atualizada com sucesso! ${resFixo.alterados || 0} ocorrência(s) regenerada(s). ${
              resFixo.faturas_recalculadas && resFixo.faturas_recalculadas.length > 0
                ? `Faturas: ${resFixo.faturas_recalculadas.join(', ')}`
                : ''
            }`,
          )
        } else {
          const res = await lancamentoService.updateComEscopo(
            lancamentoAlvoEscopo.id,
            wsId,
            escopo,
            {
              descricao: dadosEdicaoPendentes?.descricao,
              valor: dadosEdicaoPendentes?.valor,
              data: dadosEdicaoPendentes?.data,
              categoria_id: dadosEdicaoPendentes?.categoria_id,
              subcategoria_id: dadosEdicaoPendentes?.subcategoria_id,
              observacao: dadosEdicaoPendentes?.observacao,
            },
            user?.id,
          )
          toast.success(
            `${res.alterados} lançamento(s) atualizado(s). ${
              res.faturasRecalculadas.length > 0
                ? `Faturas recalculadas: ${res.faturasRecalculadas.join(', ')}`
                : ''
            }`,
          )
        }
      }
      setModalEscopoOpen(false)
      setLancamentoAlvoEscopo(null)
      setDadosEdicaoPendentes(null)
      await carregarCartoes()
    } catch (err: any) {
      toast.error(err.message || 'Não foi possível completar a operação')
    } finally {
      setProcessandoEscopo(false)
    }
  }

  useEffect(() => {
    const urlCartaoId = searchParams.get('cartaoId')
    const urlComp = searchParams.get('competencia')
    if (urlCartaoId) {
      setCartaoExpandido(urlCartaoId)
      setTimeout(() => {
        const el = document.getElementById(`cartao-${urlCartaoId}`)
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      }, 300)
    }
    if (urlComp && /^\d{4}-\d{2}$/.test(urlComp)) {
      setCompetenciaFiltro(urlComp)
    }
  }, [searchParams])

  useEffect(() => {
    carregarCartoes()
  }, [wsId, competenciaFiltro])

  // Build D2 — ordenação manual dos cartões (arraste pelo sanduíche, salvamento
  // automático ao soltar). Escopo: workspace_id real (não o id do membership).
  const ordenacaoCartoes = useOrdenacaoMenu<any>({
    tabela: 'cartoes',
    workspaceId: wsId,
    lista: cartoes,
    onPersistido: async () => {
      // Recarrega silenciosamente para refletir a ordem persistida (sem loading)
      if (!wsId) return
      try {
        const data = await cartaoService.list(wsId, true)
        setCartoes(data)
      } catch (err: any) {
        console.warn('Falha ao recarregar cartões após reordenação:', err?.message)
      }
    },
  })
  const listaCartoesExibida = ordenacaoCartoes.listaExibida

  const abrirNovo = () => {
    setEditingCartao(null)
    setNome('')
    setBandeira('Mastercard')
    setDiaFechamento('10')
    setDiaVencimento('20')
    setLimite('5.000,00')
    setCor('#4F46E5')
    setIconeLogo('')
    setPontosPorDolar('0')
    setModalOpen(true)
  }

  const abrirEdicao = (c: Cartao) => {
    setEditingCartao(c)
    setNome(c.nome)
    setBandeira(c.bandeira || 'Outro')
    setDiaFechamento(c.dia_fechamento.toString())
    setDiaVencimento(c.dia_vencimento.toString())
    setLimite(c.limite.toString().replace('.', ','))
    setCor(c.cor || '#4F46E5')
    setIconeLogo((c as any).icone || '')
    setPontosPorDolar((c.pontos_por_dolar || 0).toString().replace('.', ','))
    setModalOpen(true)
  }

  const handleSalvar = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()

    const formElement = e.currentTarget
    const formData = new FormData(formElement)
    const formNome = (formData.get('nome') as string)?.trim() || nome.trim()
    const formLimite = (formData.get('limite') as string) ?? limite
    const formFechamento = (formData.get('fechamento') as string) ?? diaFechamento
    const formVencimento = (formData.get('vencimento') as string) ?? diaVencimento
    const formPontos = (formData.get('pontos_por_dolar') as string) ?? pontosPorDolar

    if (!formNome) {
      toast.error('Informe o nome do cartão')
      return
    }

    const activeWsId =
      wsId ||
      currentWorkspace?.workspace_id ||
      localStorage.getItem('sap_active_workspace_id') ||
      undefined

    if (!activeWsId) {
      toast.error('Nenhum espaço familiar selecionado. Atualize a página.')
      return
    }

    const df = parseInt(String(formFechamento), 10)
    const dv = parseInt(String(formVencimento), 10)
    if (isNaN(df) || df < 1 || df > 31 || isNaN(dv) || dv < 1 || dv > 31) {
      toast.error('Dias de fechamento e vencimento devem estar entre 1 e 31')
      return
    }

    // T4 — parse monetário único (lib/monetario): "1.234,56" e "1234.56" → 1234.56
    const limiteNum = valorDeTextoMonetarioBR(String(formLimite)) || 0
    const pontosNum = valorDeTextoMonetarioBR(String(formPontos)) || 0

    setSaving(true)
    try {
      if (editingCartao) {
        const resultado = await cartaoService.update(
          editingCartao.id,
          activeWsId,
          {
            nome: formNome,
            bandeira,
            dia_fechamento: df,
            dia_vencimento: dv,
            limite: limiteNum,
            cor,
            icone: iconeLogo || null,
            pontos_por_dolar: pontosNum,
          },
          user?.id,
        )

        // Verificação de persistência real antes de apresentar mensagem de sucesso
        if (!resultado || !resultado.id) {
          throw new Error('Falha na persistência dos dados do cartão no banco.')
        }

        toast.success(`Cartão "${formNome}" atualizado com sucesso!`)
      } else {
        const resultado = await cartaoService.create({
          workspace_id: activeWsId,
          nome: formNome,
          bandeira,
          dia_fechamento: df,
          dia_vencimento: dv,
          limite: limiteNum,
          cor,
          icone: iconeLogo || null,
          pontos_por_dolar: pontosNum,
          created_by: user?.id,
        })

        if (!resultado || !resultado.id) {
          throw new Error('Falha ao confirmar criação do cartão no banco.')
        }

        toast.success(`Cartão "${formNome}" cadastrado com sucesso!`)
      }

      setModalOpen(false)
      await carregarCartoes()
    } catch (err: any) {
      toast.error('Erro ao salvar cartão: ' + (err.message || 'verifique os dados'))
    } finally {
      setSaving(false)
    }
  }

  // C2 — Arquivar/Desarquivar cartão: espelho da C1 (Contas). Só inverte o flag
  // ativo; faturas abertas, comprometimentos e lançamentos registrados NÃO mudam.
  const handleArquivarCartao = async (c: Cartao, arquivar: boolean = true) => {
    if (!wsId) return
    try {
      await cartaoService.arquivar(c.id, wsId, arquivar, user?.id)
      toast.success(
        arquivar
          ? `Cartão "${c.nome}" arquivado com sucesso. Você poderá desarquivá-lo a qualquer momento.`
          : `Cartão "${c.nome}" desarquivado com sucesso.`,
      )
      await carregarCartoes()
    } catch (err: any) {
      toast.error('Erro ao arquivar cartão: ' + (err.message || 'tente novamente'))
    }
  }

  // C2 — confirmação do ARQUIVAR com o texto EXATO homologado (Sim/Não).
  const abrirArquivarCartao = (c: Cartao) => {
    setModalConfirmacaoConfig({
      title: 'Arquivar Cartão',
      description:
        'Tem certeza que deseja arquivar este cartão? Ele não poderá ser utilizado como meio de pagamento.',
      confirmText: 'Sim',
      cancelText: 'Não',
      onConfirm: async () => {
        setModalConfirmacaoExclusaoOpen(false)
        await handleArquivarCartao(c, true)
      },
    })
    setModalConfirmacaoExclusaoOpen(true)
  }

  // C2 — Excluir cartão: só SEM lançamentos. Com lançamentos → aviso EXATO e
  // o "Sim" abre a MESMA confirmação do Arquivar.
  const handleExcluir = async (c: Cartao) => {
    if (!wsId) return

    // C2-parte 2 — A checagem prévia vem do BANCO (RPC), mesmo padrão da conta:
    // falha na checagem ⇒ conserva (não permite exclusão).
    let podeExcluir = false
    try {
      const checagem = await cartaoService.verificarPodeExcluir(wsId, c.id)
      podeExcluir = Boolean(checagem?.pode_excluir)
    } catch (e: any) {
      console.warn('Erro na checagem prévia de exclusão do cartão:', e)
      podeExcluir = false
    }

    if (!podeExcluir) {
      setModalConfirmacaoConfig({
        title: 'Cartão com lançamentos',
        description:
          'Esse cartão possui lançamentos registrados. Não pode ser excluído. Deseja arquivá-lo?',
        confirmText: 'Sim',
        cancelText: 'Não',
        onConfirm: () => {
          // "Sim" no diálogo de bloqueio abre a MESMA confirmação do Arquivar.
          setModalConfirmacaoExclusaoOpen(false)
          setTimeout(() => abrirArquivarCartao(c), 0)
        },
      })
      setModalConfirmacaoExclusaoOpen(true)
      return
    }

    setModalConfirmacaoConfig({
      title: 'Excluir Cartão',
      description: `Deseja realmente excluir o cartão "${c.nome}"? Essa ação não pode ser desfeita.`,
      confirmText: 'Excluir',
      cancelText: 'Cancelar',
      onConfirm: async () => {
        setModalConfirmacaoExclusaoOpen(false)
        try {
          await cartaoService.softDelete(c.id, wsId, user?.id)
          toast.success(`Cartão "${c.nome}" excluído com sucesso.`)
          await carregarCartoes()
        } catch (err: any) {
          toast.error('Erro ao excluir cartão: ' + (err.message || 'tente novamente'))
        }
      },
    })
    setModalConfirmacaoExclusaoOpen(true)
  }

  // C2-parte 2 — REGRA MESTRA: arquivar NUNCA altera nenhum número. Os totais
  // do resumo somam TODOS os cartões carregados (como a Página Inicial já faz);
  // o único efeito de arquivar é sumir do "Pago com" de novos lançamentos.
  const limiteTotal = cartoes.reduce((acc, c) => acc + (c.limite || 0), 0)
  const faturaTotal = cartoes.reduce((acc, c) => acc + (c.fatura_atual || 0), 0)
  // Regra SAP-4 BLOCO 1: O Total Comprometido engloba todos os cartões e é um valor GLOBAL único
  // vindo diretamente do cálculo definitivo do banco de dados (obter_cartoes_consolidado_rpc),
  // idêntico independente da competência selecionada. Nunca deduzir no cliente pela competência atual.
  const totalComprometidoGeral = cartoes.reduce((acc, c) => {
    return acc + Number(c.total_comprometido || 0)
  }, 0)

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
              Gestão de Cartões de Crédito
            </h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Seletor de Competência da Fatura */}
          <div className="flex items-center bg-white border border-slate-200 rounded-lg shadow-xs p-1">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-slate-600"
              onClick={() => mudarCompetencia(-1)}
              title="Competência anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <div className="px-2 text-xs font-bold text-slate-800 flex items-center gap-1.5 min-w-0 sm:min-w-[130px] justify-center">
              <Calendar className="w-3.5 h-3.5 text-indigo-600" />
              <span>{formatAnoMesPT(competenciaFiltro)}</span>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-slate-600"
              onClick={() => mudarCompetencia(1)}
              title="Próxima competência"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={forcarRecalculo}
            disabled={recalculando}
            className="text-xs text-slate-700 h-9"
            title="Recalcular totais e parcelas dinamicamente"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${recalculando ? 'animate-spin' : ''}`} />
            Recalcular
          </Button>

          <Button
            variant="outline"
            onClick={() => setModalCapturarAberto(true)}
            className="border-teal-600/40 text-teal-700 hover:bg-teal-50 font-medium text-xs sm:text-sm flex items-center gap-2 shadow-sm h-9"
          >
            <Upload className="w-4 h-4 text-teal-600" />
            Capturar / Importar
          </Button>

          <Button
            onClick={abrirNovo}
            className="bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-xs sm:text-sm flex items-center gap-2 shadow-sm h-9"
          >
            <Plus className="w-4 h-4" />
            Novo Cartão
          </Button>
        </div>
      </div>

      {/* Cards de Resumo */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Limite Total Consolidado
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-slate-900">
              {formatMoneyBRL(limiteTotal)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-slate-500">
              Soma de {cartoes.length}{' '}
              {cartoes.length === 1 ? 'cartão cadastrado' : 'cartões cadastrados'}
              {cartoes.some((c: any) => c.ativo === false) ? ' (inclui arquivados)' : ''}
            </p>
          </CardContent>
        </Card>

        {/* Build C 3.1 — card com filtro "Minhas Contas" ENTRE "Limite Total
           Consolidado" e "Cartões Ativos": o TÍTULO é o filtro (checkbox múltiplo,
           nada pré-marcado, "Desmarcar todas" pode zerar). Sem persistência. */}
        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <Popover open={popoverContasCartoesOpen} onOpenChange={setPopoverContasCartoesOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-1.5 text-xs font-medium text-slate-500 uppercase tracking-wider hover:text-blue-700 transition rounded-md px-1 py-0.5 -mx-1 hover:bg-blue-50/60 text-left"
                  aria-label="Selecionar contas do card Minhas Contas"
                  title="Selecionar contas"
                >
                  <Landmark className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span>Minhas Contas</span>
                  <Filter className="w-3 h-3 text-slate-400 shrink-0" />
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-72 p-3 bg-white border-slate-200 shadow-lg"
              >
                <div className="text-xs font-bold text-slate-700 pb-2 border-b border-slate-100">
                  Contas do card Minhas Contas
                </div>
                {contas.length === 0 ? (
                  <p className="py-3 text-xs text-slate-400 text-center">
                    Nenhuma conta cadastrada ainda.
                  </p>
                ) : (
                  <>
                    <div className="py-2 space-y-0.5 max-h-56 overflow-y-auto">
                      {contas.map((c) => (
                        <label
                          key={c.id}
                          className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-1.5 px-1 rounded-lg hover:bg-slate-50"
                        >
                          <Checkbox
                            checked={contasMarcadasCartoes.has(c.id)}
                            onCheckedChange={() => {
                              setContasMarcadasCartoes((prev) => {
                                const novo = new Set(prev)
                                if (novo.has(c.id)) {
                                  novo.delete(c.id)
                                } else {
                                  novo.add(c.id)
                                }
                                return novo
                              })
                            }}
                            aria-label={`Marcar conta ${c.nome}`}
                          />
                          <span className="truncate flex-1">{c.nome}</span>
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center justify-end pt-2 border-t border-slate-100">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-[11px] text-slate-600"
                        onClick={() => setContasMarcadasCartoes(new Set())}
                      >
                        Desmarcar todas
                      </Button>
                    </div>
                  </>
                )}
              </PopoverContent>
            </Popover>
            <CardTitle className="text-2xl font-bold text-slate-900">
              {contasMarcadasCartoes.size === 0
                ? '—'
                : formatMoneyBRL(
                    contas
                      .filter((c) => contasMarcadasCartoes.has(c.id))
                      .reduce((acc, c) => acc + (c.saldo_atual || 0), 0),
                  )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-slate-500">
              {contasMarcadasCartoes.size === 0
                ? 'Nenhuma conta marcada — toque no título para escolher'
                : `Soma dos saldos de ${contasMarcadasCartoes.size} ${
                    contasMarcadasCartoes.size === 1 ? 'conta marcada' : 'contas marcadas'
                  }`}
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              TOTAL DAS FATURAS DE {competenciaFiltro}
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-rose-600">
              {formatMoneyBRL(
                Object.values(resumosFatura).reduce((acc: number, r: any) => {
                  const valorExib =
                    r?.status === 'pago_parcial' || r?.statusExibicao === 'Pago parcial'
                      ? (r?.totalCompras ?? 0)
                      : r?.status === 'paga' || r?.statusExibicao === 'Paga'
                        ? r?.totalPago && r.totalPago > 0
                          ? r.totalPago
                          : (r?.totalCompras ?? 0)
                        : (r?.totalCompras ?? r?.saldoDevedor ?? 0)
                  return acc + Number(valorExib || 0)
                }, 0),
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            {/* Build C 3.2 — MESMAS duas linhas homologadas na Página Inicial
                (Build B): mesmo helper, mesma competência do título, mesma regra
                de pagamento parcial; atualiza ao pagar/estornar. */}
            <p className="text-xs text-emerald-700 font-medium">
              Total pago: {formatMoneyBRL(somarTotaisFaturas(resumosFatura).totalPago)}
            </p>
            <p className="text-xs text-rose-700 font-medium">
              Total a pagar: {formatMoneyBRL(somarTotaisFaturas(resumosFatura).totalAPagar)}
            </p>
            <p className="text-xs text-slate-500">
              Inclui todas as faturas da competência selecionada
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Total Comprometido
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-amber-600">
              {formatMoneyBRL(totalComprometidoGeral)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-xs text-slate-500">Fatura aberta + parcelas futuras</p>
            <p className="text-[11px] text-amber-700 bg-amber-50 rounded px-2 py-1 border border-amber-200/60 leading-tight">
              Lançamentos &quot;Fixos&quot; de faturas abertas não somam no comprometimento do
              cartão.
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Limite Total Disponível
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-emerald-600">
              {formatMoneyBRL(Math.max(0, limiteTotal - totalComprometidoGeral))}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-slate-500">Descontado o Total comprometido</p>
          </CardContent>
        </Card>
      </div>

      {/* Lista de Cartões */}
      <Card className="border-slate-200 shadow-sm bg-white overflow-hidden">
        <CardHeader className="pb-3 border-b border-slate-100 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <CreditCard className="w-5 h-5 text-indigo-600" />
              Meus Cartões
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              Acompanhe fechamento, vencimento e limite individual
            </CardDescription>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {loading ? (
            <div className="p-8 text-center text-slate-400 text-sm">Carregando cartões...</div>
          ) : cartoes.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
                <CreditCard className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-semibold text-slate-800">Nenhum cartão cadastrado</h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Cadastre seus cartões de crédito (Nubank Ultravioleta, C6 Carbon, Itaú, etc.) para
                gerenciar faturas.
              </p>
              <Button
                onClick={abrirNovo}
                variant="outline"
                size="sm"
                className="text-indigo-700 border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-xs"
              >
                Cadastrar Primeiro Cartão
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {listaCartoesExibida.map((cartao: any) => {
                const fatura = cartao.fatura_atual || 0
                const resumo = resumosFatura[cartao.id]
                const totalComp = cartao.total_comprometido || fatura
                // P2/P3/P4: itens filtrados pela estrutura real e reordenados pela data ORIGINAL
                const itensFiltradosCartao = aplicarFiltroClasseEOrdem(
                  resumo?.itens || [],
                  filtroClasseFatura,
                  ordemItensFatura,
                )
                const contadoresFatura = {
                  todas: resumo?.itens?.length || 0,
                  avista: (resumo?.itens || []).filter((i: any) => i.classe_item === 'avista')
                    .length,
                  parceladas: (resumo?.itens || []).filter(
                    (i: any) => i.classe_item === 'parcelada',
                  ).length,
                  fixos: (resumo?.itens || []).filter((i: any) => i.classe_item === 'recorrente')
                    .length,
                  ajustes: (resumo?.itens || []).filter((i: any) => i.classe_item === 'ajuste')
                    .length,
                }
                // P4: soma dos valores filtrados vem do SERVICE (agregado do conjunto financeiro),
                // não do DOM — sobrevive a paginação/virtualização futura e nunca altera a fatura.
                const somaFiltradaCartao = Number(resumo?.somasPorClasse?.[filtroClasseFatura] ?? 0)

                // 0.0.165: agrupamento por DATA da compra (ordem preservada do service/filtro —
                // sort único por data, data original em toda parcela). No smartphone a data vira
                // cabeçalho sticky de grupo em vez de coluna na linha; no desktop nada muda
                // (a coluna de data por linha permanece).
                const gruposFaturaCartao: { data: string; itens: any[] }[] = []
                const mapaPorDataFatura = new Map<string, { data: string; itens: any[] }>()
                for (const itemFatura of itensFiltradosCartao) {
                  const dataChave = itemFatura.data_exibicao || itemFatura.data || ''
                  let grupo = mapaPorDataFatura.get(dataChave)
                  if (!grupo) {
                    grupo = { data: dataChave, itens: [] }
                    mapaPorDataFatura.set(dataChave, grupo)
                    gruposFaturaCartao.push(grupo)
                  }
                  grupo.itens.push(itemFatura)
                }

                const arquivado = (cartao as any).ativo === false
                return (
                  <div key={cartao.id} id={`cartao-${cartao.id}`} className="transition">
                    <div
                      {...ordenacaoCartoes.propsLinhaArraste(cartao.id)}
                      data-ordem-id={cartao.id}
                      className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/80 transition group/linha-cartao motion-safe:cursor-grab motion-safe:active:cursor-grabbing ${
                        arquivado ? 'opacity-60' : ''
                      } ${
                        ordenacaoCartoes.arrastandoId === cartao.id ? 'bg-slate-100 shadow-md' : ''
                      } ${
                        ordenacaoCartoes.alvoId === cartao.id &&
                        ordenacaoCartoes.arrastandoId !== cartao.id
                          ? 'ring-2 ring-indigo-400 bg-indigo-50/60'
                          : ''
                      } ${ordenacaoCartoes.salvandoOrdem ? 'pointer-events-none' : ''}`}
                    >
                      <div className="flex items-center gap-3">
                        <AlcaArraste
                          idItem={cartao.id}
                          visivel={!arquivado}
                          ativo={ordenacaoCartoes.arrastandoId === cartao.id}
                          rotulo={`Arraste para reordenar: ${cartao.nome}`}
                          className="max-sm:opacity-100 sm:opacity-0 sm:group-hover/linha-cartao:opacity-100"
                        />
                        <div
                          className="w-11 h-8 rounded-md flex items-center justify-center text-white font-bold shrink-0 shadow-xs"
                          style={{ backgroundColor: cartao.cor || '#4F46E5' }}
                        >
                          {(cartao as any).icone ? (
                            <BrandLogoDisplay
                              id={(cartao as any).icone}
                              tipo="cartao"
                              className="w-11 h-7.5"
                            />
                          ) : (
                            <CreditCard className="w-5 h-5" />
                          )}
                        </div>

                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900 text-sm md:text-base">
                              {cartao.nome}
                            </span>
                            <span className="text-[10px] text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full font-medium">
                              {cartao.bandeira}
                            </span>
                            {arquivado && (
                              <span className="text-[10px] text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full font-medium">
                                Arquivado
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 flex items-center gap-2 mt-0.5 flex-wrap">
                            <span>Fecha dia {cartao.dia_fechamento}</span>
                            <span>•</span>
                            <span>Vence dia {cartao.dia_vencimento}</span>
                            <span>•</span>
                            <span>Limite: {formatMoneyBRL(cartao.limite)}</span>
                            <span>•</span>
                            <span className="text-amber-700 font-medium">
                              Comprometido: {formatMoneyBRL(totalComp)}
                            </span>
                            <span>•</span>
                            <span className="text-emerald-700 font-medium">
                              Disponível: {formatMoneyBRL(Math.max(0, cartao.limite - totalComp))}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 self-end sm:self-auto w-full sm:w-auto">
                        <div className="text-right">
                          <div className="font-bold text-sm md:text-base text-rose-600">
                            {formatMoneyBRL(
                              resumo?.status === 'paga' || resumo?.statusExibicao === 'Paga'
                                ? resumo?.totalPago && resumo.totalPago > 0
                                  ? resumo.totalPago
                                  : (resumo?.totalCompras ?? 0)
                                : (resumo?.totalCompras ?? resumo?.saldoDevedor ?? fatura),
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Fatura {competenciaFiltro} (
                            {resumo?.statusExibicao ||
                              (resumo?.status === 'paga' ? 'Paga' : 'Aberta')}
                            )
                          </div>
                        </div>

                        {/* C2 — "Cartão Arquivado" logo ABAIXO de "Fatura & Parcelas" */}
                        <div className="flex flex-col items-end gap-0.5">
                          <button
                            onClick={() =>
                              setCartaoExpandido(cartaoExpandido === cartao.id ? null : cartao.id)
                            }
                            className="flex items-center gap-1 px-3 py-1.5 rounded-md border border-indigo-200 bg-indigo-50/50 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 transition"
                          >
                            <Receipt className="w-3.5 h-3.5 text-indigo-600" />
                            <span>Fatura & Parcelas</span>
                            {cartaoExpandido === cartao.id ? (
                              <ChevronDown className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5" />
                            )}
                          </button>
                          {arquivado && (
                            <span className="text-[11px] text-amber-700 font-medium">
                              Cartão Arquivado
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          {arquivado ? (
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => handleArquivarCartao(cartao, false)}
                              title="Desarquivar cartão"
                              aria-label={`Desarquivar cartão ${cartao.nome}`}
                              className="h-8 w-8 text-emerald-600 hover:text-emerald-700"
                            >
                              <ArchiveRestore className="w-3.5 h-3.5" />
                            </Button>
                          ) : (
                            <>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => abrirEdicao(cartao)}
                                title="Editar cartão"
                                aria-label={`Editar cartão ${cartao.nome}`}
                                className="h-8 w-8 text-slate-500 hover:text-slate-900"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => abrirArquivarCartao(cartao)}
                                title="Arquivar cartão"
                                aria-label={`Arquivar cartão ${cartao.nome}`}
                                className="h-8 w-8 text-slate-400 hover:text-amber-600"
                              >
                                <Archive className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => handleExcluir(cartao)}
                                title="Excluir cartão"
                                aria-label={`Excluir cartão ${cartao.nome}`}
                                className="h-8 w-8 text-slate-400 hover:text-rose-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Detalhes das faturas abertas e fechadas deste cartão (Build 3) */}
                    {cartaoExpandido === cartao.id && (
                      <div className="bg-slate-50/90 p-4 border-t border-slate-200 space-y-4">
                        {/* Painel da Competência Ativa */}
                        <div className="bg-white rounded-xl border border-indigo-100 p-4 shadow-xs space-y-3">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
                            <div className="flex items-center gap-2">
                              <Receipt className="w-4 h-4 text-indigo-600" />
                              <span className="text-sm font-bold text-slate-800">
                                Fatura da Competência {formatAnoMesPT(competenciaFiltro)} (
                                {competenciaFiltro})
                              </span>
                              <Badge
                                className={`text-[10px] py-0 ${
                                  resumo?.statusExibicao === 'Paga' || resumo?.status === 'paga'
                                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                    : resumo?.statusExibicao === 'Pago parcial' ||
                                        resumo?.status === 'pago_parcial'
                                      ? 'bg-orange-100 text-orange-800 border-orange-200'
                                      : resumo?.statusExibicao === 'Fechada'
                                        ? 'bg-slate-200 text-slate-800 border-slate-300'
                                        : 'bg-amber-100 text-amber-800 border-amber-200'
                                }`}
                              >
                                {resumo?.statusExibicao ||
                                  (resumo?.status === 'paga'
                                    ? 'Paga'
                                    : resumo?.status === 'pago_parcial'
                                      ? 'Pago parcial'
                                      : 'Aberta')}
                              </Badge>
                            </div>

                            <div className="flex items-center gap-3 max-sm:flex-wrap max-sm:gap-y-2">
                              <div className="text-right">
                                <span className="text-xs text-slate-400 block">
                                  Total da fatura
                                </span>
                                <span className="text-sm font-bold text-slate-900">
                                  {formatMoneyBRL(resumo?.totalCompras ?? 0)}
                                </span>
                              </div>

                              {resumo?.totalPago > 0 && (
                                <div className="text-right border-l border-slate-200 pl-3">
                                  <span className="text-xs text-emerald-600 block">Pago</span>
                                  <span className="text-sm font-bold text-emerald-700">
                                    {formatMoneyBRL(resumo.totalPago)}
                                  </span>
                                </div>
                              )}

                              <div className="text-right border-l border-slate-200 pl-3">
                                <span className="text-xs text-rose-500 block">A Pagar</span>
                                <span className="text-base font-bold text-rose-600">
                                  {formatMoneyBRL(resumo?.saldoDevedor ?? 0)}
                                </span>
                              </div>

                              {resumo?.fatura &&
                                resumo?.status !== 'paga' &&
                                resumo?.saldoDevedor > 0 && (
                                  <Button
                                    size="sm"
                                    disabled={isProcessing}
                                    className="text-xs h-7 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-2xs disabled:opacity-50"
                                    onClick={() => abrirModalPagarFatura(resumo.fatura, cartao)}
                                  >
                                    <CheckCircle2 className="w-3 h-3 mr-1" />
                                    Pagar Fatura
                                  </Button>
                                )}
                              {resumo?.fatura &&
                                (resumo?.status === 'paga' ||
                                  resumo?.statusExibicao === 'Paga' ||
                                  resumo?.status === 'pago_parcial' ||
                                  resumo?.statusExibicao === 'Pago parcial') && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={isProcessing}
                                    className="text-xs h-7 text-rose-700 border-rose-200 hover:bg-rose-50 font-semibold shadow-2xs disabled:opacity-50 max-sm:text-[11px] max-sm:h-8 max-sm:w-full max-sm:justify-center"
                                    onClick={() => handleEstornarFatura(resumo.fatura.id)}
                                  >
                                    <RotateCcw className="w-3 h-3 mr-1" />
                                    Estornar Pagamento
                                  </Button>
                                )}
                            </div>
                          </div>

                          {/* Tarja vermelha de fatura atrasada (Build 5) */}
                          {resumo?.isAtrasada && (
                            <div className="bg-rose-600 text-white px-3 py-1.5 rounded-lg flex items-center justify-between text-xs font-semibold shadow-xs">
                              <span className="flex items-center gap-1.5">
                                <AlertCircle className="w-4 h-4 shrink-0 text-white" />
                                Fatura atrasada — vencimento expirou em{' '}
                                {resumo?.fatura?.data_vencimento
                                  ? resumo.fatura.data_vencimento.split('-').reverse().join('/')
                                  : 'data anterior'}
                              </span>
                              {resumo?.fatura && resumo?.status !== 'paga' && (
                                <Button
                                  size="sm"
                                  disabled={isProcessing}
                                  variant="secondary"
                                  className="h-6 text-[11px] bg-white text-rose-700 hover:bg-rose-50 font-bold px-2 py-0"
                                  onClick={() => abrirModalPagarFatura(resumo.fatura, cartao)}
                                >
                                  Pagar agora
                                </Button>
                              )}
                            </div>
                          )}

                          {/* Lista de compras e parcelas da competência com conferência, inclusão, edição e exclusão */}
                          <div className="space-y-2">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs font-semibold text-slate-700">
                              <span className="flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5 text-indigo-600" />
                                Compras e Parcelas desta Fatura ({resumo?.itens?.length || 0}):
                              </span>
                              <div className="flex items-center gap-3">
                                <span className="text-[11px] text-slate-400 font-normal hidden sm:inline">
                                  Corte dia {cartao.dia_fechamento} • Vencimento dia{' '}
                                  {cartao.dia_vencimento}
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => abrirNovoLancamentoNaFatura(cartao)}
                                  className="h-7 text-xs bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100"
                                >
                                  <Plus className="w-3 h-3 mr-1" />
                                  Incluir na Fatura
                                </Button>
                              </div>
                            </div>

                            {/* P2/P3/P4/P5: barra compacta — filtros, ordem, soma filtrada (do service) e Conciliar Fatura */}
                            {resumo?.itens && resumo.itens.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setFiltroClasseFatura('todas')}
                                  className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition ${
                                    filtroClasseFatura === 'todas'
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                  }`}
                                >
                                  Todas {contadoresFatura.todas}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFiltroClasseFatura('avista')}
                                  className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition ${
                                    filtroClasseFatura === 'avista'
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                  }`}
                                >
                                  À vista {contadoresFatura.avista}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFiltroClasseFatura('parceladas')}
                                  className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition ${
                                    filtroClasseFatura === 'parceladas'
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                  }`}
                                >
                                  Parceladas {contadoresFatura.parceladas}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFiltroClasseFatura('fixos')}
                                  className={`px-2 py-1 rounded-md text-[11px] font-semibold border transition ${
                                    filtroClasseFatura === 'fixos'
                                      ? 'bg-indigo-600 text-white border-indigo-600'
                                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                                  }`}
                                >
                                  Fixo {contadoresFatura.fixos}
                                </button>
                                {/* 0.0.93: Ajuste aparece apenas em "Todas" */}
                                {filtroClasseFatura !== 'todas' && contadoresFatura.ajustes > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setFiltroClasseFatura('todas')}
                                    className="px-2 py-1 rounded-md text-[11px] font-medium border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 transition"
                                    title="Ajustes só aparecem no filtro Todas — clique para voltar"
                                  >
                                    {contadoresFatura.ajustes} ajuste
                                    {contadoresFatura.ajustes > 1 ? 's' : ''} oculto
                                    {contadoresFatura.ajustes > 1 ? 's' : ''} (ver em Todas)
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOrdemItensFatura(
                                      ordemItensFatura === 'desc' ? 'asc' : 'desc',
                                    )
                                  }
                                  className="px-2 py-1 rounded-md text-[11px] font-semibold border bg-white text-slate-600 border-slate-200 hover:bg-slate-50 transition"
                                  title={
                                    ordemItensFatura === 'desc'
                                      ? 'Mais recentes primeiro (clique para inverter)'
                                      : 'Mais antigas primeiro (clique para inverter)'
                                  }
                                >
                                  Data {ordemItensFatura === 'desc' ? '↓' : '↑'}
                                </button>
                                <span className="text-[11px] text-slate-400 font-normal">
                                  Soma dos valores filtrados: {formatMoneyBRL(somaFiltradaCartao)}
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={isProcessing}
                                  onClick={() => abrirConciliarFatura(cartao)}
                                  className="h-6 text-[11px] text-slate-600 border-slate-200 hover:bg-slate-50 font-semibold"
                                >
                                  <Scale className="w-3 h-3 mr-1" />
                                  Conciliar Fatura
                                </Button>
                              </div>
                            )}
                            {/* Soma filtrada em linha própria no smartphone — a barra de chips
                                 estoura os 360px com esse texto dentro dela */}
                            {resumo?.itens && resumo.itens.length > 0 && (
                              <p className="text-[11px] text-slate-400 font-normal sm:hidden">
                                Soma dos valores filtrados: {formatMoneyBRL(somaFiltradaCartao)}
                              </p>
                            )}

                            {!resumo?.itens || resumo.itens.length === 0 ? (
                              <div className="p-6 bg-slate-50 rounded-lg text-center space-y-2 border border-dashed border-slate-200">
                                <p className="text-xs text-slate-500 font-medium">
                                  Nenhum lançamento ou parcela nesta fatura ({competenciaFiltro}).
                                </p>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => abrirNovoLancamentoNaFatura(cartao)}
                                  className="h-7 text-xs bg-white text-indigo-700 border-indigo-200"
                                >
                                  <Plus className="w-3 h-3 mr-1" />
                                  Lançar compra nesta fatura
                                </Button>
                              </div>
                            ) : itensFiltradosCartao.length === 0 ? (
                              <div className="p-4 bg-slate-50 rounded-lg text-center border border-dashed border-slate-200">
                                <p className="text-xs text-slate-500 font-medium">
                                  Nenhum item para o filtro selecionado.
                                </p>
                              </div>
                            ) : (
                              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto border border-slate-200 rounded-lg bg-white">
                                {gruposFaturaCartao.map(
                                  (grupoFatura: { data: string; itens: any[] }) => (
                                    <div
                                      key={grupoFatura.data || 'sem-data'}
                                      className="divide-y divide-slate-100"
                                    >
                                      {/* Smartphone: cabeçalho sticky do grupo por data — substitui a coluna de data da linha */}
                                      <div className="sm:hidden sticky top-0 z-10 bg-white/95 backdrop-blur-sm border-b border-slate-100 px-3 py-1.5">
                                        <span className="text-slate-400 text-[11px] font-mono font-semibold">
                                          {grupoFatura.data
                                            ? grupoFatura.data.split('-').reverse().join('/')
                                            : 'Sem data'}
                                        </span>
                                      </div>
                                      {grupoFatura.itens.map((l: any) => {
                                        const numP = l.numero_parcela || 1
                                        const totP = l.total_parcelas || l.quantidade_parcelas || 1
                                        const ehParcela = totP > 1
                                        const ehFixo = Boolean(l.serie_id && l.regime === 'fixo')
                                        // BLOCO 2 (Teste 4): para fixo indeterminado (total_parcelas IS NULL), renderizar a legenda "Fixo Indeterminado"
                                        const ehFixoIndeterminado =
                                          ehFixo &&
                                          (l.total_parcelas === null ||
                                            l.total_parcelas === undefined)
                                        const ehFixoDeterminado = ehFixo && !ehFixoIndeterminado
                                        const ehPrevisao =
                                          l.natureza === 'previsao' ||
                                          l.natureza_previsao === true ||
                                          l.status_pagamento === 'previsao'
                                        const ehAjuste = l.tipo === 'ajuste'
                                        const reduzFatura = l.efeito_fatura === 'reduz'

                                        return (
                                          <div
                                            key={l.id}
                                            className={`flex items-center justify-between max-sm:items-start p-2.5 sm:px-3 text-xs transition group ${
                                              ehPrevisao
                                                ? 'bg-amber-50/40 hover:bg-amber-50/70'
                                                : 'hover:bg-slate-50'
                                            }`}
                                          >
                                            <div className="flex items-center gap-2.5 min-w-0 max-sm:flex-1">
                                              <span className="text-slate-400 text-[11px] font-mono shrink-0 max-sm:hidden">
                                                {l.data_exibicao || l.data
                                                  ? (l.data_exibicao || l.data)
                                                      .split('-')
                                                      .reverse()
                                                      .join('/')
                                                  : ''}
                                              </span>
                                              <div className="flex flex-col min-w-0 flex-1">
                                                {/* BLOCO 3: badge de Modalidade de Saída quando NÃO é compra própria.
                                             Empréstimo a terceiros não tem badge (não pode ser pago por cartão). */}
                                                {l.modalidade_saida === 'compra_compartilhada' && (
                                                  <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5 w-fit mt-0.5">
                                                    Compra compartilhada
                                                  </span>
                                                )}
                                                {l.modalidade_saida === 'compra_para_terceiros' && (
                                                  <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 w-fit mt-0.5">
                                                    Compra para terceiros
                                                  </span>
                                                )}
                                                {/* 0.0.165: em max-sm a descrição fica em linha própria
                                              (flex-1) e quebra por palavra — nunca letra a letra. */}
                                                <div className="flex items-center gap-1.5 flex-wrap min-w-0 max-sm:flex-1">
                                                  <span className="font-semibold text-slate-800 break-words sm:truncate">
                                                    {l.descricao}
                                                  </span>
                                                  {ehAjuste && (
                                                    <div className="flex items-center gap-1 shrink-0">
                                                      <Badge className="bg-purple-100 text-purple-800 border-purple-200 text-[10px] py-0 px-1.5 font-bold">
                                                        ± Ajuste
                                                      </Badge>
                                                      <Badge
                                                        className={`text-[10px] py-0 px-1.5 font-medium border ${
                                                          reduzFatura
                                                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                            : 'bg-rose-50 text-rose-700 border-rose-200'
                                                        }`}
                                                      >
                                                        {reduzFatura
                                                          ? 'Reduz fatura'
                                                          : 'Aumenta fatura'}
                                                      </Badge>
                                                      <Badge className="bg-slate-100 text-slate-700 border-slate-200 text-[10px] py-0 px-1.5 font-medium">
                                                        {l.subtipo_ajuste === 'ajuste_tecnico_sap'
                                                          ? 'Técnico ARKAD'
                                                          : 'Banco'}
                                                      </Badge>
                                                    </div>
                                                  )}
                                                  {ehParcela && !ehAjuste && (
                                                    <Badge className="bg-indigo-100 text-indigo-800 border-indigo-200 text-[10px] py-0 px-1.5 font-bold shrink-0">
                                                      {numP}/{totP}
                                                    </Badge>
                                                  )}
                                                  {ehFixoDeterminado && (
                                                    <Badge className="bg-purple-100 text-purple-800 border-purple-200 text-[10px] py-0 px-1.5 font-bold shrink-0">
                                                      {numP}/{totP} - Fixo
                                                    </Badge>
                                                  )}
                                                  {ehFixoIndeterminado && (
                                                    <Badge className="bg-purple-100 text-purple-800 border-purple-200 text-[10px] py-0 px-1.5 font-bold shrink-0">
                                                      Fixo Indeterminado
                                                    </Badge>
                                                  )}
                                                  {ehPrevisao && (
                                                    <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-[10px] py-0 px-1.5 font-semibold shrink-0">
                                                      Previsão
                                                    </Badge>
                                                  )}
                                                </div>
                                                {l.categorias?.nome && (
                                                  <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600 max-sm:max-w-full max-sm:flex-wrap">
                                                    <span
                                                      className="w-2 h-2 rounded-full inline-block ring-1 ring-black/10 shrink-0"
                                                      style={{
                                                        backgroundColor:
                                                          l.categorias.cor || '#4F46E5',
                                                      }}
                                                    />
                                                    <span className="text-slate-900 dark:text-white font-bold">
                                                      {l.categorias.nome}
                                                    </span>
                                                    {l.subcategorias?.nome && (
                                                      <span className="text-slate-600 dark:text-slate-300">
                                                        / {l.subcategorias.nome}
                                                      </span>
                                                    )}
                                                  </span>
                                                )}
                                              </div>
                                            </div>

                                            <div className="flex items-center gap-2 sm:gap-3 shrink-0 pl-1 sm:pl-2 max-sm:self-start">
                                              <span
                                                className={`font-bold text-xs sm:text-sm whitespace-nowrap ${
                                                  ehAjuste
                                                    ? reduzFatura
                                                      ? 'text-emerald-600'
                                                      : 'text-rose-600'
                                                    : 'text-rose-600'
                                                }`}
                                              >
                                                {ehAjuste
                                                  ? `${reduzFatura ? '−' : '+'} ${formatMoneyBRL(l.valor)}`
                                                  : formatMoneyBRL(l.valor)}
                                              </span>

                                              {/* Ações em coluna no smartphone e linha no desktop */}
                                              <div className="flex flex-col sm:flex-row items-center sm:gap-0.5 gap-0.5">
                                                <Button
                                                  type="button"
                                                  variant="ghost"
                                                  size="icon"
                                                  onClick={() => abrirEdicaoLancamentoFatura(l)}
                                                  title="Alterar lançamento desta fatura"
                                                  aria-label="Alterar lançamento desta fatura"
                                                  className="h-8 w-8 sm:h-7 sm:w-7 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50"
                                                >
                                                  <Edit2 className="w-3.5 h-3.5" />
                                                </Button>
                                                <Button
                                                  type="button"
                                                  variant="ghost"
                                                  size="icon"
                                                  onClick={() => handleExcluirLancamentoFatura(l)}
                                                  title="Excluir lançamento desta fatura"
                                                  aria-label="Excluir lançamento desta fatura"
                                                  className="h-8 w-8 sm:h-7 sm:w-7 text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                                                >
                                                  <Trash2 className="w-3.5 h-3.5" />
                                                </Button>
                                              </div>
                                            </div>
                                          </div>
                                        )
                                      })}
                                    </div>
                                  ),
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Histórico de Faturas — Item 2 (0.0.166): carregamento SOB DEMANDA.
                            Padrão: apenas fatura anterior + próxima da competência em exibição
                            (virada de ano tratada pela aritmética YYYY-MM; ausência oculta).
                            Ao expandir: 12 anteriores + 12 posteriores, sem refetch do já carregado. */}
                        <div>
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
                            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                              OUTRAS COMPETÊNCIAS CADASTRADAS
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {modoHistorico === 'padrao' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModoHistorico('expandido')
                                    expandirFaturasFaixa(cartao.id, 'expandido', competenciaFiltro)
                                  }}
                                  className="px-2 py-1 rounded-md text-[11px] font-semibold border bg-indigo-600 text-white border-indigo-600 hover:bg-indigo-700 transition flex items-center gap-1.5"
                                >
                                  {carregandoHistorico[cartao.id] ? (
                                    <>
                                      <RefreshCw className="w-3 h-3 animate-spin" />
                                      Carregando...
                                    </>
                                  ) : (
                                    'Ver mais faturas (±12)'
                                  )}
                                </button>
                              ) : (
                                <>
                                  <span className="text-[11px] text-slate-500 font-semibold">
                                    12 anteriores e 12 próximas carregadas
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setModoHistorico('padrao')}
                                    className="px-2 py-1 rounded-md text-[11px] font-semibold border bg-white text-slate-600 border-slate-200 hover:bg-slate-50 transition"
                                  >
                                    Recolher
                                  </button>
                                </>
                              )}
                              <span className="text-[11px] text-slate-400 hidden lg:inline">
                                Clique no card para abrir os lançamentos daquela fatura
                              </span>
                            </div>
                          </div>

                          {carregandoHistorico[cartao.id] && modoHistorico === 'expandido' ? (
                            <div className="p-3 bg-white rounded-lg border border-slate-200 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                              <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                              Carregando faturas anteriores e próximas...
                            </div>
                          ) : !faturasMap[cartao.id] || faturasMap[cartao.id].length === 0 ? (
                            <div className="p-3 bg-white rounded-lg border border-slate-200 text-center text-xs text-slate-400">
                              Nenhuma outra fatura gerada para este cartão.
                            </div>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                              {(() => {
                                const lista = [...faturasMap[cartao.id]]
                                // Ordenação cronológica CRESCENTE (mesma do fluxo anterior)
                                lista.sort((a, b) => a.competencia.localeCompare(b.competencia))

                                // Item 2: 'padrao' exibe APENAS anterior + próxima (exclui a
                                // competência em exibição, que é a fatura principal acima);
                                // 'expandido' exibe a faixa completa já carregada (12+12).
                                let listaFinal = lista
                                if (modoHistorico === 'padrao') {
                                  const anteriores = lista.filter(
                                    (f) => f.competencia < competenciaFiltro,
                                  )
                                  const proximas = lista.filter(
                                    (f) => f.competencia > competenciaFiltro,
                                  )
                                  listaFinal = [
                                    anteriores.length > 0
                                      ? anteriores[anteriores.length - 1]
                                      : null,
                                    proximas.length > 0 ? proximas[0] : null,
                                  ].filter(Boolean) as typeof lista
                                }

                                return listaFinal.map((fat) => {
                                  const isPaga = fat.status === 'paga'
                                  const isAtiva = fat.competencia === competenciaFiltro
                                  const hojeStr = getTodayDateString()
                                  const dataFech = fat.data_fechamento || `${fat.competencia}-01`
                                  const dataVenc = fat.data_vencimento || `${fat.competencia}-28`

                                  let statusExib = 'Aberta'
                                  let isAtrasadaCard = false
                                  if (isPaga) {
                                    statusExib = 'Paga'
                                  } else if (hojeStr >= dataFech) {
                                    statusExib = 'Fechada'
                                    if (hojeStr > dataVenc) {
                                      isAtrasadaCard = true
                                    }
                                  } else {
                                    statusExib = 'Aberta'
                                  }

                                  return (
                                    <div
                                      key={fat.id}
                                      onClick={() => selecionarCompetencia(fat.competencia)}
                                      className={`rounded-xl border p-3 flex items-center justify-between text-xs transition cursor-pointer shadow-2xs hover:shadow-sm ${
                                        isAtiva
                                          ? 'bg-indigo-50/70 border-indigo-300 ring-2 ring-indigo-400'
                                          : isAtrasadaCard
                                            ? 'bg-rose-50/40 border-rose-200 hover:border-rose-300 hover:bg-rose-50/70'
                                            : 'bg-white border-slate-200/90 hover:border-indigo-200 hover:bg-slate-50/80'
                                      }`}
                                      title={`Clique para abrir a fatura de ${fat.competencia}`}
                                    >
                                      <div className="space-y-0.5">
                                        <div className="flex items-center gap-1.5 font-bold text-slate-900">
                                          <span>Fatura {fat.competencia}</span>
                                          <Badge
                                            className={`text-[9px] py-0 px-1 font-semibold ${
                                              isPaga
                                                ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                                : statusExib === 'Fechada'
                                                  ? 'bg-slate-200 text-slate-800 border-slate-300'
                                                  : 'bg-amber-100 text-amber-900 border-amber-300'
                                            }`}
                                          >
                                            {statusExib}
                                          </Badge>
                                          {isAtrasadaCard && (
                                            <Badge className="text-[9px] py-0 px-1 font-semibold bg-rose-600 text-white border-rose-700">
                                              Atrasada
                                            </Badge>
                                          )}
                                        </div>
                                        <span className="text-xs font-semibold text-slate-600 block">
                                          {formatMoneyBRL(fat.valor_total)}
                                        </span>
                                      </div>

                                      <div className="pl-2" onClick={(e) => e.stopPropagation()}>
                                        {!isPaga ? (
                                          <Button
                                            size="sm"
                                            disabled={isProcessing}
                                            onClick={() => abrirModalPagarFatura(fat, cartao)}
                                            className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-3 rounded-lg shadow-2xs disabled:opacity-50"
                                          >
                                            Pagar
                                          </Button>
                                        ) : (
                                          <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={isProcessing}
                                            onClick={() => handleEstornarFatura(fat.id)}
                                            className="h-7 text-xs text-rose-700 border-rose-200 hover:bg-rose-50 px-2.5 rounded-lg disabled:opacity-50 font-medium"
                                          >
                                            Estornar Pagamento
                                          </Button>
                                        )}
                                      </div>
                                    </div>
                                  )
                                })
                              })()}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal de Pagamento de Fatura */}
      <ModalPagamentoFatura
        open={modalPagamentoOpen}
        onOpenChange={setModalPagamentoOpen}
        fatura={faturaParaPagar}
        nomeCartao={cartaoFaturaPagar?.nome}
        contas={contas}
        onConfirmar={handlePagarFatura}
      />

      {/* P5: Modal Conciliação da Fatura (SAP × banco) */}
      <ConciliarFaturaModal
        open={modalConciliarOpen}
        onOpenChange={setModalConciliarOpen}
        nomeCartao={conciliarCartao?.nome}
        competencia={
          conciliarCartao
            ? resumosFatura[conciliarCartao.id]?.fatura?.competencia || competenciaFiltro
            : competenciaFiltro
        }
        valorSap={Number(
          conciliarCartao ? (resumosFatura[conciliarCartao.id]?.totalCompras ?? 0) : 0,
        )}
        onCalcular={() => {}}
        onVoltarRevisar={() => setModalConciliarOpen(false)}
        onCriarAjuste={handleCriarAjusteConciliacao}
      />

      {/* Modal de Lançamento / Edição direto na Fatura */}
      <ModalLancamento
        open={modalLancamentoOpen}
        carteiras={carteirasDinheiro}
        onOpenChange={setModalLancamentoOpen}
        onSave={handleSalvarLancamentoFatura}
        initialData={lancamentoFaturaEmEdicao}
        tipoPadrao={tipoModalFatura}
        cartaoPadraoId={cartaoIdParaNovoLanc}
        dataPadrao={dataPadraoParaNovoLanc}
        contas={contas}
        cartoes={cartoes}
        categorias={categorias}
        workspaceId={wsId || ''}
        userId={user?.id}
        onAbrirCentralAjustes={() => {
          setModalLancamentoOpen(false)
          setCentralAjustesOpen(true)
        }}
      />

      {/* Parte B (0.0.152) — Central de Ajustes (Fatura do cartão → Incluir na Fatura) */}
      <CentralAjustesModal
        open={centralAjustesOpen}
        onOpenChange={setCentralAjustesOpen}
        workspaceId={wsId || ''}
        userId={user?.id}
        contas={contas}
        carteiras={carteirasDinheiro}
        onDadosAlterados={() => carregarCartoes()}
        onAbrirAjustesFatura={() => {
          // C4 — Central aberta pela fatura: "Ajuste de Fatura" abre a MESMA
          // funcionalidade de Novo Lançamento, com o tipo pré-definido como
          // 'ajuste' (antes: dispatch sem listener → janela fechava sem ação).
          setTipoModalFatura('ajuste')
          setCentralAjustesOpen(false)
          setModalLancamentoOpen(true)
        }}
      />

      {/* Modal de Escolha de Escopo Único "Todos" */}
      <ModalEscolhaEscopoSerie
        open={modalEscopoOpen}
        onOpenChange={(aberto) => {
          if (!aberto) {
            setModalEscopoOpen(false)
            setLancamentoAlvoEscopo(null)
            setDadosEdicaoPendentes(null)
          }
        }}
        tipoAcao={acaoEscopo}
        regime={lancamentoAlvoEscopo?.serie_id ? 'fixo' : 'parcelado'}
        descricaoLancamento={dadosEdicaoPendentes?.descricao || lancamentoAlvoEscopo?.descricao}
        numeroParcela={lancamentoAlvoEscopo?.numero_parcela}
        totalParcelas={lancamentoAlvoEscopo?.total_parcelas}
        temPagas={statusSerieFixa.temPagas}
        competenciasPagas={statusSerieFixa.competenciasPagas}
        dataEscolhida={dadosEdicaoPendentes?.data || lancamentoAlvoEscopo?.data}
        dataAlvoPaga={dataAlvoPagaEscopo}
        datasPagasTrecho={datasPagasTrechoEscopo}
        loading={processandoEscopo}
        onConfirmar={handleConfirmarEscopoFatura}
      />

      {/* Modal de Confirmação Unificado (AlertDialog) */}
      <ModalConfirmacaoExclusao
        open={modalConfirmacaoExclusaoOpen}
        onOpenChange={setModalConfirmacaoExclusaoOpen}
        title={modalConfirmacaoConfig.title}
        description={modalConfirmacaoConfig.description}
        isAlertOnly={modalConfirmacaoConfig.isAlertOnly}
        confirmText={modalConfirmacaoConfig.confirmText}
        cancelText={modalConfirmacaoConfig.cancelText}
        loading={isProcessing}
        onConfirm={modalConfirmacaoConfig.onConfirm}
      />

      {/* Modal Aviso Bloqueio Fatura Paga (Requisito 3: só fecha com botão X) */}
      <ModalAvisoBloqueioFatura
        open={modalBloqueioOpen}
        onClose={() => {
          setModalBloqueioOpen(false)
          setBloqueioFaturaInfo(null)
        }}
        info={bloqueioFaturaInfo}
      />

      {/* Modal Cadastro/Edição */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={handleSalvar}>
            <DialogHeader>
              <DialogTitle>
                {editingCartao ? 'Editar Cartão de Crédito' : 'Novo Cartão de Crédito'}
              </DialogTitle>
              <DialogDescription>
                Informe o limite e os dias de corte e vencimento para a conciliação de faturas.
              </DialogDescription>
            </DialogHeader>

            <div className="py-4 space-y-4">
              <div>
                <Label htmlFor="nome-cartao" className="text-xs font-semibold text-slate-700">
                  Nome do Cartão *
                </Label>
                <Input
                  id="nome-cartao"
                  name="nome"
                  placeholder="Ex: Nubank Ultravioleta, C6 Black, XP Infinite"
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  className="mt-1"
                  autoFocus
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="bandeira" className="text-xs font-semibold text-slate-700">
                    Bandeira
                  </Label>
                  <Select value={bandeira} onValueChange={setBandeira}>
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Bandeira" />
                    </SelectTrigger>
                    <SelectContent>
                      {BANDEIRAS.map((b) => (
                        <SelectItem key={b} value={b}>
                          {b}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="limite" className="text-xs font-semibold text-slate-700">
                    Limite Total (R$) *
                  </Label>
                  <Input
                    id="limite"
                    name="limite"
                    placeholder="5.000,00"
                    value={limite}
                    onChange={(e) => setLimite(e.target.value)}
                    className="mt-1"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="fechamento" className="text-xs font-semibold text-slate-700">
                    Dia de Fechamento (Corte) *
                  </Label>
                  <Input
                    id="fechamento"
                    name="fechamento"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="31"
                    value={diaFechamento}
                    onChange={(e) => setDiaFechamento(e.target.value)}
                    className="mt-1"
                    required
                  />
                  <p className="text-[10px] text-slate-400 mt-0.5">Dia do mês (1 a 31)</p>
                </div>

                <div>
                  <Label htmlFor="vencimento" className="text-xs font-semibold text-slate-700">
                    Dia de Vencimento *
                  </Label>
                  <Input
                    id="vencimento"
                    name="vencimento"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="31"
                    value={diaVencimento}
                    onChange={(e) => setDiaVencimento(e.target.value)}
                    className="mt-1"
                    required
                  />
                  <p className="text-[10px] text-slate-400 mt-0.5">Dia do mês (1 a 31)</p>
                </div>
              </div>

              <div>
                <Label htmlFor="pontos_por_dolar" className="text-xs font-semibold text-slate-700">
                  Pontuação por Dólar (pts / US$)
                </Label>
                <Input
                  id="pontos_por_dolar"
                  name="pontos_por_dolar"
                  inputMode="decimal"
                  placeholder="Ex: 2.0 ou 2,5 (0 se não pontua)"
                  value={pontosPorDolar}
                  onChange={(e) => setPontosPorDolar(e.target.value)}
                  className="mt-1"
                />
                <p className="text-[10px] text-slate-400 mt-0.5">
                  Pontos ou milhas gerados por dólar gasto (usado na Calculadora Pix × Cartão).
                </p>
              </div>

              {/* Brand/Logo Picker de Instituições Financeiras (Reutilizado com Contas) */}
              <BrandLogoPicker
                value={iconeLogo || null}
                onChange={(novoId, inst) => {
                  setIconeLogo(novoId || '')
                  if (inst?.corSugerida) {
                    setCor(inst.corSugerida)
                  }
                  // A bandeira continua independente da instituição emissora!
                }}
                tipo="cartao"
                label="Ícone / Instituição"
                descricao="Escolha a instituição financeira emissora da logomarca oficial."
              />

              <div>
                <Label className="text-xs font-semibold text-slate-700">Cor do Cartão</Label>
                <div className="flex items-center gap-2 mt-2">
                  {PALETA_CORES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setCor(c)}
                      className="w-7 h-7 rounded-full border-2 transition flex items-center justify-center text-white"
                      style={{
                        backgroundColor: c,
                        borderColor: cor === c ? '#0f172a' : 'transparent',
                      }}
                    >
                      {cor === c && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={saving}
                className="bg-indigo-600 hover:bg-indigo-700 text-white"
              >
                {saving ? 'Salvando...' : editingCartao ? 'Salvar Alterações' : 'Criar Cartão'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL: CAPTURAR / IMPORTAR (Fatura de Cartão | NFC-e | NF-e Em breve) */}
      <ModalCapturarImportar
        aberto={modalCapturarAberto}
        onFechar={() => setModalCapturarAberto(false)}
        onIrPara={(rota) => {
          setModalCapturarAberto(false)
          navigate(rota)
        }}
      />
    </div>
  )
}
