import { useEffect, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { AlertCircle, AlertTriangle, Calendar, CheckCircle2, Loader2 } from 'lucide-react'

// Build 2 (recorrentes): 'este' e 'este_e_proximos' só são OFERECIDOS para séries
// RECORRENTES (regime 'fixo'). Parceladas continuam com o escopo único 'todos'.
export type EscopoSerie = 'este' | 'este_e_proximos' | 'todos'

interface ModalEscolhaEscopoSerieProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tipoAcao: 'editar' | 'excluir'
  regime: 'fixo' | 'parcelado'
  descricaoLancamento?: string
  numeroParcela?: number
  totalParcelas?: number
  ehUltimaParcela?: boolean
  // Build 5: Regra de escopo único "Todos"
  temPagas?: boolean
  competenciasPagas?: string[]
  dataEscolhida?: string // Formato YYYY-MM-DD ou data formatada para exibição
  // Build 2 (recorrentes): bloqueio de pagos
  // dataAlvoPaga: a ocorrência escolhida está paga (conta) ou em fatura paga (cartão)
  // datasPagasTrecho: datas (YYYY-MM-DD) de ocorrências pagas DA DATA ESCOLHIDA EM DIANTE
  dataAlvoPaga?: boolean
  datasPagasTrecho?: string[]
  loading?: boolean
  onConfirmar: (escopo: EscopoSerie) => void
}

function formatarDataBR(dataStr?: string): string {
  if (!dataStr) return ''
  try {
    const limpo = dataStr.substring(0, 10)
    const partes = limpo.split('-')
    if (partes.length === 3) {
      const [ano, mes, dia] = partes
      return `${dia}/${mes}/${ano}`
    }
    return dataStr
  } catch {
    return dataStr
  }
}

type OpcaoEscopo = { valor: EscopoSerie; titulo: string; descricao: string }

