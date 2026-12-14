import React, { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'
import { ordenarPorOrdem } from '@/hooks/useOrdenacaoMenu'
import { useScrollRestauracaoMenu } from '@/hooks/useScrollRestauracaoMenu'
import { useGlobalLoading } from '@/contexts/LoadingContext'
import {
  contaService,
  meioPagamentoService,
  cartaoService,
  orcamentoService,
  categoriaService,
  lancamentoService,
  lancamentoRapidoService,
  fixoService,
} from '@/services/sap'
import {
  Conta,
  Cartao,
  Orcamento,
  Categoria,
  MeioPagamento,
  Fatura,
  TipoLancamento,
} from '@/types/sap'
import {
  formatMoneyBRL,
  getCurrentAnoMes,
  formatAnoMesPT,
  getTodayDateString,
} from '@/lib/formatters'
import {
  Eye,
  EyeOff,
  TrendingDown,
  Plus,
  SlidersHorizontal,
  Calculator,
  Camera,
  Target,
  CreditCard,
  Wallet,
  Banknote,
  Landmark,
  ChevronRight,
  ChevronDown,
  ChevronLeft,
  Receipt,
  Layers,
  CheckCircle2,
  ShieldCheck,
  Sparkles,
  Edit2,
  Trash2,
  Calendar,
  RotateCcw,
  AlertCircle,
  PieChart as PieIcon,
  Filter,
  Scale,
} from 'lucide-react'
import { ModalPagamentoFatura } from '@/components/ModalPagamentoFatura'
import { ModalEscolhaEscopoSerie, EscopoSerie } from '@/components/ModalEscolhaEscopoSerie'
import { ModalAvisoBloqueioFatura, InfoBloqueioFatura } from '@/components/ModalAvisoBloqueioFatura'
import { ModalConfirmacaoExclusao } from '@/components/ModalConfirmacaoExclusao'
import { faturaService } from '@/services/sap'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ModalLancamento } from '@/components/ModalLancamento'
import { CentralAjustesModal } from '@/components/CentralAjustesModal'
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
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Checkbox } from '@/components/ui/checkbox'
import { ModalCapturarImportar } from '@/components/captura/ModalCapturarImportar'
import { renderIconePorId, SeletorVisualIconeCor } from '@/components/SeletorVisualIconeCor'
import { valorDeTextoMonetarioBR, formatarValorComVirgula } from '@/lib/monetario'

// B2.2a — padrão de carteira em espécie (mesmos valores de MeiosPagamentoPage)
const COR_PADRAO_CARTEIRA = '#10B981'
const ICONE_PADRAO_CARTEIRA = 'wallet'
import { toast } from 'sonner'
import {
  somarTotaisFaturas,
  valorFaturaExibido as valorExibicaoFatura,
} from '@/lib/totaisFaturasCompetencia'

