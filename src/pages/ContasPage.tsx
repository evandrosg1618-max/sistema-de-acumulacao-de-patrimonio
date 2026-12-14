import React, { useEffect, useState } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { contaService, meioPagamentoService } from '@/services/sap'
import { Conta, TipoConta } from '@/types/sap'
import { formatMoneyBRL } from '@/lib/formatters'
import {
  Wallet,
  Edit2,
  Trash2,
  Landmark,
  PiggyBank,
  TrendingUp,
  Shield,
  Sparkles,
  Layers,
  Check,
  Archive,
  ArchiveRestore,
  Banknote,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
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
import { renderIconePorId, SeletorVisualIconeCor } from '@/components/SeletorVisualIconeCor'
import { useOrdenacaoMenu, AlcaArraste } from '@/hooks/useOrdenacaoMenu'
import { useScrollRestauracaoMenu } from '@/hooks/useScrollRestauracaoMenu'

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

export default function ContasPage() {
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

  // Build B1 — Ajuste de Saldo Bancário/Carteira a partir da edição de conta:
  // janela da Central aberta sobre o modal de edição, com a conta pré-selecionada
  // (pré-seleção por origem) e, ao registrar o ajuste, a Central recarrega os
  // dados e fecha, deixando o modal de edição aberto por trás.
  const [ajusteOpen, setAjusteOpen] = useState(false)
  // CF1 — sem F5: após ajuste/exclusão de ajuste (conta OU carteira), a Central
  // já recarregou os próprios saldos; aqui refrescamos as listas desta tela em
  // memória (contas persistem saldo_atual; carteiras recalculam a fórmula única).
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

  // C1 — cadastro/edição de carteira/Dinheiro em Espécie nesta tela: MESMO padrão
  // do modal da Página Inicial (SeletorVisualIconeCor + cores SAP). O Ajustar
  // Saldo vive DENTRO da edição (botão), não mais como botão de card/linha.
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
    // CF1-c — campo "Valor inicial" não existe na edição (só na criação);
    // o valor é zerado para nunca vazar para o próximo cadastro.
    setValorInicialCarteira('0,00')
    setModalCarteiraOpen(true)
  }

  // Dentro da edição da carteira: "Ajustar Saldo da Carteira" abre a Central com
  // a carteira pré-selecionada (fecha o modal de edição; a Central recarrega).
  const despacharAjusteCarteira = () => {
    if (!editCarteira) return
    setModalCarteiraOpen(false)
    setCarteiraParaAjuste(editCarteira)
    setAjusteCarteiraOpen(true)
  }

  // Parte A (0.0.161) — teclado virtual nos modais (formulários)
  const refCorpoTeclado = useTecladoVirtualVisivel(modalOpen)
  const refCorpoTecladoCarteira = useTecladoVirtualVisivel(modalCarteiraOpen)

  // C1 — diálogo unificado de EXCLUIR / ARQUIVAR (conta e carteira), com os
  // textos exatos homologados e a checagem prévia de lançamentos.
  const [dialogExclusaoOpen, setDialogExclusaoOpen] = useState(false)
  const [dialogExclusaoModo, setDialogExclusaoModo] = useState<
    'excluir' | 'bloqueado' | 'arquivar'
  >('excluir')
  const [dialogExclusaoTitulo, setDialogExclusaoTitulo] = useState('')
  const [dialogExclusaoTexto, setDialogExclusaoTexto] = useState('')
  const [alvoAcao, setAlvoAcao] = useState<{ tipo: 'conta' | 'carteira'; item: any } | null>(null)
  const [saldoAlvo, setSaldoAlvo] = useState(0)

  // B3 — carteiras em espécie: um único card nesta tela listando as carteiras
  // (DINHEIRO) com ícone/cor (padrão da B2 / SeletorVisualIconeCor) e saldo
  // derivado pela MESMA fórmula da Central (meioPagamentoService.listDinheiroComSaldo).
  const [carteiras, setCarteiras] = useState<any[]>([])
  const [ajusteCarteiraOpen, setAjusteCarteiraOpen] = useState(false)
  const [carteiraParaAjuste, setCarteiraParaAjuste] = useState<any>(null)

  const wsId =
    currentWorkspace?.workspace_id || localStorage.getItem('sap_active_workspace_id') || undefined

  const carregarContas = async () => {
    if (!wsId) return
    setLoading(true)
    try {
      // C1 — carrega TAMBÉM as arquivadas (inativas): continuam na listagem em
      // baixo contraste, com botão Desarquivar ativo.
      const data = await contaService.list(wsId, true)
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
      // Flag false = inclui carteiras arquivadas (baixo contraste + Desarquivar).
      const lista = await meioPagamentoService.listDinheiroComSaldo(wsId, false)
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

  // C1 — salvar carteira (criar/editar). CF1-c: "Valor inicial" existe APENAS na
  // criação (o campo nem aparece na edição); o caminho para mudar saldo de
  // carteira já cadastrada é "Ajustar Saldo da Carteira" (Central de Ajustes) —
  // a edição NUNCA escreve valor_inicial.
  const handleSalvarCarteira = async () => {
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
        await meioPagamentoService.update(
          editCarteira.id,
          wsId,
          {
            nome: formNome,
            icone: iconeCarteira,
            cor: corCarteira,
          },
          user?.id,
        )
        toast.success(`Carteira "${formNome}" atualizada com sucesso!`)
      } else {
        await meioPagamentoService.createDinheiro(wsId, formNome, user?.id, {
          valor_inicial: saldoNumerico,
          icone: iconeCarteira,
          cor: corCarteira,
        })
        toast.success(`Carteira "${formNome}" cadastrada com sucesso!`)
      }
      setModalCarteiraOpen(false)
      setEditCarteira(null)
      // CF1 — sem F5: atualização em memória de TODAS as telas que exibem o
      // saldo (padrão D2: persistir em background, toast já dado acima).
      await Promise.all([carregarCarteiras(), carregarContas()])
    } catch (err: any) {
      toast.error('Erro ao salvar carteira: ' + (err.message || 'tente novamente'))
    } finally {
      setSavingCarteira(false)
    }
  }

  const handleArquivarConta = async (c: Conta, arquivar: boolean = true) => {
    if (!wsId) return
    try {
      await contaService.arquivar(c.id, wsId, arquivar, user?.id)
      toast.success(
        arquivar
          ? `Conta "${c.nome}" arquivada com sucesso. Você poderá desarquivá-la a qualquer momento.`
          : `Conta "${c.nome}" desarquivada com sucesso.`,
      )
      await carregarContas()
    } catch (err: any) {
      toast.error('Erro ao arquivar conta: ' + (err.message || 'tente novamente'))
    }
  }

  const handleArquivarCarteira = async (m: any, arquivar: boolean = true) => {
    if (!wsId) return
    try {
      await meioPagamentoService.arquivar(m.id, wsId, arquivar, user?.id)
      toast.success(
        arquivar
          ? `Carteira "${m.nome}" arquivada com sucesso. Você poderá desarquivá-la a qualquer momento.`
          : `Carteira "${m.nome}" desarquivada com sucesso.`,
      )
      await carregarCarteiras()
    } catch (err: any) {
      toast.error('Erro ao arquivar carteira: ' + (err.message || 'tente novamente'))
    }
  }

  // C1 — Excluir CONTA: checagem atômica no banco (RPC). Sem lançamentos →
  // confirmação com o saldo; com lançamentos → oferece arquivar.
  const abrirExclusaoConta = async (c: Conta) => {
    if (!wsId) return
    setAlvoAcao({ tipo: 'conta', item: c })
    setSaldoAlvo(c.saldo_atual || 0)
    let podeExcluir = false
    try {
      const checagem = await contaService.verificarPodeExcluir(wsId, c.id)
      podeExcluir = !!checagem.pode_excluir
    } catch (e) {
      console.warn('Erro na checagem prévia de exclusão:', e)
      podeExcluir = false
    }
    if (podeExcluir) {
      setDialogExclusaoModo('excluir')
      setDialogExclusaoTitulo('Excluir Conta')
      setDialogExclusaoTexto(
        `Essa conta possui o saldo de ${formatMoneyBRL(saldoAlvo)}, tem certeza que deseja excluí-la?`,
      )
    } else {
      setDialogExclusaoModo('bloqueado')
      setDialogExclusaoTitulo('Conta com lançamentos')
      setDialogExclusaoTexto(
        'Essa conta possui lançamentos registrados. Não pode ser excluída. Deseja arquivá-la?',
      )
    }
    setDialogExclusaoOpen(true)
  }

  // C1 — Excluir CARTEIRA: só sem lançamentos atribuídos (deleted_at null); com
  // saldo e sem lançamentos → confirmação com o saldo; com lançamentos → oferece
  // arquivar (mesma confirmação do Arquivar).
  const abrirExclusaoCarteira = async (m: any) => {
    if (!wsId) return
    setAlvoAcao({ tipo: 'carteira', item: m })
    setSaldoAlvo(m.saldo_atual || 0)
    let temLancamentos = false
    try {
      temLancamentos = (await meioPagamentoService.contarLancamentos(wsId, m.id)) > 0
    } catch (e) {
      console.warn('Erro na checagem prévia de exclusão da carteira:', e)
      temLancamentos = false
    }
    if (temLancamentos) {
      setDialogExclusaoModo('bloqueado')
      setDialogExclusaoTitulo('Carteira com lançamentos')
      setDialogExclusaoTexto(
        'Essa carteira possui lançamentos registrados. Não pode ser excluída. Deseja arquivá-la?',
      )
    } else {
      setDialogExclusaoModo('excluir')
      setDialogExclusaoTitulo('Excluir Carteira')
      setDialogExclusaoTexto(
        `Essa carteira possui o saldo de ${formatMoneyBRL(saldoAlvo)}, tem certeza que deseja excluí-la?`,
      )
    }
    setDialogExclusaoOpen(true)
  }

  // C1 — Arquivar com o texto EXATO homologado (Sim/Não).
  const abrirArquivar = (tipoAcao: 'conta' | 'carteira', item: any) => {
    setAlvoAcao({ tipo: tipoAcao, item })
    setDialogExclusaoModo('arquivar')
    setDialogExclusaoTitulo(tipoAcao === 'conta' ? 'Arquivar Conta' : 'Arquivar Carteira')
    setDialogExclusaoTexto(
      tipoAcao === 'conta'
        ? 'Tem certeza que deseja arquivar esta conta? Ele não poderá ser utilizado como meio de pagamento.'
        : 'Tem certeza que deseja arquivar esta carteira? Ela não poderá ser utilizada como meio de pagamento.',
    )
    setDialogExclusaoOpen(true)
  }

  const confirmarDialogoExclusao = async () => {
    if (!wsId || !alvoAcao) return
    const { tipo, item } = alvoAcao
    // "Sim" no diálogo de bloqueio abre a MESMA confirmação do Arquivar.
    if (dialogExclusaoModo === 'bloqueado') {
      abrirArquivar(tipo, item)
      return
    }
    try {
      if (dialogExclusaoModo === 'excluir') {
        if (tipo === 'conta') {
          await contaService.softDelete(item.id, wsId, user?.id)
          toast.success(`Conta "${item.nome}" excluída com sucesso.`)
          await carregarContas()
        } else {
          await meioPagamentoService.softDelete(item.id, wsId, user?.id)
          toast.success(`Carteira "${item.nome}" excluída com sucesso.`)
          await carregarCarteiras()
        }
      } else if (dialogExclusaoModo === 'arquivar') {
        if (tipo === 'conta') {
          await handleArquivarConta(item, true)
        } else {
          await handleArquivarCarteira(item, true)
        }
      }
      setDialogExclusaoOpen(false)
      setAlvoAcao(null)
    } catch (err: any) {
      toast.error(err.message || 'Não foi possível concluir a operação.')
    }
  }

  // C1 — contas/carteiras ATIVAS alimentam seleção/Central e escondem do
  // "Pago com"/"Recebido em"; as arquivadas permanecem na listagem em baixo
  // contraste.
  const contasAtivas = contas.filter((c: any) => c.ativa !== false)
  const carteirasAtivas = carteiras.filter((m: any) => m.ativo !== false)

  // Build D2 — ordenação manual (arraste pelo sanduíche, salvamento automático
  // ao soltar). Escopo: workspace_id real (não o id do membership).
  const ordenacaoContas = useOrdenacaoMenu<Conta>({
    tabela: 'contas',
    workspaceId: wsId,
    lista: contas,
    // D2-parte 4b — sem recarga ao soltar: a ordem local já é a exibida.
  })
  const ordenacaoCarteiras = useOrdenacaoMenu<any>({
    tabela: 'meios_pagamento',
    workspaceId: wsId,
    lista: carteiras,
    // D2-parte 4b — sem recarga ao soltar: a ordem local já é a exibida.
  })

  // D2-parte 4b — rolagem estável: restaura a posição ao recarregar (F5) depois
  // que as listas (contas + carteiras) terminam de carregar.
  useScrollRestauracaoMenu({ pronto: !loading })

  // C2-parte 2 — REGRA MESTRA: arquivar NUNCA altera nenhum número. O Saldo
  // Total soma TODAS as contas carregadas (inclusive arquivadas); os contadores
  // do card (Correntes/Reservas/Investimentos) seguem a mesma regra.
  // CF1 — SALDO CONSOLIDADO = contas + carteiras (e qualquer meio derivado
  // exibido na página), MESMA REGRA MESTRA (inclui arquivadas). Como as
  // carteiras chegam com saldo derivado pela fórmula única (listDinheiroComSaldo,
  // recarregadas após ajuste/exclusão), o total reage às duas operações SEM F5.
  const totalCarteiras = carteiras.reduce((acc: number, m: any) => acc + (m.saldo_atual || 0), 0)
  const totalSaldoGeral = contas.reduce((acc, c) => acc + (c.saldo_atual || 0), 0) + totalCarteiras
  const contasParaContadores = contas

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
              {`Soma do saldo de ${contas.length} ${contas.length === 1 ? 'conta' : 'contas'}` +
                (carteiras.length
                  ? ` + ${carteiras.length} ${carteiras.length === 1 ? 'carteira' : 'carteiras'}`
                  : '')}
              {contas.some((c: any) => c.ativa === false) ||
              carteiras.some((m: any) => m.ativo === false)
                ? ' (inclui arquivadas)'
                : ''}
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200 shadow-sm bg-white md:col-span-2 flex flex-col justify-center p-4">
          <div className="grid grid-cols-3 gap-2 text-center divide-x divide-slate-100">
            <div>
              <div className="text-[11px] text-slate-500 font-medium">Contas Correntes</div>
              <div className="text-base font-bold text-slate-800 mt-0.5">
                {contasParaContadores.filter((c) => c.tipo === 'movimento').length}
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
                {
                  contasParaContadores.filter(
                    (c) => c.tipo.includes('Reserva') || c.tipo === 'provisao',
                  ).length
                }
              </div>
            </div>
            <div>
              <div className="text-[11px] text-slate-500 font-medium">Investimentos</div>
              <div className="text-base font-bold text-slate-800 mt-0.5">
                {contasParaContadores.filter((c) => c.tipo === 'investimento').length}
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* B3 — CARD ÚNICO: Carteira/Dinheiro em Espécie. C1: o cabeçalho traz o
          botão verde "+Nova Carteira/Dinheiro" (cadastro); o Ajustar Saldo ficou
          DENTRO da edição (lápis de cada carteira). */}
      <Card className="border-slate-200 shadow-sm bg-white overflow-hidden">
        <CardHeader className="pb-3 border-b border-slate-100 flex flex-row items-center justify-between">
          <CardTitle className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Banknote className="w-5 h-5 text-emerald-600" />
            Carteira/Dinheiro em Espécie
          </CardTitle>
          <Button
            onClick={abrirNovaCarteira}
            size="sm"
            className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
          >
            +Nova Carteira/Dinheiro
          </Button>
        </CardHeader>

        <CardContent className="p-0">
          {carteiras.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              Nenhuma carteira em espécie cadastrada.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {ordenacaoCarteiras.listaExibida.map((carteira: any) => {
                const saldo = carteira.saldo_atual || 0
                const isNegativo = saldo < 0
                const arquivada = carteira.ativo === false
                return (
                  <div
                    key={carteira.id}
                    {...ordenacaoCarteiras.propsLinhaArraste(carteira.id)}
                    data-ordem-id={carteira.id}
                    className={`p-4 flex items-center justify-between gap-3 hover:bg-slate-50/80 transition group/linha-carteira motion-safe:cursor-grab motion-safe:active:cursor-grabbing ${
                      arquivada ? 'opacity-60' : ''
                    } ${
                      ordenacaoCarteiras.arrastandoId === carteira.id
                        ? 'bg-slate-100 shadow-md'
                        : ''
                    } ${
                      ordenacaoCarteiras.alvoId === carteira.id &&
                      ordenacaoCarteiras.arrastandoId !== carteira.id
                        ? 'ring-2 ring-emerald-400 bg-emerald-50/60'
                        : ''
                    } ${ordenacaoCarteiras.salvandoOrdem ? 'pointer-events-none' : ''}`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <AlcaArraste
                        idItem={carteira.id}
                        visivel={!arquivada}
                        ativo={ordenacaoCarteiras.arrastandoId === carteira.id}
                        rotulo={`Arraste para reordenar: ${carteira.nome}`}
                        className="max-sm:opacity-100 sm:opacity-0 sm:group-hover/linha-carteira:opacity-100"
                      />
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
                        <div className="text-xs text-slate-500 mt-0.5">
                          Dinheiro em espécie{arquivada ? ' • Arquivada' : ''}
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
                          {formatMoneyBRL(saldo)}
                        </div>
                        <div className="text-[11px] text-slate-400">Saldo atual</div>
                      </div>
                      <div className="flex items-center gap-1">
                        {arquivada ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleArquivarCarteira(carteira, false)}
                            title="Desarquivar carteira"
                            aria-label={`Desarquivar carteira ${carteira.nome}`}
                            className="h-8 w-8 text-emerald-600 hover:text-emerald-700"
                          >
                            <ArchiveRestore className="w-3.5 h-3.5" />
                          </Button>
                        ) : (
                          <>
                            {/* C1 — lápis da carteira: abre a EDIÇÃO (o Ajustar
                                Saldo vive dentro da edição) */}
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => abrirEdicaoCarteira(carteira)}
                              title="Editar carteira"
                              aria-label={`Editar carteira ${carteira.nome}`}
                              className="h-8 w-8 text-slate-500 hover:text-slate-900"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => abrirArquivar('carteira', carteira)}
                              title="Arquivar carteira"
                              aria-label={`Arquivar carteira ${carteira.nome}`}
                              className="h-8 w-8 text-slate-400 hover:text-amber-600"
                            >
                              <Archive className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => abrirExclusaoCarteira(carteira)}
                              title="Excluir carteira"
                              aria-label={`Excluir carteira ${carteira.nome}`}
                              className="h-8 w-8 text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Lista de Contas — C1: "+Nova Conta" na margem direita, mesma linha do título */}
      <Card className="border-slate-200 shadow-sm bg-white overflow-hidden">
        <CardHeader className="pb-3 border-b border-slate-100 flex flex-row items-center justify-between">
          <div>
            <CardTitle className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Wallet className="w-5 h-5 text-emerald-600" />
              Contas Cadastradas
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              Clique no lápis para editar ou acompanhar os saldos por categoria de conta
            </CardDescription>
          </div>
          <Button
            onClick={abrirNovo}
            size="sm"
            className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
          >
            +Nova Conta
          </Button>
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
              {ordenacaoContas.listaExibida.map((conta: any) => {
                const tipoObj = TIPOS_CONTA.find((t) => t.value === conta.tipo)
                const IconComponent = tipoObj?.icon || Wallet
                const isNegativo = (conta.saldo_atual || 0) < 0
                const arquivada = (conta as any).ativa === false

                return (
                  <div
                    key={conta.id}
                    {...ordenacaoContas.propsLinhaArraste(conta.id)}
                    data-ordem-id={conta.id}
                    className={`p-4 flex max-sm:flex-col max-sm:items-start sm:items-center justify-between gap-3 hover:bg-slate-50/80 transition group/linha-conta motion-safe:cursor-grab motion-safe:active:cursor-grabbing ${
                      arquivada ? 'opacity-60' : ''
                    } ${
                      ordenacaoContas.arrastandoId === conta.id ? 'bg-slate-100 shadow-md' : ''
                    } ${
                      ordenacaoContas.alvoId === conta.id &&
                      ordenacaoContas.arrastandoId !== conta.id
                        ? 'ring-2 ring-emerald-400 bg-emerald-50/60'
                        : ''
                    } ${ordenacaoContas.salvandoOrdem ? 'pointer-events-none' : ''}`}
                  >
                    <div className="flex items-center gap-3">
                      <AlcaArraste
                        idItem={conta.id}
                        visivel={!arquivada}
                        ativo={ordenacaoContas.arrastandoId === conta.id}
                        rotulo={`Arraste para reordenar: ${conta.nome}`}
                        className="max-sm:opacity-100 sm:opacity-0 sm:group-hover/linha-conta:opacity-100"
                      />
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
                          {arquivada && (
                            <span className="text-[10px] text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full font-medium">
                              Arquivada
                            </span>
                          )}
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
                        {arquivada ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleArquivarConta(conta, false)}
                            title="Desarquivar conta"
                            aria-label={`Desarquivar conta ${conta.nome}`}
                            className="h-8 w-8 text-emerald-600 hover:text-emerald-700"
                          >
                            <ArchiveRestore className="w-3.5 h-3.5" />
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => abrirEdicao(conta)}
                              title="Editar conta"
                              aria-label={`Editar conta ${conta.nome}`}
                              className="h-8 w-8 text-slate-500 hover:text-slate-900"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => abrirArquivar('conta', conta)}
                              title="Arquivar conta"
                              aria-label={`Arquivar conta ${conta.nome}`}
                              className="h-8 w-8 text-slate-400 hover:text-amber-600"
                            >
                              <Archive className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => abrirExclusaoConta(conta)}
                              title="Excluir conta"
                              aria-label={`Excluir conta ${conta.nome}`}
                              className="h-8 w-8 text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </>
                        )}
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

      {/* Modal: Cadastro/Edição de Carteira/Dinheiro em Espécie (C1) */}
      <Dialog open={modalCarteiraOpen} onOpenChange={setModalCarteiraOpen}>
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              handleSalvarCarteira()
            }}
            className="relative"
          >
            <DialogHeader>
              <DialogTitle>
                {editCarteira ? 'Editar Carteira em Espécie' : 'Nova Carteira/Dinheiro'}
              </DialogTitle>
              <DialogDescription>
                Ideal para compras à vista em notas, feiras, pequenos trocos e pagamentos sem banco.
              </DialogDescription>
            </DialogHeader>

            <div ref={refCorpoTecladoCarteira} className="py-4 space-y-4">
              <div>
                <Label htmlFor="carteira-nome" className="text-xs font-semibold text-slate-700">
                  Nome da Carteira / Espécie *
                </Label>
                <Input
                  id="carteira-nome"
                  value={nomeCarteira}
                  onChange={(e) => setNomeCarteira(e.target.value)}
                  placeholder="Ex: Dinheiro em Espécie, Carteira do Dia a Dia, Troco"
                  className="mt-1"
                  autoFocus
                  required
                />
              </div>

              {/* CF1-c — campo "Valor inicial" SÓ na criação: na edição de carteira
                  já cadastrada o caminho para mudar saldo é "Ajustar Saldo da
                  Carteira" (Central de Ajustes), que vive neste mesmo modal. */}
              {!editCarteira && (
                <div>
                  <Label
                    htmlFor="carteira-valor-inicial"
                    className="text-xs font-semibold text-slate-700"
                  >
                    Valor inicial (R$)
                  </Label>
                  <Input
                    id="carteira-valor-inicial"
                    inputMode="decimal"
                    placeholder="0,00"
                    value={valorInicialCarteira}
                    onChange={(e) => setValorInicialCarteira(e.target.value.replace(/\./g, ','))}
                    className="mt-1"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Quanto há em espécie hoje. Valores negativos podem ser digitados com sinal de
                    menos (ex: -50,00).
                  </p>
                </div>
              )}

              {/* Mesmo seletor da Página Inicial / Categorias (B2) */}
              <SeletorVisualIconeCor
                iconeSelecionado={iconeCarteira}
                corSelecionada={corCarteira}
                onSelectIcone={setIconeCarteira}
                onSelectCor={setCorCarteira}
              />

              {/* C1 — Ajustar Saldo vive DENTRO da edição da carteira */}
              {editCarteira && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full text-emerald-700 border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold"
                  onClick={despacharAjusteCarteira}
                >
                  Ajustar Saldo da Carteira
                </Button>
              )}
            </div>

            <DialogFooter {...rodapeAcoesAttr}>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setModalCarteiraOpen(false)
                  setEditCarteira(null)
                }}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={savingCarteira}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {savingCarteira ? 'Salvando...' : editCarteira ? 'Salvar Alterações' : 'Cadastrar'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* C1 — diálogo unificado: Excluir (com saldo / bloqueado por lançamentos)
          e Arquivar (texto exato homologado, Sim/Não) */}
      <AlertDialog open={dialogExclusaoOpen} onOpenChange={setDialogExclusaoOpen}>
        <AlertDialogContent className="bg-white text-slate-900 border-slate-200">
          <AlertDialogHeader>
            <div className="flex items-center gap-2">
              <div
                className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                  dialogExclusaoModo === 'excluir'
                    ? 'bg-rose-100 text-rose-700'
                    : 'bg-amber-100 text-amber-700'
                }`}
              >
                {dialogExclusaoModo === 'excluir' ? (
                  <Trash2 className="w-5 h-5" />
                ) : dialogExclusaoModo === 'arquivar' ? (
                  <Archive className="w-5 h-5" />
                ) : (
                  <AlertTriangle className="w-5 h-5" />
                )}
              </div>
              <AlertDialogTitle className="text-base font-bold text-slate-900">
                {dialogExclusaoTitulo}
              </AlertDialogTitle>
            </div>
            <AlertDialogDescription className="text-xs text-slate-600 pt-2 leading-relaxed">
              {dialogExclusaoTexto}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="pt-3 gap-2">
            <AlertDialogCancel
              onClick={() => {
                setDialogExclusaoOpen(false)
                setAlvoAcao(null)
              }}
            >
              {dialogExclusaoModo === 'excluir' ? 'Cancelar' : 'Não'}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmarDialogoExclusao}
              className={`text-white text-xs font-semibold ${
                dialogExclusaoModo === 'excluir'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-amber-600 hover:bg-amber-700'
              }`}
            >
              {dialogExclusaoModo === 'excluir' ? 'Excluir' : 'Sim'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Build B1 — janela de Ajuste de Saldo Bancário aberta pela edição da conta
          (Conta Bancária pré-selecionada por origem) */}
      <CentralAjustesModal
        open={ajusteOpen}
        onOpenChange={setAjusteOpen}
        contas={contasAtivas}
        carteiras={carteirasAtivas}
        contaInicialId={editingConta?.id}
        telaInicial="saldo"
        workspaceId={wsId || undefined}
        userId={user?.id}
        onDadosAlterados={recarregarAposAjuste}
      />

      {/* B3 — Central aberta com CARTEIRA pré-selecionada (Ajustar Saldo dentro
          da edição da carteira); a mesma Central cobre conta e carteira
          (p_meio_pagamento_id na RPC única). */}
      <CentralAjustesModal
        open={ajusteCarteiraOpen}
        onOpenChange={(aberto) => {
          if (!aberto) {
            setAjusteCarteiraOpen(false)
            setCarteiraParaAjuste(null)
          }
        }}
        contas={contasAtivas}
        carteiras={carteirasAtivas}
        carteiraInicialId={carteiraParaAjuste?.id}
        telaInicial="saldo"
        workspaceId={wsId || undefined}
        userId={user?.id}
        onDadosAlterados={recarregarAposAjuste}
      />
    </div>
  )
}
