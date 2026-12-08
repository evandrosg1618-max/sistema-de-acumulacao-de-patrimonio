import React, { useEffect, useState } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { contaService } from '@/services/sap'
import { Conta, TipoConta } from '@/types/sap'
import { formatMoneyBRL } from '@/lib/formatters'
import {
  Wallet,
  Plus,
  Edit2,
  Trash2,
  Landmark,
  PiggyBank,
  TrendingUp,
  Shield,
  Sparkles,
  Layers,
  Check,
  Eye,
  EyeOff,
  Archive,
  ArchiveRestore,
  Banknote,
} from 'lucide-react'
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { BrandLogoPicker, BrandLogoDisplay } from '@/components/BrandLogoPicker'
import { obterInstituicaoPorId } from '@/components/InstituicoesFinanceiras'
import { AlertTriangle } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toast } from 'sonner'
import { valorDeTextoMonetarioBR } from '@/lib/monetario'
import { useTecladoVirtualVisivel, rodapeAcoesAttr } from '@/lib/responsive'
import { CentralAjustesModal } from '@/components/CentralAjustesModal'
import { meioPagamentoService } from '@/services/sap'
import { renderIconePorId } from '@/components/SeletorVisualIconeCor'
import { Scale } from 'lucide-react'

const TIPOS_CONTA: { label: string; value: TipoConta; desc: string; icon: any }[] = [
  {
    label: 'Conta Corrente / Movimento',
    value: 'movimento',
    desc: 'Conta do dia a dia para recebimentos e despesas correntes',
    icon: Landmark,
  },
  {
    label: 'Provisão',
    value: 'provisao',
    desc: 'Contas de reserva para compromissos futuros esperados',
    icon: Layers,
  },
  {
    label: 'Investimento Geral',
    value: 'investimento',
    desc: 'Contas de corretora ou aplicações patrimoniais',
    icon: TrendingUp,
  },
  {
    label: 'Reserva de Emergência',
    value: 'Reserva de Emergência',
    desc: 'Patrimônio de alta liquidez e segurança imediata',
    icon: Shield,
  },
  {
    label: 'Reserva de Investimento',
    value: 'Reserva de Investimento',
    desc: 'Aportes e ativos para liberdade e rentabilidade futura',
    icon: PiggyBank,
  },
  {
    label: 'Reserva de Sonhos',
    value: 'Reserva de Sonhos',
    desc: 'Poupança para projetos familiares, viagens e realizações',
    icon: Sparkles,
  },
]

const PALETA_CORES = [
  '#10B981', // Verde Emerald
  '#0EA5E9', // Azul Sky
  '#6366F1', // Indigo
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#8B5CF6', // Purple
  '#14B8A6', // Teal
  '#E11D48', // Rose
  '#64748B', // Slate
]

export interface ContasPageProps {
  // C1 — lápis da CARTEIRA: abre a edição da carteira (modal que vive na
  // Página Inicial) — edição/ajuste/conciliação da carteira ficam em Minhas Contas.
  aoEditarCarteira?: (carteira: any) => void
}

