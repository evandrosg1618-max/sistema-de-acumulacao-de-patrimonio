import { useEffect, useState } from 'react'
import { ArrowLeft, Plus, Trash2, Wallet, Banknote, CreditCard } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SeletorVisualIconeCor, renderIconePorId } from '@/components/SeletorVisualIconeCor'
import { meioPagamentoService } from '@/services/sap'
import { MeioPagamento } from '@/types/sap'
import { useAuth } from '@/hooks/use-auth'
import { formatMoneyBRL } from '@/lib/formatters'
import { valorDeTextoMonetarioBR, formatarValorComVirgula } from '@/lib/monetario'

const COR_PADRAO_CARTEIRA = '#10B981'
const ICONE_PADRAO_CARTEIRA = 'wallet'

interface MeiosPagamentoPageProps {
  workspaceId?: string
}

export default function MeiosPagamentoPage({ workspaceId }: MeiosPagamentoPageProps) {
  const navigate = useNavigate()
  const { currentWorkspace } = useAuth()
  const wsId = workspaceId || currentWorkspace?.workspace_id

  const [meios, setMeios] = useState<MeioPagamento[]>([])
  const [carteiras, setCarteiras] = useState<MeioPagamento[]>([])
  const [contas, setContas] = useState<MeioPagamento[]>([])
  const [cartoes, setCartoes] = useState<MeioPagamento[]>([])
  const [loading, setLoading] = useState(true)

  // Modal Criar/Editar Carteira em Espécie (Build B2.2a — padrão visual de
  // "Incluir nova conta bancária" da ContasPage: valor inicial, ícone e cor)
  const [modalOpen, setModalOpen] = useState(false)
  const [carteiraEmEdicao, setCarteiraEmEdicao] = useState<MeioPagamento | null>(null)
  const [nomeCarteira, setNomeCarteira] = useState('')
  const [saldoInicialTexto, setSaldoInicialTexto] = useState('')
  const [iconeCarteira, setIconeCarteira] = useState<string>(ICONE_PADRAO_CARTEIRA)
  const [corCarteira, setCorCarteira] = useState<string>(COR_PADRAO_CARTEIRA)
  const [salvando, setSalvando] = useState(false)

  // Modal Excluir Carteira
  const [excluirOpen, setExcluirOpen] = useState(false)
  const [carteiraParaExcluir, setCarteiraParaExcluir] = useState<MeioPagamento | null>(null)
  const [excluindo, setExcluindo] = useState(false)

  const carregar = async () => {
    if (!wsId) return
    setLoading(true)
    try {
      const lista = await meioPagamentoService.list(wsId)
      setMeios(lista)
      setCarteiras(lista.filter((m) => m.tipo === 'DINHEIRO'))
      setContas(lista.filter((m) => m.tipo === 'CONTA'))
      setCartoes(lista.filter((m) => m.tipo === 'CARTAO'))
    } catch (err: any) {
      toast.error('Erro ao carregar meios de pagamento: ' + (err.message || 'tente novamente'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId])

  const abrirNovaCarteira = () => {
    setCarteiraEmEdicao(null)
    setNomeCarteira('')
    setSaldoInicialTexto('')
    setIconeCarteira(ICONE_PADRAO_CARTEIRA)
    setCorCarteira(COR_PADRAO_CARTEIRA)
    setModalOpen(true)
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
    setModalOpen(true)
  }

  const handleSalvarCarteira = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()

    const formNome = nomeCarteira.trim()
    if (!formNome) {
      toast.error('Informe o nome da carteira')
      return
    }

    if (!wsId) {
      toast.error('Selecione um espaço familiar para continuar. Atualize a página.')
      return
    }

    const valorInicial = valorDeTextoMonetarioBR(saldoInicialTexto)

    setSalvando(true)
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
          undefined,
        )
        toast.success(`Carteira "${formNome}" atualizada com sucesso!`)
      } else {
        await meioPagamentoService.createDinheiro(wsId, formNome, undefined, {
          icone: iconeCarteira,
          cor: corCarteira,
          valor_inicial: valorInicial,
        })
        toast.success(`Carteira "${formNome}" cadastrada com sucesso!`)
      }

      setModalOpen(false)
      await carregar()
    } catch (err: any) {
      toast.error('Erro ao salvar carteira: ' + (err.message || 'tente novamente'))
    } finally {
      setSalvando(false)
    }
  }

  const handleExcluirCarteira = async () => {
    if (!carteiraParaExcluir || !wsId) return

    setExcluindo(true)
    try {
      // Exclusão de carteira = desativação (meioPagamentoService não expõe delete)
      await meioPagamentoService.toggleAtivo(carteiraParaExcluir.id, wsId, false)
      toast.success(`Carteira "${carteiraParaExcluir.nome}" excluída com sucesso!`)
      setExcluirOpen(false)
      setCarteiraParaExcluir(null)
      await carregar()
    } catch (err: any) {
      toast.error('Erro ao excluir carteira: ' + (err.message || 'tente novamente'))
    } finally {
      setExcluindo(false)
    }
  }

  // Fallback visual: carteiras antigas sem ícone/cor ganham o padrão (wallet / verde)
  const renderIcone = (meio: MeioPagamento) => {
    const cor = meio.cor || COR_PADRAO_CARTEIRA
    const iconeId = meio.icone || ICONE_PADRAO_CARTEIRA
    return (
      <div
        className="w-9 h-9 rounded-full flex items-center justify-center text-white font-bold shrink-0"
        style={{ backgroundColor: cor }}
      >
        {renderIconePorId(iconeId, 'w-4 h-4')}
      </div>
    )
  }

  const secoes: { titulo: string; itens: MeioPagamento[]; icone: React.ReactNode }[] = [
    {
      titulo: 'Carteiras em Espécie',
      itens: carteiras,
      icone: <Banknote className="w-4 h-4 text-emerald-600" />,
    },
    { titulo: 'Contas', itens: contas, icone: <Wallet className="w-4 h-4 text-indigo-600" /> },
    {
      titulo: 'Cartões',
      itens: cartoes,
      icone: <CreditCard className="w-4 h-4 text-violet-600" />,
    },
  ]

  return (
    <div className="min-h-dvh bg-slate-50">
      <div className="max-w-4xl mx-auto p-4 md:p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)} aria-label="Voltar">
            <ArrowLeft className="w-5 h-5" />
          </Button>
          <h1 className="text-lg md:text-xl font-bold text-slate-900">Meios de Pagamento</h1>
        </div>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-base font-bold text-slate-800">
              Carteiras em Espécie
            </CardTitle>
            <Button
              onClick={abrirNovaCarteira}
              size="sm"
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs"
            >
              <Plus className="w-3.5 h-3.5 mr-1" />
              Adicionar Carteira
            </Button>
          </CardHeader>
          <CardContent className="pt-2">
            {loading ? (
              <p className="text-sm text-slate-500 py-4 text-center">Carregando...</p>
            ) : carteiras.length === 0 ? (
              <div className="py-6 text-center space-y-2">
                <p className="text-sm text-slate-500">Nenhuma carteira cadastrada.</p>
                <Button
                  onClick={abrirNovaCarteira}
                  variant="outline"
                  size="sm"
                  className="text-xs text-emerald-700 border-emerald-200 bg-emerald-50 hover:bg-emerald-100"
                >
                  <Plus className="w-3.5 h-3.5 mr-1" />
                  Adicionar Carteira
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {carteiras.map((carteira) => {
                  const saldo = carteira.saldo_atual || 0
                  const isNegativo = saldo < 0
                  return (
                    <div key={carteira.id} className="p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {renderIcone(carteira)}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-800 truncate">
                            {carteira.nome}
                          </p>
                          <p className="text-[11px] text-slate-400">Dinheiro em espécie</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <div
                          className={`text-sm font-bold ${
                            isNegativo ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          {formatMoneyBRL(saldo)}
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => abrirEdicaoCarteira(carteira)}
                          title="Editar carteira"
                          className="h-8 w-8 text-slate-500 hover:text-slate-900"
                        >
                          <Wallet className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => {
                            setCarteiraParaExcluir(carteira)
                            setExcluirOpen(true)
                          }}
                          title="Excluir carteira"
                          className="h-8 w-8 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Demais seções (contas/cartões) — mantidas fora do escopo desta build */}
        {secoes
          .filter((s) => s.itens.length > 0)
          .map((secao) => (
            <Card key={secao.titulo}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="flex items-center gap-2 text-base font-bold text-slate-800">
                  {secao.icone}
                  {secao.titulo}
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-2">
                <div className="divide-y divide-slate-100">
                  {secao.itens.map((item) => (
                    <div key={item.id} className="p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {renderIcone(item)}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-800 truncate">
                            {item.nome}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          ))}
      </div>

      {/* MODAL CADASTRO / EDIÇÃO DE CARTEIRA EM ESPÉCIE (B2.2a) */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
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

              {/* Seletor de ícone e cor — mesmo componente das categorias/subcategorias */}
              <SeletorVisualIconeCor
                iconeSelecionado={iconeCarteira}
                corSelecionada={corCarteira}
                onSelectIcone={setIconeCarteira}
                onSelectCor={setCorCarteira}
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={salvando}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {salvando ? 'Salvando...' : carteiraEmEdicao ? 'Salvar Alterações' : 'Cadastrar'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* MODAL EXCLUIR CARTEIRA */}
      <Dialog open={excluirOpen} onOpenChange={setExcluirOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Excluir Carteira</DialogTitle>
            <DialogDescription>
              Excluir a carteira "{carteiraParaExcluir?.nome}"? Esta ação não pode ser desfeita.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setExcluirOpen(false)
                setCarteiraParaExcluir(null)
              }}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={excluindo}
              className="bg-rose-600 hover:bg-rose-700 text-white"
              onClick={handleExcluirCarteira}
            >
              {excluindo ? 'Excluindo...' : 'Excluir'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
