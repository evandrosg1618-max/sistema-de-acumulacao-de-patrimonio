import React, { useEffect, useMemo, useState } from 'react'
import { useAuth } from '@/hooks/use-auth'
import { compromissoService } from '@/services/sap'
import type { CompromissoParcela } from '@/services/sap'
import { formatMoneyBRL } from '@/lib/formatters'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CalendarClock, Landmark, CreditCard, RefreshCw, Inbox } from 'lucide-react'

// ============================================================
// CF3 — Compromissos Financeiros (UI SOMENTE LEITURA)
// Lar das parcelas: lista as parcelas do workspace (conta/carteira
// e cartão) agrupadas pelo lançamento PAI (Valor Total + nº de parcelas).
// Nenhuma ação sobre parcelas aqui — toggle pago/editar/excluir são CF4.
// Parcelas = previsto; o status "paga" só muda no pagamento (CF4).
// ============================================================

const rotuloStatus = (status: string) =>
  status === 'pago' || status === 'paga'
    ? 'Paga'
    : status === 'cancelada'
      ? 'Cancelada'
      : 'Pendente'

const corStatus = (status: string) => {
  if (status === 'pago' || status === 'paga')
    return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  if (status === 'cancelada') return 'bg-slate-100 text-slate-500 border-slate-200'
  return 'bg-amber-50 text-amber-700 border-amber-200'
}

const formatarDataBR = (iso: string) => {
  try {
    // data_vencimento é DATE (sem timezone) — parse por partes evita deslocamento UTC.
    const [ano, mes, dia] = iso.split('-').map(Number)
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' }).format(
      new Date(ano, (mes || 1) - 1, dia || 1),
    )
  } catch {
    return iso
  }
}

const tipoParaRotulo = (p: CompromissoParcela) => {
  if (p.origem === 'CARTAO') return 'Cartão'
  return p.pai.meio_pagamento_tipo === 'DINHEIRO' ? 'Carteira' : 'Conta'
}