export default function ContasPage({ aoEditarCarteira }: ContasPageProps) {
  const { currentWorkspace, user } = useAuth()
  const [contas, setContas] = useState<Conta[]>([])
  const [loading, setLoading] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [editingConta, setEditingConta] = useState<Conta | null>(null)
  const [saving, setSaving] = useState(false)

  // Form State
  const [nome, setNome] = useState('')
  const [tipo, setTipo] = useState<TipoConta>('movimento')
  const [saldoInicial, setSaldoInicial] = useState('0,00')
  const [cor, setCor] = useState('#10B981')
  const [icone, setIcone] = useState('wallet')

  // Modal padrão de exclusão / bloqueio referencial com opção de arquivar (6.2)
  const [dialogExclusaoOpen, setDialogExclusaoOpen] = useState(false)

  // Build B1 — Ajuste de Saldo Bancário/Carteira a partir da edição de conta:
  // janela da Central aberta sobre o modal de edição, com a conta pré-selecionada
  // (pré-seleção por origem) e, ao registrar o ajuste, a Central recarrega os
  // dados e fecha, deixando o modal de edição aberto por trás.
  const [ajusteOpen, setAjusteOpen] = useState(false)
  const recarregarAposAjuste = async () => {
    await Promise.all([carregarContas(), carregarCarteiras()])
    setAjusteOpen(false)
    setAjusteCarteiraOpen(false)
  }

  // B3 — ajuste de carteira a partir da tela Minhas Contas: abre a Central direto
  // na view de saldo com a carteira pré-selecionada (mesma RPC da conta).
  const abrirAjusteCarteira = (m: any) => {
    setCarteiraParaAjuste(m)
    setAjusteCarteiraOpen(true)
  }

  // C1 — cadastro de carteira/Dinheiro em Espécie nesta tela: abre o MESMO
  // modal (SeletorVisualIconeCor + cores SAP) usado pela tela antiga de Meios
  // de Pagamento, no modo criação. Arquivar/Desarquivar/Excluir usam o
  // meioPagamentoService (mesmo soft delete das contas).
  const [modalCarteiraOpen, setModalCarteiraOpen] = useState(false)
  const [editCarteira, setEditCarteira] = useState<any>(null)
  const [nomeCarteira, setNomeCarteira] = useState('')
  const [iconeCarteira, setIconeCarteira] = useState('wallet')
  const [corCarteira, setCorCarteira] = useState('#10B981')
  const [valorInicialCarteira, setValorInicialCarteira] = useState('0,00')
  const [savingCarteira, setSavingCarteira] = useState(false)

  const abrirNovaCarteira = () => {
    setEditCarteira(null)
    setNomeCarteira('')
    setIconeCarteira('wallet')
    setCorCarteira('#10B981')
    setValorInicialCarteira('0,00')
    setModalCarteiraOpen(true)
  }

  const abrirEdicaoCarteira = (m: any) => {
    setEditCarteira(m)
    setNomeCarteira(m.nome || '')
    setIconeCarteira(m.icone || 'wallet')
    setCorCarteira(m.cor || '#10B981')
    setValorInicialCarteira(
      m.valor_inicial !== undefined && m.valor_inicial !== null
        ? String(m.valor_inicial).replace('.', ',')
        : '0,00',
    )
    setModalCarteiraOpen(true)
  }

  const confirmarSaldoInicialCarteira = () => {
    if (!wsId || !carteiraParaExcluir) return
    handleSalvarCarteira(true)
  }

  // Parte A (0.0.161) — teclado virtual no modal de conta (formulário)
  const refCorpoTeclado = useTecladoVirtualVisivel(modalOpen)
  const [contaParaExcluir, setContaParaExcluir] = useState<Conta | null>(null)

  // B3 — carteiras em espécie: um único card nesta tela listando as carteiras
  // (DINHEIRO) com ícone/cor (padrão da B2 / SeletorVisualIconeCor) e saldo
  // derivado pela MESMA fórmula da Central (meioPagamentoService.listDinheiroComSaldo).
  const [carteiras, setCarteiras] = useState<any[]>([])
  const [ajusteCarteiraOpen, setAjusteCarteiraOpen] = useState(false)
  const [carteiraParaAjuste, setCarteiraParaAjuste] = useState<any>(null)
  const [bloqueioExclusao, setBloqueioExclusao] = useState<{
    bloqueado: boolean
    motivo?: string
  }>({ bloqueado: false })

  const wsId =
    currentWorkspace?.workspace_id || localStorage.getItem('sap_active_workspace_id') || undefined
  const isAdmin = currentWorkspace?.perfil === 'Administrador'

  const carregarContas = async () => {
    if (!wsId) return
    setLoading(true)
    try {
      const data = await contaService.list(wsId, false)
      setContas(data)
    } catch (err: any) {
      toast.error('Erro ao carregar contas: ' + (err.message || 'tente novamente'))
    } finally {
      setLoading(false)
    }
  }

  const carregarCarteiras = async () => {
    if (!wsId) return
    try {
      // MESMA fonte da Página Inicial e da Central: valor_inicial ± lançamentos
      // atribuídos (meio_pagamento_id, pago, não excluído — fórmula única B2.2b).
      const lista = await meioPagamentoService.listDinheiroComSaldo(wsId, true)
      setCarteiras(lista)
    } catch (err: any) {
      console.warn('Falha ao carregar carteiras em espécie:', err?.message)
    }
  }

  useEffect(() => {
    carregarContas()
    carregarCarteiras()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId])

  const abrirNovo = () => {
    setEditingConta(null)
    setNome('')
    setTipo('movimento')
    setSaldoInicial('0,00')
    setCor('#10B981')
    setIcone('wallet')
    setModalOpen(true)
  }

  const abrirEdicao = (c: Conta) => {
    setEditingConta(c)
    setNome(c.nome)
    setTipo(c.tipo)
    setSaldoInicial(c.saldo_inicial.toString().replace('.', ','))
    setCor(c.cor || '#10B981')
    setIcone(c.icone || 'wallet')
    setModalOpen(true)
  }

  const handleSalvar = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()

    // Captura tanto pelo state do React quanto diretamente pelo FormData nativo para máxima resiliência
    const formElement = e.currentTarget
    const formData = new FormData(formElement)
    const formNome = (formData.get('nome') as string)?.trim() || nome.trim()
    const formSaldo = (formData.get('saldoInicial') as string) ?? saldoInicial

    if (!formNome) {
      toast.error('Informe o nome da conta')
      return
    }

    // Garante resolução do ID do workspace atual
    const activeWsId =
      wsId ||
      currentWorkspace?.workspace_id ||
      localStorage.getItem('sap_active_workspace_id') ||
      undefined

    if (!activeWsId) {
      toast.error('Nenhum espaço familiar selecionado. Atualize a página.')
      return
    }

    setSaving(true)
    try {
      // T4 — parse monetário único (lib/monetario): "1.234,56" e "1234.56" → 1234.56
      const saldoNumerico = valorDeTextoMonetarioBR(String(formSaldo)) || 0

      if (editingConta) {
        await contaService.update(
          editingConta.id,
          activeWsId,
          {
            nome: formNome,
            tipo,
            cor,
            icone,
          },
          user?.id,
        )
        toast.success(`Conta "${formNome}" atualizada com sucesso!`)
      } else {
        await contaService.create({
          workspace_id: activeWsId,
          nome: formNome,
          tipo,
          saldo_inicial: saldoNumerico,
          cor,
          icone,
          created_by: user?.id,
        })
        toast.success(`Conta "${formNome}" cadastrada com sucesso!`)
      }

      setModalOpen(false)
      await carregarContas()
    } catch (err: any) {
      toast.error('Erro ao salvar conta: ' + (err.message || 'verifique os dados'))
    } finally {
      setSaving(false)
    }
  }

  const handleExcluir = async (c: Conta) => {
    if (!wsId) return
    setContaParaExcluir(c)

    // Checagem atômica no banco de dados se há movimentação efetivada
    try {
      const checagem = await contaService.verificarPodeExcluir(wsId, c.id)
      if (!checagem.pode_excluir) {
        setBloqueioExclusao({
          bloqueado: true,
          motivo:
            checagem.motivo ||
            'Esta conta possui movimentações efetivadas e não pode ser excluída para preservar o histórico. Você pode arquivá-la e depois desarquivá-la quando desejar.',
        })
      } else {
        setBloqueioExclusao({ bloqueado: false })
      }
    } catch (e) {
      console.warn('Erro na checagem prévia de exclusão:', e)
      setBloqueioExclusao({ bloqueado: false })
    }

    setDialogExclusaoOpen(true)
  }

  const confirmarExclusao = async () => {
    if (!wsId || !contaParaExcluir) return
    try {
      await contaService.softDelete(contaParaExcluir.id, wsId, user?.id)
      toast.success(`Conta "${contaParaExcluir.nome}" removida com sucesso.`)
      setDialogExclusaoOpen(false)
      setContaParaExcluir(null)
      await carregarContas()
    } catch (err: any) {
      toast.error(err.message || 'Erro ao excluir conta.')
    }
  }

  const handleArquivarConta = async () => {
    if (!wsId || !contaParaExcluir) return
    try {
      await contaService.arquivar(contaParaExcluir.id, wsId, true, user?.id)
      toast.success(
        `Conta "${contaParaExcluir.nome}" arquivada com sucesso. Você poderá desarquivá-la a qualquer momento.`,
      )
      setDialogExclusaoOpen(false)
      setContaParaExcluir(null)
      await carregarContas()
    } catch (err: any) {
      toast.error('Erro ao arquivar conta: ' + (err.message || 'tente novamente'))
    }
  }

  // C1 — salvar carteira (criar/editar). A validação de exclusão/arquivamento
  // usa o MESMO padrão do fluxo de contas (verificarPodeExcluir).
  const handleSalvarCarteira = async (forcarSaldoInicial = false) => {
    if (!wsId) return
    const formNome = nomeCarteira.trim()
    if (!formNome) {
      toast.error('Informe o nome da carteira')
      return
    }
    const saldoNumerico = valorDeTextoMonetarioBR(valorInicialCarteira) || 0

    setSavingCarteira(true)
    try {
      if (editCarteira) {
        await meioPagamentoService.update(editCarteira.id, wsId, {
          nome: formNome,
          icone: iconeCarteira,
          cor: corCarteira,
        })
        toast.success(`Carteira "${formNome}" atualizada com sucesso!`)
      } else {
        if (saldoNumerico !== 0 && !forcarSaldoInicial) {
          setAvisoSaldoInicialCarteira({
            titulo: 'Carteira com saldo inicial',
            descricao: `Essa carteira possui o saldo de ${formatMoneyBRL(saldoNumerico)}, tem certeza que deseja salvá-la?`,
          })
          setSavingCarteira(false)
          return
        }
        await meioPagamentoService.create({
          workspace_id: wsId,
          nome: formNome,
          tipo: 'DINHEIRO',
          valor_inicial: saldoNumerico,
          icone: iconeCarteira,
          cor: corCarteira,
        } as any)
        toast.success(`Carteira "${formNome}" cadastrada com sucesso!`)
      }
      setAvisoSaldoInicialCarteira(null)
      setModalCarteiraOpen(false)
      setEditCarteira(null)
      await carregarCarteiras()
      ecatch - placeholder
    } finally {
      setSavingCarteira(false)
    }
  }

  const handleArquivarCarteira = async (m: any, novoEstado: boolean) => {
    if (!wsId) return
    try {
      await meioPagamentoService.arquivar(m.id, wsId, novoEstado, user?.id)
      toast.success(
        novoEstado
          ? `Carteira "${m.nome}" arquivada com sucesso. Você poderá desarquivá-la a qualquer momento.`
          : `Carteira "${m.nome}" desarquivada com sucesso.`,
      )
      await carregarCarteiras()
    } catch (err: any) {
      toast.error('Erro ao arquivar carteira: ' + (err.message || 'tente novamente'))
    }
  }

  const totalSaldoGeral = contas.reduce((acc, c) => acc + (c.saldo_atual || 0), 0)

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-6">
      {/* Top Header */}
      <div className="border-b border-slate-200 pb-4">
        <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
          Minhas Contas/Carteira
        </h1>
      </div>

      {/* Card Resumo do Saldo Consolidado */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="border-slate-200 shadow-sm bg-white md:col-span-1">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Saldo Consolidado
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-slate-900">
              <span className={totalSaldoGeral < 0 ? 'text-rose-600' : 'text-emerald-600'}>
                {formatMoneyBRL(totalSaldoGeral)}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-slate-500">
              Soma do saldo de {contas.length}{' '}
              {contas.length === 1 ? 'conta ativa' : 'contas ativas'}
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm bg-white md:col-span-2 flex flex-col justify-center p-4">
          <div className="grid grid-cols-3 gap-2 text-center divide-x divide-slate-100">
            <div>
              <div className="text-[11px] text-slate-500 font-medium">Contas Correntes</div>
              <div className="text-base font-bold text-slate-800 mt-0.5">
                {contas.filter((c) => c.tipo === 'movimento').length}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 font-medium">
                Reservas
                <span className="max-sm:hidden"> &amp; </span>
                <span className="hidden max-sm:inline">/</span>
                Provisões
              </div>
              <div className="text-base font-bold text-slate-800 mt-0.5">
                {contas.filter((c) => c.tipo.includes('Reserva') || c.tipo === 'provisao').length}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 font-medium">Investimentos</div>
              <div className="text-base font-bold text-slate-800 mt-0.5">
                {contas.filter((c) => c.tipo === 'investimento').length}
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* B3 — CARD ÚNICO: Carteira/Dinheiro em Espécie (substitui os 2 cards
          duplicados "Carteiras em Espécie" que existiam nesta tela). Mesmo padrão
          visual da B2 (ícone/cor via SeletorVisualIconeCor/renderIconePorId) e
          mesma fórmula de saldo da Página Inicial e da Central. */}
      <Card className="border-slate-200 shadow-sm bg-white overflow-hidden">
        <CardHeader className="pb-3 border-b border-slate-100 flex flex-row items-center justify-between">
          <CardTitle className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Banknote className="w-5 h-5 text-emerald-600" />
            Carteira/Dinheiro em Espécie
          </CardTitle>
          <Button
            onClick={() => {
              // Criação de carteiras continua no fluxo da Página Inicial/
              // Meios de Pagamento — aqui o card é de consulta e ajuste.
              setAjusteCarteiraOpen(true)
            }}
            variant="outline"
            size="sm"
            className="text-xs text-emerald-700 border-emerald-200 bg-emerald-50 hover:bg-emerald-100"
          >
            <Scale className="w-3.5 h-3.5 mr-1" />
            Ajustar Saldo
          </Button>
        </CardHeader>

        <CardContent className="p-0">
          {carteiras.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              Nenhuma carteira em espécie cadastrada.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {carteiras.map((carteira) => {
                const saldo = carteira.saldo_atual || 0
                const isNegativo = saldo < 0
                return (
                  <div
                    key={carteira.id}
                    className="p-4 flex items-center justify-between gap-3 hover:bg-slate-50/80 transition"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {/* Padrão da B2 — fallback wallet/verde p/ carteiras antigas */}
                      <div
                        className="w-10 h-10 rounded-full flex items-center justify-center text-white shrink-0 shadow-xs"
                        style={{ backgroundColor: carteira.cor || '#10B981' }}
                      >
                        {renderIconePorId(carteira.icone || 'wallet', 'w-5 h-5')}
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 text-sm md:text-base break-words">
                          {carteira.nome}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">Dinheiro em espécie</div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="text-right">
                        <div
                          className={`font-bold text-sm md:text-base ${
                            isNegativo ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {formatMoneyBRL(saldo)}
                        </div>
                        <div className="text-[11px] text-slate-400">Saldo atual</div>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => abrirAjusteCarteira(carteira)}
                        title="Ajustar Saldo da Carteira"
                        aria-label={`Ajustar Saldo da Carteira ${carteira.nome}`}
                        className="h-8 w-8 text-slate-500 hover:text-slate-900"
                      >
                        <Scale className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Lista de Contas */}
      <Card className="border-slate-200 shadow-sm bg-white overflow-hidden">
        <CardHeader className="pb-3 border-b border-slate-100 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Wallet className="w-5 h-5 text-emerald-600" />
              Contas Cadastradas
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              Clique para editar ou acompanhar os saldos por categoria de conta
            </CardDescription>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {loading ? (
            <div className="p-8 text-center text-slate-400 text-sm">Carregando contas...</div>
          ) : contas.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto">
                <Wallet className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-semibold text-slate-800">Nenhuma conta cadastrada</h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Adicione suas contas correntes (Sicoob, Bradesco, Nubank) ou reservas patrimoniais
                para ver o saldo familiar.
              </p>
              <Button
                onClick={abrirNovo}
                variant="outline"
                size="sm"
                className="text-emerald-700 border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-xs"
              >
                Cadastrar Primeira Conta
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {contas.map((conta) => {
                const tipoObj = TIPOS_CONTA.find((t) => t.value === conta.tipo)
                const IconComponent = tipoObj?.icon || Wallet
                const isNegativo = (conta.saldo_atual || 0) < 0

                return (
                  <div
                    key={conta.id}
                    className="p-4 flex max-sm:flex-col max-sm:items-start sm:items-center justify-between gap-3 hover:bg-slate-50/80 transition"
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className="w-10 h-10 rounded-full flex items-center justify-center text-white font-bold shrink-0 shadow-xs"
                        style={{ backgroundColor: conta.cor || '#10B981' }}
                      >
                        {conta.icone && obterInstituicaoPorId(conta.icone) ? (
                          <BrandLogoDisplay id={conta.icone} tipo="conta" className="w-9 h-9" />
                        ) : conta.icone && conta.icone.startsWith('logo-') ? (
                          <BrandLogoDisplay id={conta.icone} tipo="conta" className="w-9 h-9" />
                        ) : (
                          <IconComponent className="w-5 h-5" />
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-slate-900 text-sm md:text-base break-words">
                            {conta.nome}
                          </span>
                          <span className="text-[10px] text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full font-medium">
                            {tipoObj?.label || conta.tipo}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 flex items-center gap-2 mt-0.5">
                          <span>Saldo inicial: {formatMoneyBRL(conta.saldo_inicial)}</span>
                          <span>•</span>
                          <span>Conta manual</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <div className="text-right">
                        <div
                          className={`font-bold text-sm md:text-base ${
                            isNegativo ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {formatMoneyBRL(conta.saldo_atual)}
                        </div>
                        <div className="text-[11px] text-slate-400">Saldo atual</div>
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => abrirEdicao(conta)}
                          title="Editar conta"
                          className="h-8 w-8 text-slate-500 hover:text-slate-900"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleExcluir(conta)}
                          title="Excluir conta"
                          className="h-8 w-8 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal: Cadastro/Edição de Conta */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={handleSalvar} className="relative">
            <DialogHeader>
              <DialogTitle>
                {editingConta ? 'Editar Conta' : 'Nova Conta Bancária ou Reserva'}
              </DialogTitle>
              <DialogDescription>
                Cadastre contas de movimento diário, reservas de emergência ou investimentos
                patrimoniais.
              </DialogDescription>
            </DialogHeader>

            <div ref={refCorpoTeclado} className="py-4 space-y-4">
              <div>
                <Label htmlFor="nome" className="text-xs font-semibold text-slate-700">
                  Nome da Conta *
                </Label>
                <Input
                  id="nome"
                  name="nome"
                  placeholder="Ex: SICOOB CONTA CORRENTE, Reserva de Emergência, Bradesco"
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  className="mt-1"
                  autoFocus
                  required
                />
              </div>

              <div>
                <Label htmlFor="tipo" className="text-xs font-semibold text-slate-700">
                  Tipo de Conta (Classificação PRD) *
                </Label>
                <Select value={tipo} onValueChange={(val: any) => setTipo(val)}>
                  <SelectTrigger className="mt-1">
                    <SelectValue placeholder="Selecione o tipo" />
                  </SelectTrigger>
                  <SelectContent>
                    {TIPOS_CONTA.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        <div className="flex items-center gap-2">
                          <item.icon className="w-4 h-4 text-emerald-600" />
                          <span>{item.label}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-slate-500 mt-1">
                  {TIPOS_CONTA.find((t) => t.value === tipo)?.desc}
                </p>
              </div>

              {editingConta && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full text-emerald-700 border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold"
                  onClick={() => setAjusteOpen(true)}
                >
                  Ajustar Saldo da Conta
                </Button>
              )}

              {!editingConta && (
                <div>
                  <Label htmlFor="saldoInicial" className="text-xs font-semibold text-slate-700">
                    Saldo Inicial (R$) *
                  </Label>
                  <Input
                    id="saldoInicial"
                    name="saldoInicial"
                    inputMode="decimal"
                    placeholder="0,00"
                    value={saldoInicial}
                    onChange={(e) => setSaldoInicial(e.target.value.replace(/\./g, ','))}
                    className="mt-1"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Valores negativos podem ser digitados com sinal de menos (ex: -19.934,00).
                  </p>
                </div>
              )}

              {/* Brand/Logo Picker de Instituições Financeiras */}
              <BrandLogoPicker
                value={icone && icone !== 'wallet' ? icone : null}
                onChange={(novoId, inst) => {
                  setIcone(novoId || 'wallet')
                  if (inst?.corSugerida) {
                    setCor(inst.corSugerida)
                  }
                }}
                tipo="conta"
                label="Ícone / Instituição"
                descricao="Escolha a instituição financeira oficial ou mantenha o ícone padrão."
              />

              <div>
                <Label className="text-xs font-semibold text-slate-700">Cor da Conta</Label>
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

            <DialogFooter {...rodapeAcoesAttr}>
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={saving}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {saving ? 'Salvando...' : editingConta ? 'Salvar Alterações' : 'Criar Conta'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Caixa de diálogo padrão do sistema para Exclusão / Bloqueio com movimentação (6.2) */}
      <AlertDialog open={dialogExclusaoOpen} onOpenChange={setDialogExclusaoOpen}>
        <AlertDialogContent className="bg-white text-slate-900 border-slate-200">
          <AlertDialogHeader>
            <div className="flex items-center gap-2">
              <div
                className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                  bloqueioExclusao.bloqueado
                    ? 'bg-amber-100 text-amber-700'
                    : 'bg-rose-100 text-rose-700'
                }`}
              >
                {bloqueioExclusao.bloqueado ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <Trash2 className="w-5 h-5" />
                )}
              </div>
              <AlertDialogTitle className="text-base font-bold text-slate-900">
                {bloqueioExclusao.bloqueado
                  ? 'Conta com Movimentações Efetivadas'
                  : 'Excluir Conta Bancária'}
              </AlertDialogTitle>
            </div>
            <AlertDialogDescription className="text-xs text-slate-600 pt-2 leading-relaxed">
              {bloqueioExclusao.bloqueado ? (
                <>
                  {bloqueioExclusao.motivo}
                  <br />
                  <br />
                  Deseja <strong>arquivar</strong> a conta &ldquo;{contaParaExcluir?.nome}&rdquo;?
                  Ela deixará de aparecer na lista ativa, e você poderá desarquivá-la quando
                  desejar.
                </>
              ) : (
                `Deseja realmente desativar/excluir a conta "${contaParaExcluir?.nome}"? Ela deixará de aparecer na lista ativa.`
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="pt-3 gap-2">
            <AlertDialogCancel
              onClick={() => {
                setDialogExclusaoOpen(false)
                setContaParaExcluir(null)
              }}
            >
              Cancelar
            </AlertDialogCancel>
            {bloqueioExclusao.bloqueado ? (
              <Button
                type="button"
                onClick={handleArquivarConta}
                className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center gap-1.5"
              >
                <Archive className="w-3.5 h-3.5" />
                Arquivar Conta
              </Button>
            ) : (
              <AlertDialogAction
                onClick={confirmarExclusao}
                className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
              >
                Confirmar Exclusão
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Build B1 — janela de Ajuste de Saldo Bancário/Carteira aberta pela
          edição da conta (Conta Bancária/Carteira pré-selecionada por origem) */}
      <CentralAjustesModal
        open={ajusteOpen}
        onOpenChange={setAjusteOpen}
        contas={contas}
        contaInicialId={editingConta?.id}
        telaInicial="saldo"
        workspaceId={wsId || undefined}
        userId={user?.id}
        onDadosAlterados={recarregarAposAjuste}
      />

      {/* B3 — Central aberta com CARTEIRA pré-selecionada (botão balança do
          card único "Carteira/Dinheiro em Espécie"); a mesma Central cobre
          conta e carteira (p_meio_pagamento_id na RPC única). */}
      <CentralAjustesModal
        open={ajusteCarteiraOpen}
        onOpenChange={setAjusteCarteiraOpen}
        contas={contas}
        carteiras={carteiras}
        carteiraInicialId={carteiraParaAjuste?.id}
        telaInicial="saldo"
        workspaceId={wsId || undefined}
        userId={user?.id}
        onDadosAlterados={recarregarAposAjuste}
      />
    </div>
  )
}