export default function Index() {
  const { currentWorkspace, profile, user } = useAuth()
  const { isProcessing, runWithLock } = useGlobalLoading()
  const navigate = useNavigate()
  // 4a1 (Build 3) — 4 controles independentes de ocultar valores, todos sem
  // persistência: a página abre OCULTA (••••••) em cada quadro separadamente.
  const [ocultarResumo, setOcultarResumo] = useState(true)
  const [ocultarSaldoGeral, setOcultarSaldoGeral] = useState(true)
  const [ocultarContas, setOcultarContas] = useState(true)
  const [ocultarFaturas, setOcultarFaturas] = useState(true)
  // 4f (Build 3) + Build C 1.2 — filtro de contas do card "Minhas Contas": Set de
  // ids de contas VISÍVEIS. A página agora ABRE COM TODAS MARCADAS (a lista mostra
  // o que está marcado). Afeta SOMENTE a listagem do card; o Saldo Geral continua
  // somando TODAS as contas.
  const [contasVisiveis, setContasVisiveis] = useState<Set<string> | null>(null)
  const [popoverContasFiltroOpen, setPopoverContasFiltroOpen] = useState(false)
  // 4c (Build 3) — modal Capturar/Importar (mesmo componente do menu lateral)
  const [modalCapturarAberto, setModalCapturarAberto] = useState(false)
  const [contas, setContas] = useState<Conta[]>([])
  const [carteirasDinheiro, setCarteirasDinheiro] = useState<MeioPagamento[]>([])
  const [cartoes, setCartoes] = useState<Cartao[]>([])
  const [orcamentos, setOrcamentos] = useState<Orcamento[]>([])
  const [categorias, setCategorias] = useState<Categoria[]>([])
  const [resumoMes, setResumoMes] = useState<{
    receitaMensal: number
    despesaMensal: number
    maioresGastos: { nome: string; cor: string; total: number; percentual: number }[]
    totalLancamentos: number
  }>({
    receitaMensal: 0,
    despesaMensal: 0,
    maioresGastos: [],
    totalLancamentos: 0,
  })
  // 4a (Build 3) — Resumo do Período em Competência Integral (mesma RPC de LancamentosPage)
  const [resultadoPeriodoIntegral, setResultadoPeriodoIntegral] = useState({
    entradas_previstas: 0,
    saidas_previstas: 0,
    entradas_efetivadas: 0,
    saidas_efetivadas: 0,
    resultado_previsto: 0,
    resultado_efetivado: 0,
  })
  const [loading, setLoading] = useState(true)

  // Modal para Criar/Editar Carteira em Espécie
  const [modalDinheiroOpen, setModalDinheiroOpen] = useState(false)
  const [carteiraEmEdicao, setCarteiraEmEdicao] = useState<MeioPagamento | null>(null)
  const [nomeCarteira, setNomeCarteira] = useState('Dinheiro em Espécie / Carteira')
  const [saldoInicialTexto, setSaldoInicialTexto] = useState('')
  const [iconeCarteira, setIconeCarteira] = useState<string>(ICONE_PADRAO_CARTEIRA)
  const [corCarteira, setCorCarteira] = useState<string>(COR_PADRAO_CARTEIRA)
  const [salvandoCarteira, setSalvandoCarteira] = useState(false)
  // B2.2a item 3 — "Ajustar Saldo da Carteira" (lápis): abre a Central na view de
  // saldo com a carteira pré-selecionada
  const [ajusteCarteiraOpen, setAjusteCarteiraOpen] = useState(false)
  const [carteiraParaAjuste, setCarteiraParaAjuste] = useState<MeioPagamento | null>(null)

  // Modal de Lançamentos Completo da Build 2 acionado pela Visão Geral
  const [modalLancamentoOpen, setModalLancamentoOpen] = useState(false)
  // TipoLancamento completo: a Central de Ajustes abre o modal com tipo 'ajuste'
  const [tipoLancamentoSelecionado, setTipoLancamentoSelecionado] =
    useState<TipoLancamento>('despesa')
  // Parte B (0.0.162) — Central de Ajustes: botão "Central de Ajustes" do
  // ModalLancamento (ações rápidas E caminho da fatura) abre a Central aqui,
  // mesmo comportamento de LancamentosPage/CartoesPage.
  const [centralAjustesOpen, setCentralAjustesOpen] = useState(false)
  const [contaCentralSelecionada, setContaCentralSelecionada] = useState<string | undefined>(
    undefined,
  )

  // Estado interativo dos cartões (idêntico ao CartoesPage para manter mesmas opções e cliques)
  const [competenciaFiltro, setCompetenciaFiltro] = useState(getCurrentAnoMes())
  const [cartaoExpandido, setCartaoExpandido] = useState<string | null>(null)
  const [resumosFatura, setResumosFatura] = useState<Record<string, any>>({})
  const [faturasMap, setFaturasMap] = useState<Record<string, Fatura[]>>({})
  const [modalPagamentoOpen, setModalPagamentoOpen] = useState(false)
  const [faturaParaPagar, setFaturaParaPagar] = useState<Fatura | null>(null)
  const [cartaoFaturaPagar, setCartaoFaturaPagar] = useState<Cartao | null>(null)
  const [modalLancamentoFaturaOpen, setModalLancamentoFaturaOpen] = useState(false)
  const [lancamentoFaturaEmEdicao, setLancamentoFaturaEmEdicao] = useState<any | null>(null)
  const [cartaoIdParaNovoLanc, setCartaoIdParaNovoLanc] = useState<string | undefined>(undefined)
  const [dataPadraoParaNovoLanc, setDataPadraoParaNovoLanc] = useState<string | undefined>(
    undefined,
  )
  const [modalEscopoOpen, setModalEscopoOpen] = useState(false)
  const [acaoEscopo, setAcaoEscopo] = useState<'editar' | 'excluir'>('excluir')
  const [lancamentoAlvoEscopo, setLancamentoAlvoEscopo] = useState<any>(null)
  const [dadosEdicaoPendentes, setDadosEdicaoPendentes] = useState<any>(null)
  const [processandoEscopo, setProcessandoEscopo] = useState(false)
  // Build 2: bloqueio de pagos do trecho (da data escolhida em diante)
  const [dataAlvoPagaEscopo, setDataAlvoPagaEscopo] = useState<boolean>(false)
  const [datasPagasTrechoEscopo, setDatasPagasTrechoEscopo] = useState<string[]>([])
  // Status da série fixa do item em escopo (temPagas/competenciasPagas do modal)
  const [statusSerieFixa, setStatusSerieFixa] = useState<{
    temPagas: boolean
    competenciasPagas: string[]
  }>({ temPagas: false, competenciasPagas: [] })

  // Modal Aviso Bloqueio Fatura Paga (persistente, fecha somente no botão X)
  const [bloqueioFaturaInfo, setBloqueioFaturaInfo] = useState<InfoBloqueioFatura | null>(null)
  const [modalBloqueioOpen, setModalBloqueioOpen] = useState(false)

  // Modal unificado AlertDialog para confirmações (padrão homologado de CartoesPage)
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

  const anoMes = getCurrentAnoMes()
  const wsId =
    currentWorkspace?.workspace_id || localStorage.getItem('sap_active_workspace_id') || undefined
  // Item 1 (0.0.166): carrega a fatura de cada cartão na competência em exibição,
  // para o quadro "Total das Faturas" (soma das faturas de cartão da competência —
  // mesma fonte da tela de Cartões: resumo por cartão + competência). O histórico
  // completo deixa de ser carregado aqui (não é usado por este quadro).
  const carregarFaturasCartoes = async (listaCartoes: Cartao[], comp: string) => {
    if (!wsId || listaCartoes.length === 0) return
    try {
      const resTemp: Record<string, any> = {}

      await Promise.all(
        listaCartoes.map(async (c) => {
          resTemp[c.id] = await faturaService.getResumoFaturaCompetencia(wsId, c.id, comp)
        }),
      )

      setResumosFatura(resTemp)
      setFaturasMap({})
    } catch (err) {
      console.warn('Erro ao carregar detalhes de faturas:', err)
    }
  }

  const carregarDashboard = async () => {
    if (!wsId) {
      setLoading(false)
      return
    }
    // REQUISITO 2: Materialização preguiçosa de fixos pendentes
    try {
      await fixoService.materializarPendentes(wsId, user?.id)
    } catch (matErr) {
      console.warn('Erro silencioso na materialização prévia de fixos:', matErr)
    }

    setLoading(true)
    try {
      // 4a (Build 3) — Resumo do Período em COMPETÊNCIA INTEGRAL: primeiro e
      // último dia do mês de `anoMes`, mesma RPC `calcular_regime_competencia_
      // integral_rpc` usada pela tela de Lançamentos (fonte idêntica). A chamada
      // getResumoMes é mantida APENAS para alimentar o card "Maiores Gastos".
      const [anoStr, mesStr] = anoMes.split('-')
      const anoNum = parseInt(anoStr, 10)
      const mesNum = parseInt(mesStr, 10)
      const ultimoDia = new Date(anoNum, mesNum, 0).getDate()
      const rpcDataInicio = `${anoMes}-01`
      const rpcDataFim = `${anoMes}-${String(ultimoDia).padStart(2, '0')}`

      const [
        contasList,
        dinheiroList,
        cartoesList,
        orcamentosList,
        resumo,
        catsList,
        resumoIntegral,
      ] = await Promise.all([
        contaService.list(wsId, false),
        meioPagamentoService.listDinheiroComSaldo(wsId, true),
        cartaoService.list(wsId, false),
        orcamentoService.listByMes(wsId, anoMes),
        lancamentoRapidoService.getResumoMes(wsId, anoMes),
        categoriaService.listComSubcategorias(wsId),
        lancamentoService.calcularCompetenciaIntegral(wsId, rpcDataInicio, rpcDataFim),
      ])

      setContas(contasList)
      setCarteirasDinheiro(dinheiroList)
      setCartoes(cartoesList)
      setOrcamentos(orcamentosList)
      setResumoMes(resumo)
      setResultadoPeriodoIntegral(resumoIntegral)
      setCategorias(catsList)

      await carregarFaturasCartoes(cartoesList, competenciaFiltro)
    } catch (err) {
      console.error('Erro ao carregar dashboard:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregarDashboard()
  }, [wsId])

  // D2-parte 4b — rolagem estável: restaura a posição ao recarregar (F5) depois
  // que o dashboard (contas/carteiras/cartões) termina de carregar.
  useScrollRestauracaoMenu({ pronto: !loading })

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

  const selecionarCompetencia = async (novaComp: string) => {
    setCompetenciaFiltro(novaComp)
    await carregarFaturasCartoes(cartoes, novaComp)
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
        await carregarDashboard()
      } catch (err: any) {
        toast.error(
          'Não foi possível concluir — verifique e clique novamente; se persistir, atualize a página.',
        )
        throw err
      }
    }, 'Baixando saldo e quitando fatura...')
  }

  const handleEstornarFatura = async (faturaId: string) => {
    if (!wsId) return
    setModalConfirmacaoConfig({
      title: 'Estornar Pagamento da Fatura',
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
            toast.success('Pagamento estornado com sucesso! Saldo recomposto.')
            await carregarDashboard()
          } catch (err: any) {
            toast.error(
              'Não foi possível concluir — verifique e clique novamente; se persistir, atualize a página.',
            )
          }
        }, 'Recompondo saldo bancário e estornando pagamento...')
      },
    })
    setModalConfirmacaoExclusaoOpen(true)
  }

  const abrirNovoLancamentoNaFatura = (cartao: Cartao) => {
    const resumo = resumosFatura[cartao.id]
    // Bloquear inclusão se fatura estiver paga
    if (resumo?.status === 'paga' || (resumo?.fatura && resumo.fatura.status === 'paga')) {
      setBloqueioFaturaInfo({
        competencia: competenciaFiltro,
        acao: 'inclusao',
        detalhes: `A fatura de ${cartao.nome} (${competenciaFiltro}) já foi quitada. Desfaça o pagamento para liberar novos lançamentos.`,
      })
      setModalBloqueioOpen(true)
      return
    }

    setLancamentoFaturaEmEdicao(null)
    setCartaoIdParaNovoLanc(cartao.id)
    // Pré-preenchimento no dia de corte da competência
    const dataFechamentoComp = faturaService.calcularDataFechamentoDaCompetencia(
      competenciaFiltro,
      cartao.dia_fechamento,
      cartao.dia_vencimento,
    )
    setDataPadraoParaNovoLanc(dataFechamentoComp)
    setModalLancamentoFaturaOpen(true)
  }

  const abrirEdicaoLancamentoFatura = async (item: any) => {
    const compItem = item.competencia || competenciaFiltro
    const resumo = resumosFatura[item.cartao_id]

    if (
      (resumo && resumo.status === 'paga' && resumo.fatura?.competencia === compItem) ||
      (wsId &&
        item.cartao_id &&
        compItem &&
        (await faturaService.getFatura(wsId, item.cartao_id, compItem))?.status === 'paga')
    ) {
      setBloqueioFaturaInfo({
        competencia: compItem,
        acao: 'alteracao',
        detalhes: `A fatura desta compra (${compItem}) já foi paga. Para alterar, reabra a fatura primeiro.`,
      })
      setModalBloqueioOpen(true)
      return
    }

    let alvoParaEdicao = item
    const paiId = item.lancamento_pai_id || item.lancamento_id || item.id
    if (paiId) {
      try {
        const pai = await lancamentoService.getById(paiId)
        if (pai) alvoParaEdicao = pai
      } catch (err) {
        console.warn('Erro ao obter original:', err)
      }
    }
    setLancamentoFaturaEmEdicao(alvoParaEdicao)
    setCartaoIdParaNovoLanc(alvoParaEdicao.cartao_id || item.cartao_id || '')
    setModalLancamentoFaturaOpen(true)
  }

  const handleSalvarLancamentoFatura = async (dados: any) => {
    if (!wsId) return

    // Build 2 (recorrentes): edição de série RECORRENTE (fixa) intercepta o save e
    // abre o ModalEscolhaEscopoSerie — mesmo padrão de LancamentosPage. Parceladas
    // e mudança de regime seguem o fluxo atual.
    const regimeAnteriorFatura = lancamentoFaturaEmEdicao?.regime || 'unico'
    const regimeNovoFatura = dados.regime || 'unico'
    const houveMudancaRegimeFatura = Boolean(dados.id) && regimeAnteriorFatura !== regimeNovoFatura
    if (
      dados.id &&
      !houveMudancaRegimeFatura &&
      (lancamentoFaturaEmEdicao?.serie_id || dados.serie_id)
    ) {
      setDadosEdicaoPendentes(dados)
      setLancamentoAlvoEscopo(lancamentoFaturaEmEdicao)
      setAcaoEscopo('editar')
      setModalLancamentoFaturaOpen(false)

      // Status de pagas da série (props temPagas/competenciasPagas do modal)
      try {
        const infoStatus = await fixoService.obterStatusSerieFixa(dados.id, wsId)
        setStatusSerieFixa({
          temPagas: Boolean(infoStatus.tem_pagas),
          competenciasPagas: infoStatus.competencias_pagas || [],
        })
      } catch (e) {
        console.warn('Erro ao obter status da série fixa:', e)
        setStatusSerieFixa({ temPagas: false, competenciasPagas: [] })
      }

      // Bloqueio de pagos do TRECHO (da data escolhida em diante)
      try {
        const bloqueio = await fixoService.calcularBloqueioPagosTrecho(
          lancamentoFaturaEmEdicao || dados,
          wsId,
        )
        setDataAlvoPagaEscopo(bloqueio.dataAlvoPaga)
        setDatasPagasTrechoEscopo(bloqueio.datasPagasTrecho)
      } catch (e) {
        console.warn('Erro ao calcular bloqueio de pagos do trecho:', e)
        setDataAlvoPagaEscopo(false)
        setDatasPagasTrechoEscopo([])
      }

      setModalEscopoOpen(true)
      return
    }

    // Revalidação de fatura paga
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
          await lancamentoService.salvarUnificado(
            {
              ...dados,
              workspace_id: wsId,
              created_by: user?.id,
            },
            user?.id,
          )
          toast.success('Compra incluída na fatura do cartão com sucesso!')
        }

        setModalLancamentoFaturaOpen(false)
        setLancamentoFaturaEmEdicao(null)
        await carregarDashboard()
      } catch (err: any) {
        toast.error(
          'Não foi possível concluir — verifique e clique novamente; se persistir, atualize a página.',
        )
        throw err
      }
    }, 'Salvando item da fatura...')
  }

  const handleExcluirLancamentoFatura = async (item: any) => {
    if (!wsId) return

    const compItem = item.competencia || competenciaFiltro
    if (item.cartao_id && compItem) {
      const fat = await faturaService.getFatura(wsId, item.cartao_id, compItem)
      if (fat && fat.status === 'paga') {
        setBloqueioFaturaInfo({
          competencia: compItem,
          acao: 'exclusao',
          detalhes: `A fatura de ${compItem} já foi paga. Para excluir, reabra a fatura primeiro.`,
        })
        setModalBloqueioOpen(true)
        return
      }
    }

    let alvoParaExclusao = item
    const paiId = item.lancamento_pai_id || item.lancamento_id || item.id
    if (paiId) {
      try {
        const pai = await lancamentoService.getById(paiId)
        if (pai) alvoParaExclusao = pai
      } catch (err) {
        console.warn('Erro ao obter original:', err)
      }
    }

    // Build 2 (recorrentes): série fixa => ModalEscolhaEscopoSerie com bloqueio de
    // pagos do trecho. Órfãos (sem série existente) seguem o fluxo atual.
    if (alvoParaExclusao?.serie_id) {
      try {
        const infoStatus = await fixoService.obterStatusSerieFixa(alvoParaExclusao.id, wsId)
        if (infoStatus.encontrado && infoStatus.serie_id) {
          setLancamentoAlvoEscopo(alvoParaExclusao)
          setAcaoEscopo('excluir')
          setStatusSerieFixa({
            temPagas: Boolean(infoStatus.tem_pagas),
            competenciasPagas: infoStatus.competencias_pagas || [],
          })
          try {
            const bloqueio = await fixoService.calcularBloqueioPagosTrecho(alvoParaExclusao, wsId)
            setDataAlvoPagaEscopo(bloqueio.dataAlvoPaga)
            setDatasPagasTrechoEscopo(bloqueio.datasPagasTrecho)
          } catch (e) {
            console.warn('Erro ao calcular bloqueio de pagos do trecho:', e)
            setDataAlvoPagaEscopo(false)
            setDatasPagasTrechoEscopo([])
          }
          setModalEscopoOpen(true)
          return
        }
      } catch (e) {
        console.warn('Erro ao obter status da série fixa:', e)
      }
    }

    const ehParcelado =
      (alvoParaExclusao.total_parcelas && alvoParaExclusao.total_parcelas > 1) ||
      (alvoParaExclusao.quantidade_parcelas && alvoParaExclusao.quantidade_parcelas > 1) ||
      Boolean(alvoParaExclusao.lancamento_pai_id)

    if (ehParcelado) {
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
              await carregarDashboard()
            } catch (err: any) {
              toast.error(
                'Não foi possível concluir — verifique e clique novamente; se persistir, atualize a página.',
              )
            }
          }, 'Excluindo compra parcelada...')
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
            await carregarDashboard()
          } catch (err: any) {
            toast.error(
              'Não foi possível concluir — verifique e clique novamente; se persistir, atualize a página.',
            )
          }
        }, 'Excluindo lançamento da fatura...')
      },
    })
    setModalConfirmacaoExclusaoOpen(true)
  }

  // Saudação de acordo com o horário
  const hora = new Date().getHours()
  let saudacao = 'Bom dia'
  if (hora >= 12 && hora < 18) saudacao = 'Boa tarde'
  else if (hora >= 18 || hora < 5) saudacao = 'Boa noite'

  const primeiroNome = profile?.nome?.split(' ')[0] || user?.email?.split('@')[0] || 'Evandro'

  // Saldo Geral consolidado (soma contas + saldo de carteiras em dinheiro físico)
  const saldoContas = contas.reduce((acc, c) => acc + (c.saldo_atual || 0), 0)
  const saldoDinheiroTotal = carteirasDinheiro.reduce((acc, d) => acc + (d.saldo_atual || 0), 0)
  const saldoGeral = saldoContas + saldoDinheiroTotal

  // Build C 3.2 — Totais Pago / A pagar da competência do TÍTULO: helper
  // compartilhado com o menu Cartões (mesma fonte, mesma regra).
  const { totalPago: totalPagoFaturas, totalAPagar: totalAPagarFaturas } = useMemo(
    () => somarTotaisFaturas(cartoes, resumosFatura),
    [cartoes, resumosFatura],
  )

  // Abrir Modal de Carteira em Espécie (B2.2a: valor inicial, ícone e cor)
  const abrirNovaCarteira = () => {
    setCarteiraEmEdicao(null)
    setNomeCarteira('Dinheiro em Espécie / Carteira')
    setSaldoInicialTexto('')
    setIconeCarteira(ICONE_PADRAO_CARTEIRA)
    setCorCarteira(COR_PADRAO_CARTEIRA)
    setModalDinheiroOpen(true)
  }

  const abrirEdicaoCarteira = (m: MeioPagamento) => {
    setCarteiraEmEdicao(m)
    setNomeCarteira(m.nome)
    setSaldoInicialTexto(
      m.valor_inicial !== undefined && m.valor_inicial !== null
        ? formatarValorComVirgula(m.valor_inicial)
        : '',
    )
    setIconeCarteira(m.icone || ICONE_PADRAO_CARTEIRA)
    setCorCarteira(m.cor || COR_PADRAO_CARTEIRA)
    setModalDinheiroOpen(true)
  }

  // B2.2a item 3 — lápis da carteira: botão "Ajustar Saldo da Carteira" abre a
  // Central direto na view de saldo com a carteira pré-selecionada
  const abrirAjusteCarteira = (m: MeioPagamento) => {
    setCarteiraParaAjuste(m)
    setAjusteCarteiraOpen(true)
  }

  const handleSalvarCarteira = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()

    const formElement = e.currentTarget
    const formData = new FormData(formElement)
    const formNome = (formData.get('nome') as string)?.trim() || nomeCarteira.trim()

    if (!formNome) {
      toast.error('Informe o nome da carteira')
      return
    }

    if (!wsId) {
      toast.error('Selecione um espaço familiar para continuar. Atualize a página.')
      return
    }

    const valorInicial = valorDeTextoMonetarioBR(saldoInicialTexto)

    setSalvandoCarteira(true)
    try {
      if (carteiraEmEdicao) {
        await meioPagamentoService.update(
          carteiraEmEdicao.id,
          wsId,
          {
            nome: formNome,
            icone: iconeCarteira,
            cor: corCarteira,
            valor_inicial: valorInicial,
          },
          user?.id,
        )
        toast.success(`Carteira "${formNome}" atualizada com sucesso!`)
      } else {
        await meioPagamentoService.createDinheiro(wsId, formNome, user?.id, {
          icone: iconeCarteira,
          cor: corCarteira,
          valor_inicial: valorInicial,
        })
        toast.success(`Carteira "${formNome}" cadastrada com sucesso!`)
      }

      setModalDinheiroOpen(false)
      await carregarDashboard()
    } catch (err: any) {
      toast.error('Erro ao salvar carteira: ' + (err.message || 'tente novamente'))
    } finally {
      setSalvandoCarteira(false)
    }
  }

  // C1 — abrir o modal da carteira em modo EDIÇÃO a partir de Minhas Contas
  const abrirEdicaoCarteiraPelaContasPage = (m: MeioPagamento) => {
    setCarteiraEmEdicao(m)
    setNomeCarteira(m.nome)
    setSaldoInicialTexto(
      m.valor_inicial !== undefined && m.valor_inicial !== null
        ? formatarValorComVirgula(m.valor_inicial)
        : '',
    )
    setIconeCarteira(m.icone || ICONE_PADRAO_CARTEIRA)
    setCorCarteira(m.cor || COR_PADRAO_CARTEIRA)
    setModalDinheiroOpen(true)
  }

  // Build 2 (recorrentes): confirmação do ModalEscolhaEscopoSerie — mesmo roteamento
  // de LancamentosPage.handleConfirmarEscopo.
  const handleConfirmarEscopo = async (escopo: EscopoSerie) => {
    if (!wsId || !lancamentoAlvoEscopo) return
    setProcessandoEscopo(true)
    await runWithLock(async () => {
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
            // Build 2 (correção homologação): TODOS os escopos de recorrente usam a RPC
            // alterar_fixo_escopo_rpc — inclusive 'este', que agora aceita troca de
            // forma de pagamento (conta↔cartão) na ocorrência, com recálculo das
            // faturas antiga/nova e eh_excecao=true. salvarUnificado no ramo 'este'
            // foi removido: não aplicava meio/contas/cartão nem recalculava fatura.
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
            if (escopo === 'este') {
              toast.success('Ocorrência alterada — somente esta data foi modificada.')
            } else {
              toast.success(
                `Série recorrente atualizada a partir de ${
                  dadosEdicaoPendentes?.data || lancamentoAlvoEscopo.data
                }: ${resFixo.alterados || 0} ocorrência(s) afetada(s). ${
                  resFixo.faturas_recalculadas && resFixo.faturas_recalculadas.length > 0
                    ? `Faturas: ${resFixo.faturas_recalculadas.join(', ')}`
                    : ''
                }`,
              )
            }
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
        await carregarDashboard()
      } catch (err: any) {
        toast.error(
          'Não foi possível concluir a ação — ' +
            (err.message || 'verifique e tente novamente; se persistir, atualize a página.'),
        )
      } finally {
        setProcessandoEscopo(false)
      }
    }, 'Processando alteração da série no banco...')
  }

  // 4b (Build 3) — botão único "Novo Lançamento": abre o modal completo (já
  // montado na página) sempre no tipo 'despesa' (o modal permite trocar o tipo).
  const abrirNovoLancamento = () => {
    setTipoLancamentoSelecionado('despesa')
    setModalLancamentoOpen(true)
  }

  // Ainda usado pelo card "Maiores Gastos" (Lançar Despesa) — mantido.
  const abrirAcaoRapida = (tipo: 'despesa' | 'receita' | 'transferencia') => {
    setTipoLancamentoSelecionado(tipo)
    setModalLancamentoOpen(true)
  }

  // 4f (Build 3) + Build C 1.2 — alternância de uma conta no filtro "Minhas
  // Contas"; null = todas marcadas (estado de abertura).
  const alternarContaFiltro = (id: string) => {
    setContasVisiveis((prev) => {
      const base = prev ?? new Set(contas.map((c) => c.id))
      const novo = new Set(base)
      if (novo.has(id)) {
        novo.delete(id)
      } else {
        novo.add(id)
      }
      return novo
    })
  }

  const marcarTodasContasFiltro = (marcar: boolean) => {
    setContasVisiveis(marcar ? new Set(contas.map((c) => c.id)) : new Set())
  }

  // Build D2 — os cards da Página Inicial (Minhas Contas, Carteira & Dinheiro em
  // Espécie e Meus Cartões) respeitam a MESMA ordem manual persistida nos menus
  // (ordem ASC, nulls por último, empate por nome). Sem arraste aqui.
  const contasOrdenadas = ordenarPorOrdem(contas)
  const carteirasOrdenadas = ordenarPorOrdem(carteirasDinheiro as any[])
  const cartoesOrdenados = ordenarPorOrdem(cartoes as any[])

  // Build C 1.2 — a visualização exibe SOMENTE as contas marcadas
  // (null = todas marcadas = estado de abertura).
  const contasFiltradas = contasVisiveis
    ? contasOrdenadas.filter((c) => contasVisiveis.has(c.id))
    : contasOrdenadas

  const handleSalvarLancamentoVisaoGeral = async (dados: any, criarOutro = false) => {
    if (!wsId) return
    await runWithLock(async () => {
      try {
        // REQUISITO 1: Chamada unificada para criação atômica de fixos/únicos na Visão Geral
        await lancamentoService.salvarUnificado(
          {
            ...dados,
            workspace_id: wsId,
            created_by: user?.id,
          },
          user?.id,
        )
        toast.success(
          `${
            dados.regime === 'fixo'
              ? 'Lançamento fixo e projeções criados'
              : dados.tipo === 'despesa'
                ? 'Despesa registrada'
                : dados.tipo === 'receita'
                  ? 'Receita registrada'
                  : 'Transferência registrada'
          } com sucesso!`,
        )
        await carregarDashboard()
      } catch (err: any) {
        if (err?.message && err.message.includes('fatura') && err.message.includes('paga')) {
          setBloqueioFaturaInfo({
            competencia: dados.competencia || dados.data?.substring(0, 7) || 'atual',
            acao: 'inclusao',
            detalhes: err.message,
          })
          setModalBloqueioOpen(true)
        } else {
          toast.error(
            err.message ||
              'Não foi possível concluir — verifique e clique novamente; se persistir, atualize a página.',
          )
        }
        throw err
      }
    }, 'Registrando lançamento e atualizando saldos...')
  }

  return (
    <div className="p-4 md:p-8 max-w-7xl mx-auto space-y-6">
      {/* 1. CABEÇALHO DE BOAS-VINDAS ESTILO ORGANIZZE */}
      <div className="bg-white rounded-2xl p-5 md:p-6 border border-slate-200/80 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        {/* Esquerda: Saudação + Receita e Despesa Mensais */}
        <div className="space-y-4">
          <div>
            <div className="text-xs md:text-sm text-slate-500 font-normal">{saudacao},</div>
            <div className="text-xl md:text-2xl font-bold text-slate-900 tracking-tight">
              {primeiroNome}!
            </div>
          </div>

          {/* 4a (Build 3) — Resumo do Período em Competência Integral (idêntico
              ao card da tela de Lançamentos), com olho independente (4a1). */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-[300px] sm:min-w-[420px]">
              <div className="flex items-center justify-between gap-3 pb-1.5 border-b border-slate-100 mb-1.5">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Resumo do Período
                </span>
                <button
                  onClick={() => setOcultarResumo(!ocultarResumo)}
                  className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-50 transition"
                  aria-label={
                    ocultarResumo ? 'Exibir valores do resumo' : 'Ocultar valores do resumo'
                  }
                  title={ocultarResumo ? 'Exibir valores' : 'Ocultar valores'}
                >
                  {ocultarResumo ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="text-xs w-full text-right border-collapse">
                  <thead>
                    <tr className="text-[11px] uppercase tracking-wider font-semibold">
                      <th className="text-left pr-4 w-24"></th>
                      <th className="px-3 text-[#16A34A]">Entradas</th>
                      <th className="px-3 text-[#DC2626]">Saídas</th>
                      <th className="pl-3">Resultado</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    <tr>
                      <td className="text-left pr-4 py-1 font-medium text-slate-500 text-[11px]">
                        Previsto
                      </td>
                      <td className="px-3 py-1 font-semibold text-[#16A34A]/60">
                        {ocultarResumo
                          ? '••••••'
                          : formatMoneyBRL(resultadoPeriodoIntegral.entradas_previstas)}
                      </td>
                      <td className="px-3 py-1 font-semibold text-[#DC2626]/60">
                        {ocultarResumo
                          ? '••••••'
                          : formatMoneyBRL(resultadoPeriodoIntegral.saidas_previstas)}
                      </td>
                      <td
                        className={`pl-3 py-1 font-semibold ${
                          resultadoPeriodoIntegral.resultado_previsto >= 0
                            ? 'text-[#2563EB]/60'
                            : 'text-[#EA580C]/60'
                        }`}
                      >
                        {ocultarResumo
                          ? '••••••'
                          : formatMoneyBRL(resultadoPeriodoIntegral.resultado_previsto)}
                      </td>
                    </tr>
                    <tr>
                      <td className="text-left pr-4 py-1 font-bold text-slate-700 text-[11px]">
                        Efetivado
                      </td>
                      <td className="px-3 py-1 font-bold text-[#16A34A]">
                        {ocultarResumo
                          ? '••••••'
                          : formatMoneyBRL(resultadoPeriodoIntegral.entradas_efetivadas)}
                      </td>
                      <td className="px-3 py-1 font-bold text-[#DC2626]">
                        {ocultarResumo
                          ? '••••••'
                          : formatMoneyBRL(resultadoPeriodoIntegral.saidas_efetivadas)}
                      </td>
                      <td
                        className={`pl-3 py-1 font-bold ${
                          resultadoPeriodoIntegral.resultado_efetivado >= 0
                            ? 'text-[#2563EB]'
                            : 'text-[#EA580C]'
                        }`}
                      >
                        {ocultarResumo
                          ? '••••••'
                          : formatMoneyBRL(resultadoPeriodoIntegral.resultado_efetivado)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Direita: 4b/4c/4d (Build 3) — Novo Lançamento (único), Capturar/Importar e Calculadora */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* 4b — botão único verde "Novo Lançamento" (mesmo modal de Lançamentos) */}
          <Button
            onClick={abrirNovoLancamento}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium text-xs sm:text-sm rounded-xl px-4 py-2 h-9 shadow-sm flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Novo Lançamento</span>
          </Button>

          {/* 4c — abre o mesmo modal Capturar/Importar do menu lateral */}
          <button
            onClick={() => setModalCapturarAberto(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-full border border-slate-200 hover:border-blue-300 hover:bg-blue-50/50 text-slate-700 hover:text-blue-700 text-xs sm:text-sm font-semibold transition shadow-2xs"
          >
            <div className="w-5 h-5 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center">
              <Camera className="w-3 h-3 stroke-[2.5]" />
            </div>
            <span>Capturar/Importar</span>
          </button>

          {/* 4d — navega para a Calculadora Pix x Cartão (rota existente) */}
          <button
            onClick={() => navigate('/calculadora')}
            className="flex items-center gap-2 px-4 py-2 rounded-full border border-slate-200 hover:border-violet-300 hover:bg-violet-50/50 text-slate-700 hover:text-violet-700 text-xs sm:text-sm font-semibold transition shadow-2xs"
          >
            <div className="w-5 h-5 rounded-full bg-violet-100 text-violet-600 flex items-center justify-center">
              <Calculator className="w-3 h-3 stroke-[2.5]" />
            </div>
            <span>Calculadora Pix x Cartão</span>
          </button>
        </div>
      </div>

      {/* 2. LAYOUT EM DUAS COLUNAS CONFORME O PRINT DO ORGANIZZE */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* COLUNA ESQUERDA: Saldo Geral + Minhas Contas + Meus Cartões */}
        <div className="space-y-6">
          {/* Card Saldo Geral com barra verde vertical à esquerda */}
          <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-1.5 h-10 rounded-full bg-emerald-500 shrink-0" />
              <div>
                <div className="text-xs text-slate-500 font-medium">Saldo geral</div>
                <div className="text-2xl font-bold text-slate-900 tracking-tight">
                  {ocultarSaldoGeral ? '••••••••' : formatMoneyBRL(saldoGeral)}
                </div>
              </div>
            </div>

            <button
              onClick={() => setOcultarSaldoGeral(!ocultarSaldoGeral)}
              className="text-slate-400 hover:text-slate-600 p-1"
              title={ocultarSaldoGeral ? 'Exibir saldo' : 'Ocultar saldo'}
              aria-label={ocultarSaldoGeral ? 'Exibir saldo geral' : 'Ocultar saldo geral'}
            >
              {ocultarSaldoGeral ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>

          {/* 4f (Build 3) — Minhas Contas: título com filtro (Popover de checkboxes).
              O filtro afeta SOMENTE a listagem do card; o Saldo Geral acima continua
              somando TODAS as contas. */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="p-4 px-5 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-emerald-600" />
                <Popover open={popoverContasFiltroOpen} onOpenChange={setPopoverContasFiltroOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="flex items-center gap-1.5 text-sm font-bold text-slate-800 hover:text-emerald-700 transition rounded-md px-1 py-0.5 -mx-1 hover:bg-emerald-50/60"
                      aria-label="Filtrar contas exibidas no card"
                      title="Filtrar contas exibidas"
                    >
                      <span>Bancos & Carteiras</span>
                      <Filter className="w-3.5 h-3.5 text-slate-400" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    className="w-64 p-3 bg-white border-slate-200 shadow-lg"
                  >
                    <div className="text-xs font-bold text-slate-700 pb-2 border-b border-slate-100">
                      Contas exibidas no card
                    </div>
                    <div className="py-2 space-y-0.5 max-h-56 overflow-y-auto">
                      {contas.map((c) => (
                        <label
                          key={c.id}
                          className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer py-1.5 px-1 rounded-lg hover:bg-slate-50"
                        >
                          <Checkbox
                            checked={contasVisiveis ? contasVisiveis.has(c.id) : true}
                            onCheckedChange={() => alternarContaFiltro(c.id)}
                            aria-label={`Exibir conta ${c.nome}`}
                          />
                          <span className="truncate">{c.nome}</span>
                        </label>
                      ))}
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-[11px] text-slate-600"
                        onClick={() => marcarTodasContasFiltro(true)}
                      >
                        Marcar todas
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-[11px] text-slate-600"
                        onClick={() => marcarTodasContasFiltro(false)}
                      >
                        Desmarcar todas
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
              {/* C1 item 1 — olho À DIREITA do título "Minhas contas" (movido de
                  antes do filtro): estado único de privacidade compartilhado com
                  o card "Carteira & Dinheiro em Espécie" (ocultar num = ocultar nos dois). */}
              <div className="flex items-center gap-2">
                <Link
                  to="/contas"
                  className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 flex items-center gap-1"
                >
                  <span>Gerenciar</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </Link>
                <button
                  onClick={() => setOcultarContas(!ocultarContas)}
                  className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-50 transition"
                  aria-label={
                    ocultarContas
                      ? 'Exibir valores das contas e carteiras'
                      : 'Ocultar valores das contas e carteiras'
                  }
                  title={ocultarContas ? 'Exibir valores' : 'Ocultar valores'}
                >
                  {ocultarContas ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {contas.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-xs text-slate-400">Nenhuma conta cadastrada ainda.</p>
                  <Link to="/contas">
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-xs text-emerald-700 border-emerald-200"
                    >
                      Cadastrar Conta
                    </Button>
                  </Link>
                </div>
              ) : contasFiltradas.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-xs text-slate-400">
                    Nenhuma conta selecionada no filtro do título.
                  </p>
                </div>
              ) : (
                contasFiltradas.map((conta) => {
                  const isNegativo = (conta.saldo_atual || 0) < 0
                  return (
                    <div
                      key={conta.id}
                      className="p-3.5 px-5 flex items-center justify-between hover:bg-slate-50/70 transition"
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-2xs"
                          style={{ backgroundColor: conta.cor || '#10B981' }}
                        >
                          <Landmark className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="text-xs md:text-sm font-semibold text-slate-800">
                            {conta.nome}
                          </div>
                          <div className="text-[11px] text-slate-400">Conta manual</div>
                        </div>
                      </div>

                      <div
                        className={`text-xs md:text-sm font-bold ${
                          isNegativo ? 'text-rose-600' : 'text-blue-600'
                        }`}
                      >
                        {ocultarContas ? '••••••' : formatMoneyBRL(conta.saldo_atual)}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          {/* Carteira / Dinheiro em Espécie (EXIBIDO ABAIXO DE MINHAS CONTAS CONFORME PEDIDO;
              4a1 — mesmo olho independente do card Minhas Contas) */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="p-4 px-5 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Banknote className="w-4 h-4 text-emerald-600" />
                <h2 className="text-sm font-bold text-slate-800">
                  Carteira &amp; Dinheiro em Espécie
                </h2>
              </div>
              {/* C1 itens 2–4 — mesmo olho do card "Minhas contas" (estado único de
                  privacidade), SEM "+ adicionar" (cadastro pela Minhas Contas/Carteira)
                  e SEM edição/conciliação aqui (passam a ser feitas em Minhas Contas). */}
              <div className="flex items-center gap-2">
                <Link
                  to="/contas"
                  className="text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1"
                >
                  <span>Gerenciar</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </Link>
                <button
                  onClick={() => setOcultarContas(!ocultarContas)}
                  className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-50 transition"
                  aria-label={
                    ocultarContas
                      ? 'Exibir valores das contas e carteiras'
                      : 'Ocultar valores das contas e carteiras'
                  }
                  title={ocultarContas ? 'Exibir valores' : 'Ocultar valores'}
                >
                  {ocultarContas ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {carteirasDinheiro.length === 0 ? (
                <div className="p-6 text-center space-y-2">
                  <p className="text-xs text-slate-400">
                    Nenhuma carteira física ou dinheiro em espécie cadastrado.
                  </p>
                  <Link to="/contas">
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-xs text-emerald-700 border-emerald-200 bg-emerald-50 hover:bg-emerald-100"
                    >
                      Cadastrar em Bancos & Carteiras
                    </Button>
                  </Link>
                </div>
              ) : (
                carteirasOrdenadas.map((carteira) => {
                  const saldo = carteira.saldo_atual || 0
                  const isNegativo = saldo < 0
                  return (
                    <div
                      key={carteira.id}
                      className="p-3.5 px-5 flex items-center justify-between hover:bg-slate-50/70 transition group"
                    >
                      <div className="flex items-center gap-3">
                        {/* B2.2a item 2 — fallback: carteiras antigas sem ícone exibem 'wallet' */}
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-2xs"
                          style={{ backgroundColor: carteira.cor || '#10B981' }}
                        >
                          {renderIconePorId(carteira.icone || 'wallet', 'w-4 h-4')}
                        </div>
                        <div>
                          {/* C1 itens 3–4 — sem lápis e sem balança aqui:
                               edição/ajuste/conciliação ficam em Minhas Contas/Carteira. */}
                          <div className="flex items-center gap-2">
                            <span className="text-xs md:text-sm font-semibold text-slate-800">
                              {carteira.nome}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400">Dinheiro em espécie</div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <div
                          className={`text-xs md:text-sm font-bold ${
                            isNegativo
                              ? 'text-rose-600'
                              : saldo > 0
                                ? 'text-emerald-600'
                                : 'text-slate-600'
                          }`}
                        >
                          {ocultarContas ? '••••••' : formatMoneyBRL(saldo)}
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          {/* TOTAL CONSOLIDADO DE CARTÕES (3 INDICADORES: PRÓXIMA FATURA A VENCER, TOTAL COMPROMETIDO, LIMITE DISPONÍVEL) */}
          {cartoes.length > 0 &&
            (() => {
              const limiteConsolidado = cartoes.reduce((acc, c) => acc + (c.limite || 0), 0)
              // Item 1 (0.0.166): "Total das Faturas" = soma das faturas de cartão da
              // competência em exibição (resumo por cartão — MESMA FONTE da tela de
              // Cartões, que é a referência). Antes espelhava o Total Comprometido
              // (decisão da Build 5), o que fazia os dois quadros serem iguais.
              const totalDasFaturas = cartoes.reduce((acc, c) => {
                const r = resumosFatura[c.id]
                if (!r) return acc
                return acc + Number(r.valor_total ?? r.fatura?.valor_total ?? 0)
              }, 0)
              // "Total comprometido" permanece com a regra global única (Build 5) — intocado
              const totalComprometidoGeral = cartoes.reduce((acc, c) => {
                return acc + Number(c.total_comprometido || 0)
              }, 0)
              const comprometidoConsolidado = totalComprometidoGeral
              const limiteDisponivelConsolidado = Math.max(
                0,
                limiteConsolidado - comprometidoConsolidado,
              )

              return (
                <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs space-y-3">
                  <div className="flex justify-end">
                    <button
                      onClick={() => setOcultarFaturas(!ocultarFaturas)}
                      className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-50 transition"
                      aria-label={
                        ocultarFaturas
                          ? 'Exibir valores das faturas'
                          : 'Ocultar valores das faturas'
                      }
                      title={ocultarFaturas ? 'Exibir valores' : 'Ocultar valores'}
                    >
                      {ocultarFaturas ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-3 bg-rose-50/70 rounded-xl border border-rose-100">
                      <div className="text-[11px] font-semibold text-rose-800 uppercase tracking-wider">
                        Total das Faturas
                      </div>
                      <div className="text-lg font-bold text-rose-600 mt-0.5">
                        {ocultarFaturas ? '••••••' : formatMoneyBRL(totalDasFaturas)}
                      </div>
                      {/* Build B 2.1 — linhas abaixo dos valores existentes (intocados) */}
                      <div className="mt-1.5 pt-1.5 border-t border-rose-200/60 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold text-emerald-700">
                            Total pago
                          </span>
                          <span className="text-[11px] font-bold text-emerald-700">
                            {ocultarFaturas ? '••••••' : formatMoneyBRL(totalPagoFaturas)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold text-rose-700">
                            Total a pagar
                          </span>
                          <span className="text-[11px] font-bold text-rose-700">
                            {ocultarFaturas ? '••••••' : formatMoneyBRL(totalAPagarFaturas)}
                          </span>
                        </div>
                      </div>
                      <div className="text-[10px] text-rose-700/80 mt-0.5">
                        Competência {competenciaFiltro}
                      </div>
                    </div>

                    <div className="p-3 bg-amber-50/70 rounded-xl border border-amber-100">
                      <div className="text-[11px] font-semibold text-amber-800 uppercase tracking-wider">
                        Total comprometido
                      </div>
                      <div className="text-lg font-bold text-amber-600 mt-0.5">
                        {ocultarFaturas ? '••••••' : formatMoneyBRL(comprometidoConsolidado)}
                      </div>
                      <div className="text-[10px] text-amber-700/80 mt-0.5">
                        Fatura aberta + parcelas futuras
                      </div>
                    </div>

                    <div className="p-3 bg-emerald-50/70 rounded-xl border border-emerald-100">
                      <div className="text-[11px] font-semibold text-emerald-800 uppercase tracking-wider">
                        Limite Total Disponível
                      </div>
                      <div className="text-lg font-bold text-emerald-600 mt-0.5">
                        {ocultarFaturas ? '••••••' : formatMoneyBRL(limiteDisponivelConsolidado)}
                      </div>
                      <div className="text-[10px] text-emerald-700/80 mt-0.5">
                        Descontado o Total comprometido
                      </div>
                    </div>
                  </div>
                </div>
              )
            })()}

          {/* MEUS CARTÕES: VISUALIZAÇÃO COMPLETA CLICÁVEL IDÊNTICA À TELA DE CARTÕES */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
            <div className="p-4 px-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-800">Meus cartões</h2>
              </div>

              <div className="flex items-center gap-2">
                {/* Seletor de Competência */}
                <div className="flex items-center bg-slate-50 border border-slate-200 rounded-lg p-0.5">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-slate-600"
                    onClick={() => mudarCompetencia(-1)}
                    title="Competência anterior"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </Button>
                  <div className="px-2 text-xs font-bold text-slate-800 flex items-center gap-1 justify-center min-w-0 sm:min-w-[105px]">
                    <Calendar className="w-3 h-3 text-indigo-600" />
                    <span>{formatAnoMesPT(competenciaFiltro)}</span>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-slate-600"
                    onClick={() => mudarCompetencia(1)}
                    title="Próxima competência"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Button>
                </div>

                <Link
                  to="/cartoes"
                  className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 flex items-center gap-0.5 pl-1"
                >
                  <span>Gerenciar</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {cartoes.length === 0 ? (
                <div className="p-8 text-center space-y-2">
                  <p className="text-xs text-slate-400">Nenhum cartão cadastrado ainda.</p>
                  <Link to="/cartoes">
                    <Button
                      variant="outline"
                      size="sm"
                      className="text-xs text-indigo-700 border-indigo-200"
                    >
                      Cadastrar Cartão
                    </Button>
                  </Link>
                </div>
              ) : (
                cartoesOrdenados.map((cartao) => {
                  const fatura = cartao.fatura_atual || 0
                  const resumo = resumosFatura[cartao.id]
                  const totalComp = cartao.total_comprometido || fatura

                  return (
                    <div key={cartao.id} className="transition">
                      {/* Build C 2.2 — a LINHA inteira abre o painel (como na tela
                          completa), já que o botão "Fatura & Parcelas" foi removido. */}
                      <button
                        type="button"
                        onClick={() =>
                          setCartaoExpandido(cartaoExpandido === cartao.id ? null : cartao.id)
                        }
                        aria-expanded={cartaoExpandido === cartao.id}
                        aria-label={`Detalhes da fatura do cartão ${cartao.nome}`}
                        className="w-full text-left p-3.5 px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 cursor-pointer transition focus-visible:outline-2 focus-visible:outline-indigo-500"
                      >
                        <div className="flex items-center gap-3">
                          <div
                            className="w-10 h-7 rounded-md flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-2xs"
                            style={{ backgroundColor: cartao.cor || '#4F46E5' }}
                          >
                            <CreditCard className="w-4 h-4" />
                          </div>

                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-900 text-xs md:text-sm">
                                {cartao.nome}
                              </span>
                              <span className="text-[10px] text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded-full font-medium">
                                {cartao.bandeira}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400 flex items-center gap-1.5 mt-0.5 flex-wrap">
                              <span>Fecha dia {cartao.dia_fechamento}</span>
                              <span>•</span>
                              <span>Vence dia {cartao.dia_vencimento}</span>
                              <span>•</span>
                              <span>
                                Limite: {ocultarFaturas ? '•••' : formatMoneyBRL(cartao.limite)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Build C 2.1 — valor REAL da fatura: Paga exibe o totalPago
                            (valor efetivamente pago, não o saldo pendente zerado);
                            pendente exibe o saldoDevedor. Mesma regra/da fonte do
                            menu Cartões. */}
                        <div className="flex flex-wrap items-center justify-between gap-3 self-end sm:self-auto sm:flex-nowrap sm:justify-end w-full sm:w-auto">
                          <div className="text-right">
                            <div
                              className={`font-bold text-xs md:text-sm ${
                                resumo?.status === 'paga' ? 'text-emerald-600' : 'text-rose-600'
                              }`}
                            >
                              {ocultarFaturas
                                ? '••••••'
                                : formatMoneyBRL(valorExibicaoFatura(resumo, fatura))}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Fatura {competenciaFiltro} (
                              {resumo?.statusExibicao ||
                                (resumo?.status === 'paga' ? 'Paga' : 'Aberta')}
                              )
                            </div>
                          </div>

                          {/* Build C 2.2 — botão "Fatura & Parcelas" removido (visualização
                              divergente da tela completa); o clique na linha segue abrindo
                              o painel expandido. */}
                        </div>
                      </button>

                      {/* Painel expandido com lançamentos da fatura e Outras Competências (idêntico ao CartoesPage) */}
                      {cartaoExpandido === cartao.id && (
                        <div className="bg-slate-50/90 p-4 border-t border-slate-200 space-y-4">
                          {/* Painel da Competência Ativa */}
                          <div className="bg-white rounded-xl border border-indigo-100 p-3.5 shadow-xs space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
                              <div className="flex items-center gap-2">
                                <Receipt className="w-4 h-4 text-indigo-600" />
                                <span className="text-xs sm:text-sm font-bold text-slate-800">
                                  Fatura {formatAnoMesPT(competenciaFiltro)} ({competenciaFiltro})
                                </span>
                                <Badge
                                  className={`text-[9px] py-0 px-1.5 ${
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

                              <div className="flex flex-wrap items-center gap-3">
                                <div className="text-right">
                                  <span className="text-[10px] text-slate-400 block">Total</span>
                                  <span className="text-xs sm:text-sm font-bold text-slate-900">
                                    {formatMoneyBRL(resumo?.totalCompras ?? 0)}
                                  </span>
                                </div>

                                {resumo?.totalPago > 0 && (
                                  <div className="text-right border-l border-slate-200 pl-3">
                                    <span className="text-[10px] text-emerald-600 block">Pago</span>
                                    <span className="text-xs sm:text-sm font-bold text-emerald-700">
                                      {formatMoneyBRL(resumo.totalPago)}
                                    </span>
                                  </div>
                                )}

                                <div className="text-right border-l border-slate-200 pl-3">
                                  <span className="text-[10px] text-rose-500 block">A Pagar</span>
                                  <span className="text-xs sm:text-sm font-bold text-rose-600">
                                    {formatMoneyBRL(resumo?.saldoDevedor ?? 0)}
                                  </span>
                                </div>

                                {resumo?.fatura &&
                                  resumo?.status !== 'paga' &&
                                  resumo?.saldoDevedor > 0 && (
                                    <Button
                                      size="sm"
                                      disabled={isProcessing}
                                      onClick={() => abrirModalPagarFatura(resumo.fatura, cartao)}
                                      className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold ml-2"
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
                                      onClick={() => handleEstornarFatura(resumo.fatura.id)}
                                      className="h-7 text-xs text-rose-700 border-rose-200 hover:bg-rose-50 font-semibold ml-2"
                                    >
                                      <RotateCcw className="w-3 h-3 mr-1" />
                                      Estornar Pagamento
                                    </Button>
                                  )}
                              </div>
                            </div>

                            {/* Tarja vermelha de fatura atrasada */}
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

                            {/* Lista de compras e parcelas da competência */}
                            <div className="space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700">
                                <span className="flex items-center gap-1.5">
                                  <Layers className="w-3.5 h-3.5 text-indigo-600" />
                                  Compras e Parcelas ({resumo?.itens?.length || 0}):
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => abrirNovoLancamentoNaFatura(cartao)}
                                  className="h-6 text-[11px] bg-indigo-50 border-indigo-200 text-indigo-700 hover:bg-indigo-100"
                                >
                                  <Plus className="w-3 h-3 mr-1" />
                                  Incluir na Fatura
                                </Button>
                              </div>

                              {!resumo?.itens || resumo.itens.length === 0 ? (
                                <div className="p-4 bg-slate-50 rounded-lg text-center space-y-1.5 border border-dashed border-slate-200">
                                  <p className="text-xs text-slate-500 font-medium">
                                    Nenhum lançamento ou parcela nesta fatura ({competenciaFiltro}).
                                  </p>
                                </div>
                              ) : (
                                <div className="divide-y divide-slate-100 max-h-56 overflow-y-auto border border-slate-200 rounded-lg bg-white">
                                  {resumo.itens.map((l: any) => {
                                    const numP = l.numero_parcela || 1
                                    const totP = l.total_parcelas || l.quantidade_parcelas || 1
                                    const ehParcela = totP > 1
                                    const ehFixo = Boolean(l.serie_id && l.regime === 'fixo')
                                    const ehPrevisao =
                                      (l as any).natureza === 'previsao' ||
                                      (l as any).natureza_previsao === true ||
                                      (l.status_pagamento as string) === 'previsao'

                                    return (
                                      <div
                                        key={l.id}
                                        className={`flex items-center justify-between p-2 sm:px-2.5 text-xs transition ${
                                          ehPrevisao
                                            ? 'bg-amber-50/40 hover:bg-amber-50/70'
                                            : 'hover:bg-slate-50'
                                        }`}
                                      >
                                        <div className="flex items-center gap-2 min-w-0">
                                          <span className="text-slate-400 text-[10px] font-mono shrink-0">
                                            {l.data ? l.data.split('-').reverse().join('/') : ''}
                                          </span>
                                          <div className="flex flex-col min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className="font-semibold text-slate-800 truncate">
                                                {l.descricao}
                                              </span>
                                              {ehParcela && (
                                                <Badge className="bg-indigo-100 text-indigo-800 border-indigo-200 text-[9px] py-0 px-1 font-bold shrink-0">
                                                  {numP}/{totP}
                                                </Badge>
                                              )}
                                              {ehFixo && (
                                                <Badge className="bg-purple-100 text-purple-800 border-purple-200 text-[9px] py-0 px-1.5 font-bold shrink-0">
                                                  Fixo
                                                </Badge>
                                              )}
                                              {ehPrevisao && (
                                                <Badge className="bg-amber-100 text-amber-800 border-amber-300 text-[9px] py-0 px-1.5 font-semibold shrink-0">
                                                  Previsão
                                                </Badge>
                                              )}
                                            </div>
                                            {l.categorias?.nome && (
                                              <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded border border-slate-300 dark:border-slate-600">
                                                <span
                                                  className="w-2 h-2 rounded-full inline-block ring-1 ring-black/10 shrink-0"
                                                  style={{
                                                    backgroundColor: l.categorias.cor || '#4F46E5',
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

                                        <div className="flex items-center gap-2 shrink-0 pl-2">
                                          <span className="font-bold text-rose-600 text-xs">
                                            {formatMoneyBRL(l.valor)}
                                          </span>
                                          <div className="flex items-center">
                                            <Button
                                              type="button"
                                              variant="ghost"
                                              size="icon"
                                              onClick={() => abrirEdicaoLancamentoFatura(l)}
                                              title="Alterar lançamento desta fatura"
                                              className="h-6 w-6 text-slate-400 hover:text-indigo-600"
                                            >
                                              <Edit2 className="w-3 h-3" />
                                            </Button>
                                            <Button
                                              type="button"
                                              variant="ghost"
                                              size="icon"
                                              onClick={() => handleExcluirLancamentoFatura(l)}
                                              title="Excluir lançamento desta fatura"
                                              className="h-6 w-6 text-slate-400 hover:text-rose-600"
                                            >
                                              <Trash2 className="w-3 h-3" />
                                            </Button>
                                          </div>
                                        </div>
                                      </div>
                                    )
                                  })}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* OUTRAS COMPETÊNCIAS CADASTRADAS (Ordem crescente a partir do mês anterior e clicáveis) */}
                          <div>
                            <div className="flex items-center justify-between mb-2">
                              <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                                OUTRAS COMPETÊNCIAS CADASTRADAS
                              </span>
                              <span className="text-[10px] text-slate-400">
                                Clique para abrir a fatura
                              </span>
                            </div>

                            {!faturasMap[cartao.id] || faturasMap[cartao.id].length === 0 ? (
                              <div className="p-3 bg-white rounded-lg border border-slate-200 text-center text-xs text-slate-400">
                                Nenhuma outra fatura gerada para este cartão.
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {(() => {
                                  const hoje = new Date()
                                  const mesAnterior = new Date(
                                    hoje.getFullYear(),
                                    hoje.getMonth() - 1,
                                    1,
                                  )
                                  const compMesAnterior = `${mesAnterior.getFullYear()}-${String(mesAnterior.getMonth() + 1).padStart(2, '0')}`

                                  const lista = [...faturasMap[cartao.id]]
                                  lista.sort((a, b) => a.competencia.localeCompare(b.competencia))
                                  const aPartirDoMesAnterior = lista.filter(
                                    (f) => f.competencia >= compMesAnterior,
                                  )
                                  const listaFinal =
                                    aPartirDoMesAnterior.length > 0 ? aPartirDoMesAnterior : lista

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
                                        className={`rounded-xl border p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs transition cursor-pointer shadow-2xs hover:shadow-sm ${
                                          isAtiva
                                            ? 'bg-indigo-50/70 border-indigo-300 ring-2 ring-indigo-400'
                                            : isAtrasadaCard
                                              ? 'bg-rose-50/40 border-rose-200 hover:border-rose-300 hover:bg-rose-50/70'
                                              : 'bg-white border-slate-200 hover:border-indigo-200 hover:bg-slate-50'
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
                                              className="h-6 text-[11px] bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-2.5 rounded-lg"
                                            >
                                              Pagar
                                            </Button>
                                          ) : (
                                            <Button
                                              variant="outline"
                                              size="sm"
                                              disabled={isProcessing}
                                              onClick={() => handleEstornarFatura(fat.id)}
                                              className="h-6 text-[10px] text-rose-700 border-rose-200 hover:bg-rose-50 px-2 rounded-lg"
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
                })
              )}
            </div>
          </div>
        </div>

        {/* COLUNA DIREITA: Maiores gastos do mês atual + Orçamento */}
        <div className="space-y-6">
          {/* Card: Maiores gastos do mês atual (modelo Organizze) */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-800">Maiores gastos do mês atual</h2>

            {resumoMes.maioresGastos.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                <div className="w-16 h-16 rounded-full bg-slate-100 flex items-center justify-center mx-auto text-slate-400">
                  <PieIcon className="w-8 h-8" />
                </div>
                <div className="text-xs font-semibold text-slate-700">
                  Nenhum gasto registrado neste mês
                </div>
                <p className="text-[11px] text-slate-400 max-w-xs mx-auto">
                  Use os botões de ação rápida no topo para registrar despesas e acompanhar o
                  gráfico de distribuição de categorias.
                </p>
                <Button
                  onClick={() => abrirAcaoRapida('despesa')}
                  variant="outline"
                  size="sm"
                  className="text-xs text-rose-700 border-rose-200 hover:bg-rose-50"
                >
                  <TrendingDown className="w-3.5 h-3.5 mr-1" />
                  Lançar Despesa
                </Button>
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 sm:gap-6">
                {/* Lista com ícones e percentuais */}
                <div className="w-full space-y-3 flex-1">
                  {resumoMes.maioresGastos.slice(0, 5).map((item, idx) => (
                    <div key={idx} className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2.5">
                        <div
                          className="w-6 h-6 rounded-full flex items-center justify-center text-white shrink-0"
                          style={{ backgroundColor: item.cor || '#64748B' }}
                        >
                          <div className="w-2 h-2 rounded-full bg-white" />
                        </div>
                        <span className="font-medium text-slate-700 truncate max-w-[110px] sm:max-w-[150px]">
                          {item.nome}
                        </span>
                      </div>
                      <span className="font-bold text-slate-900">
                        {item.percentual.toFixed(2).replace('.', ',')}%
                      </span>
                    </div>
                  ))}
                </div>

                {/* Gráfico de Rosca Visual Representativo dos Maiores Gastos */}
                <div className="flex flex-col items-center justify-center shrink-0">
                  <div className="relative w-32 h-32 flex items-center justify-center">
                    <svg viewBox="0 0 36 36" className="w-full h-full -rotate-90">
                      {resumoMes.maioresGastos.slice(0, 5).map((item, i, arr) => {
                        let offset = 0
                        for (let j = 0; j < i; j++) offset += arr[j].percentual
                        return (
                          <circle
                            key={i}
                            cx="18"
                            cy="18"
                            r="14"
                            fill="transparent"
                            stroke={item.cor || '#10B981'}
                            strokeWidth="4"
                            strokeDasharray={`${item.percentual} ${100 - item.percentual}`}
                            strokeDashoffset={-offset}
                          />
                        )
                      })}
                    </svg>
                    <div className="absolute flex flex-col items-center justify-center">
                      <span className="text-[10px] text-slate-400 uppercase font-semibold">
                        Total
                      </span>
                      <span className="text-xs font-bold text-slate-800">
                        {formatMoneyBRL(resumoMes.despesaMensal)}
                      </span>
                    </div>
                  </div>

                  <Link to="/orcamento" className="mt-3">
                    <Button variant="outline" size="sm" className="text-[11px] h-7 text-slate-600">
                      Ver detalhes
                    </Button>
                  </Link>
                </div>
              </div>
            )}
          </div>

          {/* Card: Orçamento (TRANSFORMADO CONFORME PEDIDO DO USUÁRIO: TÍTULO CENTRALIZADO COM ÍCONE CIRCULAR) */}
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-slate-900 text-emerald-400 flex items-center justify-center mx-auto shadow-xs">
              <Target className="w-6 h-6" />
            </div>

            <div className="space-y-1">
              <h2 className="text-base font-bold text-slate-900">Orçamento</h2>
              <p className="text-xs text-slate-500 max-w-sm mx-auto leading-relaxed">
                Aqui você poderá ver todos os seus limites disponíveis por categoria e valores.
              </p>
            </div>

            {orcamentos.length === 0 ? (
              <div className="pt-2">
                <Link to="/orcamento">
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-xs text-emerald-700 border-emerald-200 bg-emerald-50 hover:bg-emerald-100 font-medium"
                  >
                    Definir Orçamento Mensal
                  </Button>
                </Link>
              </div>
            ) : (
              <div className="pt-3 space-y-2.5 text-left border-t border-slate-100">
                {orcamentos.slice(0, 4).map((orc) => {
                  const consumo = orc.consumo_atual || 0
                  const limite = orc.limite || 1
                  const pct = Math.min(100, Math.round((consumo / limite) * 100))
                  return (
                    <div key={orc.id} className="space-y-1">
                      <div className="flex justify-between text-xs font-medium text-slate-700">
                        <span>{orc.categoria?.nome}</span>
                        <span>
                          {formatMoneyBRL(consumo)} / {formatMoneyBRL(orc.limite)}
                        </span>
                      </div>
                      <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${
                            pct >= 80
                              ? 'bg-rose-500'
                              : pct >= 60
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  )
                })}

                <div className="pt-2 text-center">
                  <Link to="/orcamento">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-xs text-emerald-600 hover:text-emerald-700"
                    >
                      Ver todos os limites
                    </Button>
                  </Link>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* MODAL CADASTRO / EDIÇÃO DE CARTEIRA EM ESPÉCIE */}
      <Dialog open={modalDinheiroOpen} onOpenChange={setModalDinheiroOpen}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={handleSalvarCarteira}>
            <DialogHeader>
              <DialogTitle>
                {carteiraEmEdicao ? 'Editar Carteira em Espécie' : 'Adicionar Carteira em Espécie'}
              </DialogTitle>
              <DialogDescription>
                Ideal para compras à vista em notas, feiras, pequenos trocos e pagamentos sem banco.
              </DialogDescription>
            </DialogHeader>

            <div className="py-4 space-y-4">
              <div>
                <Label htmlFor="carteira-nome" className="text-xs font-semibold text-slate-700">
                  Nome da Carteira / Espécie *
                </Label>
                <Input
                  id="carteira-nome"
                  name="nome"
                  value={nomeCarteira}
                  onChange={(e) => setNomeCarteira(e.target.value)}
                  placeholder="Ex: Dinheiro em Espécie, Carteira do Dia a Dia, Troco"
                  className="mt-1"
                  autoFocus
                  required
                />
              </div>

              {/* B2.2a item 1 — Valor inicial da carteira (padrão ContasPage) */}
              <div>
                <Label
                  htmlFor="carteira-valor-inicial"
                  className="text-xs font-semibold text-slate-700"
                >
                  Valor inicial (R$)
                </Label>
                <Input
                  id="carteira-valor-inicial"
                  name="valorInicial"
                  inputMode="decimal"
                  placeholder="0,00"
                  value={saldoInicialTexto}
                  onChange={(e) => setSaldoInicialTexto(e.target.value.replace(/\./g, ','))}
                  className="mt-1"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Quanto há em espécie hoje. Valores negativos podem ser digitados com sinal de
                  menos (ex: -50,00).
                </p>
              </div>

              {/* B2.2a item 1 — Ícone e Cor (mesmo seletor das categorias/subcategorias) */}
              <SeletorVisualIconeCor
                iconeSelecionado={iconeCarteira}
                corSelecionada={corCarteira}
                onSelectIcone={setIconeCarteira}
                onSelectCor={setCorCarteira}
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setModalDinheiroOpen(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={salvandoCarteira}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {salvandoCarteira
                  ? 'Salvando...'
                  : carteiraEmEdicao
                    ? 'Salvar Alterações'
                    : 'Cadastrar'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL COMPLETO DE LANÇAMENTOS (BUILD 2) */}
      <ModalLancamento
        open={modalLancamentoOpen}
        onOpenChange={setModalLancamentoOpen}
        onSave={handleSalvarLancamentoVisaoGeral}
        tipoPadrao={tipoLancamentoSelecionado}
        carteiras={carteirasDinheiro}
        contas={contas}
        cartoes={cartoes}
        categorias={categorias}
        workspaceId={wsId || ''}
        userId={user?.id}
        contaPreSelecionadaId={contaCentralSelecionada}
        onAbrirCentralAjustes={() => {
          setModalLancamentoOpen(false)
          setCentralAjustesOpen(true)
        }}
      />

      {/* MODAL PAGAMENTO DE FATURA ACIONADO DA PÁGINA INICIAL */}
      {faturaParaPagar && (
        <ModalPagamentoFatura
          open={modalPagamentoOpen}
          onOpenChange={setModalPagamentoOpen}
          fatura={faturaParaPagar}
          nomeCartao={cartaoFaturaPagar?.nome}
          contas={contas}
          onConfirmar={handlePagarFatura}
        />
      )}

      {/* MODAL INCLUIR / EDITAR LANÇAMENTO NA FATURA ACIONADO DA PÁGINA INICIAL */}
      <ModalLancamento
        open={modalLancamentoFaturaOpen}
        onOpenChange={(aberto) => {
          setModalLancamentoFaturaOpen(aberto)
          if (!aberto) setLancamentoFaturaEmEdicao(null)
        }}
        onSave={handleSalvarLancamentoFatura}
        initialData={lancamentoFaturaEmEdicao}
        tipoPadrao="despesa"
        cartaoPadraoId={cartaoIdParaNovoLanc}
        dataPadrao={dataPadraoParaNovoLanc}
        carteiras={carteirasDinheiro}
        contas={contas}
        cartoes={cartoes}
        categorias={categorias}
        workspaceId={wsId || ''}
        userId={user?.id}
        onAbrirCentralAjustes={() => {
          setModalLancamentoFaturaOpen(false)
          setCentralAjustesOpen(true)
        }}
      />

      {/* BUILD 2 — MODAL DE ESCOLHA DE ESCOPO DA SÉRIE RECORRENTE */}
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
        onConfirmar={handleConfirmarEscopo}
      />

      {/* MODAL DE AVISO DE BLOQUEIO POR FATURA PAGA (FECHA APENAS COM BOTÃO X) */}
      <ModalAvisoBloqueioFatura
        open={modalBloqueioOpen}
        onClose={() => {
          setModalBloqueioOpen(false)
          setBloqueioFaturaInfo(null)
        }}
        info={bloqueioFaturaInfo}
      />

      {/* MODAL DE CONFIRMAÇÃO DE EXCLUSÃO / ESTORNO (ALERTDIALOG) */}
      <ModalConfirmacaoExclusao
        open={modalConfirmacaoExclusaoOpen}
        onOpenChange={setModalConfirmacaoExclusaoOpen}
        title={modalConfirmacaoConfig.title}
        description={modalConfirmacaoConfig.description}
        isAlertOnly={modalConfirmacaoConfig.isAlertOnly}
        confirmText={modalConfirmacaoConfig.confirmText}
        cancelText={modalConfirmacaoConfig.cancelText}
        onConfirm={modalConfirmacaoConfig.onConfirm}
      />

      {/* 4c (Build 3) — Capturar/Importar na Início: MESMO modal do menu lateral
          (Layout), navega para Capturar NFC-e / Importar Fatura */}
      <ModalCapturarImportar
        aberto={modalCapturarAberto}
        onFechar={() => setModalCapturarAberto(false)}
        onIrPara={(destino) => {
          setModalCapturarAberto(false)
          navigate(destino)
        }}
      />

      {/* PARTE B (0.0.162) — CENTRAL DE AJUSTES NA INÍCIO: aberta pelo botão
          "Central de Ajustes" do ModalLancamento (ações rápidas E fatura).
          Mesmo componente/props de LancamentosPage/CartoesPage; Saldo Bancário
          operacional; recarrega o dashboard após qualquer ajuste. */}
      <CentralAjustesModal
        open={centralAjustesOpen}
        onOpenChange={setCentralAjustesOpen}
        contas={contas}
        carteiras={carteirasDinheiro}
        contaInicialId={contaCentralSelecionada}
        workspaceId={wsId}
        userId={user?.id}
        onDadosAlterados={carregarDashboard}
        onAbrirNovoLancamentoNaConta={(contaId) => {
          // Válvula de escape da Central: fecha a Central e abre o Novo
          // Lançamento (tipo 'ajuste') na conta escolhida — fluxo idêntico ao
          // de LancamentosPage/CartoesPage.
          setCentralAjustesOpen(false)
          setTipoLancamentoSelecionado('ajuste')
          setContaCentralSelecionada(contaId)
          setModalLancamentoOpen(true)
        }}
      />

      {/* B2.2a item 3 — CENTRAL DE AJUSTES aberta pelo lápis da carteira ("Ajustar
          Saldo da Carteira"): pula o menu de cards (telaInicial='saldo') e chega
          com a carteira pré-selecionada (contaInicialId aceita id de carteira). */}
      <CentralAjustesModal
        open={ajusteCarteiraOpen}
        onOpenChange={(aberto) => {
          if (!aberto) {
            setAjusteCarteiraOpen(false)
            setCarteiraParaAjuste(null)
          }
        }}
        telaInicial="saldo"
        contas={contas}
        carteiras={carteirasDinheiro}
        contaInicialId={carteiraParaAjuste?.id}
        workspaceId={wsId}
        userId={user?.id}
        onDadosAlterados={carregarDashboard}
        onAbrirNovoLancamentoNaConta={(contaId) => {
          setAjusteCarteiraOpen(false)
          setTipoLancamentoSelecionado('ajuste')
          setContaCentralSelecionada(contaId)
          setModalLancamentoOpen(true)
        }}
      />
    </div>
  )
}