export default function CompromissosPage() {
  const { currentWorkspace } = useAuth()
  const wsId = currentWorkspace?.workspace_id || undefined
  const [parcelas, setParcelas] = useState<CompromissoParcela[]>([])
  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState<string | null>(null)
  const [filtroOrigem, setFiltroOrigem] = useState<'todas' | 'CONTA_CARTEIRA' | 'CARTAO'>('todas')

  const carregar = async () => {
    if (!wsId) return
    setLoading(true)
    setErro(null)
    try {
      const data = await compromissoService.listarParcelas(wsId)
      setParcelas(data)
    } catch (e: any) {
      setErro(e?.message || 'Erro ao carregar os compromissos.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregar()
  }, [wsId])

  // Agrupamento por PAI (descrição + Valor Total + quantidade de parcelas),
  // mantendo as parcelas em ordem de vencimento (a lista já vem ordenada).
  const grupos = useMemo(() => {
    const visiveis = parcelas.filter((p) => filtroOrigem === 'todas' || p.origem === filtroOrigem)
    const mapa = new Map<string, CompromissoParcela[]>()
    for (const p of visiveis) {
      const lista = mapa.get(p.pai.id) || []
      lista.push(p)
      mapa.set(p.pai.id, lista)
    }
    // Ordena os grupos pela 1ª parcela a vencer.
    return Array.from(mapa.values()).sort(
      (a, b) =>
        a[0].data_vencimento.localeCompare(b[0].data_vencimento) ||
        a[0].pai.descricao.localeCompare(b[0].pai.descricao),
    )
  }, [parcelas, filtroOrigem])

  const resumo = useMemo(() => {
    const visiveis = parcelas.filter((p) => filtroOrigem === 'todas' || p.origem === filtroOrigem)
    const pendentes = visiveis.filter(
      (p) => p.status !== 'pago' && p.status !== 'paga' && p.status !== 'cancelada',
    )
    const valorPendente = pendentes.reduce((acc, p) => acc + p.valor, 0)
    const valorPago = visiveis
      .filter((p) => p.status === 'pago' || p.status === 'paga')
      .reduce((acc, p) => acc + p.valor, 0)
    return { total: visiveis.length, pendentes: pendentes.length, valorPendente, valorPago }
  }, [parcelas, filtroOrigem])

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-6">
      {/* HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-emerald-600" />
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-slate-900">
              Compromissos Financeiros
            </h1>
          </div>
          <p className="text-xs md:text-sm text-slate-500 mt-1">
            Parcelas futuras de conta, carteira e cartão do workspace{' '}
            {currentWorkspace?.workspace_nome}. Visualização somente leitura — pagamento e edição
            chegam com as ações da CF4.
          </p>
        </div>
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <Select value={filtroOrigem} onValueChange={(v) => setFiltroOrigem(v as any)}>
            <SelectTrigger className="w-[190px] h-9 text-xs" aria-label="Filtrar por origem">
              <SelectValue placeholder="Origem" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todas">Todas as origens</SelectItem>
              <SelectItem value="CONTA_CARTEIRA">Conta / Carteira</SelectItem>
              <SelectItem value="CARTAO">Cartão</SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            onClick={carregar}
            disabled={loading || !wsId}
            className="text-xs h-9 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        </div>
      </div>

      {/* RESUMO (só leitura, números do filtro vigente) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Parcelas no período listado
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-slate-900">{resumo.total}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-slate-500">
              {resumo.pendentes} pendente{resumo.pendentes === 1 ? '' : 's'} ·{' '}
              {resumo.total - resumo.pendentes} paga
              {resumo.total - resumo.pendentes === 1 ? '' : 's'}
            </p>
          </CardContent>
        </Card>
        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Valor Pendente (previsto)
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-amber-600">
              {formatMoneyBRL(resumo.valorPendente)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-slate-500">Soma das parcelas ainda não pagas.</p>
          </CardContent>
        </Card>
        <Card className="border-slate-200 shadow-sm bg-white">
          <CardHeader className="pb-2">
            <CardDescription className="text-xs font-medium text-slate-500 uppercase tracking-wider">
              Valor Pago
            </CardDescription>
            <CardTitle className="text-2xl font-bold text-emerald-600">
              {formatMoneyBRL(resumo.valorPago)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-slate-500">Soma das parcelas com pagamento efetivado.</p>
          </CardContent>
        </Card>
      </div>

      {/* LISTA POR COMPROMISSO (PAI) */}
      {loading ? (
        <Card className="border-slate-200 shadow-sm bg-white">
          <CardContent className="py-12 text-center text-xs text-slate-500">
            Carregando compromissos...
          </CardContent>
        </Card>
      ) : erro ? (
        <Card className="border-rose-200 shadow-sm bg-white">
          <CardContent className="py-8 text-center space-y-2">
            <p className="text-xs font-semibold text-rose-700">{erro}</p>
            <Button variant="outline" size="sm" onClick={carregar} className="text-xs">
              Tentar novamente
            </Button>
          </CardContent>
        </Card>
      ) : grupos.length === 0 ? (
        <Card className="border-slate-200 shadow-sm bg-white">
          <CardContent className="py-12 text-center space-y-2">
            <Inbox className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="text-xs font-semibold text-slate-700">
              Nenhum compromisso encontrado
            </div>
            <p className="text-[11px] text-slate-500 max-w-sm mx-auto">
              As parcelas criadas em compras parceladas (conta/carteira na CF2 e cartão) aparecem
              aqui, ordenadas pela data de vencimento.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {grupos.map((lista) => {
            const pai = lista[0].pai
            return (
              <Card key={pai.id} className="border-slate-200 shadow-sm bg-white overflow-hidden">
                <CardHeader className="pb-3 bg-slate-50/70 border-b border-slate-100">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="text-sm font-bold text-slate-900 truncate">
                        {pai.descricao}
                      </CardTitle>
                      <CardDescription className="text-[11px] mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span className="inline-flex items-center gap-1">
                          {lista[0].origem === 'CARTAO' ? (
                            <CreditCard className="w-3 h-3 text-indigo-500" />
                          ) : (
                            <Landmark className="w-3 h-3 text-emerald-600" />
                          )}
                          {tipoParaRotulo(lista[0])}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Valor Total: <strong>{formatMoneyBRL(pai.valor_total)}</strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {pai.total_parcelas} parcela{pai.total_parcelas === 1 ? '' : 's'}
                        </span>
                      </CardDescription>
                    </div>
                    <Badge
                      variant="outline"
                      className="shrink-0 text-[10px] border-slate-200 text-slate-600"
                    >
                      {pai.tipo === 'receita' ? 'Receita' : 'Despesa'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-[11px] text-slate-500">Parcela</TableHead>
                        <TableHead className="text-[11px] text-slate-500">Vencimento</TableHead>
                        <TableHead className="text-[11px] text-slate-500 text-right">
                          Valor
                        </TableHead>
                        <TableHead className="text-[11px] text-slate-500 text-right">
                          Status
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {lista.map((p) => (
                        <TableRow key={p.id}>
                          <TableCell className="text-xs font-medium text-slate-800">
                            {p.numero_parcela}/{p.total_parcelas}
                          </TableCell>
                          <TableCell className="text-xs text-slate-700">
                            {formatarDataBR(p.data_vencimento)}
                          </TableCell>
                          <TableCell className="text-xs text-slate-800 text-right font-medium">
                            {formatMoneyBRL(p.valor)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Badge
                              variant="outline"
                              className={`text-[10px] border ${corStatus(p.status)}`}
                            >
                              {rotuloStatus(p.status)}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