export function ModalEscolhaEscopoSerie({
  open,
  onOpenChange,
  tipoAcao,
  regime,
  descricaoLancamento,
  numeroParcela,
  totalParcelas,
  temPagas = false,
  competenciasPagas = [],
  dataEscolhida,
  dataAlvoPaga = false,
  datasPagasTrecho = [],
  loading = false,
  onConfirmar,
}: ModalEscolhaEscopoSerieProps) {
  const isEditar = tipoAcao === 'editar'
  const isFixo = regime === 'fixo'

  // Padrão: recorrentes (fixo) abrem em 'este' — opção "Todos" foi REMOVIDA das
  // séries recorrentes (decisão do usuário). Parcelados continuam em 'todos'.
  const [escopoSelecionado, setEscopoSelecionado] = useState<EscopoSerie>('todos')

  useEffect(() => {
    if (open) setEscopoSelecionado(isFixo ? 'este' : 'todos')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const dataFormatada = formatarDataBR(dataEscolhida)
  const textoCompetencias =
    competenciasPagas && competenciasPagas.length > 0
      ? competenciasPagas.join(', ')
      : 'competências anteriores'
  const datasPagasTrechoBR = datasPagasTrecho.map((d) => formatarDataBR(d))

  const opcoesEscopo: OpcaoEscopo[] = isFixo
    ? [
        {
          valor: 'este',
          titulo: 'Apenas este',
          descricao: 'Somente esta ocorrência. A série segue gerando os próximos normalmente.',
        },
        {
          valor: 'este_e_proximos',
          titulo: 'Este e os próximos',
          descricao: `Aplica/exclui a partir da ocorrência de ${
            dataFormatada || 'esta data'
          } em diante. Anteriores permanecem.`,
        },
      ]
    : []

  // Bloqueios (regra de pagos):
  //  - 'este': bloqueado se a ocorrência escolhida está paga.
  //  - 'este_e_proximos': bloqueado se QUALQUER ocorrência do trecho (da data em diante) estiver paga.
  const bloqueadoEste = dataAlvoPaga
  const bloqueadoEsteEProximos = datasPagasTrecho.length > 0
  const escopoBloqueado =
    (escopoSelecionado === 'este' && bloqueadoEste) ||
    (escopoSelecionado === 'este_e_proximos' && bloqueadoEsteEProximos)

  const alternarEscopoTeclado = (e: React.KeyboardEvent, idx: number) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const proximo =
      (idx + (e.key === 'ArrowDown' ? 1 : opcoesEscopo.length - 1)) % opcoesEscopo.length
    setEscopoSelecionado(opcoesEscopo[proximo].valor)
  }

  return (
    <Dialog open={open} onOpenChange={loading ? () => {} : onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <div className="flex items-center gap-2">
            {isEditar ? (
              <div className="p-2 rounded-full bg-blue-100 text-blue-600">
                <Calendar className="w-5 h-5" />
              </div>
            ) : (
              <div className="p-2 rounded-full bg-red-100 text-red-600">
                <AlertTriangle className="w-5 h-5" />
              </div>
            )}{' '}
            <div>
              <DialogTitle className="text-lg font-semibold text-foreground">
                {isEditar
                  ? isFixo
                    ? 'Confirmar alteração da série recorrente'
                    : 'Confirmar alteração de compra parcelada'
                  : isFixo
                    ? 'Confirmar exclusão da série recorrente'
                    : 'Confirmar exclusão de compra parcelada'}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                {descricaoLancamento ? (
                  <span className="font-medium text-foreground">{descricaoLancamento}</span>
                ) : null}
                {!isFixo && numeroParcela && totalParcelas ? (
                  <span className="ml-1 text-xs">
                    (Parcela {numeroParcela}/{totalParcelas})
                  </span>
                ) : null}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Build 2 (recorrentes): seletor de escopo — SOMENTE para séries recorrentes */}
          {isFixo && (
            <div role="radiogroup" aria-label="Escopo da operação" className="space-y-1.5">
              {opcoesEscopo.map((op, idx) => {
                const selecionado = escopoSelecionado === op.valor
                const bloqueado =
                  (op.valor === 'este' && bloqueadoEste) ||
                  (op.valor === 'este_e_proximos' && bloqueadoEsteEProximos)
                return (
                  <button
                    key={op.valor}
                    type="button"
                    role="radio"
                    aria-checked={selecionado}
                    disabled={loading}
                    onClick={() => setEscopoSelecionado(op.valor)}
                    onKeyDown={(e) => alternarEscopoTeclado(e, idx)}
                    className={cn(
                      'w-full text-left rounded-lg border p-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      selecionado
                        ? 'border-primary bg-primary/5 shadow-xs'
                        : 'border-slate-200 bg-white hover:bg-slate-50',
                      bloqueado && 'opacity-60',
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className={cn(
                          'w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center',
                          selecionado ? 'border-primary' : 'border-slate-300',
                        )}
                      >
                        {selecionado && <span className="w-2 h-2 rounded-full bg-primary" />}
                      </span>
                      <span className="text-sm font-semibold text-slate-800">{op.titulo}</span>
                    </span>
                    <span className="block text-xs text-slate-500 mt-1 ml-6">{op.descricao}</span>
                  </button>
                )
              })}
            </div>
          )}

          {/* Card informativo, conforme o escopo escolhido */}
          <div className="rounded-lg border bg-muted/30 p-4 space-y-3">
            {isFixo && escopoSelecionado === 'este' ? (
              /* RECORRENTE — Apenas este */
              dataAlvoPaga ? (
                <div className="space-y-2.5 text-sm text-foreground">
                  <div className="flex items-start gap-2 text-rose-700 font-medium">
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      Esta ocorrência está paga (ou está em fatura já quitada). Desfaça o pagamento
                      antes de {isEditar ? 'alterá-la' : 'excluí-la'}.
                    </span>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5 text-sm text-foreground">
                  <div className="flex items-start gap-2 text-emerald-600 font-medium">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Somente a ocorrência de {dataFormatada || 'esta data'} será afetada</span>
                  </div>
                  <div className="flex items-start gap-2 text-slate-600">
                    <span className="text-slate-900 font-medium">•</span>
                    <span>
                      {isEditar
                        ? 'As demais ocorrências da série permanecem, e a série continua gerando os próximos meses com o valor padrão atual.'
                        : 'As demais ocorrências permanecem, e a série continua gerando os próximos meses. A ocorrência excluída não será recriada.'}
                    </span>
                  </div>
                </div>
              )
            ) : isFixo && escopoSelecionado === 'este_e_proximos' ? (
              /* RECORRENTE — Este e os próximos */
              bloqueadoEsteEProximos ? (
                <div className="space-y-2.5 text-sm text-foreground">
                  <div className="flex items-start gap-2 text-rose-700 font-medium">
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      Existem ocorrências pagas a partir de {dataFormatada || 'esta data'}:{' '}
                      {datasPagasTrechoBR.join(', ')}. A operação será bloqueada — desfaça os
                      pagamentos antes de prosseguir.
                    </span>
                  </div>
                  <div className="flex items-start gap-2 text-xs text-slate-600 bg-slate-100 p-2 rounded">
                    <span>• Nada será alterado enquanto houver pagos no trecho escolhido.</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5 text-sm text-foreground">
                  <div className="flex items-start gap-2 text-emerald-600 font-medium">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      Será aplicado a partir de {dataFormatada || 'esta data'} e nas próximas
                      ocorrências
                    </span>
                  </div>
                  <div className="flex items-start gap-2 text-slate-600">
                    <span className="text-slate-900 font-medium">•</span>
                    <span>
                      {isEditar
                        ? 'As ocorrências já criadas a partir dessa data recebem os novos valores, e as futuras materializações da série também passarão a usá-los. Ocorrências anteriores permanecem.'
                        : 'As ocorrências a partir dessa data serão excluídas e a série deixará de gerar novas ocorrências. Ocorrências anteriores permanecem.'}
                    </span>
                  </div>
                </div>
              )
            ) : isEditar ? (
              /* FLUXO DE EDIÇÃO — Todos (parceladas e recorrentes) */
              !temPagas ? (
                <div className="space-y-2.5 text-sm text-foreground">
                  <div className="flex items-start gap-2 text-emerald-600 font-medium">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Não existem recorrências pagas</span>
                  </div>
                  <div className="flex items-start gap-2 text-slate-600">
                    <span className="text-slate-900 font-medium">•</span>
                    <span>Serão alteradas todas as recorrências não pagas</span>
                  </div>
                  {dataFormatada ? (
                    <div className="p-2.5 rounded-md bg-rose-50 border border-rose-200">
                      <p className="text-xs font-bold text-rose-700 leading-relaxed">
                        • A Data de vencimento da 1ª parcela ({dataFormatada}) será o vencimento
                        inicial das novas parcelas da série. Confira se está correta.
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-2.5 text-sm text-foreground">
                  <div className="flex items-start gap-2 text-amber-700 font-medium">
                    <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Existem recorrências pagas na competência de {textoCompetencias}</span>
                  </div>
                  <div className="flex items-start gap-2 text-slate-600">
                    <span className="text-slate-900 font-medium">•</span>
                    <span>
                      Ao confirmar a operação, serão alteradas todas as recorrências não pagas
                    </span>
                  </div>
                  <div className="flex items-start gap-2 text-xs text-slate-600 bg-slate-100 p-2 rounded">
                    <span>
                      • Caso deseje alterar também as recorrências pagas, desfaça o pagamento dos
                      respectivos lançamentos ou fatura.
                    </span>
                  </div>
                  {dataFormatada ? (
                    <div className="p-2.5 rounded-md bg-rose-50 border border-rose-200">
                      <p className="text-xs font-bold text-rose-700 leading-relaxed">
                        • A Data de vencimento da 1ª parcela ({dataFormatada}) será o vencimento
                        inicial das novas parcelas da série. Confira se está correta.
                      </p>
                    </div>
                  ) : null}
                </div>
              )
            ) : !temPagas ? (
              /* FLUXO DE EXCLUSÃO — Todos: sem pagas */
              <div className="space-y-2.5 text-sm text-foreground">
                <div className="flex items-start gap-2 text-emerald-600 font-medium">
                  <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>Não existem recorrências pagas</span>
                </div>
                <div className="flex items-start gap-2 text-slate-600">
                  <span className="text-slate-900 font-medium">•</span>
                  <span>Serão excluídas todas as recorrências</span>
                </div>
              </div>
            ) : (
              /* FLUXO DE EXCLUSÃO — Todos: com pagas */
              <div className="space-y-2.5 text-sm text-foreground">
                <div className="flex items-start gap-2 text-amber-700 font-medium">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>Existem recorrências pagas na competência de {textoCompetencias}</span>
                </div>
                <div className="flex items-start gap-2 text-slate-600">
                  <span className="text-slate-900 font-medium">•</span>
                  <span>
                    Ao confirmar a operação, serão excluídas todas as recorrências não pagas
                  </span>
                </div>
                <div className="flex items-start gap-2 text-xs text-slate-600 bg-slate-100 p-2 rounded">
                  <span>
                    • Caso deseje excluir também as recorrências pagas, desfaça o pagamento dos
                    respectivos lançamentos ou da fatura.
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs text-muted-foreground px-1">
            <span className="inline-block w-2 h-2 rounded-full bg-primary shrink-0" />
            <span>
              Escopo da operação:{' '}
              <strong>
                {isFixo
                  ? escopoSelecionado === 'este'
                    ? 'Apenas este'
                    : escopoSelecionado === 'este_e_proximos'
                      ? 'Este e os próximos'
                      : 'Todos'
                  : 'Todos'}
              </strong>{' '}
              (recorrências e parcelas da série)
            </span>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={loading}
          >
            Cancelar
          </Button>
          <Button
            type="button"
            variant={isEditar ? 'default' : 'destructive'}
            onClick={() => onConfirmar(escopoSelecionado)}
            disabled={loading || escopoBloqueado}
            className="gap-2"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {isEditar ? 'Confirmar alteração' : 'Confirmar exclusão'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
