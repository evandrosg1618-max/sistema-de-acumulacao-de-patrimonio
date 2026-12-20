import { supabase } from '@/lib/supabase/client'
import { WorkspaceMember, AuditoriaOperacao, UserProfileData, SerieLancamento } from '@/types/sap'
import { getTodayDateString } from '@/lib/formatters'

const db = supabase as any

export const invitationService = {
  async list(workspaceId: string): Promise<any[]> {
    const { data, error } = await db
      .from('user_invitations')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })

    if (error) throw error
    return data || []
  },

  async create(dados: {
    workspace_id: string
    email: string
    perfil: 'Administrador' | 'Cliente' | 'Colaborador'
    userId?: string
  }): Promise<any> {
    const emailLimpo = dados.email.trim().toLowerCase()
    // Gera token de convite único
    const token =
      'sap_inv_' +
      Math.random().toString(36).substring(2, 15) +
      Math.random().toString(36).substring(2, 15)
    const expiraEm = new Date()
    expiraEm.setDate(expiraEm.getDate() + 7) // 7 dias de validade

    const { data, error } = await db
      .from('user_invitations')
      .insert({
        workspace_id: dados.workspace_id,
        email: emailLimpo,
        perfil: dados.perfil,
        token_hash: token,
        expira_em: expiraEm.toISOString(),
        status: 'pendente',
        convidado_por: dados.userId,
      })
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'user_invitations',
      entidade_id: data.id,
      acao: 'invite_created',
      estado_posterior: data,
      created_by: dados.userId,
    })

    return data
  },

  async getByToken(token: string): Promise<any> {
    const { data, error } = await db.rpc('get_invitation_by_token', {
      token_input: token,
    })
    if (error) throw error
    return data
  },

  async aceitar(token: string): Promise<any> {
    const { data, error } = await db.rpc('accept_invitation_by_token', {
      token_input: token,
    })
    if (error) throw error
    if (data && data.sucesso === false) {
      throw new Error(data.mensagem || 'Falha ao aceitar convite')
    }
    return data
  },

  async cancelar(id: string, workspaceId: string, userId?: string): Promise<void> {
    const { data: anterior } = await db.from('user_invitations').select('*').eq('id', id).single()

    const { error } = await db
      .from('user_invitations')
      .update({ status: 'cancelado' })
      .eq('id', id)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'user_invitations',
      entidade_id: id,
      acao: 'invite_canceled',
      estado_anterior: anterior,
      created_by: userId,
    })
  },
}

export const workspaceService = {
  async updateMemberPerfil(
    memberId: string,
    workspaceId: string,
    novoPerfil: 'Administrador' | 'Cliente' | 'Colaborador',
    userId?: string,
  ): Promise<void> {
    const { data: anterior } = await db
      .from('workspace_members')
      .select('*')
      .eq('id', memberId)
      .single()

    const { error } = await db
      .from('workspace_members')
      .update({ perfil: novoPerfil, updated_at: new Date().toISOString() })
      .eq('id', memberId)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'workspace_members',
      entidade_id: memberId,
      acao: 'update_perfil',
      estado_anterior: anterior,
      estado_posterior: { ...anterior, perfil: novoPerfil },
      created_by: userId,
    })
  },

  async removeMember(memberId: string, workspaceId: string, userId?: string): Promise<void> {
    const { data: anterior } = await db
      .from('workspace_members')
      .select('*')
      .eq('id', memberId)
      .single()

    const { error } = await db
      .from('workspace_members')
      .delete()
      .eq('id', memberId)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'workspace_members',
      entidade_id: memberId,
      acao: 'remove_member',
      estado_anterior: anterior,
      created_by: userId,
    })
  },

  async getWorkspacesForUser(userId: string) {
    const { data, error } = await db
      .from('workspace_members')
      .select(`
        id,
        workspace_id,
        perfil,
        status,
        workspaces (
          id,
          nome,
          owner_user_id,
          ativo,
          created_at
        )
      `)
      .eq('user_id', userId)
      .eq('status', 'ativo')

    if (error) throw error
    return data || []
  },

  async createWorkspace(nome: string, ownerUserId: string) {
    // 1. Cria workspace
    const { data: ws, error: wsError } = await db
      .from('workspaces')
      .insert({ nome, owner_user_id: ownerUserId, ativo: true })
      .select()
      .single()

    if (wsError) throw wsError

    // 2. Cria membership de Administrador
    const { error: memError } = await db.from('workspace_members').insert({
      workspace_id: ws.id,
      user_id: ownerUserId,
      perfil: 'Administrador',
      status: 'ativo',
      accepted_at: new Date().toISOString(),
    })

    if (memError) throw memError

    // 3. Registra auditoria
    await auditoriaService.registrar({
      workspace_id: ws.id,
      entidade: 'workspaces',
      entidade_id: ws.id,
      acao: 'create',
      estado_posterior: ws,
      created_by: ownerUserId,
    })

    return ws
  },

  async getMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    // 1. Busca os membros do workspace
    const { data: members, error: memErr } = await db
      .from('workspace_members')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: true })

    if (memErr) throw memErr

    if (!members || members.length === 0) {
      return []
    }

    // 2. Busca profiles dos user_ids para garantir exibição mesmo sem embed
    const userIds = Array.from(new Set(members.map((m: any) => m.user_id).filter(Boolean)))
    let profileMap: Record<string, { nome: string; email: string }> = {}

    if (userIds.length > 0) {
      try {
        const { data: profs } = await db
          .from('profiles')
          .select('id, nome, email')
          .in('id', userIds)

        for (const p of profs || []) {
          profileMap[p.id] = { nome: p.nome, email: p.email }
        }
      } catch (err) {
        console.warn('Não foi possível obter profiles complementares:', err)
      }
    }

    return (members || []).map((m: any) => {
      const p = profileMap[m.user_id]
      return {
        id: m.id,
        workspace_id: m.workspace_id,
        user_id: m.user_id,
        perfil: m.perfil,
        status: m.status,
        invited_at: m.invited_at,
        accepted_at: m.accepted_at,
        created_at: m.created_at,
        user_nome: p?.nome || m.user_nome || 'Usuário',
        user_email: p?.email || m.user_email || '',
      }
    })
  },
}

export const profileService = {
  async getProfile(userId: string): Promise<UserProfileData | null> {
    const { data, error } = await db.from('profiles').select('*').eq('id', userId).maybeSingle()

    if (error) throw error
    return data
  },

  async updateProfile(userId: string, updates: Partial<UserProfileData>) {
    const { data, error } = await db
      .from('profiles')
      .update({
        ...updates,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId)
      .select()
      .single()

    if (error) throw error
    return data
  },
}

export const auditoriaService = {
  async registrar(dados: {
    workspace_id: string
    entidade: string
    entidade_id: string
    acao: string
    estado_anterior?: any
    estado_posterior?: any
    idempotency_key?: string | null
    created_by?: string | null
  }) {
    try {
      await db.from('auditoria_operacoes').insert({
        workspace_id: dados.workspace_id,
        entidade: dados.entidade,
        entidade_id: dados.entidade_id,
        acao: dados.acao,
        estado_anterior: dados.estado_anterior || null,
        estado_posterior: dados.estado_posterior || null,
        idempotency_key: dados.idempotency_key || null,
        created_by: dados.created_by || null,
      })
    } catch (err) {
      console.warn('Falha ao gravar auditoria (não-bloqueante):', err)
    }
  },

  async getHistorico(workspaceId: string, limit = 50): Promise<AuditoriaOperacao[]> {
    const { data, error } = await db
      .from('auditoria_operacoes')
      .select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(limit)

    if (error) throw error
    return data || []
  },
}

export const permissionsService = {
  async getPermissions() {
    const { data, error } = await db
      .from('permissions')
      .select('*')
      .order('modulo', { ascending: true })

    if (error) throw error
    return data || []
  },
}

// ----------------------------------------------------
// BUILD 1: SERVIÇO DE CONTAS
// ----------------------------------------------------
export const contaService = {
  async list(workspaceId: string, incluirInativas = false): Promise<any[]> {
    let query = db
      .from('contas')
      .select('*')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .order('ordem', { ascending: true, nullsFirst: false })
      .order('nome', { ascending: true })

    if (!incluirInativas) {
      query = query.eq('ativa', true)
    }

    const { data, error } = await query
    if (error) throw error
    return (data || []).map((c: any) => ({
      ...c,
      saldo_inicial: Number(c.saldo_inicial || 0),
      saldo_atual: Number(c.saldo_atual || 0),
    }))
  },

  async getById(id: string): Promise<any | null> {
    const { data, error } = await db.from('contas').select('*').eq('id', id).maybeSingle()
    if (error) throw error
    if (!data) return null
    return {
      ...data,
      saldo_inicial: Number(data.saldo_inicial || 0),
      saldo_atual: Number(data.saldo_atual || 0),
    }
  },

  async create(dados: {
    workspace_id: string
    nome: string
    tipo: string
    saldo_inicial?: number
    cor?: string
    icone?: string
    created_by?: string
  }): Promise<any> {
    const saldo = Number(dados.saldo_inicial || 0)
    const { data, error } = await db
      .from('contas')
      .insert({
        workspace_id: dados.workspace_id,
        nome: dados.nome.trim(),
        tipo: dados.tipo,
        saldo_inicial: saldo,
        saldo_atual: saldo,
        cor: dados.cor || '#17C3B2',
        icone: dados.icone || 'wallet',
        ativa: true,
        created_by: dados.created_by,
      })
      .select()
      .single()

    if (error) throw error

    // Criar meio de pagamento correspondente automaticamente
    try {
      await db.from('meios_pagamento').insert({
        workspace_id: dados.workspace_id,
        tipo: 'CONTA',
        conta_id: data.id,
        nome: data.nome,
        ativo: true,
      })
    } catch (e) {
      console.warn('Erro ao auto-criar meio de pagamento da conta:', e)
    }

    // Auditoria
    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'contas',
      entidade_id: data.id,
      acao: 'create',
      estado_posterior: data,
      created_by: dados.created_by,
    })

    return data
  },

  async update(
    id: string,
    workspaceId: string,
    updates: {
      nome?: string
      tipo?: string
      cor?: string
      icone?: string
      ativa?: boolean
      saldo_atual?: number
    },
    userId?: string,
  ): Promise<any> {
    const anterior = await this.getById(id)
    const { data, error } = await db
      .from('contas')
      .update({
        ...updates,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .select()
      .single()

    if (error) throw error

    // Se o nome mudou, atualiza o meio de pagamento vinculado
    if (updates.nome && updates.nome !== anterior?.nome) {
      await db
        .from('meios_pagamento')
        .update({ nome: updates.nome.trim() })
        .eq('conta_id', id)
        .eq('workspace_id', workspaceId)
    }

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'contas',
      entidade_id: id,
      acao: 'update',
      estado_anterior: anterior,
      estado_posterior: data,
      created_by: userId,
    })

    return data
  },

  async verificarPodeExcluir(
    workspaceId: string,
    contaId: string,
  ): Promise<{ pode_excluir: boolean; motivo?: string; total_efetivados?: number }> {
    const { data, error } = await db.rpc('verificar_pode_excluir_conta_rpc', {
      p_workspace_id: workspaceId,
      p_conta_id: contaId,
    })
    if (error) throw error
    return data as any
  },

  async softDelete(id: string, workspaceId: string, userId?: string): Promise<void> {
    const checagem = await this.verificarPodeExcluir(workspaceId, id)
    if (!checagem.pode_excluir) {
      throw new Error(
        checagem.motivo || 'Esta conta possui movimentações efetivadas e não pode ser excluída.',
      )
    }

    const anterior = await this.getById(id)
    const { error } = await db
      .from('contas')
      .update({
        deleted_at: new Date().toISOString(),
        ativa: false,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    // Inativa meios de pagamento
    await db
      .from('meios_pagamento')
      .update({ ativo: false })
      .eq('conta_id', id)
      .eq('workspace_id', workspaceId)

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'contas',
      entidade_id: id,
      acao: 'delete',
      estado_anterior: anterior,
      created_by: userId,
    })
  },

  async arquivar(
    id: string,
    workspaceId: string,
    arquivar: boolean = true,
    userId?: string,
  ): Promise<any> {
    const anterior = await this.getById(id)
    const { data, error } = await db
      .from('contas')
      .update({
        ativa: !arquivar,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .select()
      .single()

    if (error) throw error

    await db
      .from('meios_pagamento')
      .update({ ativo: !arquivar })
      .eq('conta_id', id)
      .eq('workspace_id', workspaceId)

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'contas',
      entidade_id: id,
      acao: arquivar ? 'archive' : 'unarchive',
      estado_anterior: anterior,
      estado_posterior: data,
      created_by: userId,
    })

    return data
  },
}

// ----------------------------------------------------
// BUILD 1: SERVIÇO DE CARTÕES
// ----------------------------------------------------
// ==========================================
// BUILD 5: FIXO SERVICE (Recorrentes, Materialização Preguiçosa e Projeções)
// ==========================================
export const fixoService = {
  async criarSerieFixa(
    workspaceId: string,
    dados: {
      tipo: 'despesa' | 'receita' | 'transferencia'
      descricao: string
      valor: number
      data_inicio: string
      prazo: 'indeterminado' | 'determinado'
      periodicidade: 'mensal' | 'semestral' | 'anual'
      quantidade_total?: number | null
      meio_pagamento_tipo: 'CONTA' | 'CARTAO' | 'DINHEIRO'
      conta_origem_id?: string | null
      conta_destino_id?: string | null
      cartao_id?: string | null
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
      pago_primeira?: boolean
      meio_pagamento_id?: string | null
      // D3-parte 2b — slot carteira da ponta DESTINO de transferência fixa
      // (dupla carteira↔carteira; mista usa só meio_pagamento_id)
      meio_pagamento_destino_id?: string | null
    },
    userId?: string,
  ): Promise<{
    sucesso: boolean
    serie_id: string
    ocorrencias_geradas: number
    data_limite_projecao: string
    proxima_competencia: string
  }> {
    const { data, error } = await db.rpc('criar_serie_fixa_rpc', {
      p_workspace_id: workspaceId,
      p_tipo: dados.tipo,
      p_descricao: dados.descricao.trim(),
      p_valor: Number(dados.valor),
      p_data_inicio: dados.data_inicio,
      p_prazo: dados.prazo,
      p_periodicidade: dados.periodicidade,
      p_quantidade_total: dados.quantidade_total ? Number(dados.quantidade_total) : null,
      p_meio_pagamento_tipo: dados.meio_pagamento_tipo,
      p_conta_origem_id: dados.conta_origem_id || null,
      p_conta_destino_id: dados.conta_destino_id || null,
      p_cartao_id: dados.cartao_id || null,
      p_categoria_id: dados.categoria_id || null,
      p_subcategoria_id: dados.subcategoria_id || null,
      p_observacao: dados.observacao || null,
      p_pago_primeira: Boolean(dados.pago_primeira),
      p_user_id: userId || null,
      // C1-parte 3c: carteira individual — só vale quando o meio for DINHEIRO
      p_meio_pagamento_id: dados.meio_pagamento_id || null,
      // D3-parte 2b: slot carteira da ponta DESTINO de transferência fixa
      // (dupla carteira↔carteira; convenção da RPC de edição)
      p_meio_pagamento_destino_id: dados.meio_pagamento_destino_id || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível criar o lançamento fixo — tente novamente; se persistir, atualize a página.',
      )
    }

    return data as any
  },

  async materializarPendentes(
    workspaceId: string,
    userId?: string,
  ): Promise<{
    sucesso: boolean
    materializados: number
    faturas_recalculadas: string[]
  }> {
    const { data, error } = await db.rpc('materializar_fixos_pendentes_rpc', {
      p_workspace_id: workspaceId,
      p_user_id: userId || null,
    })

    if (error) {
      console.warn('Erro ao materializar fixos pendentes:', error.message)
      return { sucesso: false, materializados: 0, faturas_recalculadas: [] }
    }

    return (data as any) || { sucesso: true, materializados: 0, faturas_recalculadas: [] }
  },

  async renovarProjecao(
    workspaceId: string,
    serieId: string,
    dados?: {
      novo_valor?: number
      nova_categoria_id?: string | null
    },
    userId?: string,
  ): Promise<{
    sucesso: boolean
    novo_limite: string
    novas_geradas: number
  }> {
    const { data, error } = await db.rpc('renovar_projecao_fixo_rpc', {
      p_workspace_id: workspaceId,
      p_serie_id: serieId,
      p_novo_valor: dados?.novo_valor ? Number(dados.novo_valor) : null,
      p_nova_data_base: null,
      p_nova_categoria_id: dados?.nova_categoria_id || null,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível renovar a projeção da série fixa — tente novamente; se persistir, atualize a página.',
      )
    }

    return data as any
  },

  async getSerieById(serieId: string, workspaceId: string): Promise<SerieLancamento | null> {
    const { data, error } = await db
      .from('series_lancamentos')
      .select('*')
      .eq('id', serieId)
      .eq('workspace_id', workspaceId)
      .single()

    if (error) return null
    return data as SerieLancamento
  },

  async verificarSeUltimaOcorrenciaJanela(
    lancamentoId: string,
    workspaceId: string,
  ): Promise<{
    ehUltima: boolean
    serie: SerieLancamento | null
  }> {
    const lanc = await lancamentoService.getById(lancamentoId)
    if (!lanc || !lanc.serie_id || lanc.regime !== 'fixo') {
      return { ehUltima: false, serie: null }
    }

    const serie = await this.getSerieById(lanc.serie_id, workspaceId)
    if (!serie || serie.prazo !== 'indeterminado') {
      return { ehUltima: false, serie }
    }

    // Busca se existe algum outro lançamento posterior nesta mesma série que não esteja deletado
    const { data: posteriores } = await db
      .from('lancamentos')
      .select('id')
      .eq('serie_id', lanc.serie_id)
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .gt('data', lanc.data)
      .limit(1)

    const ehUltima = !posteriores || posteriores.length === 0
    return { ehUltima, serie }
  },

  // Alias para lancamentoService.excluirFixoComEscopo para compatibilidade entre páginas
  async excluirFixoComEscopo(
    lancamentoId: string,
    workspaceId: string,
    escopo: 'este' | 'este_e_proximos' | 'todos',
    userId?: string,
  ) {
    return lancamentoService.excluirFixoComEscopo(lancamentoId, workspaceId, escopo, userId)
  },

  async obterStatusSerieFixa(
    lancamentoId: string,
    workspaceId: string,
  ): Promise<{
    encontrado: boolean
    serie_id?: string
    tem_pagas?: boolean
    competencias_pagas?: string[]
    total_nao_pagos?: number
    descricao?: string
    data_inicio?: string
    valor?: number
  }> {
    try {
      const { data, error } = await db.rpc('obter_status_serie_fixa_rpc', {
        p_workspace_id: workspaceId,
        p_lancamento_id: lancamentoId,
      })
      if (error) {
        console.warn('Erro ao obter status da série fixa:', error)
        return { encontrado: false, tem_pagas: false, competencias_pagas: [] }
      }
      return (data as any) || { encontrado: false, tem_pagas: false, competencias_pagas: [] }
    } catch (e) {
      console.warn('Exceção ao obter status da série fixa:', e)
      return { encontrado: false, tem_pagas: false, competencias_pagas: [] }
    }
  },

  // Build 2 (recorrentes): datas pagas do TRECHO (da data escolhida em diante) para o
  // bloqueio INTEIRO no ModalEscolhaEscopoSerie. Em conta: status_pagamento do
  // lançamento. Em cartão: status da FATURA da competência de cada ocorrência.
  // Centralizado aqui para as 3 páginas (Lançamentos, Cartões, Início) reutilizarem.
  async calcularBloqueioPagosTrecho(
    lancamento: {
      id: string
      serie_id?: string | null
      data: string
      status_pagamento?: string | null
      meio_pagamento_tipo?: string | null
      cartao_id?: string | null
      competencia?: string | null
    },
    workspaceId: string,
  ): Promise<{ dataAlvoPaga: boolean; datasPagasTrecho: string[] }> {
    const dataAlvo = (lancamento?.data || '').substring(0, 10)
    if (!dataAlvo || !lancamento.serie_id) {
      return { dataAlvoPaga: false, datasPagasTrecho: [] }
    }

    const { data: ocorrencias, error } = await db
      .from('lancamentos')
      .select('id, data, status_pagamento, meio_pagamento_tipo, cartao_id, competencia')
      .eq('workspace_id', workspaceId)
      .eq('serie_id', lancamento.serie_id)
      .is('deleted_at', null)
      .gte('data', dataAlvo)
      .order('data', { ascending: true })

    if (error || !ocorrencias || ocorrencias.length === 0) {
      return { dataAlvoPaga: false, datasPagasTrecho: [] }
    }

    const isCartao = (o: any) => o.meio_pagamento_tipo === 'CARTAO' || Boolean(o.cartao_id)

    // Faturas pagas por (cartao_id, competencia) — uma consulta por par distinto
    const faturasPagas = new Set<string>()
    const pares = new Set<string>()
    ocorrencias.forEach((o: any) => {
      if (isCartao(o) && o.competencia) pares.add(`${o.cartao_id}|${o.competencia}`)
    })
    await Promise.all(
      Array.from(pares).map(async (par) => {
        const [cartaoId, competencia] = par.split('|')
        try {
          const fat = await faturaService.getFatura(workspaceId, cartaoId, competencia)
          if (fat && fat.status === 'paga') faturasPagas.add(par)
        } catch {
          // fatura inexistente para o par => não bloqueia
        }
      }),
    )

    const datasPagas: string[] = []
    let dataAlvoPaga = false
    ocorrencias.forEach((o: any) => {
      const paga = isCartao(o)
        ? faturasPagas.has(`${o.cartao_id}|${o.competencia}`)
        : o.status_pagamento === 'pago'
      if (paga) {
        const d = (o.data || '').substring(0, 10)
        if (d) {
          datasPagas.push(d)
          if (d === dataAlvo) dataAlvoPaga = true
        }
      }
    })

    return { dataAlvoPaga, datasPagasTrecho: datasPagas }
  },

  // Alias para lancamentoService.alterarFixoComEscopo para compatibilidade entre páginas
  async alterarComEscopo(
    lancamentoId: string,
    workspaceId: string,
    escopo: 'todos' | 'este_e_proximos' | 'este',
    novosDados: {
      valor: number
      data: string
      descricao: string
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
      prazo?: 'indeterminado' | 'determinado' | null
      quantidade_total?: number | null
      periodicidade?: 'mensal' | 'semestral' | 'anual' | null
      meio_pagamento_tipo?: 'CONTA' | 'CARTAO' | 'DINHEIRO' | null
      conta_origem_id?: string | null
      conta_destino_id?: string | null
      cartao_id?: string | null
      pago_primeira?: boolean
      meio_pagamento_id?: string | null
    },
    userId?: string,
  ) {
    return lancamentoService.alterarFixoComEscopo(
      lancamentoId,
      workspaceId,
      escopo,
      novosDados,
      userId,
    )
  },
}

export const cartaoService = {
  async list(workspaceId: string, incluirInativos = false): Promise<any[]> {
    // Desempenho (Frente 4): Chamada única à RPC consolidada do PostgreSQL
    try {
      const { data: rpcData, error: rpcError } = await db.rpc('obter_cartoes_consolidado_rpc', {
        p_workspace_id: workspaceId,
        p_incluir_inativos: incluirInativos,
      })

      if (!rpcError && rpcData) {
        return rpcData.map((c: any) => ({
          ...c,
          limite: Number(c.limite || 0),
          fatura_atual: Number(c.fatura_atual || 0),
          total_comprometido: Number(c.total_comprometido || 0),
        }))
      }
    } catch (err) {
      console.warn('Fallback na listagem consolidada de cartões:', err)
    }

    // Fallback seguro caso a RPC falhe
    let query = db
      .from('cartoes')
      .select('*')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .order('ordem', { ascending: true, nullsFirst: false })
      .order('nome', { ascending: true })

    if (!incluirInativos) {
      query = query.eq('ativo', true)
    }

    const { data, error } = await query
    if (error) throw error

    return (data || []).map((c: any) => ({
      ...c,
      limite: Number(c.limite || 0),
      pontos_por_dolar: Number(c.pontos_por_dolar || 0),
      fatura_atual: 0,
      total_comprometido: 0,
    }))
  },

  async getById(id: string): Promise<any | null> {
    const { data, error } = await db.from('cartoes').select('*').eq('id', id).maybeSingle()
    if (error) throw error
    if (!data) return null
    return {
      ...data,
      limite: Number(data.limite || 0),
      pontos_por_dolar: Number(data.pontos_por_dolar || 0),
    }
  },

  async create(dados: {
    workspace_id: string
    nome: string
    bandeira?: string
    dia_fechamento: number
    dia_vencimento: number
    limite: number
    cor?: string
    icone?: string | null
    pontos_por_dolar?: number
    created_by?: string
  }): Promise<any> {
    const { data, error } = await db
      .from('cartoes')
      .insert({
        workspace_id: dados.workspace_id,
        nome: dados.nome.trim(),
        bandeira: dados.bandeira || 'Outro',
        dia_fechamento: Number(dados.dia_fechamento),
        dia_vencimento: Number(dados.dia_vencimento),
        limite: Number(dados.limite || 0),
        cor: dados.cor || '#4F46E5',
        icone: dados.icone || null,
        pontos_por_dolar: Number(dados.pontos_por_dolar || 0),
        ativo: true,
        created_by: dados.created_by,
      })
      .select()
      .single()

    if (error) throw error

    // Auto-criar meio de pagamento exclusivo CARTAO
    try {
      await db.from('meios_pagamento').insert({
        workspace_id: dados.workspace_id,
        tipo: 'CARTAO',
        cartao_id: data.id,
        nome: data.nome,
        ativo: true,
      })
    } catch (e) {
      console.warn('Erro ao auto-criar meio de pagamento do cartão:', e)
    }

    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'cartoes',
      entidade_id: data.id,
      acao: 'create',
      estado_posterior: data,
      created_by: dados.created_by,
    })

    return data
  },

  async update(
    id: string,
    workspaceId: string,
    updates: {
      nome?: string
      bandeira?: string
      dia_fechamento?: number
      dia_vencimento?: number
      limite?: number
      cor?: string
      icone?: string | null
      pontos_por_dolar?: number
      ativo?: boolean
    },
    userId?: string,
  ): Promise<any> {
    const anterior = await this.getById(id)

    // Se houve alteração no dia_fechamento ou dia_vencimento, invocar a RPC atualizar_fechamento_cartao_rpc
    // Ela realinha as competências de faturas abertas, bloqueando faturas pagas e recalculando tudo
    const mudouFechamento =
      updates.dia_fechamento !== undefined &&
      Number(updates.dia_fechamento) !== Number(anterior?.dia_fechamento)
    const mudouVencimento =
      updates.dia_vencimento !== undefined &&
      Number(updates.dia_vencimento) !== Number(anterior?.dia_vencimento)

    if (mudouFechamento || mudouVencimento) {
      const novoFech = updates.dia_fechamento ?? anterior?.dia_fechamento
      const novoVenc = updates.dia_vencimento ?? anterior?.dia_vencimento

      try {
        await db.rpc('atualizar_fechamento_cartao_rpc', {
          p_workspace_id: workspaceId,
          p_cartao_id: id,
          p_novo_dia_fechamento: Number(novoFech),
          p_novo_dia_vencimento: Number(novoVenc),
          p_user_id: userId || null,
        })
      } catch (rpcErr) {
        console.warn('Erro ao chamar atualizar_fechamento_cartao_rpc:', rpcErr)
      }
    }

    const { data, error } = await db
      .from('cartoes')
      .update({
        ...updates,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .select()
      .single()

    if (error) throw error

    if (updates.nome && updates.nome !== anterior?.nome) {
      await db
        .from('meios_pagamento')
        .update({ nome: updates.nome.trim() })
        .eq('cartao_id', id)
        .eq('workspace_id', workspaceId)
    }

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'cartoes',
      entidade_id: id,
      acao: 'update',
      estado_anterior: anterior,
      estado_posterior: data,
      created_by: userId,
    })

    return data
  },

  // C2-parte 2 — A exclusão do cartão é FEITA NO SERVIDOR (RPC transacional):
  // a trava de lançamentos é refeita no banco e recusa a exclusão quando
  // houver — nunca pode depender só da interface (workspaces de terceiros).
  async softDelete(id: string, workspaceId: string, userId?: string): Promise<void> {
    const { data, error } = await db.rpc('excluir_cartao_rpc', {
      p_workspace_id: workspaceId,
      p_cartao_id: id,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(error.message || 'Erro ao excluir cartão no servidor.')
    }

    const resultado = data as any
    if (resultado && resultado.sucesso === false) {
      throw new Error(resultado.mensagem || 'Cartão não pode ser excluído.')
    }
  },

  // C2-parte 2 — Checagem prévia de exclusão vem do BANCO (mesmo padrão de
  // verificar_pode_excluir_conta_rpc): {pode_excluir, motivo, total_lancamentos}.
  async verificarPodeExcluir(
    workspaceId: string,
    cartaoId: string,
  ): Promise<{ pode_excluir: boolean; motivo?: string | null; total_lancamentos: number }> {
    const { data, error } = await db.rpc('verificar_pode_excluir_cartao_rpc', {
      p_workspace_id: workspaceId,
      p_cartao_id: cartaoId,
    })
    if (error) throw error
    return data as any
  },

  // C2 — Arquivar/Desarquivar cartão (espelho da C1 em contas): inverte SOMENTE
  // o flag ativo. Faturas abertas, comprometimentos e lançamentos registrados
  // permanecem intactos; o cartão some do "Pago com" (que lista só ativos).
  async arquivar(
    id: string,
    workspaceId: string,
    arquivar: boolean,
    userId?: string,
  ): Promise<void> {
    const anterior = await this.getById(id)

    const { error } = await db
      .from('cartoes')
      .update({
        ativo: !arquivar,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)
    if (error) throw error

    // O meio de pagamento CARTAO acompanha o cartão (some do "Pago com" juntos)
    try {
      await db
        .from('meios_pagamento')
        .update({ ativo: !arquivar })
        .eq('cartao_id', id)
        .eq('workspace_id', workspaceId)
        .eq('tipo', 'CARTAO')
    } catch (e) {
      console.warn('Erro ao sincronizar meio de pagamento do cartão ao arquivar:', e)
    }

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'cartoes',
      entidade_id: id,
      acao: 'update',
      estado_anterior: anterior,
      created_by: userId,
    })
  },
}

// ----------------------------------------------------
// BUILD 1: SERVIÇO DE MEIOS DE PAGAMENTO
// ----------------------------------------------------
export const meioPagamentoService = {
  async list(workspaceId: string): Promise<any[]> {
    const { data, error } = await db
      .from('meios_pagamento')
      .select(`
        id,
        workspace_id,
        tipo,
        conta_id,
        cartao_id,
        nome,
        ativo,
        created_at,
        contas (id, nome, tipo, saldo_atual, cor, icone),
        cartoes (id, nome, bandeira, limite, cor)
      `)
      .eq('workspace_id', workspaceId)
      .order('tipo', { ascending: true })

    if (error) throw error
    return data || []
  },

  async listDinheiroComSaldo(workspaceId: string, apenasAtivos = true): Promise<any[]> {
    let query = db
      .from('meios_pagamento')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('tipo', 'DINHEIRO')
      .order('ordem', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })

    if (apenasAtivos) {
      query = query.eq('ativo', true)
    }

    const { data, error } = await query
    if (error) throw error

    const carteiras = (data || []) as Array<Record<string, any>>
    if (carteiras.length === 0) return []

    // B2.2b fix — MESMA fórmula da RPC registrar_ajuste_saldo_rpc e da Central de
    // Ajustes: saldo da carteira = valor_inicial + Σ lançamentos ATRIBUÍDOS à
    // carteira (meio_pagamento_id da carteira, pago, não excluído, não cancelado,
    // receita soma / despesa subtrai). Lançamentos DINHEIRO sem carteira
    // (meio_pagamento_id null, legado) NÃO entram em carteira nenhuma; eles
    // continuam visíveis em Lançamentos como "sem carteira".
    // afeta_resultado: TODOS os lançamentos da carteira contam (inclusive ajustes),
    // critério unificado com a Central.
    const { data: lancs, error: errLancs } = await db
      .from('lancamentos')
      .select(
        'meio_pagamento_id, meio_pagamento_destino_id, conta_origem_id, conta_destino_id, tipo, valor',
      )
      .eq('workspace_id', workspaceId)
      .eq('status_pagamento', 'pago')
      .neq('status_pagamento', 'cancelado')
      .is('deleted_at', null)
      .in('tipo', ['receita', 'despesa', 'transferencia'])
      .not('meio_pagamento_id', 'is', null)

    if (errLancs) throw errLancs

    // D3-parte 2a-ii — transferência com carteira: origem carteira (conta_origem_id
    // nulo) sai do meio_pagamento_id; destino carteira entra no meio_pagamento_id
    // (quando só o destino é carteira) ou no meio_pagamento_destino_id (quando
    // origem também é carteira).
    const somasPorCarteira: Record<string, number> = {}
    const somar = (id: string | null | undefined, delta: number) => {
      if (!id) return
      somasPorCarteira[id] = (somasPorCarteira[id] || 0) + delta
    }
    for (const l of (lancs || []) as Array<Record<string, any>>) {
      const v = Number(l.valor || 0)
      if (l.tipo === 'transferencia') {
        const origemCarteira = !l.conta_origem_id
        const destinoCarteira = !l.conta_destino_id
        if (origemCarteira && l.meio_pagamento_destino_id) {
          somar(l.meio_pagamento_id, -v)
          somar(l.meio_pagamento_destino_id, v)
        } else if (origemCarteira) {
          somar(l.meio_pagamento_id, -v)
        } else if (destinoCarteira) {
          somar(l.meio_pagamento_id, v)
        }
        continue
      }
      somar(l.meio_pagamento_id, l.tipo === 'receita' ? v : -v)
    }

    return carteiras.map((c) => ({
      ...c,
      saldo_atual:
        Math.round((Number(c.valor_inicial || 0) + (somasPorCarteira[c.id] || 0)) * 100) / 100,
    }))
  },

  async createDinheiro(
    workspaceId: string,
    nome = 'Dinheiro em Espécie',
    userId?: string,
    extras?: { valor_inicial?: number; icone?: string | null; cor?: string },
  ): Promise<any> {
    const { data, error } = await db
      .from('meios_pagamento')
      .insert({
        workspace_id: workspaceId,
        tipo: 'DINHEIRO',
        nome: nome.trim(),
        ativo: true,
        valor_inicial: extras?.valor_inicial ?? 0,
        icone: extras?.icone ?? null,
        cor: extras?.cor || '#10B981',
      })
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'meios_pagamento',
      entidade_id: data.id,
      acao: 'create',
      estado_posterior: data,
      created_by: userId,
    })

    return data
  },

  async update(
    id: string,
    workspaceId: string,
    updates: {
      nome?: string
      ativo?: boolean
      valor_inicial?: number
      icone?: string | null
      cor?: string
    },
    userId?: string,
  ): Promise<any> {
    const { data: anterior } = await db
      .from('meios_pagamento')
      .select('*')
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .single()

    const { data, error } = await db
      .from('meios_pagamento')
      .update(updates)
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'meios_pagamento',
      entidade_id: id,
      acao: 'update',
      estado_anterior: anterior,
      estado_posterior: data,
      created_by: userId,
    })

    return data
  },

  async toggleAtivo(
    id: string,
    workspaceId: string,
    ativo: boolean,
    userId?: string,
  ): Promise<any> {
    return this.update(id, workspaceId, { ativo }, userId)
  },

  // C1-parte 2 — Espelha contaService.arquivar para carteiras (meios_pagamento
  // tipo DINHEIRO): só inverte o flag ativo; nada de dados é apagado.
  async arquivar(
    id: string,
    workspaceId: string,
    arquivar: boolean = true,
    userId?: string,
  ): Promise<any> {
    return this.update(id, workspaceId, { ativo: !arquivar }, userId)
  },

  // C1-parte 2 — Conta lançamentos NÃO excluídos atribuídos à carteira
  // (meio_pagamento_id), critério único com listDinheiroComSaldo: pago, não
  // cancelado, deleted_at null. Usado na checagem "excluir só sem lançamentos".
  async contarLancamentos(workspaceId: string, meioPagamentoId: string): Promise<number> {
    const { count, error } = await db
      .from('lancamentos')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('meio_pagamento_id', meioPagamentoId)
      .is('deleted_at', null)

    if (error) throw error
    return count || 0
  },

  // C1-parte 2 — excluir carteira: só é permitido SEM lançamentos atribuídos
  // (mesma checagem de contarLancamentos). Soft delete consistente com contas.
  async softDelete(id: string, workspaceId: string, userId?: string): Promise<void> {
    const total = await this.contarLancamentos(workspaceId, id)
    if (total > 0) {
      throw new Error(
        'Essa carteira possui lançamentos registrados. Não pode ser excluída. Deseja arquivá-la?',
      )
    }

    const anterior = await db
      .from('meios_pagamento')
      .select('*')
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .single()

    const { error } = await db
      .from('meios_pagamento')
      .delete()
      .eq('id', id)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'meios_pagamento',
      entidade_id: id,
      acao: 'delete',
      estado_anterior: anterior?.data || null,
      created_by: userId,
    })
  },
}

// ----------------------------------------------------
// BUILD 1: SERVIÇO DE CATEGORIAS E SUBCATEGORIAS
// ----------------------------------------------------
export const categoriaService = {
  async listComSubcategorias(workspaceId: string, incluirArquivadas = true): Promise<any[]> {
    let qCats = db
      .from('categorias')
      .select('*')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .order('nome', { ascending: true })

    if (!incluirArquivadas) {
      qCats = qCats.eq('arquivado', false)
    }

    const { data: cats, error: errCats } = await qCats
    if (errCats) throw errCats

    let qSubs = db
      .from('subcategorias')
      .select('*')
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .order('nome', { ascending: true })

    if (!incluirArquivadas) {
      qSubs = qSubs.eq('arquivado', false)
    }

    const { data: subs, error: errSubs } = await qSubs
    if (errSubs) throw errSubs

    const subMap: Record<string, any[]> = {}
    for (const s of subs || []) {
      if (!subMap[s.categoria_id]) subMap[s.categoria_id] = []
      subMap[s.categoria_id].push(s)
    }

    return (cats || []).map((c: any) => ({
      ...c,
      subcategorias: subMap[c.id] || [],
    }))
  },

  async createCategoria(dados: {
    workspace_id: string
    nome: string
    tipo: 'despesa' | 'receita'
    cor?: string
    icone?: string
    observacao?: string
    created_by?: string
  }): Promise<any> {
    const { data, error } = await db
      .from('categorias')
      .insert({
        workspace_id: dados.workspace_id,
        nome: dados.nome.trim(),
        tipo: dados.tipo,
        cor: dados.cor || '#10B981',
        icone: dados.icone || 'tag',
        observacao: dados.observacao || null,
        ativo: true,
        arquivado: false,
        created_by: dados.created_by,
      })
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'categorias',
      entidade_id: data.id,
      acao: 'create',
      estado_posterior: data,
      created_by: dados.created_by,
    })

    return data
  },

  async updateCategoria(
    id: string,
    workspaceId: string,
    updates: {
      nome?: string
      tipo?: 'despesa' | 'receita'
      cor?: string
      icone?: string
      observacao?: string
      ativo?: boolean
      arquivado?: boolean
    },
    userId?: string,
  ): Promise<any> {
    const { data: anterior } = await db.from('categorias').select('*').eq('id', id).single()

    const { data, error } = await db
      .from('categorias')
      .update({
        ...updates,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'categorias',
      entidade_id: id,
      acao: 'update',
      estado_anterior: anterior,
      estado_posterior: data,
      created_by: userId,
    })

    return data
  },

  // Nova caixa de diálogo combinada: cria ou atualiza Categoria + Subcategoria atomicamente
  async salvarCategoriaESubcategoria(dados: {
    workspace_id: string
    categoria_id?: string | null
    subcategoria_id?: string | null
    nome_categoria: string
    nome_subcategoria: string
    tipo: 'despesa' | 'receita'
    classificacao?: string | null
    natureza?: string | null
    regularidade?: string | null
    origem_economica?: string | null
    afeta_resultado?: boolean
    cor?: string
    icone?: string
    observacao?: string | null
    created_by?: string
  }): Promise<{ categoria: any; subcategoria: any }> {
    let catObj: any = null

    // 1. Categoria: se fornecido ID existente, atualiza; senão cria ou localiza por nome
    if (dados.categoria_id) {
      const { data: catAtualizada, error: errCat } = await db
        .from('categorias')
        .update({
          nome: dados.nome_categoria.trim(),
          cor: dados.cor,
          icone: dados.icone,
          updated_at: new Date().toISOString(),
        })
        .eq('id', dados.categoria_id)
        .eq('workspace_id', dados.workspace_id)
        .select()
        .single()

      if (errCat) throw errCat
      catObj = catAtualizada
    } else {
      // Verificar se já existe categoria com esse nome e tipo
      const { data: existente } = await db
        .from('categorias')
        .select('*')
        .eq('workspace_id', dados.workspace_id)
        .eq('nome', dados.nome_categoria.trim())
        .eq('tipo', dados.tipo)
        .is('deleted_at', null)
        .maybeSingle()

      if (existente) {
        catObj = existente
      } else {
        const { data: novaCat, error: errNova } = await db
          .from('categorias')
          .insert({
            workspace_id: dados.workspace_id,
            nome: dados.nome_categoria.trim(),
            tipo: dados.tipo,
            cor: dados.cor || '#10B981',
            icone: dados.icone || 'tag',
            ativo: true,
            arquivado: false,
            created_by: dados.created_by,
          })
          .select()
          .single()

        if (errNova) throw errNova
        catObj = novaCat
      }
    }

    // 2. Subcategoria: se fornecido subcategoria_id, atualiza; senão cria
    let subObj: any = null
    const payloadSub: any = {
      workspace_id: dados.workspace_id,
      categoria_id: catObj.id,
      nome: dados.nome_subcategoria.trim(),
      cor: dados.cor,
      icone: dados.icone,
      observacao: dados.observacao || null,
      classificacao: dados.tipo === 'despesa' ? dados.classificacao : null,
      natureza: dados.tipo === 'despesa' ? dados.natureza : null,
      regularidade: dados.tipo === 'receita' ? dados.regularidade : null,
      origem_economica: dados.tipo === 'receita' ? dados.origem_economica : null,
      afeta_resultado:
        dados.tipo === 'receita'
          ? dados.afeta_resultado !== undefined
            ? dados.afeta_resultado
            : true
          : true,
      updated_at: new Date().toISOString(),
    }

    if (dados.subcategoria_id) {
      const { data: subAtualizada, error: errSub } = await db
        .from('subcategorias')
        .update(payloadSub)
        .eq('id', dados.subcategoria_id)
        .eq('workspace_id', dados.workspace_id)
        .select()
        .single()

      if (errSub) throw errSub
      subObj = subAtualizada
    } else {
      payloadSub.ativo = true
      payloadSub.arquivado = false
      payloadSub.created_by = dados.created_by

      const { data: novaSub, error: errNovaSub } = await db
        .from('subcategorias')
        .insert(payloadSub)
        .select()
        .single()

      if (errNovaSub) throw errNovaSub
      subObj = novaSub
    }

    return { categoria: catObj, subcategoria: subObj }
  },

  async createSubcategoria(dados: {
    workspace_id: string
    categoria_id: string
    nome: string
    classificacao?: string | null
    natureza?: string | null
    regularidade?: string | null
    origem_economica?: string | null
    afeta_resultado?: boolean
    cor?: string
    icone?: string
    observacao?: string | null
    created_by?: string
  }): Promise<any> {
    const { data, error } = await db
      .from('subcategorias')
      .insert({
        workspace_id: dados.workspace_id,
        categoria_id: dados.categoria_id,
        nome: dados.nome.trim(),
        classificacao: dados.classificacao || null,
        natureza: dados.natureza || null,
        regularidade: dados.regularidade || null,
        origem_economica: dados.origem_economica || null,
        afeta_resultado: dados.afeta_resultado !== undefined ? dados.afeta_resultado : true,
        cor: dados.cor || null,
        icone: dados.icone || null,
        observacao: dados.observacao || null,
        ativo: true,
        arquivado: false,
        created_by: dados.created_by,
      })
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'subcategorias',
      entidade_id: data.id,
      acao: 'create',
      estado_posterior: data,
      created_by: dados.created_by,
    })

    return data
  },

  async updateSubcategoria(
    id: string,
    workspaceId: string,
    updates: {
      nome?: string
      classificacao?: string | null
      natureza?: string | null
      regularidade?: string | null
      origem_economica?: string | null
      afeta_resultado?: boolean
      cor?: string | null
      icone?: string | null
      observacao?: string | null
      ativo?: boolean
      arquivado?: boolean
    },
    userId?: string,
  ): Promise<any> {
    const { data: anterior } = await db.from('subcategorias').select('*').eq('id', id).single()

    const { data, error } = await db
      .from('subcategorias')
      .update({
        ...updates,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'subcategorias',
      entidade_id: id,
      acao: 'update',
      estado_anterior: anterior,
      estado_posterior: data,
      created_by: userId,
    })

    return data
  },

  // Verificação e Exclusão Segura de Subcategoria com RPC atômica
  async verificarPodeExcluirSubcategoria(
    workspaceId: string,
    subcategoriaId: string,
  ): Promise<{
    sucesso: boolean
    pode_excluir: boolean
    mensagem: string
    motivo?: string
    total_lancamentos?: number
  }> {
    const { data, error } = await db.rpc('verificar_pode_excluir_subcategoria_rpc', {
      p_workspace_id: workspaceId,
      p_subcategoria_id: subcategoriaId,
    })
    if (error) throw error
    return data
  },

  async excluirSubcategoria(
    workspaceId: string,
    subcategoriaId: string,
    userId?: string,
  ): Promise<{ sucesso: boolean; bloqueado?: boolean; mensagem: string }> {
    const { data, error } = await db.rpc('excluir_subcategoria_rpc', {
      p_workspace_id: workspaceId,
      p_subcategoria_id: subcategoriaId,
      p_user_id: userId || null,
    })
    if (error) throw error
    return data
  },

  async arquivarSubcategoria(
    workspaceId: string,
    subcategoriaId: string,
    arquivar: boolean,
    userId?: string,
  ): Promise<any> {
    const { data, error } = await db.rpc('arquivar_subcategoria_rpc', {
      p_workspace_id: workspaceId,
      p_subcategoria_id: subcategoriaId,
      p_arquivar: arquivar,
      p_user_id: userId || null,
    })
    if (error) throw error
    return data
  },

  async verificarPodeExcluirCategoria(
    workspaceId: string,
    categoriaId: string,
  ): Promise<{ sucesso: boolean; pode_excluir: boolean; mensagem: string; motivo?: string }> {
    const { data, error } = await db.rpc('verificar_pode_excluir_categoria_rpc', {
      p_workspace_id: workspaceId,
      p_categoria_id: categoriaId,
    })
    if (error) throw error
    return data
  },

  async arquivarCategoria(
    workspaceId: string,
    categoriaId: string,
    arquivar: boolean,
    arquivarSubcategorias = true,
    userId?: string,
  ): Promise<any> {
    const { data, error } = await db.rpc('arquivar_categoria_rpc', {
      p_workspace_id: workspaceId,
      p_categoria_id: categoriaId,
      p_arquivar: arquivar,
      p_arquivar_subcategorias: arquivarSubcategorias,
      p_user_id: userId || null,
    })
    if (error) throw error
    return data
  },

  async semearCategoriasPadrao(workspaceId: string, userId: string): Promise<number> {
    const categoriasPadrao = [
      {
        nome: 'Alimentação',
        tipo: 'despesa',
        natureza: 'variavel',
        classificacao_gerencial: 'Custo de Vida',
        cor: '#10B981',
        icone: 'utensils',
        sub: ['Supermercado', 'Restaurantes', 'Delivery / Lanches', 'Café & Padaria'],
      },
      {
        nome: 'Moradia',
        tipo: 'despesa',
        natureza: 'fixa',
        classificacao_gerencial: 'Custo de Vida',
        cor: '#3B82F6',
        icone: 'home',
        sub: [
          'Aluguel / Condomínio',
          'Energia Elétrica',
          'Água & Saneamento',
          'Internet / TV',
          'Gás',
        ],
      },
      {
        nome: 'Transporte',
        tipo: 'despesa',
        natureza: 'variavel',
        classificacao_gerencial: 'Custo de Vida',
        cor: '#8B5CF6',
        icone: 'car',
        sub: [
          'Combustível',
          'Estacionamento & Pedágio',
          'Manutenção & Seguro',
          'Aplicativos (Uber/99)',
        ],
      },
      {
        nome: 'Saúde & Cuidados',
        tipo: 'despesa',
        natureza: 'variavel',
        classificacao_gerencial: 'Custo de Vida',
        cor: '#EC4899',
        icone: 'heart-pulse',
        sub: ['Farmácia', 'Consultas & Exames', 'Plano de Saúde', 'Academia & Cuidados'],
      },
      {
        nome: 'Educação & Desenvolvimento',
        tipo: 'despesa',
        natureza: 'fixa',
        classificacao_gerencial: 'Custo de Vida',
        cor: '#F59E0B',
        icone: 'graduation-cap',
        sub: ['Escola / Faculdade', 'Cursos & Livros', 'Material Escolar'],
      },
      {
        nome: 'Lazer & Liberdade',
        tipo: 'despesa',
        natureza: 'variavel',
        classificacao_gerencial: 'Liberdade',
        cor: '#06B6D4',
        icone: 'palmtree',
        sub: ['Viagens & Passeios', 'Cinema & Streaming', 'Hobbies', 'Presentes'],
      },
      {
        nome: 'Salário & Remuneração',
        tipo: 'receita',
        natureza: 'fixa',
        classificacao_gerencial: 'Receitas Fixas',
        cor: '#059669',
        icone: 'banknote',
        sub: ['Salário Mensal', '13º & Férias', 'Pró-labore'],
      },
      {
        nome: 'Rendimentos & Extras',
        tipo: 'receita',
        natureza: 'variavel',
        classificacao_gerencial: 'Receitas Variáveis',
        cor: '#22C55E',
        icone: 'trending-up',
        sub: ['Dividendos & Juros', 'Projetos Freelance', 'Reembolsos', 'Outras Entradas'],
      },
      {
        nome: 'Acumulação de Capital',
        tipo: 'despesa',
        natureza: 'fixa',
        classificacao_gerencial: 'Acumulação de Capital',
        cor: '#6366F1',
        icone: 'piggy-bank',
        sub: ['Aportes Ações / FIIs', 'Tesouro Direto', 'Reserva de Emergência'],
      },
    ]

    let totalCriadas = 0
    for (const item of categoriasPadrao) {
      const { data: cat, error } = await db
        .from('categorias')
        .insert({
          workspace_id: workspaceId,
          nome: item.nome,
          tipo: item.tipo,
          natureza: item.natureza,
          classificacao_gerencial: item.classificacao_gerencial,
          cor: item.cor,
          icone: item.icone,
          ativo: true,
          created_by: userId,
        })
        .select()
        .single()

      if (!error && cat) {
        totalCriadas++
        if (item.sub && item.sub.length > 0) {
          const subsToInsert = item.sub.map((subNome) => ({
            workspace_id: workspaceId,
            categoria_id: cat.id,
            nome: subNome,
            ativo: true,
            created_by: userId,
          }))
          await db.from('subcategorias').insert(subsToInsert)
        }
      }
    }

    return totalCriadas
  },
}

// ----------------------------------------------------
// BUILD 1 & BUILD 6: SERVIÇO DE ORÇAMENTOS
// ----------------------------------------------------
export const orcamentoService = {
  // Retorna o consolidado completo de orçamento da competência via RPC atômica
  async obterConsolidado(workspaceId: string, competencia: string): Promise<any> {
    const { data, error } = await db.rpc('obter_orcamento_consolidado_rpc', {
      p_workspace_id: workspaceId,
      p_competencia: competencia,
    })

    if (error) throw error
    return data
  },

  // Realiza o cálculo atômico da Meta de Poupança (10 passos do requisito 9.7)
  async calcularMetaPoupanca(
    workspaceId: string,
    competencia: string,
    subcategoriasIds?: string[],
    percentualMinimo?: number,
  ): Promise<any> {
    const { data, error } = await db.rpc('calcular_meta_poupanca_rpc', {
      p_workspace_id: workspaceId,
      p_competencia: competencia,
      p_subcategorias_ids:
        subcategoriasIds && subcategoriasIds.length > 0 ? subcategoriasIds : null,
      p_percentual_minimo: percentualMinimo ?? null,
    })
    if (error) throw error
    return data
  },

  // Grava atômica e idempotentemente a Meta e o Percentual por competência
  async gravarMetaPoupanca(dados: {
    workspace_id: string
    competencia: string
    meta_poupanca: number | null
    percentual_minimo: number
    subcategorias_selecionadas?: string[]
    user_id?: string
  }): Promise<any> {
    const { data, error } = await db.rpc('gravar_meta_poupanca_rpc', {
      p_workspace_id: dados.workspace_id,
      p_competencia: dados.competencia,
      p_meta_poupanca: dados.meta_poupanca,
      p_percentual_minimo: dados.percentual_minimo,
      p_subcategorias_selecionadas: dados.subcategorias_selecionadas
        ? (dados.subcategorias_selecionadas as any)
        : null,
      p_user_id: dados.user_id || null,
    })
    if (error) throw error
    return data
  },

  // Grava atomicamente o limite de uma subcategoria (fonte da verdade)
  async gravarLimiteSubcategoria(dados: {
    workspace_id: string
    subcategoria_id: string
    competencia: string
    limite: number
    user_id?: string
  }): Promise<any> {
    const { data, error } = await db.rpc('gravar_limite_subcategoria_rpc', {
      p_workspace_id: dados.workspace_id,
      p_subcategoria_id: dados.subcategoria_id,
      p_competencia: dados.competencia,
      p_limite: Number(dados.limite || 0),
      p_user_id: dados.user_id || null,
    })

    if (error) throw error
    return data
  },

  // Copia os limites definidos do período anterior em lote atômico
  async copiarLimitesPeriodoAnterior(dados: {
    workspace_id: string
    competencia_origem: string
    competencia_destino: string
    user_id?: string
  }): Promise<any> {
    const { data, error } = await db.rpc('copiar_limites_periodo_anterior_rpc', {
      p_workspace_id: dados.workspace_id,
      p_competencia_origem: dados.competencia_origem,
      p_competencia_destino: dados.competencia_destino,
      p_user_id: dados.user_id || null,
    })

    if (error) throw error
    return data
  },

  // Lista lançamentos detalhados do período anterior para a modal de 3 pontinhos
  async listarLancamentosPeriodoAnterior(dados: {
    workspace_id: string
    competencia: string
    categoria_id?: string | null
    subcategoria_id?: string | null
    modo?: 'anterior' | 'atual'
  }): Promise<{
    competencia_alvo?: string
    total: number
    lancamentos: any[]
  }> {
    const { data, error } = await db.rpc('listar_lancamentos_periodo_anterior_rpc', {
      p_workspace_id: dados.workspace_id,
      p_competencia: dados.competencia,
      p_categoria_id: dados.categoria_id || null,
      p_subcategoria_id: dados.subcategoria_id || null,
      p_modo: dados.modo || 'anterior',
    })

    if (error) throw error
    // A4 (TESTE CAPTURA 6) — a RPC viva retorna TABLE de linhas (não um jsonb
    // {lancamentos, total}): o front recebe um ARRAY puro. Adaptamos aqui:
    // lancamentos = as linhas; total = SOMA dos valores (a RPC já ordena por
    // data). Totais exibidos na tela não mudam de semântica.
    const linhas = (Array.isArray(data) ? data : []) as any[]
    const lancamentos = linhas.map((l, idx) => ({
      ...l,
      // Chave estável para o render quando a RPC não traz id útil.
      __ordem: idx,
    }))
    const total = lancamentos.reduce((s, l) => s + (Number(l?.valor) || 0), 0)
    return {
      competencia_alvo: (lancamentos[0] as any)?.competencia_alvo || undefined,
      total,
      lancamentos,
    }
  },

  // Compatibilidade legada (usada em ModalLancamento e Dashboard):
  async listByMes(workspaceId: string, anoMes: string): Promise<any[]> {
    try {
      const consolidado = await this.obterConsolidado(workspaceId, anoMes)
      if (consolidado?.categorias) {
        return consolidado.categorias.map((c: any) => ({
          id: c.id,
          workspace_id: workspaceId,
          categoria_id: c.id,
          ano_mes: anoMes,
          limite: Number(c.limite_definido || 0),
          consumo_atual: Number(c.valor_efetivado || 0),
          categoria: {
            id: c.id,
            nome: c.nome,
            cor: c.cor,
            icone: c.icone,
          },
        }))
      }
    } catch (e) {
      console.warn('Erro ao obter consolidado no listByMes, usando fallback:', e)
    }

    const { data: orcs, error: errOrc } = await db
      .from('orcamentos')
      .select(`
        id,
        workspace_id,
        categoria_id,
        ano_mes,
        limite,
        created_at,
        updated_at,
        categorias (
          id,
          nome,
          tipo,
          natureza,
          classificacao_gerencial,
          cor,
          icone
        )
      `)
      .eq('workspace_id', workspaceId)
      .eq('ano_mes', anoMes)

    if (errOrc) throw errOrc

    // Calcular consumo real da categoria a partir dos lançamentos da competência
    const { data: lancs } = await db
      .from('lancamentos')
      .select('categoria_id, valor, tipo')
      .eq('workspace_id', workspaceId)
      .eq('competencia', anoMes)
      .eq('tipo', 'despesa')
      .is('deleted_at', null)

    const consumoPorCat: Record<string, number> = {}
    for (const l of lancs || []) {
      if (l.categoria_id) {
        consumoPorCat[l.categoria_id] = (consumoPorCat[l.categoria_id] || 0) + Number(l.valor || 0)
      }
    }

    return (orcs || []).map((o: any) => ({
      ...o,
      limite: Number(o.limite || 0),
      consumo_atual: consumoPorCat[o.categoria_id] || 0,
    }))
  },

  async upsert(dados: {
    workspace_id: string
    categoria_id: string
    ano_mes: string
    limite: number
    created_by?: string
  }): Promise<any> {
    const { data, error } = await db
      .from('orcamentos')
      .upsert(
        {
          workspace_id: dados.workspace_id,
          categoria_id: dados.categoria_id,
          ano_mes: dados.ano_mes,
          limite: Number(dados.limite || 0),
          created_by: dados.created_by,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id,categoria_id,ano_mes' },
      )
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'orcamentos',
      entidade_id: data.id,
      acao: 'upsert',
      estado_posterior: data,
      created_by: dados.created_by,
    })

    return data
  },

  async delete(id: string, workspaceId: string, userId?: string): Promise<void> {
    const { data: anterior } = await db.from('orcamentos').select('*').eq('id', id).single()

    const { error } = await db
      .from('orcamentos')
      .delete()
      .eq('id', id)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'orcamentos',
      entidade_id: id,
      acao: 'delete',
      estado_anterior: anterior,
      created_by: userId,
    })
  },
}

// ----------------------------------------------------
// BUILD 1: SERVIÇO DE LANÇAMENTOS RÁPIDOS & CONSOLIDAÇÃO DA VISÃO GERAL
// ----------------------------------------------------
export const lancamentoRapidoService = {
  async getResumoMes(workspaceId: string, anoMes: string) {
    const { data: lancs, error } = await db
      .from('lancamentos')
      .select('id, tipo, valor, categoria_id, data, descricao, categorias(id, nome, cor, icone)')
      .eq('workspace_id', workspaceId)
      .eq('competencia', anoMes)
      .is('deleted_at', null)

    if (error) throw error

    let receitaTotal = 0
    let despesaTotal = 0
    const gastosPorCategoria: Record<string, { nome: string; cor: string; total: number }> = {}

    for (const l of lancs || []) {
      const v = Number(l.valor || 0)
      if (l.tipo === 'receita') {
        receitaTotal += v
      } else if (l.tipo === 'despesa') {
        despesaTotal += v
        const catNome = l.categorias?.nome || 'Outros'
        const catCor = l.categorias?.cor || '#64748B'
        if (!gastosPorCategoria[catNome]) {
          gastosPorCategoria[catNome] = { nome: catNome, cor: catCor, total: 0 }
        }
        gastosPorCategoria[catNome].total += v
      }
    }

    const rankingGastos = Object.values(gastosPorCategoria)
      .sort((a, b) => b.total - a.total)
      .map((g) => ({
        ...g,
        percentual: despesaTotal > 0 ? (g.total / despesaTotal) * 100 : 0,
      }))

    return {
      receitaMensal: receitaTotal,
      despesaMensal: despesaTotal,
      maioresGastos: rankingGastos,
      totalLancamentos: (lancs || []).length,
    }
  },
}

// ----------------------------------------------------
// BUILD 2: SERVIÇO DE FATURAS & PAGAMENTOS DE CARTÃO
// ----------------------------------------------------
export const faturaService = {
  // Obter competência da fatura (MÊS DO VENCIMENTO) com base na data da compra, dia de fechamento e dia de vencimento
  calcularCompetenciaCartao(dataCompra: string, diaFechamento: number, diaVencimento = 20): string {
    const dt = new Date(dataCompra + 'T12:00:00')
    const dia = dt.getDate()
    let ano = dt.getFullYear()
    let mes = dt.getMonth() + 1 // 1 a 12

    const fech = diaFechamento || 10
    const venc = diaVencimento || 20

    // Se vencimento é <= fechamento (ex: fecha 17, vence 01), o vencimento deste fechamento é no mês seguinte
    if (venc <= fech) {
      mes += 1
      if (mes > 12) {
        mes = 1
        ano += 1
      }
    }

    // Se a compra foi após o dia de fechamento, cai no ciclo seguinte (+1 mês)
    if (dia > fech) {
      mes += 1
      if (mes > 12) {
        mes = 1
        ano += 1
      }
    }

    return `${ano}-${String(mes).padStart(2, '0')}`
  },

  // Retorna a data (YYYY-MM-DD) do dia de fechamento correspondente à fatura de uma dada competência
  // Regra: se compra até o fechamento cai na competência do vencimento:
  // Se vencimento > fechamento (ex: fecha 10, vence 20): o fechamento é no MESMO ano-mês do vencimento (competência).
  // Se vencimento <= fechamento (ex: fecha 25, vence 05): o fechamento ocorre no mês ANTERIOR ao do vencimento.
  calcularDataFechamentoDaCompetencia(
    competencia: string,
    diaFechamento: number,
    diaVencimento = 20,
  ): string {
    const [anoStr, mesStr] = competencia.split('-')
    let ano = parseInt(anoStr, 10)
    let mes = parseInt(mesStr, 10) // Mês da competência (mês do vencimento da fatura)

    const fech = diaFechamento || 10
    const venc = diaVencimento || 20

    if (venc <= fech) {
      // O fechamento foi no mês anterior
      mes -= 1
      if (mes < 1) {
        mes = 12
        ano -= 1
      }
    }

    const ultDiaMes = new Date(ano, mes, 0).getDate()
    const dia = Math.min(fech, ultDiaMes)
    return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
  },

  async getFatura(workspaceId: string, cartaoId: string, competencia: string): Promise<any | null> {
    const { data, error } = await db
      .from('faturas')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .eq('competencia', competencia)
      .maybeSingle()

    if (error) throw error
    return data
  },

  // Item 2 (0.0.166): carregamento SOB DEMANDA das faturas — busca as faturas do cartão
  // em uma FAIXA de competências [compInicial..compFinal] (strings YYYY-MM comparáveis
  // lexicograficamente). Apenas escopo de busca: nenhuma semântica financeira muda.
  async listFaturasCartaoFaixa(
    workspaceId: string,
    cartaoId: string,
    compInicial: string,
    compFinal: string,
  ): Promise<any[]> {
    const { data, error } = await db
      .from('faturas')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .gte('competencia', compInicial)
      .lte('competencia', compFinal)
      .order('competencia', { ascending: true })

    if (error) throw error
    return data || []
  },

  async getOrCreateFatura(
    workspaceId: string,
    cartaoId: string,
    competencia: string,
  ): Promise<any> {
    const existente = await this.getFatura(workspaceId, cartaoId, competencia)
    if (existente) return existente

    // Buscar dados do cartão para definir datas de fechamento e vencimento
    const cartao = await cartaoService.getById(cartaoId)
    const [anoStr, mesStr] = competencia.split('-')
    const ano = parseInt(anoStr, 10)
    const mes = parseInt(mesStr, 10)

    // Ajustar dias para o mês
    const ultDiaMes = new Date(ano, mes, 0).getDate()
    const diaFech = Math.min(cartao?.dia_fechamento || 10, ultDiaMes)
    const dataFechamento = `${ano}-${String(mes).padStart(2, '0')}-${String(diaFech).padStart(2, '0')}`

    // Vencimento pode ser no mesmo mês ou seguinte dependendo da regra do cartão
    let anoVenc = ano
    let mesVenc = mes
    if (cartao?.dia_vencimento < cartao?.dia_fechamento) {
      mesVenc += 1
      if (mesVenc > 12) {
        mesVenc = 1
        anoVenc += 1
      }
    }
    const ultDiaVenc = new Date(anoVenc, mesVenc, 0).getDate()
    const diaVenc = Math.min(cartao?.dia_vencimento || 20, ultDiaVenc)
    const dataVencimento = `${anoVenc}-${String(mesVenc).padStart(2, '0')}-${String(diaVenc).padStart(2, '0')}`

    const { data, error } = await db
      .from('faturas')
      .insert({
        workspace_id: workspaceId,
        cartao_id: cartaoId,
        competencia: competencia,
        data_fechamento: dataFechamento,
        data_vencimento: dataVencimento,
        status: 'aberta',
        valor_total: 0,
      })
      .select()
      .single()

    if (error) throw error
    return data
  },

  async recalcularValorFatura(
    workspaceId: string,
    cartaoId: string,
    competencia: string,
  ): Promise<number> {
    try {
      const { data, error } = await db.rpc('recalcular_fatura_rpc', {
        p_workspace_id: workspaceId,
        p_cartao_id: cartaoId,
        p_competencia: competencia,
      })
      if (!error && data !== null && data !== undefined) {
        return Number(data)
      }
    } catch (err) {
      console.warn('Erro ao chamar recalcular_fatura_rpc, usando fallback:', err)
    }

    // Fallback legado se a RPC falhar
    await this.getOrCreateFatura(workspaceId, cartaoId, competencia)

    const { data: parcList } = await db
      .from('parcelas')
      .select('valor, lancamentos!inner(deleted_at)')
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .eq('competencia', competencia)
      .is('lancamentos.deleted_at', null)

    let totalParcelas = 0
    if (parcList && parcList.length > 0) {
      for (const p of parcList) {
        totalParcelas += Number(p.valor || 0)
      }
    }

    const { data: lancsAvulso } = await db
      .from('lancamentos')
      .select('valor, tipo, subtipo_ajuste, efeito_fatura')
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .eq('competencia', competencia)
      .eq('regime', 'unico')
      .is('deleted_at', null)

    let totalAvulso = 0
    for (const l of (lancsAvulso as any[]) || []) {
      if (l.tipo === 'despesa') totalAvulso += Number(l.valor || 0)
      else if (l.tipo === 'receita') totalAvulso -= Number(l.valor || 0)
      else if (l.tipo === 'ajuste') {
        if (l.efeito_fatura === 'aumenta') totalAvulso += Number(l.valor || 0)
        else if (l.efeito_fatura === 'reduz') totalAvulso -= Number(l.valor || 0)
      }
    }

    const total = Math.max(0, Math.round((totalParcelas + totalAvulso) * 100) / 100)

    await db
      .from('faturas')
      .update({
        valor_total: total,
        updated_at: new Date().toISOString(),
      })
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .eq('competencia', competencia)

    return total
  },

  // 0.0.169 — OTIMIZAÇÃO: resumo da fatura em UMA chamada ao banco
  // (public.resumo_fatura, SECURITY INVOKER, RLS aplicada), em vez das 6+
  // consultas sequenciais do caminho antigo. A função RPC replica EXATAMENTE
  // as regras deste service (P1 data original da compra, exclusão estrita de
  // pais parcelados, C3 do recorrente, assinatura econômica, sort único,
  // status dinâmico e exibição por UTC−4, saldo anterior transportado).
  // Em erro, fatura inexistente ou forma inesperada → fallback para o caminho
  // atual INTACTO (abaixo). Com forcarRecalculoTotal, usa direto o caminho
  // antigo (comportamento idêntico ao de hoje). Nenhuma tela muda.
  async getResumoFaturaCompetencia(
    workspaceId: string,
    cartaoId: string,
    competencia: string,
    forcarRecalculoTotal = false,
  ): Promise<{
    fatura: any
    totalCompras: number
    totalPago: number
    saldoDevedor: number
    status: 'aberta' | 'fechada' | 'paga' | 'pago_parcial'
    statusExibicao: 'Aberta' | 'Fechada' | 'Paga' | 'Pago parcial'
    isAtrasada: boolean
    saldoAnteriorTransportado: number
    totalComSaldoAnterior: number
    somaFiltrada: number
    somasPorClasse: { todas: number; avista: number; parceladas: number; fixos: number }
    itens: any[]
  }> {
    if (!forcarRecalculoTotal) {
      try {
        const { data, error } = await db.rpc('resumo_fatura', {
          p_workspace_id: workspaceId,
          p_cartao_id: cartaoId,
          p_competencia: competencia,
        })
        const r: any = data
        if (!error && r && !r.erro && r.fatura && Array.isArray(r.itens)) {
          const num = (v: any) => (v === null || v === undefined ? 0 : Number(v))
          return {
            fatura: r.fatura,
            totalCompras: num(r.total_compras),
            totalPago: num(r.total_pago),
            saldoDevedor: num(r.saldo_devedor),
            saldoAnteriorTransportado: num(r.saldo_anterior_transportado),
            totalComSaldoAnterior: num(r.total_com_saldo_anterior),
            status: r.status_dinamico,
            statusExibicao: r.status_exibicao,
            isAtrasada: !!r.is_atrasada,
            somaFiltrada: num(r.soma_filtrada),
            somasPorClasse: {
              todas: num(r.somas_por_classe?.todas),
              avista: num(r.somas_por_classe?.avista),
              parceladas: num(r.somas_por_classe?.parceladas),
              fixos: num(r.somas_por_classe?.fixos),
            },
            itens: r.itens,
          }
        }
        if (error) console.warn('resumo_fatura RPC falhou, usando fallback:', error)
        else console.warn('resumo_fatura RPC devolveu forma inesperada, usando fallback')
      } catch (e) {
        console.warn('resumo_fatura RPC indisponível, usando fallback:', e)
      }
    }
    return this.getResumoFaturaCompetenciaFallback(
      workspaceId,
      cartaoId,
      competencia,
      forcarRecalculoTotal,
    )
  },

  // Retorna os dados calculados dinamicamente de uma fatura específica
  // (total de compras, pagamentos realizados, saldo devedor e lista de itens)
  // Caminho original, mantido INTACTO como fallback da RPC única (0.0.169)
  async getResumoFaturaCompetenciaFallback(
    workspaceId: string,
    cartaoId: string,
    competencia: string,
    forcarRecalculoTotal = false,
  ): Promise<{
    fatura: any
    totalCompras: number
    totalPago: number
    saldoDevedor: number
    status: 'aberta' | 'fechada' | 'paga' | 'pago_parcial'
    statusExibicao: 'Aberta' | 'Fechada' | 'Paga' | 'Pago parcial'
    isAtrasada: boolean
    saldoAnteriorTransportado: number
    totalComSaldoAnterior: number
    somaFiltrada: number
    somasPorClasse: { todas: number; avista: number; parceladas: number; fixos: number }
    itens: any[]
  }> {
    // Garante que o valor da fatura esteja sempre sincronizado no banco
    try {
      await db.rpc('recalcular_fatura_rpc', {
        p_workspace_id: workspaceId,
        p_cartao_id: cartaoId,
        p_competencia: competencia,
      })
    } catch (e) {
      console.warn('recalcular_fatura_rpc em getResumoFaturaCompetencia:', e)
    }
    const fatura = await this.getOrCreateFatura(workspaceId, cartaoId, competencia)
    if (forcarRecalculoTotal) {
      await this.recalcularValorFatura(workspaceId, cartaoId, competencia)
    }

    // 1. Buscar parcelas da tabela 'parcelas' pertencentes a este cartão e competência
    // vinculando aos dados do lançamento original (pai)
    const { data: parcelasComp } = await db
      .from('parcelas')
      .select(`
        id,
        lancamento_id,
        numero_parcela,
        total_parcelas,
        valor,
        competencia,
        data_vencimento,
        cartao_id,
        status,
        lancamentos!inner(
          id,
          descricao,
          data,
          categoria_id,
          subcategoria_id,
          observacao,
          deleted_at,
          modalidade_saida,
          categorias (id, nome, cor, icone),
          subcategorias (id, nome)
        )
      `)
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .eq('competencia', competencia)
      .is('lancamentos.deleted_at', null)
      .order('data_vencimento', { ascending: false })

    const itensFatura: any[] = []
    let totalCompras = 0

    for (const p of parcelasComp || []) {
      const v = Number(p.valor || 0)
      totalCompras += v
      const orig = p.lancamentos as any
      // P1: a data do item é SEMPRE a data ORIGINAL da compra (lancamentos.data do pai),
      // nunca data_vencimento, created_at, data de importação ou de inclusão na fatura.
      // Ex.: compra 21/10/2026 em 12x → TODAS as 12 parcelas exibem 21/10/2026.
      const dataOriginalCompra = orig?.data || p.data_vencimento || p.competencia
      itensFatura.push({
        id: p.id,
        parcela_id: p.id,
        lancamento_id: p.lancamento_id,
        lancamento_pai_id: p.lancamento_id, // aponta para o lançamento original
        descricao: orig?.descricao || 'Despesa no Cartão',
        valor: v,
        data: dataOriginalCompra,
        data_exibicao: dataOriginalCompra,
        data_vencimento_parcela: p.data_vencimento,
        competencia: p.competencia,
        tipo: 'despesa',
        meio_pagamento_tipo: 'CARTAO',
        cartao_id: p.cartao_id,
        numero_parcela: p.numero_parcela,
        total_parcelas: p.total_parcelas,
        quantidade_parcelas: p.total_parcelas,
        classe_item: 'parcelada',
        status_pagamento: p.status || 'pendente',
        observacao: orig?.observacao,
        modalidade_saida: orig?.modalidade_saida || 'compra_propria',
        categoria_id: orig?.categoria_id,
        subcategoria_id: orig?.subcategoria_id,
        categorias: orig?.categorias,
        subcategorias: orig?.subcategorias,
      })
    }

    // 2. Buscar compras no cartão avulsas (estritamente regime = 'unico' e SEM filhos em parcelas)
    // E lançamentos recorrentes/fixos deste cartão
    // NENHUM registro de lancamentos com regime 'parcelado' ou que seja pai de parcelas pode entrar na listagem ou na soma da fatura.
    const { data: lancsCartaoComp } = await db
      .from('lancamentos')
      .select(`
        id,
        descricao,
        valor,
        data,
        competencia,
        tipo,
        regime,
        serie_id,
        natureza_previsao,
        meio_pagamento_tipo,
        cartao_id,
        conta_origem_id,
        categoria_id,
        subcategoria_id,
        numero_parcela,
        total_parcelas,
        quantidade_parcelas,
        lancamento_pai_id,
        status_pagamento,
        observacao,
        modalidade_saida,
        subtipo_ajuste,
        efeito_fatura,
        afeta_resultado,
        afeta_orcamento,
        categorias (id, nome, cor, icone),
        subcategorias (id, nome),
        parcelas:parcelas(id)
      `)
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .eq('competencia', competencia)
      .neq('regime', 'parcelado')
      .is('deleted_at', null)
      .order('data', { ascending: false })

    // Regra C3 (v0.0.97): o recorrente (fixo) SOMA no valor da fatura quando a
    // data atual >= a.data (data da recorrência da competência) — vale para
    // fatura aberta e fechada. Enquanto a.data > hoje, permanece "previsão".
    const hojeStrFmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Porto_Velho',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())

    for (const a of lancsCartaoComp || []) {
      // Se tiver parcelas filhas ou for regime parcelado, descarta estritamente (pois as cotas já estão em parcelasComp)
      const temParcelas = Array.isArray(a.parcelas) && a.parcelas.length > 0
      if (temParcelas || a.regime === 'parcelado') {
        continue
      }

      const v = Number(a.valor || 0)
      const ehRecorrenteFixo = a.regime === 'fixo' || !!a.serie_id

      if (ehRecorrenteFixo) {
        const recorrenteVenceu = String(a.data || '') <= hojeStrFmt
        if (recorrenteVenceu) {
          if (a.tipo === 'despesa') totalCompras += v
          else if (a.tipo === 'receita') totalCompras -= v
          else if (a.tipo === 'ajuste') {
            if (a.efeito_fatura === 'aumenta') totalCompras += v
            else if (a.efeito_fatura === 'reduz') totalCompras -= v
          }
        }
      } else {
        // Compra à vista normal ou ajuste (estritamente sem parcelas filhas)
        if (a.tipo === 'despesa') totalCompras += v
        else if (a.tipo === 'receita') totalCompras -= v
        else if (a.tipo === 'ajuste') {
          if (a.efeito_fatura === 'aumenta') totalCompras += v
          else if (a.efeito_fatura === 'reduz') totalCompras -= v
        }
      }

      // Remover a chave temporária de verificação antes de colocar em itensFatura
      const { parcelas: _p, ...itemLimpo } = a
      itemLimpo.data_exibicao = a.data
      // P3: classe pela ESTRUTURA REAL — 'parcelada' só nas parcelas da tabela 'parcelas';
      // ajustes e recorrentes nunca entram como compra à vista
      itemLimpo.classe_item = ehRecorrenteFixo
        ? 'recorrente'
        : a.tipo === 'ajuste'
          ? 'ajuste'
          : 'avista'
      // C3: recorrente ainda não vencido (data da recorrência no futuro)
      // permanece exibindo como "previsão" e não soma no valor da fatura
      if (ehRecorrenteFixo && String(a.data || '') > hojeStrFmt) {
        itemLimpo.natureza_previsao = true
        itemLimpo.natureza = 'previsao'
      }
      itensFatura.push(itemLimpo)
    }

    totalCompras = Math.max(0, totalCompras)

    // P2: ordenação UNIFICADA de TODA a coleção (parcelas + à vista + recorrentes + ajustes)
    // pela data ORIGINAL em um único sort — nunca ordenar grupos separadamente e concatenar.
    // Desempate estável: 1) data original, 2) descrição, 3) id apenas como critério técnico.
    // Padrão Data ↓ (mais recentes primeiro); a inversão Data ↑ é feita na tela.
    itensFatura.sort((x: any, y: any) => {
      const dx = String(x.data_exibicao || x.data || '')
      const dy = String(y.data_exibicao || y.data || '')
      if (dx !== dy) return dx < dy ? 1 : -1
      const dc = String(x.descricao || '').localeCompare(String(y.descricao || ''), 'pt-BR')
      if (dc !== 0) return dc
      return String(x.id || '').localeCompare(String(y.id || ''))
    })

    // P4: soma dos valores filtrados calculada NO SERVICE, sobre o conjunto financeiro
    // correspondente a cada filtro (não sobre o DOM renderizado). Assinatura econômica:
    // despesa/parcela soma; receita subtrai; Ajuste conforme efeito_fatura. Previsões de
    // fatura aberta entram (são exibidas). Nunca altera Total/A Pagar/comprometimento.
    const somasPorClasse = { todas: 0, avista: 0, parceladas: 0, fixos: 0 }
    for (const it of itensFatura) {
      const v = Number(it.valor || 0)
      const vs =
        it.tipo === 'receita' ? -v : it.tipo === 'ajuste' && it.efeito_fatura === 'reduz' ? -v : v
      somasPorClasse.todas += vs
      if (it.classe_item === 'parcelada') somasPorClasse.parceladas += vs
      else if (it.classe_item === 'avista') somasPorClasse.avista += vs
      // C2: soma exclusiva dos recorrentes (Fixo) — mesma assinatura econômica
      else if (it.classe_item === 'recorrente') somasPorClasse.fixos += vs
    }
    const arredondar = (n: number) => Math.round(n * 100) / 100
    somasPorClasse.todas = arredondar(somasPorClasse.todas)
    somasPorClasse.avista = arredondar(somasPorClasse.avista)
    somasPorClasse.parceladas = arredondar(somasPorClasse.parceladas)
    somasPorClasse.fixos = arredondar(somasPorClasse.fixos)

    // Buscar pagamentos realizados para esta fatura
    const { data: pags } = await db
      .from('pagamentos_fatura')
      .select('valor, status')
      .eq('workspace_id', workspaceId)
      .eq('fatura_id', fatura.id)
      .eq('status', 'efetivado')

    const totalPago = (pags || []).reduce((acc: number, p: any) => acc + Number(p.valor || 0), 0)
    const saldoDevedor = Math.max(0, totalCompras - totalPago)

    // Regra BLOCO 2 (20261104000000): pagamento parcial ≠ quitação.
    // 'pago_parcial' quando há pagamento efetivado sem cobrir o total da fatura
    // (fonte da verdade: pagamentos_fatura, espelhado em faturas.valor_pago).
    const pagoParcial = totalPago > 0 && totalPago < totalCompras
    const faturaPaga =
      (totalCompras > 0 && totalPago >= totalCompras) ||
      (fatura.status === 'paga' && saldoDevedor <= 0)

    // Determina status dinâmico: se pago integralmente, 'paga'; se pago em
    // parte, 'pago_parcial'; caso contrário, segue fatura.status
    const statusDinamico: 'aberta' | 'fechada' | 'paga' | 'pago_parcial' = faturaPaga
      ? 'paga'
      : pagoParcial
        ? 'pago_parcial'
        : fatura.status

    // Regra Build 5: Exibição deriva de data atual × fechamento/vencimento/pagamento
    // • "Aberta" = fatura cuja data atual AINDA NÃO chegou na data de fechamento;
    // • Após a data de fechamento, exibir "Fechada" — e o botão Pagar continua, pois fechada ≠ paga;
    // • Se fechada, não paga e data de vencimento já passou: tarja vermelha "Fatura atrasada"
    // Respeita fuso horário do PRD (UTC-4) para fechamento e vencimento
    const hojeStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Porto_Velho',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    let statusExibicao: 'Aberta' | 'Fechada' | 'Paga' | 'Pago parcial' = 'Aberta'
    let isAtrasada = false

    if (statusDinamico === 'paga') {
      statusExibicao = 'Paga'
    } else if (statusDinamico === 'pago_parcial') {
      // Pagamento parcial não quita: mantém tarifa de fechamento/vencimento
      statusExibicao = 'Pago parcial'
      const dataFechParcial = fatura.data_fechamento || `${competencia}-01`
      const dataVencParcial = fatura.data_vencimento || `${competencia}-28`
      if (hojeStr >= dataFechParcial && hojeStr > dataVencParcial) {
        isAtrasada = true
      }
    } else {
      const dataFech = fatura.data_fechamento || `${competencia}-01`
      const dataVenc = fatura.data_vencimento || `${competencia}-28`

      if (hojeStr >= dataFech) {
        statusExibicao = 'Fechada'
        if (hojeStr > dataVenc) {
          isAtrasada = true
        }
      } else {
        statusExibicao = 'Aberta'
      }
    }

    // Regra BLOCO 2: transporte do saldo — linha informativa com o saldo NÃO
    // pago da fatura ANTERIOR deste cartão (somada no cartão/faturas; nunca
    // gera lançamento econômico novo: as compras já foram reconhecidas).
    let saldoAnterior = 0
    try {
      const [anoComp, mesComp] = competencia.split('-').map(Number)
      const dataAnterior = new Date(Date.UTC(anoComp, mesComp - 2, 1))
      const compAnterior = `${dataAnterior.getUTCFullYear()}-${String(dataAnterior.getUTCMonth() + 1).padStart(2, '0')}`
      const { data: faturaAnterior } = await db
        .from('faturas')
        .select('valor_total, saldo_pendente')
        .eq('workspace_id', workspaceId)
        .eq('cartao_id', cartaoId)
        .eq('competencia', compAnterior)
        .maybeSingle()
      if (faturaAnterior) {
        saldoAnterior = Math.max(
          0,
          Number(faturaAnterior.saldo_pendente ?? Number(faturaAnterior.valor_total || 0)),
        )
      }
    } catch (e) {
      console.warn('Saldo da fatura anterior não carregado:', e)
    }

    return {
      fatura,
      totalCompras,
      totalPago,
      saldoDevedor,
      saldoAnteriorTransportado: saldoAnterior,
      totalComSaldoAnterior: totalCompras + saldoAnterior,
      status: statusDinamico,
      statusExibicao,
      isAtrasada,
      somaFiltrada: somasPorClasse.todas,
      somasPorClasse,
      itens: itensFatura,
    }
  },

  async listFaturasCartao(workspaceId: string, cartaoId: string): Promise<any[]> {
    const { data, error } = await db
      .from('faturas')
      .select(`
        *,
        pagamentos_fatura (valor, status)
      `)
      .eq('workspace_id', workspaceId)
      .eq('cartao_id', cartaoId)
      .order('competencia', { ascending: false })

    if (error) throw error
    return (data || []).map((f: any) => {
      const pags = (f.pagamentos_fatura || []).filter((p: any) => p.status === 'efetivado')
      const totalPagoEfetivado = pags.reduce((acc: number, p: any) => acc + Number(p.valor || 0), 0)
      const valorExibicao =
        f.status === 'paga' && totalPagoEfetivado > 0
          ? totalPagoEfetivado
          : Number(f.valor_total || 0)

      return {
        ...f,
        valor_total: valorExibicao,
        valor_pago_real: totalPagoEfetivado,
      }
    })
  },

  async getFaturasDoMes(workspaceId: string, competencia: string): Promise<any[]> {
    const { data, error } = await db
      .from('faturas')
      .select(`
        id,
        cartao_id,
        competencia,
        data_fechamento,
        data_vencimento,
        valor_total,
        status,
        cartoes (id, nome, cor, dia_vencimento, dia_fechamento)
      `)
      .eq('workspace_id', workspaceId)
      .eq('competencia', competencia)

    if (error) {
      console.warn('Erro ao listar faturas do mês:', error)
      return []
    }

    return (data || []).map((f: any) => ({
      ...f,
      valor_total: Number(f.valor_total || 0),
      cartao: f.cartoes,
    }))
  },

  async pagarFatura(dados: {
    workspace_id: string
    fatura_id: string
    conta_id: string
    valor: number
    data_pagamento: string
    userId?: string
  }): Promise<any> {
    const valorNum = Number(dados.valor)
    if (valorNum <= 0) throw new Error('Valor do pagamento deve ser maior que zero')

    // Verificação prévia no banco: se já está paga, não reexecutar
    const { data: faturaAtual } = await db
      .from('faturas')
      .select('id, status, competencia')
      .eq('id', dados.fatura_id)
      .single()

    if (faturaAtual?.status === 'paga') {
      return { sucesso: true, ja_paga: true, mensagem: 'Esta fatura já se encontra paga.' }
    }

    // Chamada à RPC atômica e idempotente no PostgreSQL
    const { data, error } = await db.rpc('pagar_fatura_rpc', {
      p_workspace_id: dados.workspace_id,
      p_fatura_id: dados.fatura_id,
      p_conta_id: dados.conta_id,
      p_valor: valorNum,
      p_data_pagamento: dados.data_pagamento,
      p_user_id: dados.userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível concluir o pagamento da fatura — verifique sua conexão e tente novamente; se persistir, atualize a página.',
      )
    }

    return data
  },

  async estornarPagamentoFatura(
    faturaId: string,
    workspaceId: string,
    userId?: string,
  ): Promise<any> {
    // Verificação prévia no banco: sem pagamento efetivado, nada a desfazer
    // (BLOCO 2: estorno coerente com pagamentos parciais — devolve exatamente
    // o valor pago, sem depender do status da fatura)
    const { data: faturaAtual } = await db
      .from('faturas')
      .select('id, status')
      .eq('id', faturaId)
      .single()

    if (!faturaAtual) {
      return { sucesso: true, ja_reaberta: true }
    }

    const { count: pagsAtivos } = await db
      .from('pagamentos_fatura')
      .select('id', { count: 'exact', head: true })
      .eq('fatura_id', faturaId)
      .eq('status', 'efetivado')
      .eq('workspace_id', workspaceId)

    if (!pagsAtivos) {
      return { sucesso: true, ja_reaberta: true }
    }

    // Chamada à RPC atômica e idempotente no PostgreSQL
    const { data, error } = await db.rpc('estornar_fatura_rpc', {
      p_workspace_id: workspaceId,
      p_fatura_id: faturaId,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível reabrir a fatura — verifique e tente novamente; se persistir, recarregue a página.',
      )
    }

    return data
  },
}

// ----------------------------------------------------
// BUILD 2: SERVIÇO PRINCIPAL DE LANÇAMENTOS
// ----------------------------------------------------
// ==========================================
// CF3 — Compromissos Financeiros (MÓDULO, somente leitura)
// Lar das parcelas: compromissos futuros de CONTA/CARTEIRA (CF2) e de CARTÃO
// (estrutura já existente em public.parcelas). O pai guarda o Valor Total;
// parcelas = previsto (design CF2 travado). Nenhuma escrita aqui — as ações
// (toggle pago, editar, excluir) chegam na CF4.
// ==========================================
export type CompromissoPai = {
  id: string
  descricao: string
  valor_total: number
  total_parcelas: number
  tipo: string
  meio_pagamento_tipo: string | null
}

export type CompromissoParcela = {
  id: string
  numero_parcela: number
  total_parcelas: number
  valor: number
  data_vencimento: string
  status: string
  competencia: string
  origem: 'CONTA_CARTEIRA' | 'CARTAO'
  pai: CompromissoPai
}

export const compromissoService = {
  // CF3-v3b-2 parte 1 — vencimento REAL da 1ª parcela gravado em public.parcelas
  // (numero_parcela = 1), lido do PAI do parcelamento conta/carteira. Serve à
  // EDIÇÃO no modal: o campo "Data de vencimento da 1ª parcela" mostra o valor
  // gravado, independente da "Data" do lançamento (nunca popular um pelo outro).
  // Sem registro (legado) devolve null e o campo fica em branco no modal.
  async obterDataVencimentoPrimeiraParcela(paiId: string): Promise<string | null> {
    const { data, error } = await db
      .from('parcelas')
      .select('data_vencimento')
      .eq('lancamento_id', paiId)
      .eq('numero_parcela', 1)
      .limit(1)

    if (error) {
      throw new Error(error.message || 'Erro ao carregar o vencimento da 1ª parcela.')
    }

    const venc = (data as Array<{ data_vencimento: string }> | null)?.[0]?.data_vencimento
    return venc ? String(venc).substring(0, 10) : null
  },

  // Lista TODAS as parcelas do workspace (RLS: is_member_of_workspace) ordenadas
  // por data de vencimento; parcelas cujo pai foi excluído são descartadas.
  async listarParcelas(workspaceId: string): Promise<CompromissoParcela[]> {
    const { data, error } = await db
      .from('parcelas')
      .select(
        `id, numero_parcela, total_parcelas, valor, data_vencimento, status, competencia, cartao_id,
         pai:lancamentos!parcelas_lancamento_id_fkey (
           id, descricao, valor, tipo, meio_pagamento_tipo, total_parcelas, quantidade_parcelas, deleted_at
         )`,
      )
      .eq('workspace_id', workspaceId)
      .order('data_vencimento', { ascending: true })
      .order('numero_parcela', { ascending: true })

    if (error) {
      throw new Error(error.message || 'Erro ao carregar os compromissos.')
    }

    return ((data as any[]) || [])
      .filter((row) => row.pai && !row.pai.deleted_at)
      .map((row) => ({
        id: row.id,
        numero_parcela: row.numero_parcela,
        total_parcelas: row.total_parcelas,
        valor: Number(row.valor),
        data_vencimento: row.data_vencimento,
        status: row.status,
        competencia: row.competencia,
        origem: row.cartao_id ? ('CARTAO' as const) : ('CONTA_CARTEIRA' as const),
        pai: {
          id: row.pai.id,
          descricao: row.pai.descricao,
          valor_total: Number(row.pai.valor),
          total_parcelas: row.pai.total_parcelas || row.total_parcelas,
          tipo: row.pai.tipo,
          meio_pagamento_tipo: row.pai.meio_pagamento_tipo,
        },
      }))
  },
}

export const lancamentoService = {
  // BUILD 5 (SAP-5 BLOCO 2): Cálculo do Regime de Competência Integral via RPC no banco
  async calcularCompetenciaIntegral(
    workspaceId: string,
    dataInicio: string,
    dataFim: string,
  ): Promise<{
    entradas_previstas: number
    saidas_previstas: number
    entradas_efetivadas: number
    saidas_efetivadas: number
    resultado_previsto: number
    resultado_efetivado: number
  }> {
    const { data, error } = await db.rpc('calcular_regime_competencia_integral_rpc', {
      p_workspace_id: workspaceId,
      p_data_inicio: dataInicio,
      p_data_fim: dataFim,
    })

    if (error) {
      console.warn('Erro ao calcular regime de competência integral via RPC:', error)
      return {
        entradas_previstas: 0,
        saidas_previstas: 0,
        entradas_efetivadas: 0,
        saidas_efetivadas: 0,
        resultado_previsto: 0,
        resultado_efetivado: 0,
      }
    }

    const res = data as any
    return {
      entradas_previstas: Number(res?.entradas_previstas || 0),
      saidas_previstas: Number(res?.saidas_previstas || 0),
      entradas_efetivadas: Number(res?.entradas_efetivadas || 0),
      saidas_efetivadas: Number(res?.saidas_efetivadas || 0),
      resultado_previsto: Number(res?.resultado_previsto || 0),
      resultado_efetivado: Number(res?.resultado_efetivado || 0),
    }
  },

  async list(
    workspaceId: string,
    filtros: {
      competencia?: string
      dataInicio?: string
      dataFim?: string
      dataEspecifica?: string
      tipo?: string
      subtipoAjuste?: string
      contaId?: string
      cartaoId?: string
      categoriaId?: string
      statusPagamento?: string
      meioPagamentoId?: string
      afetaResultado?: boolean | null
      afetaOrcamento?: boolean | null
      conciliado?: boolean | null
      busca?: string
    } = {},
  ): Promise<any[]> {
    let query = db
      .from('lancamentos')
      .select(`
        *,
        categorias (id, nome, cor, icone, tipo),
        subcategorias (id, nome, cor, icone),
        conta_origem:contas!lancamentos_conta_origem_id_fkey (id, nome, tipo, cor, icone),
        conta_destino:contas!lancamentos_conta_destino_id_fkey (id, nome, tipo, cor, icone),
        cartoes (id, nome, bandeira, limite, cor, dia_fechamento, dia_vencimento),
        series_lancamentos (id, prazo, quantidade_total, descricao)
      `)
      .eq('workspace_id', workspaceId)
      .is('deleted_at', null)
      .order('data', { ascending: true })
      .order('created_at', { ascending: true })

    // R3 (PDF seções 5, 9 e 11): a tela Lançamentos mostra SOMENTE fatos econômicos originais,
    // COM OU SEM filtro de cartão. Oculta filhos de compras parceladas (numero_parcela > 1 e
    // serie_id nulo) SEMPRE: o filtro de origem apenas restringe cartao_id dentro do conjunto de
    // lançamentos originais, nunca expande parcelas (compra parcelada = 1 linha na tela).
    // Lançamentos de séries recorrentes (serie_id is not null) NUNCA são ocultados, pois cada mês
    // é uma ocorrência válida da série.
    // CF3-v3b (homologação): o PAI do parcelado em conta/carteira (CF2, regime
    // 'parcelado') TEM que aparecer em Lançamentos, na DATA do campo "Data" — é ele
    // que impacta orçamento e resultado na Competência Integral. Ele entra AQUI
    // pelo critério numero_parcela <= 1 (o pai — cartão OU conta/carteira — é
    // criado com numero_parcela = 1). NÃO usar regime = 'parcelado' como critério
    // de inclusão: os FILHOS (parcelas 2..N) também são gravados em lancamentos com
    // regime 'parcelado' e ficariam visíveis na lista. As parcelas continuam
    // exclusas daqui: só aparecem em Compromissos Financeiros (tabela parcelas).
    query = query.or('serie_id.not.is.null,numero_parcela.is.null,numero_parcela.lte.1')
    if (filtros.dataEspecifica) {
      query = query.eq('data', filtros.dataEspecifica)
    } else {
      if (filtros.dataInicio) {
        query = query.gte('data', filtros.dataInicio)
      }
      if (filtros.dataFim) {
        query = query.lte('data', filtros.dataFim)
      }
      if (filtros.competencia && !filtros.dataInicio && !filtros.dataFim) {
        query = query.eq('competencia', filtros.competencia)
      }
    }
    if (filtros.tipo && filtros.tipo !== 'todos') {
      query = query.eq('tipo', filtros.tipo)
    }
    if (filtros.subtipoAjuste && filtros.subtipoAjuste !== 'todos') {
      query = query.eq('subtipo_ajuste', filtros.subtipoAjuste)
    }
    if (filtros.contaId && filtros.contaId !== 'todas') {
      query = query.or(
        `conta_origem_id.eq.${filtros.contaId},conta_destino_id.eq.${filtros.contaId}`,
      )
    }
    if (filtros.cartaoId && filtros.cartaoId !== 'todos') {
      query = query.eq('cartao_id', filtros.cartaoId)
    }
    // D3-parte 1d — filtro Origem por CARTEIRA (meio de pagamento tipo DINHEIRO):
    // restringe ao meio_pagamento_id, sem tocar no comportamento de contaId/cartaoId.
    if (filtros.meioPagamentoId) {
      query = query.eq('meio_pagamento_id', filtros.meioPagamentoId)
    }
    // D3-parte 3 — filtros "Afeta Resultado" / "Afeta Orçamento": .eq aplicado APENAS
    // quando o filtro não está em 'todos' (undefined/null = sem restrição), combinando
    // com os demais filtros existentes (E, não OU).
    if (filtros.afetaResultado !== undefined && filtros.afetaResultado !== null) {
      query = query.eq('afeta_resultado', filtros.afetaResultado)
    }
    if (filtros.afetaOrcamento !== undefined && filtros.afetaOrcamento !== null) {
      query = query.eq('afeta_orcamento', filtros.afetaOrcamento)
    }
    if (filtros.categoriaId && filtros.categoriaId !== 'todas') {
      query = query.eq('categoria_id', filtros.categoriaId)
    }
    if (filtros.statusPagamento && filtros.statusPagamento !== 'todos') {
      query = query.eq('status_pagamento', filtros.statusPagamento)
    }
    if (filtros.conciliado !== undefined && filtros.conciliado !== null) {
      query = query.eq('conciliado', filtros.conciliado)
    }
    if (filtros.busca && filtros.busca.trim() !== '') {
      query = query.ilike('descricao', `%${filtros.busca.trim()}%`)
    }

    const { data, error } = await query
    if (error) throw error

    // R1 (PDF seção 14): classificação estrutural ÚNICA feita na fonte (service), antes de
    // qualquer badge no React. NUNCA inferir parcelamento por quantidade_parcelas/total_parcelas —
    // séries FIXAS também carregam quantidade e não são parcelamento.
    //   pai_parcelado → regime 'parcelado' (lançamento original; valor = TOTAL da compra)
    //   fixo          → regime 'fixo' (valor = valor de CADA ocorrência)
    //   unico         → todo o resto
    // Parcela individual (filho, numero_parcela > 1 sem serie_id) nunca retorna do list.
    const classificarEstrutura = (l: any): 'pai_parcelado' | 'fixo' | 'unico' => {
      const regime = String(l?.regime || '')
      if (regime === 'parcelado') return 'pai_parcelado'
      if (regime === 'fixo') return 'fixo'
      return 'unico'
    }

    return (data || []).map((l: any) => ({
      ...l,
      valor: Number(l.valor || 0),
      categoria: l.categorias,
      subcategoria: l.subcategorias,
      conta_origem: l.conta_origem,
      conta_destino: l.conta_destino,
      cartao: l.cartoes,
      series_lancamentos: l.series_lancamentos,
      estrutura: classificarEstrutura(l),
    }))
  },

  async getById(id: string): Promise<any | null> {
    const { data, error } = await db
      .from('lancamentos')
      .select(`
        *,
        categorias (id, nome, cor, icone),
        subcategorias (id, nome),
        conta_origem:contas!lancamentos_conta_origem_id_fkey (id, nome, tipo),
        conta_destino:contas!lancamentos_conta_destino_id_fkey (id, nome, tipo),
        cartoes (id, nome, bandeira)
      `)
      .eq('id', id)
      .maybeSingle()

    if (error) throw error
    if (!data) return null
    return {
      ...data,
      valor: Number(data.valor || 0),
    }
  },

  async create(dados: {
    workspace_id: string
    tipo: 'despesa' | 'receita' | 'transferencia' | 'ajuste'
    regime?: 'unico' | 'fixo' | 'parcelado'
    data: string
    descricao: string
    valor: number
    meio_pagamento_tipo: 'CONTA' | 'CARTAO' | 'DINHEIRO'
    // C1-parte 3b — carteira individual (meios_pagamento tipo DINHEIRO)
    meio_pagamento_id?: string | null
    conta_origem_id?: string | null
    conta_destino_id?: string | null
    cartao_id?: string | null
    categoria_id?: string | null
    subcategoria_id?: string | null
    status_pagamento?: 'pago' | 'pendente'
    data_pagamento?: string | null
    observacao?: string | null
    quantidade_parcelas?: number
    created_by?: string
    modalidade_saida?:
      | 'compra_propria'
      | 'compra_compartilhada'
      | 'compra_terceiros'
      | 'emprestimo_terceiros'
      | string
    valor_proprio?: number | null
    valor_terceiros?: number | null
    afeta_resultado?: boolean | null
    afeta_orcamento?: boolean | null
    subtipo_ajuste?:
      | 'ajuste_fatura_banco'
      | 'ajuste_tecnico_sap'
      | 'ajuste_saldo_conta'
      | string
      | null
    efeito_fatura?: 'aumenta' | 'reduz' | string | null
    /** T2 — chave de idempotência (ex.: captura:sessionId:itemId). Retry com a
     * mesma chave devolve o lançamento já existente em vez de duplicar. */
    idempotency_key?: string | null
    /**
     * D3-parte 2a-i — pontas CARTEIRA da Transferência (ids de meios_pagamento
     * tipo DINHEIRO). A RPC vigente de transferência fica INTOCADA: quando não
     * há conta nas duas pontas (ex.: carteira↔carteira) o lançamento é criado
     * via insert puro, SEM movimentação de saldo. (2a-v: na EDIÇÃO estes slots
     * são gravados dentro da editar_lancamento_atomico_rpc.)
     */
    transferencia_meios_pagamento?: { origem: string | null; destino: string | null } | null
    /**
     * CF2-parte 3b-1 — vencimento da 1ª parcela do parcelado em conta/carteira
     * (design CF2: OBRIGATÓRIO). Quando informado, a criação é ROTEADA pela RPC
     * atômica criar_parcelamento_nao_cartao_rpc (pai guarda o Valor Total). Em
     * cartão, sem data ou nos demais regimes o fluxo anterior segue intocado.
     */
    data_primeira_parcela?: string | null
  }): Promise<any> {
    // T2 — IDEMPOTÊNCIA: se já existe lançamento com esta chave, devolve-o
    // SEM criar cópia (retry de importação de captura nunca duplica).
    if (dados.idempotency_key) {
      const { data: existente } = await db
        .from('lancamentos')
        .select('*')
        .eq('workspace_id', dados.workspace_id)
        .eq('idempotency_key', dados.idempotency_key)
        .is('deleted_at', null)
        .maybeSingle()
      if (existente) return existente
    }

    const valorNum = Number(dados.valor)
    if (valorNum <= 0) throw new Error('O valor do lançamento deve ser maior que zero')

    if (dados.tipo === 'ajuste') {
      if (!dados.subtipo_ajuste) {
        throw new Error('Tipo de ajuste é obrigatório.')
      }

      // D1 — Ajuste de Saldo Bancário: conciliação da conta, válida SEM cartão
      if (dados.subtipo_ajuste === 'ajuste_saldo_conta') {
        if (dados.regime && dados.regime !== 'unico') {
          throw new Error('Ajustes não podem ser recorrentes nem parcelados.')
        }
        if (!dados.conta_origem_id) {
          throw new Error('Ajuste de saldo da conta exige a conta a ser conciliada.')
        }
        dados.meio_pagamento_tipo = 'CONTA'
        dados.regime = 'unico'
        dados.cartao_id = null
      } else {
        // Ajustes de fatura: regras INTOCADAS (exigem cartão, efeito e meio CARTAO)
        if (!dados.cartao_id) {
          throw new Error('Ajustes devem ser vinculados obrigatoriamente a um cartão de crédito.')
        }
        if (!dados.efeito_fatura) {
          throw new Error('Efeito sobre a fatura é obrigatório (Aumenta ou Reduz a fatura).')
        }
        if (dados.regime && dados.regime !== 'unico') {
          throw new Error('Ajustes não podem ser recorrentes nem parcelados.')
        }
        dados.meio_pagamento_tipo = 'CARTAO'
        dados.regime = 'unico'
      }
    }

    // Normalizar dimensões de modalidades para despesas (PDF Seções 1 a 6)
    let modalidadeFinal = dados.modalidade_saida || 'compra_propria'
    let valorProprioFinal: number = valorNum
    let valorTerceirosFinal: number = 0
    let afetaResultadoFinal = true
    let afetaOrcamentoFinal = true

    if (dados.tipo === 'despesa') {
      if (modalidadeFinal === 'compra_compartilhada') {
        valorProprioFinal =
          dados.valor_proprio !== undefined && dados.valor_proprio !== null
            ? Number(dados.valor_proprio)
            : valorNum
        if (valorProprioFinal <= 0 || valorProprioFinal >= valorNum) {
          throw new Error(
            'Em compra compartilhada, o valor próprio deve ser maior que zero e menor que o valor total.',
          )
        }
        valorTerceirosFinal = Number((valorNum - valorProprioFinal).toFixed(2))
        afetaResultadoFinal = true
        afetaOrcamentoFinal = true
      } else if (modalidadeFinal === 'compra_terceiros') {
        valorProprioFinal = 0
        valorTerceirosFinal = valorNum
        afetaResultadoFinal = false
        afetaOrcamentoFinal = false
      } else if (modalidadeFinal === 'emprestimo_terceiros') {
        if (dados.meio_pagamento_tipo === 'CARTAO') {
          throw new Error('Não é permitido cartão de crédito para Empréstimo a Terceiros.')
        }
        valorProprioFinal = 0
        valorTerceirosFinal = valorNum
        afetaResultadoFinal = false
        afetaOrcamentoFinal = false
      } else {
        // compra_propria
        modalidadeFinal = 'compra_propria'
        valorProprioFinal = valorNum
        valorTerceirosFinal = 0
        afetaResultadoFinal = true
        afetaOrcamentoFinal = true
      }
    } else if (dados.tipo === 'ajuste') {
      modalidadeFinal = 'compra_propria'
      valorProprioFinal = valorNum
      valorTerceirosFinal = 0
      afetaOrcamentoFinal = false // Ajuste NUNCA afeta orçamento
      // Ajuste Banco afeta resultado; Ajuste Técnico e Ajuste de Saldo NÃO afetam resultado
      afetaResultadoFinal = dados.subtipo_ajuste === 'ajuste_fatura_banco'
    } else {
      modalidadeFinal = 'compra_propria'
      valorProprioFinal = valorNum
      valorTerceirosFinal = 0
      afetaResultadoFinal =
        dados.afeta_resultado !== undefined ? Boolean(dados.afeta_resultado) : true
      afetaOrcamentoFinal = false
    }

    const qtdParcelas = Math.max(1, Math.floor(Number(dados.quantidade_parcelas || 1)))
    // D3-parte 2b-i — parcelado passa a valer também para TRANSFERÊNCIA via
    // conta ou carteira (DINHEIRO). No cartão segue exclusivo de despesa
    // (parcelas nascem na fatura). Em conta/carteira/transferência a 1ª parcela
    // nasce conforme o toggle "Lançamento pago" e as demais pendentes.
    const ehParcelado =
      qtdParcelas > 1 && (dados.meio_pagamento_tipo === 'CARTAO' ? dados.tipo === 'despesa' : true)

    // Determinar competência base da 1ª parcela / lançamento único:
    let competenciaInicial = dados.data.substring(0, 7) // 'YYYY-MM'
    let cartaoObj: any = null
    if (dados.meio_pagamento_tipo === 'CARTAO' && dados.cartao_id) {
      cartaoObj = await cartaoService.getById(dados.cartao_id)
      if (cartaoObj) {
        competenciaInicial = faturaService.calcularCompetenciaCartao(
          dados.data,
          cartaoObj.dia_fechamento,
          cartaoObj.dia_vencimento,
        )

        // REQUISITO 2: Bloquear inclusão de novos lançamentos dentro de uma fatura paga
        const faturaExistente = await faturaService.getFatura(
          dados.workspace_id,
          dados.cartao_id,
          competenciaInicial,
        )
        if (faturaExistente && faturaExistente.status === 'paga') {
          throw new Error(
            `A fatura de ${competenciaInicial} já está com pagamento realizado. Não é permitido incluir novos lançamentos nesta fatura. Para liberar a inclusão, desfaça o pagamento da fatura de ${competenciaInicial} na tela de Cartões clicando em "Estornar Pagamento".`,
          )
        }
      }
    }

    // Se NÃO for parcelado no cartão, segue fluxo simples
    if (!ehParcelado) {
      const statusFinal =
        dados.meio_pagamento_tipo === 'CARTAO' ? 'pendente' : dados.status_pagamento || 'pago'

      const dataPagamentoFinal = statusFinal === 'pago' ? dados.data_pagamento || dados.data : null

      // D3-parte 2a-iv — slots carteira da Transferência calculados ANTES do
      // INSERT: a constraint chk_transferencia_contas é avaliada na linha já
      // criada e exige a ponta carteira preenchida no insert inicial (as pontas
      // conta sozinhas violam a constraint quando uma das pontas é carteira).
      // Slots: origem carteira → meio_pagamento_id = origem; só destino
      // carteira → meio_pagamento_id = destino; ambas → origem +
      // meio_pagamento_destino_id = destino.
      const transfMeios = dados.transferencia_meios_pagamento || null
      const ehTransferencia = dados.tipo === 'transferencia'
      const transfSlotMeioId = transfMeios
        ? transfMeios.origem || transfMeios.destino || null
        : null
      const transfSlotMeioDestinoId =
        transfMeios && transfMeios.origem && transfMeios.destino ? transfMeios.destino : null

      const { data: lanc, error } = await db
        .from('lancamentos')
        .insert({
          workspace_id: dados.workspace_id,
          tipo: dados.tipo,
          regime: dados.regime || 'unico',
          data: dados.data,
          competencia: competenciaInicial,
          descricao: dados.descricao.trim(),
          valor: valorNum,
          meio_pagamento_tipo: dados.meio_pagamento_tipo,
          // C1-parte 3b — carteira individual (null quando não vier / dinheiro genérico)
          meio_pagamento_id: ehTransferencia ? transfSlotMeioId : (dados.meio_pagamento_id ?? null),
          // D3-parte 2a-iv — slot carteira da ponta DESTINO (somente quando as
          // DUAS pontas são carteira)
          meio_pagamento_destino_id: ehTransferencia ? transfSlotMeioDestinoId : null,
          conta_origem_id: dados.conta_origem_id || null,
          conta_destino_id: dados.conta_destino_id || null,
          cartao_id: dados.cartao_id || null,
          categoria_id: dados.categoria_id || null,
          subcategoria_id: dados.subcategoria_id || null,
          status_pagamento: statusFinal,
          data_pagamento: dataPagamentoFinal,
          observacao: dados.observacao || null,
          quantidade_parcelas: 1,
          numero_parcela: 1,
          total_parcelas: 1,
          conciliado: false,
          created_by: dados.created_by,
          modalidade_saida: modalidadeFinal,
          valor_proprio: valorProprioFinal,
          valor_terceiros: valorTerceirosFinal,
          afeta_resultado: afetaResultadoFinal,
          afeta_orcamento: afetaOrcamentoFinal,
          subtipo_ajuste: dados.tipo === 'ajuste' ? dados.subtipo_ajuste : null,
          efeito_fatura: dados.tipo === 'ajuste' ? dados.efeito_fatura : null,
          // T2 — persiste a chave para o retry devolver o MESMO lançamento
          idempotency_key: dados.idempotency_key || null,
        })
        .select()
        .single()

      if (error) throw error

      // D3-parte 2a-iv — o update complementar das pontas carteira foi REMOVIDO:
      // com a constraint chk_transferencia_contas o INSERT inicial precisa nascer
      // com os slots preenchidos (calculados acima), e o update pós-insert nunca
      // chegaria a rodar.

      if (dados.meio_pagamento_tipo === 'CARTAO' && dados.cartao_id) {
        await faturaService.getOrCreateFatura(
          dados.workspace_id,
          dados.cartao_id,
          competenciaInicial,
        )
        await faturaService.recalcularValorFatura(
          dados.workspace_id,
          dados.cartao_id,
          competenciaInicial,
        )
      }

      if (statusFinal === 'pago') {
        if (dados.tipo === 'despesa' && dados.conta_origem_id) {
          const c = await contaService.getById(dados.conta_origem_id)
          if (c) {
            await db
              .from('contas')
              .update({
                saldo_atual: Number(c.saldo_atual) - valorNum,
                updated_at: new Date().toISOString(),
              })
              .eq('id', dados.conta_origem_id)

            await db.from('movimentacoes_conta').insert({
              workspace_id: dados.workspace_id,
              conta_id: dados.conta_origem_id,
              lancamento_id: lanc.id,
              tipo: 'saida',
              valor: valorNum,
              data: dados.data,
              descricao: dados.descricao,
              created_by: dados.created_by,
            })
          }
        } else if (dados.tipo === 'receita' && dados.conta_origem_id) {
          const c = await contaService.getById(dados.conta_origem_id)
          if (c) {
            await db
              .from('contas')
              .update({
                saldo_atual: Number(c.saldo_atual) + valorNum,
                updated_at: new Date().toISOString(),
              })
              .eq('id', dados.conta_origem_id)

            await db.from('movimentacoes_conta').insert({
              workspace_id: dados.workspace_id,
              conta_id: dados.conta_origem_id,
              lancamento_id: lanc.id,
              tipo: 'entrada',
              valor: valorNum,
              data: dados.data,
              descricao: dados.descricao,
              created_by: dados.created_by,
            })
          }
        } else if (
          dados.tipo === 'transferencia' &&
          dados.conta_origem_id &&
          dados.conta_destino_id
        ) {
          const cOrigem = await contaService.getById(dados.conta_origem_id)
          const cDestino = await contaService.getById(dados.conta_destino_id)
          if (cOrigem && cDestino) {
            await db
              .from('contas')
              .update({
                saldo_atual: Number(cOrigem.saldo_atual) - valorNum,
                updated_at: new Date().toISOString(),
              })
              .eq('id', dados.conta_origem_id)

            await db
              .from('contas')
              .update({
                saldo_atual: Number(cDestino.saldo_atual) + valorNum,
                updated_at: new Date().toISOString(),
              })
              .eq('id', dados.conta_destino_id)

            await db.from('movimentacoes_conta').insert([
              {
                workspace_id: dados.workspace_id,
                conta_id: dados.conta_origem_id,
                lancamento_id: lanc.id,
                tipo: 'transferencia_saida',
                valor: valorNum,
                data: dados.data,
                descricao: `Transf. saída para ${cDestino.nome}`,
                created_by: dados.created_by,
              },
              {
                workspace_id: dados.workspace_id,
                conta_id: dados.conta_destino_id,
                lancamento_id: lanc.id,
                tipo: 'transferencia_entrada',
                valor: valorNum,
                data: dados.data,
                descricao: `Transf. entrada de ${cOrigem.nome}`,
                created_by: dados.created_by,
              },
            ])
          }
        }
      }

      await auditoriaService.registrar({
        workspace_id: dados.workspace_id,
        entidade: 'lancamentos',
        entidade_id: lanc.id,
        acao: 'create',
        estado_posterior: lanc,
        created_by: dados.created_by,
      })

      return lanc
    }

    // ==========================================
    // CF2-parte 3b-1 — ROTEAMENTO DO PARCELADO CONTA/CARTEIRA:
    // com meio CONTA ou DINHEIRO (carteira) e data de vencimento da 1ª parcela,
    // a criação vai pela função client criarParcelamentoNaoCartao (RPC atômica
    // criar_parcelamento_nao_cartao_rpc: pai guarda o Valor Total, parcelas
    // geradas no banco, 1ª paga repassada). Sem data (chamadores antigos) ou em
    // CARTÃO o fluxo abaixo segue EXATAMENTE como antes — sem regressão.
    if (
      ehParcelado &&
      dados.meio_pagamento_tipo !== 'CARTAO' &&
      (dados.tipo === 'despesa' || dados.tipo === 'receita') &&
      dados.data_primeira_parcela
    ) {
      const resParc = await this.criarParcelamentoNaoCartao(
        dados.workspace_id,
        {
          tipo: dados.tipo,
          descricao: dados.descricao.trim(),
          valor_total: valorNum,
          data_primeira: dados.data_primeira_parcela,
          quantidade: qtdParcelas,
          meio_pagamento_tipo: dados.meio_pagamento_tipo as 'CONTA' | 'DINHEIRO',
          conta_id: dados.meio_pagamento_tipo === 'CONTA' ? dados.conta_origem_id || null : null,
          meio_pagamento_id:
            dados.meio_pagamento_tipo === 'DINHEIRO' ? dados.meio_pagamento_id || null : null,
          categoria_id: dados.categoria_id || null,
          subcategoria_id: dados.subcategoria_id || null,
          observacao: dados.observacao || null,
          primeira_paga: dados.status_pagamento === 'pago',
          // CF3-v3b-2 build 2 — repassa a "Data" do lançamento ao pai. Na
          // criação via modal a Data já nasce hoje (getTodayDateString, TZ
          // America/Porto_Velho); fallback idêntico se vier vazio.
          data_lancamento: dados.data || getTodayDateString(),
        },
        dados.created_by,
      )
      return { ...resParc, id: resParc.lancamento_id } as any
    }

    // ==========================================
    // PARCELAMENTO NO CARTÃO OU CONTA BANCÁRIA:
    // Suporte tanto para cartão de crédito quanto para conta bancária
    // (sem exigir especificação de boleto/Pix conforme PRD)
    // ==========================================
    if (dados.meio_pagamento_tipo !== 'CARTAO') {
      // Parcelamento em conta bancária/dinheiro: gera parcelas mensais na conta
      const valorParcelaBase = Math.floor((valorNum / qtdParcelas) * 100) / 100
      const diferencaCentavos = Math.round((valorNum - valorParcelaBase * qtdParcelas) * 100) / 100

      // D3-parte 2b-i — parcelado de TRANSFERÊNCIA: as pontas carteira seguem a
      // MESMA convenção do caminho único (mista = única carteira em
      // meio_pagamento_id — origem OU destino; dupla = origem em
      // meio_pagamento_id + destino em meio_pagamento_destino_id). Sem isso a
      // parcela nascia sem ponta e violava chk_transferencia_contas quando uma
      // das pontas é carteira.
      const transfMeiosParc = dados.transferencia_meios_pagamento || null
      const ehTransferenciaParc = dados.tipo === 'transferencia'
      const transfSlotMeioId = ehTransferenciaParc
        ? transfMeiosParc
          ? transfMeiosParc.origem || transfMeiosParc.destino || null
          : null
        : (dados.meio_pagamento_id ?? null)
      const transfSlotMeioDestinoId =
        ehTransferenciaParc && transfMeiosParc && transfMeiosParc.origem && transfMeiosParc.destino
          ? transfMeiosParc.destino
          : null

      const somarMesesData = (dataStr: string, meses: number): string => {
        const d = new Date(dataStr + 'T12:00:00Z')
        const dia = d.getUTCDate()
        const mes = d.getUTCMonth() + meses
        const ano = d.getUTCFullYear()
        const novoD = new Date(Date.UTC(ano, mes, 1))
        const maxDias = new Date(
          Date.UTC(novoD.getUTCFullYear(), novoD.getUTCMonth() + 1, 0),
        ).getUTCDate()
        novoD.setUTCDate(Math.min(dia, maxDias))
        return novoD.toISOString().split('T')[0]
      }

      // 1ª parcela
      const valorParcela1 = Number(
        (valorParcelaBase + (qtdParcelas === 1 ? diferencaCentavos : 0)).toFixed(2),
      )
      const statusParc1 = dados.status_pagamento === 'pago' ? 'pago' : 'pendente'

      const { data: lancPai, error: paiErr } = await db
        .from('lancamentos')
        .insert({
          workspace_id: dados.workspace_id,
          tipo: dados.tipo,
          regime: 'parcelado',
          data: dados.data,
          competencia: dados.data.substring(0, 7),
          descricao: `${dados.descricao.trim()} (1/${qtdParcelas})`,
          valor: valorParcela1,
          meio_pagamento_tipo: dados.meio_pagamento_tipo,
          // D3-parte 2b-i — PAI: em transferência os slots carteira seguem a
          // convenção da RPC (mista = única carteira em meio_pagamento_id;
          // dupla = origem + destino em meio_pagamento_destino_id); nos demais
          // modos segue repassando a carteira do "Pago com".
          meio_pagamento_id: transfSlotMeioId,
          // D3-parte 2a-iv/2b-i — slot carteira da ponta DESTINO (só dupla carteira)
          meio_pagamento_destino_id: transfSlotMeioDestinoId,
          conta_origem_id: dados.conta_origem_id || null,
          conta_destino_id: dados.conta_destino_id || null,
          categoria_id: dados.categoria_id || null,
          subcategoria_id: dados.subcategoria_id || null,
          status_pagamento: statusParc1,
          data_pagamento: statusParc1 === 'pago' ? dados.data : null,
          observacao: dados.observacao || null,
          quantidade_parcelas: qtdParcelas,
          numero_parcela: 1,
          total_parcelas: qtdParcelas,
          conciliado: false,
          created_by: dados.created_by,
          // T2 — persiste a chave só no PAI da série (idempotência por operação)
          idempotency_key: dados.idempotency_key || null,
        })
        .select()
        .single()

      if (paiErr) throw paiErr
      await db.from('lancamentos').update({ lancamento_pai_id: lancPai.id }).eq('id', lancPai.id)

      if (statusParc1 === 'pago') {
        // D3-parte 2b-i — TRANSFERÊNCIA: 1ª parcela paga debita a origem e
        // credita o destino (mesmo efeito do caminho único acima).
        if (dados.tipo === 'transferencia' && dados.conta_origem_id && dados.conta_destino_id) {
          const cOrigem = await contaService.getById(dados.conta_origem_id)
          const cDestino = await contaService.getById(dados.conta_destino_id)
          if (cOrigem) {
            await db
              .from('contas')
              .update({
                saldo_atual: Number(cOrigem.saldo_atual) - valorParcela1,
                updated_at: new Date().toISOString(),
              })
              .eq('id', dados.conta_origem_id)

            await db.from('movimentacoes_conta').insert({
              workspace_id: dados.workspace_id,
              conta_id: dados.conta_origem_id,
              lancamento_id: lancPai.id,
              tipo: 'transferencia_saida',
              valor: valorParcela1,
              data: dados.data,
              descricao: `${dados.descricao} (1/${qtdParcelas})`,
              created_by: dados.created_by,
            })
          }
          if (cDestino) {
            await db
              .from('contas')
              .update({
                saldo_atual: Number(cDestino.saldo_atual) + valorParcela1,
                updated_at: new Date().toISOString(),
              })
              .eq('id', dados.conta_destino_id)

            await db.from('movimentacoes_conta').insert({
              workspace_id: dados.workspace_id,
              conta_id: dados.conta_destino_id,
              lancamento_id: lancPai.id,
              tipo: 'transferencia_entrada',
              valor: valorParcela1,
              data: dados.data,
              descricao: `${dados.descricao} (1/${qtdParcelas})`,
              created_by: dados.created_by,
            })
          }
        } else if (
          dados.conta_origem_id &&
          (dados.tipo === 'despesa' || dados.tipo === 'receita')
        ) {
          // Despesa/Receita: 1ª parcela paga move a conta (comportamento da 2b)
          const c = await contaService.getById(dados.conta_origem_id)
          if (c) {
            const delta = dados.tipo === 'despesa' ? -valorParcela1 : valorParcela1
            await db
              .from('contas')
              .update({
                saldo_atual: Number(c.saldo_atual) + delta,
                updated_at: new Date().toISOString(),
              })
              .eq('id', dados.conta_origem_id)

            await db.from('movimentacoes_conta').insert({
              workspace_id: dados.workspace_id,
              conta_id: dados.conta_origem_id,
              lancamento_id: lancPai.id,
              tipo: dados.tipo === 'despesa' ? 'saida' : 'entrada',
              valor: valorParcela1,
              data: dados.data,
              descricao: `${dados.descricao} (1/${qtdParcelas})`,
              created_by: dados.created_by,
            })
          }
        }
      }

      // Parcelas 2 a N (sempre pendentes até ação do usuário)
      for (let p = 2; p <= qtdParcelas; p++) {
        const dataParc = somarMesesData(dados.data, p - 1)
        const compParc = dataParc.substring(0, 7)
        const valorDestaParcela =
          p === qtdParcelas
            ? Number((valorParcelaBase + diferencaCentavos).toFixed(2))
            : valorParcelaBase

        await db.from('lancamentos').insert({
          workspace_id: dados.workspace_id,
          tipo: dados.tipo,
          regime: 'parcelado',
          data: dataParc,
          competencia: compParc,
          descricao: `${dados.descricao.trim()} (${p}/${qtdParcelas})`,
          valor: valorDestaParcela,
          meio_pagamento_tipo: dados.meio_pagamento_tipo,
          // D3-parte 2b-i — FILHAS: mesmos slots carteira da 1ª parcela
          meio_pagamento_id: transfSlotMeioId,
          meio_pagamento_destino_id: transfSlotMeioDestinoId,
          conta_origem_id: dados.conta_origem_id || null,
          conta_destino_id: dados.conta_destino_id || null,
          categoria_id: dados.categoria_id || null,
          subcategoria_id: dados.subcategoria_id || null,
          status_pagamento: 'pendente',
          observacao: dados.observacao || null,
          quantidade_parcelas: qtdParcelas,
          numero_parcela: p,
          total_parcelas: qtdParcelas,
          lancamento_pai_id: lancPai.id,
          conciliado: false,
          created_by: dados.created_by,
        })
      }

      await auditoriaService.registrar({
        workspace_id: dados.workspace_id,
        entidade: 'lancamentos',
        entidade_id: lancPai.id,
        acao: 'create_bank_installment_series',
        estado_posterior: {
          pai_id: lancPai.id,
          total_parcelas: qtdParcelas,
          valor_total: valorNum,
        },
        created_by: dados.created_by,
      })

      return lancPai
    }

    const valorParcelaBase = Math.floor((valorNum / qtdParcelas) * 100) / 100
    const diferencaCentavos = Math.round((valorNum - valorParcelaBase * qtdParcelas) * 100) / 100

    // Função auxiliar para somar meses a uma competência YYYY-MM
    const somarMesesCompetencia = (comp: string, meses: number): string => {
      const [anoStr, mesStr] = comp.split('-')
      let a = parseInt(anoStr, 10)
      let m = parseInt(mesStr, 10) + meses
      while (m > 12) {
        m -= 12
        a += 1
      }
      return `${a}-${String(m).padStart(2, '0')}`
    }

    // 1. Cria o lançamento original da despesa guardando o VALOR TOTAL (ex: R$400,00)
    // Conforme PRD / Frente 4: o lançamento original guarda o total e a quantidade de parcelas.
    const { data: lancPai, error: paiErr } = await db
      .from('lancamentos')
      .insert({
        workspace_id: dados.workspace_id,
        tipo: 'despesa',
        regime: 'parcelado',
        data: dados.data,
        competencia: competenciaInicial,
        descricao: dados.descricao.trim(),
        valor: valorNum, // Valor total do lançamento original
        meio_pagamento_tipo: 'CARTAO',
        cartao_id: dados.cartao_id,
        // C1-parte 3b — parcelamento em cartão: repassa a carteira ao PAI (se vier)
        meio_pagamento_id: dados.meio_pagamento_id ?? null,
        categoria_id: dados.categoria_id || null,
        subcategoria_id: dados.subcategoria_id || null,
        status_pagamento: 'pendente',
        observacao: dados.observacao || null,
        quantidade_parcelas: qtdParcelas,
        numero_parcela: 1,
        total_parcelas: qtdParcelas,
        conciliado: false,
        created_by: dados.created_by,
        modalidade_saida: modalidadeFinal,
        valor_proprio: valorProprioFinal,
        valor_terceiros: valorTerceirosFinal,
        afeta_resultado: afetaResultadoFinal,
        afeta_orcamento: afetaOrcamentoFinal,
        // T2 — persiste a chave só no PAI da série (idempotência por operação)
        idempotency_key: dados.idempotency_key || null,
      })
      .select()
      .single()

    if (paiErr) throw paiErr

    // Vincula o original a si mesmo como raiz
    await db.from('lancamentos').update({ lancamento_pai_id: lancPai.id }).eq('id', lancPai.id)

    const valorParcela1 = Number(
      (valorParcelaBase + (qtdParcelas === 1 ? diferencaCentavos : 0)).toFixed(2),
    )

    // Cria a 1ª parcela na tabela parcelas referenciando o lançamento original (pai)
    await db.from('parcelas').insert({
      workspace_id: dados.workspace_id,
      lancamento_id: lancPai.id,
      numero_parcela: 1,
      total_parcelas: qtdParcelas,
      valor: valorParcela1,
      competencia: competenciaInicial,
      data_vencimento: dados.data,
      cartao_id: dados.cartao_id,
      status: 'pendente',
    })

    const competenciasAfetadas = new Set<string>([competenciaInicial])

    // Cria as parcelas 2 a N como lançamentos filhos e na tabela parcelas
    for (let p = 2; p <= qtdParcelas; p++) {
      const compParcela = somarMesesCompetencia(competenciaInicial, p - 1)
      competenciasAfetadas.add(compParcela)

      const valorDestaParcela =
        p === qtdParcelas
          ? Number((valorParcelaBase + diferencaCentavos).toFixed(2))
          : valorParcelaBase

      const { data: lancFilho } = await db
        .from('lancamentos')
        .insert({
          workspace_id: dados.workspace_id,
          tipo: 'despesa',
          regime: 'parcelado',
          data: dados.data,
          competencia: compParcela,
          descricao: `${dados.descricao.trim()} (${p}/${qtdParcelas})`,
          valor: valorDestaParcela,
          meio_pagamento_tipo: 'CARTAO',
          cartao_id: dados.cartao_id,
          // C1-parte 3b — parcelamento em cartão: repassa a carteira aos FILHOS
          meio_pagamento_id: dados.meio_pagamento_id ?? null,
          categoria_id: dados.categoria_id || null,
          subcategoria_id: dados.subcategoria_id || null,
          status_pagamento: 'pendente',
          observacao: dados.observacao || null,
          quantidade_parcelas: qtdParcelas,
          numero_parcela: p,
          total_parcelas: qtdParcelas,
          lancamento_pai_id: lancPai.id,
          conciliado: false,
          created_by: dados.created_by,
        })
        .select()
        .single()

      await db.from('parcelas').insert({
        workspace_id: dados.workspace_id,
        lancamento_id: lancPai.id,
        numero_parcela: p,
        total_parcelas: qtdParcelas,
        valor: valorDestaParcela,
        competencia: compParcela,
        data_vencimento: dados.data,
        cartao_id: dados.cartao_id,
        status: 'pendente',
      })
    }

    // Recalcular faturas de cada competência afetada
    if (dados.cartao_id) {
      for (const comp of Array.from(competenciasAfetadas)) {
        await faturaService.getOrCreateFatura(dados.workspace_id, dados.cartao_id, comp)
        await faturaService.recalcularValorFatura(dados.workspace_id, dados.cartao_id, comp)
      }
    }

    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'lancamentos',
      entidade_id: lancPai.id,
      acao: 'create_installment_series',
      estado_posterior: {
        pai_id: lancPai.id,
        total_parcelas: qtdParcelas,
        valor_total: valorNum,
        competencia_inicial: competenciaInicial,
      },
      created_by: dados.created_by,
    })

    return lancPai
  },

  // Retorna todas as parcelas pertencentes à série do lançamento informado
  async getSerieParcelas(lancamentoId: string, workspaceId: string): Promise<any[]> {
    const lanc = await this.getById(lancamentoId)
    if (!lanc) return []

    const paiId = lanc.lancamento_pai_id || lanc.id

    const { data, error } = await db
      .from('lancamentos')
      .select('*')
      .eq('workspace_id', workspaceId)
      .or(`id.eq.${paiId},lancamento_pai_id.eq.${paiId}`)
      .is('deleted_at', null)
      .order('numero_parcela', { ascending: true })

    if (error) throw error
    return data || []
  },

  // Excluir com escopo: 'este' | 'este_e_proximos' | 'todos'
  async deleteComEscopo(
    lancamentoId: string,
    workspaceId: string,
    escopo: 'este' | 'este_e_proximos' | 'todos',
    userId?: string,
  ): Promise<{ excluidos: number; faturasRecalculadas: string[] }> {
    const atual = await this.getById(lancamentoId)
    if (!atual) throw new Error('Lançamento não encontrado')

    // D2.1/PARTE A (nova regra) — Ajuste de Saldo (Bancário OU Carteira) NÃO tem
    // estorno: Excluir retira SÓ o efeito daquele ajuste do saldo (RPC atômica,
    // soft delete — uma lógica só para lista e histórico). CF1: a MESMA RPC tem
    // ramo de conta e ramo de carteira (receita/despesa com meio_pagamento_id —
    // soft delete; o saldo derivado da carteira volta ao valor anterior).
    if (atual.subtipo_ajuste === 'ajuste_saldo_conta') {
      const { data, error } = await db.rpc('excluir_ajuste_saldo_rpc', {
        p_workspace_id: workspaceId,
        p_lancamento_id: lancamentoId,
        p_user_id: userId || null,
      })
      if (error) {
        throw new Error(
          error.message || 'Falha ao excluir o ajuste de saldo — o lançamento permanece na lista.',
        )
      }
      const res = (data || {}) as Record<string, unknown>
      if (res.sucesso === false) {
        throw new Error(String(res.mensagem || 'Falha ao excluir o ajuste de saldo.'))
      }
      return { excluidos: 1, faturasRecalculadas: [] }
    }

    // Frente 4: Se for compra parcelada em cartão, operar SEMPRE sobre o original e excluir atomicamente via RPC
    const ehParceladoCartao =
      atual.meio_pagamento_tipo === 'CARTAO' &&
      (atual.regime === 'parcelado' ||
        (atual.total_parcelas || 1) > 1 ||
        Boolean(atual.lancamento_pai_id))

    if (ehParceladoCartao) {
      const paiId = atual.lancamento_pai_id || atual.id
      const res = await this.excluirCompraParcelada(workspaceId, paiId, userId)
      return {
        excluidos: 1,
        faturasRecalculadas: (res as any)?.faturas_recalculadas || [],
      }
    }

    const serieCompleta = await this.getSerieParcelas(lancamentoId, workspaceId)
    const ehSerie = serieCompleta.length > 1

    let alvos: any[] = []
    if (!ehSerie || escopo === 'este') {
      alvos = [atual]
    } else if (escopo === 'todos') {
      alvos = serieCompleta
    } else if (escopo === 'este_e_proximos') {
      const numAtual = atual.numero_parcela || 1
      alvos = serieCompleta.filter((l) => (l.numero_parcela || 1) >= numAtual)
    }

    // Validação de faturas pagas: se alguma parcela alvo estiver em fatura paga, bloqueia
    for (const l of alvos) {
      if (l.cartao_id && l.competencia) {
        const fatura = await faturaService.getFatura(workspaceId, l.cartao_id, l.competencia)
        if (fatura && fatura.status === 'paga') {
          throw new Error(
            `A fatura de ${fatura.competencia} já está paga e contém a parcela (${l.numero_parcela || 1}/${l.total_parcelas || 1}). Para excluir este lançamento, desfaça o pagamento da fatura de ${fatura.competencia} na tela de Cartões.`,
          )
        }
      }
    }

    // Se o lançamento pertencer a uma compra parcelada, também busca parcelas na tabela parcelas para verificar se há fatura paga
    const paiIdPrincipal = atual.lancamento_pai_id || atual.id
    const { data: parcelasExistentes } = await db
      .from('parcelas')
      .select('competencia, numero_parcela, total_parcelas, cartao_id')
      .eq('lancamento_id', paiIdPrincipal)

    for (const p of parcelasExistentes || []) {
      if (p.cartao_id && p.competencia) {
        const fatura = await faturaService.getFatura(workspaceId, p.cartao_id, p.competencia)
        if (fatura && fatura.status === 'paga') {
          throw new Error(
            `A fatura de ${fatura.competencia} já está paga e contém a parcela (${p.numero_parcela}/${p.total_parcelas}). Para excluir este lançamento, desfaça o pagamento da fatura de ${fatura.competencia} na tela de Cartões.`,
          )
        }
      }
    }

    // Coletar faturas afetadas para recálculo posterior
    const faturasParaRecalcular = new Map<string, string>() // competencia -> cartao_id
    const idsAlvo = alvos.map((l) => l.id)

    for (const l of alvos) {
      if (l.cartao_id && l.competencia) {
        faturasParaRecalcular.set(l.competencia, l.cartao_id)
      }
      // Reverter saldos de conta se estava pago (fora de cartão)
      if (l.status_pagamento === 'pago') {
        if (l.tipo === 'transferencia') {
          // Reverte saldos de transferência atomicamente e com idempotência garantida
          await db.rpc('restaurar_saldo_transferencia_rpc', {
            p_workspace_id: workspaceId,
            p_lancamento_id: l.id,
          })
        } else {
          // Reverte saldos via RPC atômica idempotente
          await db.rpc('toggle_pago_lancamento_rpc', {
            p_workspace_id: workspaceId,
            p_lancamento_id: l.id,
            p_pago: false,
            p_user_id: userId || null,
          })
        }
        await db.from('movimentacoes_conta').delete().eq('lancamento_id', l.id)
      }
    }

    // Efetuar soft delete nos alvos
    const { error: delErr } = await db
      .from('lancamentos')
      .update({
        deleted_at: new Date().toISOString(),
        status_pagamento: 'cancelado',
        updated_at: new Date().toISOString(),
      })
      .in('id', idsAlvo)
      .eq('workspace_id', workspaceId)

    if (delErr) throw delErr

    // Limpar tabela parcelas vinculadas ao lançamento pai / original e aos alvos
    const paiIds = Array.from(new Set([paiIdPrincipal, ...idsAlvo]))
    await db.from('parcelas').delete().in('lancamento_id', paiIds)

    // Recalcular TODAS as faturas implicadas
    const recalcs: string[] = []
    for (const [comp, cartaoId] of faturasParaRecalcular.entries()) {
      await faturaService.recalcularValorFatura(workspaceId, cartaoId, comp)
      recalcs.push(comp)
    }

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'lancamentos',
      entidade_id: lancamentoId,
      acao: 'delete_with_scope',
      estado_posterior: {
        escopo,
        alvos_excluidos: idsAlvo.length,
        faturas_recalculadas: recalcs,
      },
      created_by: userId,
    })

    return { excluidos: idsAlvo.length, faturasRecalculadas: recalcs }
  },

  // Frente 4: Regeneração atômica de compra parcelada de cartão via RPC
  async regenerarCompraParcelada(
    workspaceId: string,
    lancamentoId: string,
    dados: {
      valor: number
      data: string
      quantidade_parcelas: number
      descricao: string
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
      cartao_id?: string | null
      valor_proprio?: number | null
      valor_terceiros?: number | null
      modalidade_saida?: string | null
    },
    userId?: string,
  ): Promise<any> {
    // Sobrecarga canônica de 13 argumentos no Postgres
    const { data, error } = await db.rpc('regenerar_parcelas_lancamento', {
      p_workspace_id: workspaceId,
      p_lancamento_id: lancamentoId,
      p_novo_valor: dados.valor,
      p_nova_data: dados.data,
      p_nova_quantidade_parcelas: dados.quantidade_parcelas,
      p_nova_descricao: dados.descricao,
      p_categoria_id: dados.categoria_id || null,
      p_subcategoria_id: dados.subcategoria_id || null,
      p_novo_cartao_id: dados.cartao_id || null,
      p_nova_observacao: dados.observacao || null,
      p_novo_valor_proprio:
        dados.valor_proprio !== undefined && dados.valor_proprio !== null
          ? Number(dados.valor_proprio)
          : null,
      p_novo_valor_terceiros:
        dados.valor_terceiros !== undefined && dados.valor_terceiros !== null
          ? Number(dados.valor_terceiros)
          : null,
      p_modalidade_saida: dados.modalidade_saida || null,
    })

    if (error) {
      throw new Error(error.message || 'Falha ao regenerar parcelas')
    }

    return data
  },

  // Frente 4: Exclusão atômica de compra parcelada de cartão via RPC
  async excluirCompraParcelada(
    workspaceId: string,
    lancamentoId: string,
    userId?: string,
  ): Promise<any> {
    const { data, error } = await db.rpc('excluir_lancamento_parcelado_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: lancamentoId,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(error.message || 'Falha ao excluir compra parcelada')
    }

    return data
  },

  // ==========================================
  // CF2 — Compromissos Financeiros NÃO-CARTÃO (Conta Movimento / Carteira)
  // Parcelas = previsto; a efetivação nasce só no pagamento:
  //   • CARTEIRA (DINHEIRO): lançamento idempotente (idempotency_key 'cf2:parcela:<pai>:<n>').
  //     O saldo da carteira é derivado — nunca persistido aqui.
  //   • CONTA: movimentacoes_conta + saldo persistido (contas.saldo_atual).
  // O PAI guarda o Valor Total e as RPCs do banco validam tudo (vencimento da
  // 1ª parcela obrigatório, quantidade 2–240, bloqueio de CARTAO etc.).
  // Parcelado de CARTÃO continua 100% nos fluxos existentes (regenerar/excluir).
  // ==========================================

  // CF2 — Criação de parcelamento em CONTA MOVIMENTO ou CARTEIRA via RPC atômica.
  // O pai nasce com o Valor Total; cada parcela é gerada no banco (base + ajuste
  // de centavos na última). Se primeiraPaga, a 1ª parcela é efetivada pela
  // ÚNICA via (efetivar_pagamento_parcela_rpc — idempotente).
  async criarParcelamentoNaoCartao(
    workspaceId: string,
    dados: {
      tipo: 'despesa' | 'receita'
      descricao: string
      valor_total: number
      data_primeira: string // OBRIGATÓRIA — vencimento da 1ª parcela (design CF2)
      quantidade: number // entre 2 e 240 (validado na RPC)
      meio_pagamento_tipo: 'CONTA' | 'DINHEIRO'
      conta_id?: string | null // obrigatório quando CONTA
      meio_pagamento_id?: string | null // obrigatório quando DINHEIRO
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
      primeira_paga?: boolean
      // CF3-v3b-2 build 2 — "Data" do lançamento/pai, desacoplada do vencimento
      // da 1ª parcela. Ausente/NULL mantém o comportamento antigo da RPC
      // (fallback = vencimento da 1ª) — modoCaptura segue intocado.
      data_lancamento?: string | null
    },
    userId?: string,
  ): Promise<{
    sucesso: boolean
    lancamento_id: string
    parcelas: Array<{
      numero_parcela: number
      valor: number
      data_vencimento: string
    }>
  }> {
    const { data, error } = await db.rpc('criar_parcelamento_nao_cartao_rpc', {
      p_workspace_id: workspaceId,
      p_tipo: dados.tipo,
      p_descricao: dados.descricao,
      p_valor_total: Number(dados.valor_total),
      p_data_primeira: dados.data_primeira,
      p_quantidade: Number(dados.quantidade),
      p_meio_pagamento_tipo: dados.meio_pagamento_tipo,
      p_conta_id: dados.meio_pagamento_tipo === 'CONTA' ? dados.conta_id || null : null,
      p_meio_pagamento_id:
        dados.meio_pagamento_tipo === 'DINHEIRO' ? dados.meio_pagamento_id || null : null,
      p_categoria_id: dados.categoria_id || null,
      p_subcategoria_id: dados.subcategoria_id || null,
      p_observacao: dados.observacao || null,
      p_primeira_paga: Boolean(dados.primeira_paga),
      // CF3-v3b-2 build 2 — pai nasce com a "Data" do lançamento (no modal:
      // hoje, TZ Manaus via getTodayDateString) e competência derivada.
      p_data_lancamento: dados.data_lancamento || null,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível criar o parcelamento — verifique os dados e tente novamente.',
      )
    }

    const res = (data || {}) as Record<string, unknown>
    if (res.sucesso === false) {
      throw new Error(String(res.mensagem || 'Falha ao criar o parcelamento.'))
    }

    return {
      sucesso: true,
      lancamento_id: String(res.lancamento_id || ''),
      parcelas: Array.isArray(res.parcelas)
        ? (res.parcelas as Array<{
            numero_parcela: number
            valor: number
            data_vencimento: string
          }>)
        : [],
    }
  },

  // CF3-v3b-2 build 2 — Edita o parcelado conta/carteira via RPC atômica
  // editar_parcelamento_nao_cartao_rpc. p_nova_data_lancamento repassa a nova
  // "Data" do pai (desacoplada do vencimento da 1ª); sem ela o pai mantém a
  // Data gravada. Vencimento/valor/quantidade não informados seguem os dados
  // já gravados no pai.
  async editarParcelamentoNaoCartao(
    workspaceId: string,
    paiId: string,
    dados: {
      descricao?: string
      valor_total?: number
      data_primeira?: string
      quantidade?: number
      data_lancamento?: string | null
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
    },
    userId?: string,
  ): Promise<{ sucesso: boolean }> {
    const pai = await this.getById(paiId)
    if (!pai) throw new Error('Lançamento pai do parcelamento não encontrado')

    const descBase = (dados.descricao ?? (pai.descricao || ''))
      .replace(/\s*\(\d+\/\d+\)$/, '')
      .trim()
    const valorTotal =
      dados.valor_total !== undefined ? Number(dados.valor_total) : Number(pai.valor || 0)
    const dataPrimeira =
      dados.data_primeira || (pai as any).data_primeira_parcela?.substring(0, 10) || pai.data
    const quantidade =
      dados.quantidade !== undefined
        ? Number(dados.quantidade)
        : Number(pai.total_parcelas || pai.quantidade_parcelas || 1)

    const { data, error } = await db.rpc('editar_parcelamento_nao_cartao_rpc', {
      p_workspace_id: workspaceId,
      p_pai_id: paiId,
      p_descricao: descBase,
      p_novo_valor_total: valorTotal,
      p_nova_data_primeira: dataPrimeira,
      p_nova_quantidade: quantidade,
      p_nova_data_lancamento: dados.data_lancamento || null,
      p_categoria_id:
        dados.categoria_id !== undefined ? dados.categoria_id || null : pai.categoria_id || null,
      p_subcategoria_id:
        dados.subcategoria_id !== undefined
          ? dados.subcategoria_id || null
          : pai.subcategoria_id || null,
      p_observacao:
        dados.observacao !== undefined ? dados.observacao || null : pai.observacao || null,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível editar o parcelamento — verifique os dados e tente novamente.',
      )
    }

    const res = (data || {}) as Record<string, unknown>
    if (res.sucesso === false) {
      throw new Error(String(res.mensagem || 'Falha ao editar o parcelamento.'))
    }

    return { sucesso: true }
  },

  // CF2 — Efetiva o pagamento de UMA parcela não-cartão via RPC idempotente.
  // CARTEIRA: insere lançamento único pago (idempotente por chave da parcela).
  // CONTA: insere movimentacoes_conta e persiste o saldo (contas.saldo_atual).
  // Chamar sempre com o id da LINHA em public.parcelas (não o id do pai).
  async efetivarPagamentoParcela(
    workspaceId: string,
    parcelaId: string,
    dataPagamento: string,
    userId?: string,
  ): Promise<{
    sucesso: boolean
    ja_paga: boolean
    lancamento_efetivado: string | null
    movimentacao_id: string | null
  }> {
    const { data, error } = await db.rpc('efetivar_pagamento_parcela_rpc', {
      p_workspace_id: workspaceId,
      p_parcela_id: parcelaId,
      p_data_pagamento: dataPagamento,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message || 'Não foi possível registrar o pagamento da parcela — tente novamente.',
      )
    }

    const res = (data || {}) as Record<string, unknown>
    if (res.sucesso === false) {
      throw new Error(String(res.mensagem || 'Falha ao registrar o pagamento da parcela.'))
    }

    return {
      sucesso: true,
      ja_paga: Boolean(res.ja_paga),
      lancamento_efetivado: (res.lancamento_efetivado as string | null) || null,
      movimentacao_id: (res.movimentacao_id as string | null) || null,
    }
  },

  // CF2 — Desfaz a efetivação da ÚLTIMA parcela paga do parcelamento não-cartão
  // (toggle pago → pendente). CARTEIRA: soft delete do lançamento efetivado.
  // CONTA: remove a movimentacoes_conta da parcela e reverte o saldo persistido.
  // A RPC recebe o id do PAI (lancamento_pai_id do parcelamento).
  async desfazerEfetivacaoParcela(
    workspaceId: string,
    lancamentoPaiId: string,
    userId?: string,
  ): Promise<{
    sucesso: boolean
    ja_no_estado?: boolean
    numero_parcela?: number
  }> {
    const { data, error } = await db.rpc('desfazer_efetivacao_parcela_rpc', {
      p_workspace_id: workspaceId,
      p_pai_id: lancamentoPaiId,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message || 'Não foi possível desfazer o pagamento da parcela — tente novamente.',
      )
    }

    const res = (data || {}) as Record<string, unknown>
    if (res.sucesso === false) {
      throw new Error(String(res.mensagem || 'Falha ao desfazer o pagamento da parcela.'))
    }

    return {
      sucesso: true,
      ja_no_estado: Boolean(res.ja_no_estado),
      numero_parcela:
        res.numero_parcela !== undefined && res.numero_parcela !== null
          ? Number(res.numero_parcela)
          : undefined,
    }
  },

  // Build 5: Fixo / Recorrente - Exclusão por escopo delegada para a RPC atômica idempotente com proteção de pagos
  async excluirFixoComEscopo(
    lancamentoId: string,
    workspaceId: string,
    escopo: 'este' | 'este_e_proximos' | 'todos',
    userId?: string,
  ): Promise<{
    sucesso: boolean
    bloqueado?: boolean
    motivo?: string
    datas_pagamento?: string[]
    faturas_pagas?: string[]
    mensagem?: string
    excluidos?: number
    faturas_recalculadas?: string[]
  }> {
    const { data, error } = await db.rpc('excluir_fixo_escopo_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: lancamentoId,
      p_escopo: escopo,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível excluir o lançamento recorrente — verifique e tente novamente; se persistir, atualize a página.',
      )
    }

    const res = data as any
    if (res && res.bloqueado) {
      throw new Error(
        res.mensagem ||
          'Exclusão bloqueada: o escopo selecionado contém lançamentos pagos ou faturas quitadas.',
      )
    }

    return res
  },

  // Build 5: Fixo / Recorrente - Alteração por escopo delegada para a RPC atômica idempotente com proteção de pagos
  async alterarFixoComEscopo(
    lancamentoId: string,
    workspaceId: string,
    escopo: 'todos' | 'este_e_proximos' | 'este',
    novosDados: {
      valor: number
      data: string
      descricao: string
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
      prazo?: 'indeterminado' | 'determinado' | null
      quantidade_total?: number | null
      periodicidade?: 'mensal' | 'semestral' | 'anual' | null
      meio_pagamento_tipo?: 'CONTA' | 'CARTAO' | 'DINHEIRO' | null
      conta_origem_id?: string | null
      conta_destino_id?: string | null
      cartao_id?: string | null
      pago_primeira?: boolean
      meio_pagamento_id?: string | null
    },
    userId?: string,
  ): Promise<{
    sucesso: boolean
    bloqueado?: boolean
    motivo?: string
    datas_pagamento?: string[]
    faturas_pagas?: string[]
    mensagem?: string
    alterados?: number
    pagas_preservadas?: number
    faturas_recalculadas?: string[]
  }> {
    const { data, error } = await db.rpc('alterar_fixo_escopo_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: lancamentoId,
      p_escopo: escopo,
      p_novo_valor: Number(novosDados.valor),
      p_nova_data: novosDados.data,
      p_nova_descricao: novosDados.descricao,
      p_nova_categoria_id: novosDados.categoria_id || null,
      p_nova_subcategoria_id: novosDados.subcategoria_id || null,
      p_nova_observacao: novosDados.observacao || null,
      p_novo_prazo: novosDados.prazo || null,
      p_nova_quantidade_total: novosDados.quantidade_total
        ? Number(novosDados.quantidade_total)
        : null,
      p_nova_periodicidade: novosDados.periodicidade || null,
      p_novo_meio_pagamento_tipo: novosDados.meio_pagamento_tipo || null,
      p_nova_conta_origem_id: novosDados.conta_origem_id || null,
      p_nova_conta_destino_id: novosDados.conta_destino_id || null,
      p_novo_cartao_id: novosDados.cartao_id || null,
      p_meio_pagamento_id: novosDados.meio_pagamento_id || null,
      p_pago_primeira: Boolean(novosDados.pago_primeira),
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível alterar o lançamento recorrente — verifique e tente novamente; se persistir, atualize a página.',
      )
    }

    const res = data as any
    if (res && res.bloqueado) {
      throw new Error(
        res.mensagem ||
          'Alteração bloqueada: o escopo selecionado contém lançamentos pagos ou faturas fechadas/pagas.',
      )
    }

    return res
  },

  // Alterar com escopo: 'este' | 'este_e_proximos' | 'todos'
  async updateComEscopo(
    lancamentoId: string,
    workspaceId: string,
    escopo: 'este' | 'este_e_proximos' | 'todos',
    novosDados: {
      descricao?: string
      valor?: number
      data?: string
      quantidade_parcelas?: number
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
      // CF3-v3b-2 build 3 — vencimento da 1ª parcela editado no modal;
      // repassado a editarParcelamentoNaoCartao no ramo não-cartão. Sem ele o
      // service cairia no fallback (pai).data, descartando a edição.
      data_primeira?: string
    },
    userId?: string,
  ): Promise<{ alterados: number; faturasRecalculadas: string[] }> {
    const atual = await this.getById(lancamentoId)
    if (!atual) throw new Error('Lançamento não encontrado')

    // Frente 4: Se for compra parcelada em cartão, operar SEMPRE sobre o lançamento original e regenerar
    const ehParceladoCartao =
      atual.meio_pagamento_tipo === 'CARTAO' &&
      (atual.regime === 'parcelado' ||
        (atual.total_parcelas || 1) > 1 ||
        Boolean(atual.lancamento_pai_id))

    if (ehParceladoCartao) {
      const paiId = atual.lancamento_pai_id || atual.id
      const paiObj = paiId === atual.id ? atual : await this.getById(paiId)
      const novoValor =
        novosDados.valor !== undefined
          ? Number(novosDados.valor)
          : Number(paiObj?.valor || atual.valor)
      const novaData = novosDados.data || paiObj?.data || atual.data
      const novaQtd =
        novosDados.quantidade_parcelas !== undefined
          ? Number(novosDados.quantidade_parcelas)
          : Number(
              paiObj?.total_parcelas || paiObj?.quantidade_parcelas || atual.total_parcelas || 1,
            )
      const novaDesc =
        novosDados.descricao !== undefined
          ? novosDados.descricao
          : paiObj?.descricao || atual.descricao

      const res = await this.regenerarCompraParcelada(
        workspaceId,
        paiId,
        {
          valor: novoValor,
          data: novaData,
          quantidade_parcelas: novaQtd,
          descricao: novaDesc,
          categoria_id:
            novosDados.categoria_id !== undefined ? novosDados.categoria_id : paiObj?.categoria_id,
          subcategoria_id:
            novosDados.subcategoria_id !== undefined
              ? novosDados.subcategoria_id
              : paiObj?.subcategoria_id,
          observacao:
            novosDados.observacao !== undefined ? novosDados.observacao : paiObj?.observacao,
          cartao_id:
            (novosDados as any).cartao_id !== undefined
              ? (novosDados as any).cartao_id
              : paiObj?.cartao_id,
          // BLOCO 3 (20261104000000): propaga Valor Próprio/Terceiros da edição
          // (compartilhada parcelada) para a RPC de regeneração
          valor_proprio:
            (novosDados as any).valor_proprio !== undefined
              ? (novosDados as any).valor_proprio
              : undefined,
          valor_terceiros:
            (novosDados as any).valor_terceiros !== undefined
              ? (novosDados as any).valor_terceiros
              : undefined,
        },
        userId,
      )

      return {
        alterados: novaQtd,
        faturasRecalculadas: (res as any)?.faturas_recalculadas || [],
      }
    }

    // CF3-v3b-2 build 2 — ramo NÃO-CARTÃO do parcelado: a edição vai pela RPC
    // atômica editar_parcelamento_nao_cartao_rpc, repassando a nova "Data"
    // editada do pai em p_nova_data_lancamento (desacoplada do vencimento da
    // 1ª parcela; sem Data informada o pai mantém a gravada). O CARTÃO ficou
    // no bloco acima, INTOCADO. Escopo 'este' segue no caminho antigo.
    const ehParceladoNaoCartao =
      atual.meio_pagamento_tipo !== 'CARTAO' &&
      (Boolean(atual.lancamento_pai_id) ||
        (atual.regime === 'parcelado' &&
          (atual.total_parcelas || atual.quantidade_parcelas || 1) > 1))

    if (ehParceladoNaoCartao && escopo !== 'este') {
      await this.editarParcelamentoNaoCartao(
        workspaceId,
        atual.lancamento_pai_id || atual.id,
        {
          descricao: novosDados.descricao,
          valor_total: novosDados.valor !== undefined ? Number(novosDados.valor) : undefined,
          quantidade:
            novosDados.quantidade_parcelas !== undefined
              ? Number(novosDados.quantidade_parcelas)
              : undefined,
          // CF3-v3b-2 build 3 — vencimento da 1ª parcela editado no modal.
          // Fallback no service: sem ele, usa o vencimento real gravado em
          // public.parcelas (numero_parcela=1) e, por último, a Data do pai.
          data_primeira: novosDados.data_primeira,
          data_lancamento: novosDados.data || null,
          categoria_id: novosDados.categoria_id,
          subcategoria_id: novosDados.subcategoria_id,
          observacao: novosDados.observacao,
        },
        userId,
      )
      return {
        alterados: Number(atual.total_parcelas || atual.quantidade_parcelas || 1),
        faturasRecalculadas: [],
      }
    }

    const serieCompleta = await this.getSerieParcelas(lancamentoId, workspaceId)
    const ehSerie = serieCompleta.length > 1

    let alvos: any[] = []
    if (!ehSerie || escopo === 'este') {
      alvos = [atual]
    } else if (escopo === 'todos') {
      alvos = serieCompleta
    } else if (escopo === 'este_e_proximos') {
      const numAtual = atual.numero_parcela || 1
      alvos = serieCompleta.filter((l) => (l.numero_parcela || 1) >= numAtual)
    }

    // 1. Validar faturas pagas: verificar se alguma parcela implicada está em fatura já paga
    for (const l of alvos) {
      if (l.cartao_id && l.competencia) {
        const fatura = await faturaService.getFatura(workspaceId, l.cartao_id, l.competencia)
        if (fatura && fatura.status === 'paga') {
          throw new Error(
            `A fatura de ${fatura.competencia} já está paga e contém a parcela (${l.numero_parcela || 1}/${l.total_parcelas || 1}). Para alterar este lançamento, desfaça o pagamento da fatura de ${fatura.competencia} na tela de Cartões para prosseguir.`,
          )
        }
      }
    }

    // Validação adicional na tabela parcelas para o lançamento pai
    const paiIdPrincipal = atual.lancamento_pai_id || atual.id
    const { data: parcelasChecagem } = await db
      .from('parcelas')
      .select('competencia, numero_parcela, total_parcelas, cartao_id')
      .eq('lancamento_id', paiIdPrincipal)

    for (const p of parcelasChecagem || []) {
      if (p.cartao_id && p.competencia) {
        const fatura = await faturaService.getFatura(workspaceId, p.cartao_id, p.competencia)
        if (fatura && fatura.status === 'paga') {
          throw new Error(
            `A fatura de ${fatura.competencia} já está paga e contém a parcela (${p.numero_parcela}/${p.total_parcelas}). Para alterar este lançamento, desfaça o pagamento da fatura de ${fatura.competencia} na tela de Cartões para prosseguir.`,
          )
        }
      }
    }

    // Mapa de faturas implicadas para recálculo
    const faturasParaRecalcular = new Map<string, string>() // competencia -> cartao_id
    for (const l of alvos) {
      if (l.cartao_id && l.competencia) {
        faturasParaRecalcular.set(l.competencia, l.cartao_id)
      }
    }

    // 2. Se a data foi alterada, recalcular a competência de cada parcela alvo a partir da nova data base
    let cartaoObj: any = null
    if (atual.cartao_id) {
      cartaoObj = await cartaoService.getById(atual.cartao_id)
    }

    const diaFechamento = cartaoObj?.dia_fechamento || 10
    const novaDataBase = novosDados.data || atual.data

    const somarMeses = (comp: string, meses: number): string => {
      const [anoStr, mesStr] = comp.split('-')
      let a = parseInt(anoStr, 10)
      let m = parseInt(mesStr, 10) + meses
      while (m > 12) {
        m -= 12
        a += 1
      }
      return `${a}-${String(m).padStart(2, '0')}`
    }

    // Se mudou a data e for escopo 'todos', a competência inicial é recalculada para a parcela 1
    // Se for 'este', recalcula para a data específica deste
    // Se for 'este_e_proximos', a partir do número da parcela atual
    const compInicialNova = atual.cartao_id
      ? faturaService.calcularCompetenciaCartao(
          novaDataBase,
          diaFechamento,
          cartaoObj?.dia_vencimento,
        )
      : novaDataBase.substring(0, 7)

    for (const l of alvos) {
      let novaComp = l.competencia
      let novaDataParcela = l.data

      if (novosDados.data) {
        if (escopo === 'este' || !ehSerie) {
          novaDataParcela = novosDados.data
          novaComp = atual.cartao_id
            ? faturaService.calcularCompetenciaCartao(
                novosDados.data,
                diaFechamento,
                cartaoObj?.dia_vencimento,
              )
            : novosDados.data.substring(0, 7)
        } else if (escopo === 'todos') {
          const idx = (l.numero_parcela || 1) - 1
          novaDataParcela = novosDados.data
          novaComp = somarMeses(compInicialNova, idx)
        } else if (escopo === 'este_e_proximos') {
          const numAtual = atual.numero_parcela || 1
          const offsetMeses = (l.numero_parcela || 1) - numAtual
          novaDataParcela = novosDados.data
          novaComp = somarMeses(compInicialNova, offsetMeses)
        }
      }

      // Adicionar nova competência à lista de recálculos
      if (l.cartao_id && novaComp) {
        faturasParaRecalcular.set(novaComp, l.cartao_id)
      }

      // Montar campos para atualização
      const updatesItem: any = {
        updated_at: new Date().toISOString(),
      }

      if (novosDados.descricao !== undefined) {
        // Preserva o sufixo (x/y) se for série parcelada
        if (ehSerie && l.total_parcelas) {
          const descBase = novosDados.descricao.replace(/\s*\(\d+\/\d+\)$/, '').trim()
          updatesItem.descricao = `${descBase} (${l.numero_parcela}/${l.total_parcelas})`
        } else {
          updatesItem.descricao = novosDados.descricao.trim()
        }
      }

      // Se for alteração do todo em série parcelada de cartão, o valor recebido é o TOTAL do lançamento original
      if (novosDados.valor !== undefined) {
        if (ehSerie && escopo === 'todos' && atual.meio_pagamento_tipo === 'CARTAO') {
          const novoTotal = Number(novosDados.valor)
          const qtdParc = Number(l.total_parcelas || serieCompleta.length || 1)
          const valorBaseParcela = Math.floor((novoTotal / qtdParc) * 100) / 100
          const diferencaCentavos = Number((novoTotal - valorBaseParcela * qtdParc).toFixed(2))
          const numP = l.numero_parcela || 1

          // Se for o lançamento original pai, guarda o total; se for filho, guarda a parcela calculada
          if (l.id === paiIdPrincipal) {
            updatesItem.valor = novoTotal
          } else {
            updatesItem.valor =
              numP === qtdParc
                ? Number((valorBaseParcela + diferencaCentavos).toFixed(2))
                : valorBaseParcela
          }
        } else {
          updatesItem.valor = Number(novosDados.valor)
        }
      }

      if (novosDados.categoria_id !== undefined) {
        updatesItem.categoria_id = novosDados.categoria_id || null
      }

      if (novosDados.subcategoria_id !== undefined) {
        updatesItem.subcategoria_id = novosDados.subcategoria_id || null
      }

      if (novosDados.observacao !== undefined) {
        updatesItem.observacao = novosDados.observacao || null
      }

      if (novosDados.data) {
        updatesItem.data = novaDataParcela
        updatesItem.competencia = novaComp
      }

      await db
        .from('lancamentos')
        .update(updatesItem)
        .eq('id', l.id)
        .eq('workspace_id', workspaceId)

      // Se existir na tabela parcelas, atualiza valor/competência correspondente na tabela parcelas
      if (novosDados.valor !== undefined || novosDados.data) {
        const numP = l.numero_parcela || 1
        const valParaParcela =
          ehSerie &&
          escopo === 'todos' &&
          atual.meio_pagamento_tipo === 'CARTAO' &&
          novosDados.valor !== undefined
            ? numP === (l.total_parcelas || 1)
              ? Number(
                  (
                    Math.floor((Number(novosDados.valor) / (l.total_parcelas || 1)) * 100) / 100 +
                    Number(
                      (
                        Number(novosDados.valor) -
                        (Math.floor((Number(novosDados.valor) / (l.total_parcelas || 1)) * 100) /
                          100) *
                          (l.total_parcelas || 1)
                      ).toFixed(2),
                    )
                  ).toFixed(2),
                )
              : Math.floor((Number(novosDados.valor) / (l.total_parcelas || 1)) * 100) / 100
            : updatesItem.valor !== undefined
              ? updatesItem.valor
              : l.valor

        await db
          .from('parcelas')
          .update({
            valor: valParaParcela,
            competencia:
              updatesItem.competencia !== undefined ? updatesItem.competencia : l.competencia,
            updated_at: new Date().toISOString(),
          })
          .eq('lancamento_id', paiIdPrincipal)
          .eq('numero_parcela', numP)
      }
    }

    // 3. Recalcular TODAS as faturas implicadas (antigas e novas)
    const recalcs: string[] = []
    for (const [comp, cartaoId] of faturasParaRecalcular.entries()) {
      await faturaService.getOrCreateFatura(workspaceId, cartaoId, comp)
      await faturaService.recalcularValorFatura(workspaceId, cartaoId, comp)
      recalcs.push(comp)
    }

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'lancamentos',
      entidade_id: lancamentoId,
      acao: 'update_with_scope',
      estado_posterior: {
        escopo,
        alvos_alterados: alvos.length,
        faturas_recalculadas: recalcs,
      },
      created_by: userId,
    })

    return { alterados: alvos.length, faturasRecalculadas: recalcs }
  },

  // Excluir série completa ou parcela individual (mantido para compatibilidade)
  async softDeleteSerie(
    lancamentoPaiId: string,
    workspaceId: string,
    userId?: string,
  ): Promise<void> {
    await this.deleteComEscopo(lancamentoPaiId, workspaceId, 'todos', userId)
  },

  // Função unificada atômica para salvar lançamentos (únicos, parcelados ou fixos)
  async salvarUnificado(
    dados: {
      id?: string
      serie_id?: string | null
      workspace_id: string
      tipo: 'despesa' | 'receita' | 'transferencia'
      regime?: 'unico' | 'fixo' | 'parcelado'
      data: string
      descricao: string
      valor: number
      meio_pagamento_tipo: 'CONTA' | 'CARTAO' | 'DINHEIRO' | string
      // C1-parte 3b — carteira individual (meios_pagamento tipo DINHEIRO)
      meio_pagamento_id?: string | null
      // D3-parte 2a-iv — slot carteira da ponta DESTINO de transferência
      meio_pagamento_destino_id?: string | null
      // D3-parte 2b — slots carteira da transferência fixa (INSERT inicial)
      // D3-parte 2a-iv — pontas carteira da Transferência para o INSERT inicial
      // (create) e para a regravação dos dois slots na edição (update)
      transferencia_meios_pagamento?: { origem: string | null; destino: string | null } | null
      conta_origem_id?: string | null
      conta_destino_id?: string | null
      cartao_id?: string | null
      categoria_id?: string | null
      subcategoria_id?: string | null
      status_pagamento?: 'pago' | 'pendente'
      data_pagamento?: string | null
      observacao?: string | null
      quantidade_parcelas?: number
      created_by?: string
      modalidade_saida?:
        | 'compra_propria'
        | 'compra_compartilhada'
        | 'compra_terceiros'
        | 'emprestimo_terceiros'
        | string
      valor_proprio?: number | null
      valor_terceiros?: number | null
      afeta_resultado?: boolean | null
      afeta_orcamento?: boolean | null
      fixo?: {
        prazo: 'indeterminado' | 'determinado'
        periodicidade: 'mensal' | 'semestral' | 'anual'
        quantidade_total?: number | null
        pago_primeira?: boolean
      } | null
    },
    userId?: string,
  ): Promise<any> {
    const wsId = dados.workspace_id

    // REQUISITO 1: Criação de lançamento fixo/recorrente via RPC atômica criar_serie_fixa_rpc
    if (!dados.id && dados.regime === 'fixo' && dados.fixo) {
      return await fixoService.criarSerieFixa(
        wsId,
        {
          tipo: dados.tipo,
          descricao: dados.descricao,
          valor: Number(dados.valor),
          data_inicio: dados.data,
          prazo: dados.fixo.prazo || 'indeterminado',
          periodicidade: dados.fixo.periodicidade || 'mensal',
          quantidade_total: dados.fixo.quantidade_total
            ? Number(dados.fixo.quantidade_total)
            : null,
          meio_pagamento_tipo: dados.meio_pagamento_tipo as 'CONTA' | 'CARTAO' | 'DINHEIRO',
          conta_origem_id: dados.conta_origem_id || null,
          conta_destino_id: dados.conta_destino_id || null,
          cartao_id: dados.cartao_id || null,
          categoria_id: dados.categoria_id || null,
          subcategoria_id: dados.subcategoria_id || null,
          observacao: dados.observacao || null,
          pago_primeira: Boolean(dados.fixo.pago_primeira),
          // C1-parte 3c: carteira individual da série fixa (só vale c/ DINHEIRO)
          meio_pagamento_id: dados.meio_pagamento_id || null,
          // D3-parte 2b — slot carteira da ponta DESTINO de transferência fixa
          meio_pagamento_destino_id: dados.meio_pagamento_destino_id || null,
        },
        userId || dados.created_by,
      )
    }

    // Se for novo (único ou parcelado)
    if (!dados.id) {
      const { fixo: _f, ...restNovo } = dados as any
      return await this.create({
        ...restNovo,
        workspace_id: wsId,
        created_by: userId || dados.created_by,
      })
    }

    // Se for edição de lançamento existente:
    const anterior = await this.getById(dados.id)
    const regimeAnterior = anterior?.regime || 'unico'
    const regimeNovo = dados.regime || 'unico'

    // REQUISITO: Conversão de tipo na edição: permitir mudar ÚNICO ↔ FIXO/PARCELADO
    if (anterior && regimeAnterior !== regimeNovo) {
      return await this.converterRegime(
        wsId,
        dados.id,
        regimeNovo,
        {
          descricao: dados.descricao,
          valor: Number(dados.valor),
          data: dados.data,
          meio_pagamento_tipo: dados.meio_pagamento_tipo,
          conta_origem_id: dados.conta_origem_id,
          conta_destino_id: dados.conta_destino_id,
          cartao_id: dados.cartao_id,
          categoria_id: dados.categoria_id,
          subcategoria_id: dados.subcategoria_id,
          observacao: dados.observacao,
          quantidade_parcelas: dados.quantidade_parcelas,
          prazo: dados.fixo?.prazo,
          periodicidade: dados.fixo?.periodicidade,
          quantidade_total: dados.fixo?.quantidade_total,
        },
        userId || dados.created_by,
      )
    }

    // Remover campos não colunares da tabela lancamentos (como 'fixo', 'created_by', etc)
    const {
      fixo: _fixoParam,
      created_by: _createdByParam,
      serie_id: _serieIdParam,
      ...camposParaAtualizar
    } = dados as any

    // D3-parte 2a-iv — na edição de TRANSFERÊNCIA o update regrava as DUAS
    // pontas carteira a partir de transferencia_meios_pagamento (troca de
    // pontas atualiza os dois slots na mesma operação).
    if (dados.tipo === 'transferencia') {
      return await this.update(
        dados.id,
        wsId,
        camposParaAtualizar,
        userId,
        dados.transferencia_meios_pagamento ?? null,
      )
    }

    return await this.update(dados.id, wsId, camposParaAtualizar, userId)
  },

  // Conversão atômica de tipos na edição (Único <-> Fixo <-> Parcelado)
  async converterRegime(
    workspaceId: string,
    lancamentoId: string,
    novoRegime: 'unico' | 'fixo' | 'parcelado',
    dados: {
      descricao: string
      valor: number
      data: string
      meio_pagamento_tipo: 'CONTA' | 'CARTAO' | 'DINHEIRO'
      conta_origem_id?: string | null
      conta_destino_id?: string | null
      cartao_id?: string | null
      categoria_id?: string | null
      subcategoria_id?: string | null
      observacao?: string | null
      quantidade_parcelas?: number
      prazo?: 'indeterminado' | 'determinado'
      periodicidade?: 'mensal' | 'semestral' | 'anual'
      quantidade_total?: number | null
      pago_primeira?: boolean
    },
    userId?: string,
  ): Promise<any> {
    const { data, error } = await db.rpc('converter_regime_lancamento_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: lancamentoId,
      p_novo_regime: novoRegime,
      p_nova_descricao: dados.descricao,
      p_novo_valor: Number(dados.valor),
      p_nova_data: dados.data,
      p_novo_meio_pagamento: dados.meio_pagamento_tipo,
      p_nova_conta_origem: dados.conta_origem_id || null,
      p_nova_conta_destino: dados.conta_destino_id || null,
      p_novo_cartao_id: dados.cartao_id || null,
      p_nova_categoria_id: dados.categoria_id || null,
      p_nova_subcategoria_id: dados.subcategoria_id || null,
      p_nova_observacao: dados.observacao || null,
      p_nova_quantidade_parcelas: dados.quantidade_parcelas || 1,
      p_novo_prazo: dados.prazo || 'indeterminado',
      p_nova_periodicidade: dados.periodicidade || 'mensal',
      p_novo_total_ocorrencias: dados.quantidade_total ? Number(dados.quantidade_total) : 12,
      p_pago_primeira: Boolean(dados.pago_primeira),
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(error.message || 'Falha ao converter regime do lançamento.')
    }

    return data
  },

  async update(
    id: string,
    workspaceId: string,
    updates: {
      descricao?: string
      valor?: number
      data?: string
      regime?: 'unico' | 'fixo' | 'parcelado'
      categoria_id?: string | null
      subcategoria_id?: string | null
      status_pagamento?: 'pago' | 'pendente'
      observacao?: string | null
      conta_origem_id?: string | null
      conta_destino_id?: string | null
      cartao_id?: string | null
      // C1-parte 3b — carteira individual (definido inclusive como null limpa o vínculo)
      meio_pagamento_id?: string | null
      meio_pagamento_tipo?: 'CONTA' | 'CARTAO' | 'DINHEIRO'
      quantidade_parcelas?: number
      modalidade_saida?: string | null
      valor_proprio?: number | null
      valor_terceiros?: number | null
      afeta_resultado?: boolean | null
      afeta_orcamento?: boolean | null
      subtipo_ajuste?: 'ajuste_fatura_banco' | 'ajuste_tecnico_sap' | string | null
      efeito_fatura?: 'aumenta' | 'reduz' | string | null
    },
    userId?: string,
    // D3-parte 2a-iv/2a-v — pontas carteira da Transferência (null limpa as
    // duas; undefined preserva os vínculos existentes). Gravadas dentro da
    // RPC atômica, no mesmo UPDATE das pontas de conta.
    transferenciaMeios?: { origem: string | null; destino: string | null } | null,
  ): Promise<any> {
    const anterior = await this.getById(id)
    if (!anterior) throw new Error('Lançamento não encontrado')

    // Se o lançamento pertencer a um cartão, verificar se a fatura está paga (PRD: bloqueio)
    if (anterior.cartao_id && anterior.competencia) {
      const fatura = await faturaService.getFatura(
        workspaceId,
        anterior.cartao_id,
        anterior.competencia,
      )
      if (fatura && fatura.status === 'paga') {
        throw new Error(
          `Este lançamento afeta a fatura paga de ${fatura.competencia}. Desfaça o pagamento da fatura antes de alterar o lançamento.`,
        )
      }
    }

    // Execução atômica no PostgreSQL com SELECT FOR UPDATE para estorno/movimentação de saldos
    const meioFinal = updates.meio_pagamento_tipo || anterior.meio_pagamento_tipo
    const statusDesejado =
      meioFinal === 'CARTAO'
        ? 'pendente'
        : (updates.status_pagamento ?? anterior.status_pagamento ?? 'pendente')

    const dataFinal = updates.data || anterior.data
    const valorFinal = updates.valor !== undefined ? Number(updates.valor) : Number(anterior.valor)
    const descricaoFinal = (
      updates.descricao !== undefined ? updates.descricao : anterior.descricao
    ).trim()

    const modalidadePassada =
      updates.modalidade_saida !== undefined ? updates.modalidade_saida : anterior.modalidade_saida
    const valorProprioPassado =
      updates.valor_proprio !== undefined ? updates.valor_proprio : anterior.valor_proprio
    const valorTerceirosPassado =
      updates.valor_terceiros !== undefined ? updates.valor_terceiros : anterior.valor_terceiros
    const afetaResPassado =
      updates.afeta_resultado !== undefined ? updates.afeta_resultado : anterior.afeta_resultado
    const afetaOrcPassado =
      updates.afeta_orcamento !== undefined ? updates.afeta_orcamento : anterior.afeta_orcamento
    const subtipoAjustePassado =
      updates.subtipo_ajuste !== undefined
        ? updates.subtipo_ajuste
        : (anterior as any).subtipo_ajuste
    const efeitoFaturaPassado =
      updates.efeito_fatura !== undefined ? updates.efeito_fatura : (anterior as any).efeito_fatura

    // D3-parte 2a-v — pontas CARTEIRA da transferência normalizadas (mesma
    // fórmula da RPC): conta↔conta limpa os dois slots; carteira↔conta ou
    // conta↔carteira deixa a única carteira na origem; carteira↔carteira grava
    // origem em meio_pagamento_id e destino em meio_pagamento_destino_id.
    // Sem transferenciaMeios repassado, preserva os vínculos existentes.
    const anteriorTransfMeios = {
      origem: (anterior as any).meio_pagamento_id as string | null,
      destino: (anterior as any).meio_pagamento_destino_id as string | null,
    }
    const transferenceMeiosCalculado = (() => {
      if (anterior.tipo !== 'transferencia') return { origem: null, destino: null }
      if (transferenciaMeios === undefined) return anteriorTransfMeios
      const origem = transferenciaMeios?.origem ?? null
      const destino = transferenciaMeios?.destino ?? null
      if (origem && destino) return { origem, destino }
      if (origem || destino) return { origem: origem || destino, destino: null }
      return { origem: null, destino: null }
    })()

    const { data: resAtomico, error: errAtomico } = await db.rpc('editar_lancamento_atomico_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: id,
      p_descricao: descricaoFinal,
      p_valor: valorFinal,
      p_data: dataFinal,
      p_meio_pagamento_tipo: meioFinal,
      p_conta_origem_id:
        updates.conta_origem_id !== undefined ? updates.conta_origem_id : anterior.conta_origem_id,
      p_conta_destino_id:
        updates.conta_destino_id !== undefined
          ? updates.conta_destino_id
          : anterior.conta_destino_id,
      p_cartao_id: updates.cartao_id !== undefined ? updates.cartao_id : anterior.cartao_id,
      p_categoria_id:
        updates.categoria_id !== undefined ? updates.categoria_id : anterior.categoria_id,
      p_subcategoria_id:
        updates.subcategoria_id !== undefined ? updates.subcategoria_id : anterior.subcategoria_id,
      p_status_pagamento: statusDesejado,
      p_observacao: updates.observacao !== undefined ? updates.observacao : anterior.observacao,
      p_quantidade_parcelas: updates.quantidade_parcelas || anterior.quantidade_parcelas || 1,
      p_user_id: userId || null,
      p_modalidade_saida: modalidadePassada || 'compra_propria',
      p_valor_proprio: valorProprioPassado,
      p_valor_terceiros: valorTerceirosPassado,
      p_afeta_resultado: afetaResPassado,
      p_afeta_orcamento: afetaOrcPassado,
      p_subtipo_ajuste: subtipoAjustePassado || null,
      p_efeito_fatura: efeitoFaturaPassado || null,
      // D3-parte 2a-v — pontas CARTEIRA da transferência gravadas DENTRO da
      // RPC atômica, no MESMO UPDATE das pontas de conta: a constraint
      // chk_transferencia_contas é avaliada já sobre o estado final da linha
      // (antes, o UPDATE da RPC deixava a linha num estado intermediário
      // inválido e o edit falhava com "violates check constraint").
      p_meio_pagamento_id: transferenceMeiosCalculado.origem,
      p_meio_pagamento_destino_id: transferenceMeiosCalculado.destino,
    })

    if (errAtomico) {
      throw new Error(errAtomico.message || 'Falha ao salvar edição do lançamento.')
    }

    if (resAtomico && !resAtomico.sucesso) {
      throw new Error(resAtomico.mensagem || 'Não foi possível alterar o lançamento.')
    }

    // C1-parte 3b — a RPC editar_lancamento_atomico_rpc fica INTACTA (assinatura
    // e migração sem alteração): o vínculo com a carteira individual persiste
    // num update complementar, somente quando o payload trouxer o campo
    // (definido, inclusive null p/ limpar — ex.: voltar ao dinheiro genérico).
    if (updates.meio_pagamento_id !== undefined) {
      const { error: errCarteira } = await db
        .from('lancamentos')
        .update({ meio_pagamento_id: updates.meio_pagamento_id })
        .eq('id', id)
      if (errCarteira) throw errCarteira
    }

    // D3-parte 2a-iv/2a-v — os slots carteira da transferência já foram gravados
    // DENTRO da RPC atômica (mesmo UPDATE das pontas de conta). Este update
    // complementar fica como no-op seguro/idempotente: regrava exatamente o
    // estado final (útil p/ o caso do updates.meio_pagamento_id avulso acima,
    // que só se aplica a não-transferência).
    if (anterior.tipo === 'transferencia' && transferenciaMeios !== undefined) {
      const { error: errTransf } = await db
        .from('lancamentos')
        .update({
          meio_pagamento_id: transferenceMeiosCalculado.origem,
          meio_pagamento_destino_id: transferenceMeiosCalculado.destino,
        })
        .eq('id', id)
      if (errTransf) throw errTransf
    }

    const updated = await this.getById(id)
    return updated
  },

  /**
   * PARTE A (nova regra) — Editar Ajuste de Saldo Bancário.
   * Editar SUBSTITUI o efeito do ajuste (não soma): +50 → +30 deixa o saldo
   * refletindo +30. Preserva movimentações posteriores e nunca sobrescreve o
   * saldo atual com saldo histórico — a RPC atua só sobre o lançamento editado.
   */
  async editarAjusteSaldo(
    lancamentoId: string,
    workspaceId: string,
    saldoReal: number,
    data: string,
    observacao: string | null,
    userId?: string,
  ): Promise<Record<string, unknown>> {
    const { data: res, error } = await db.rpc('editar_ajuste_saldo_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: lancamentoId,
      p_novo_saldo_real: saldoReal,
      p_data: data,
      p_observacao: observacao,
      p_user_id: userId || null,
    })
    if (error) {
      throw new Error(error.message || 'Falha ao salvar a edição do ajuste de saldo da conta.')
    }
    const out = (res || {}) as Record<string, unknown>
    if (out.sucesso === false) {
      throw new Error(String(out.mensagem || 'Não foi possível salvar a edição do ajuste.'))
    }
    return out
  },

  /**
   * PARTE A (nova regra) — Excluir Ajuste de Saldo (Bancário OU Carteira).
   * Retira SÓ o efeito daquele ajuste do saldo, preservando movimentações
   * posteriores (conta) ou soft delete do lançamento (carteira, saldo derivado
   * volta ao anterior); registro fica como histórico inativo. Uma lógica só:
   * usada pela Central (histórico) e pela lista geral de lançamentos.
   */
  async excluirAjusteSaldo(
    lancamentoId: string,
    workspaceId: string,
    userId?: string,
  ): Promise<Record<string, unknown>> {
    const { data: res, error } = await db.rpc('excluir_ajuste_saldo_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: lancamentoId,
      p_user_id: userId || null,
    })
    if (error) {
      throw new Error(error.message || 'Falha ao excluir o ajuste de saldo.')
    }
    const out = (res || {}) as Record<string, unknown>
    if (out.sucesso === false) {
      throw new Error(String(out.mensagem || 'Não foi possível excluir o ajuste de saldo.'))
    }
    return out
  },

  async softDelete(id: string, workspaceId: string, userId?: string): Promise<void> {
    const anterior = await this.getById(id)
    if (!anterior) throw new Error('Lançamento não encontrado')

    // Idempotência prévia: se já foi excluído, encerra sem duplicar
    if (anterior.deleted_at) {
      return
    }

    // PARTE A (nova regra) — Ajuste de Saldo (Bancário OU Carteira): exclusão é
    // SEMPRE pela RPC atômica (retira só o efeito daquele ajuste, sem ciclo
    // pago/pendente) — uma lógica só para lista/histórico.
    if (anterior.subtipo_ajuste === 'ajuste_saldo_conta') {
      await this.deleteComEscopo(id, workspaceId, 'este', userId)
      return
    }

    // BLOCO B (Teste 13): Bloqueio de exclusão em lançamento ÚNICO pago
    if (
      anterior.status_pagamento === 'pago' &&
      anterior.meio_pagamento_tipo !== 'CARTAO' &&
      (anterior.regime === 'unico' || !anterior.serie_id)
    ) {
      throw new Error('Este lançamento está pago. É necessário desfazer o pagamento para excluir.')
    }

    // Se estiver em fatura paga, bloquear conforme PRD
    if (anterior.cartao_id && anterior.competencia) {
      const fatura = await faturaService.getFatura(
        workspaceId,
        anterior.cartao_id,
        anterior.competencia,
      )
      if (fatura && fatura.status === 'paga') {
        throw new Error(
          `Este lançamento afeta a fatura paga de ${fatura.competencia}. Desfaça o pagamento da fatura antes de cancelar o lançamento.`,
        )
      }
    }

    // Se for transferência, chamar a RPC atômica idempotente com trava
    if (anterior.tipo === 'transferencia') {
      const { data: resTransf, error: errTransf } = await db.rpc('excluir_transferencia_rpc', {
        p_workspace_id: workspaceId,
        p_lancamento_id: id,
        p_user_id: userId || null,
      })
      if (errTransf) {
        throw new Error(
          errTransf.message ||
            'Não foi possível excluir a transferência — verifique e tente novamente; se persistir, atualize a página.',
        )
      }
      if (resTransf && !resTransf.sucesso) {
        throw new Error(resTransf.mensagem || 'Não foi possível excluir a transferência.')
      }
      return
    }

    // Se estava pago, reverter saldo atomicamente
    if (anterior.status_pagamento === 'pago') {
      await db.rpc('toggle_pago_lancamento_rpc', {
        p_workspace_id: workspaceId,
        p_lancamento_id: id,
        p_pago: false,
        p_user_id: userId || null,
      })
    }

    // Excluir movimentações da conta
    await db.from('movimentacoes_conta').delete().eq('lancamento_id', id)

    // Identificar lançamento pai / série caso seja um lançamento parcelado
    // Se for transferência, chamar a RPC atômica idempotente com trava
    if (anterior.tipo === 'transferencia') {
      const { data: resTransf, error: errTransf } = await db.rpc('excluir_transferencia_rpc', {
        p_workspace_id: workspaceId,
        p_lancamento_id: id,
        p_user_id: userId || null,
      })
      if (errTransf) {
        throw new Error(errTransf.message || 'Falha ao excluir transferência.')
      }
      return
    }

    const paiId = anterior.lancamento_pai_id || anterior.id
    const idsParaExcluir = [id]
    if (paiId && paiId === anterior.id) {
      // Se estamos excluindo o lançamento original (pai), marcar também os filhos
      const { data: filhos } = await db
        .from('lancamentos')
        .select('id')
        .eq('lancamento_pai_id', paiId)
        .eq('workspace_id', workspaceId)
      if (filhos && filhos.length > 0) {
        filhos.forEach((f) => idsParaExcluir.push(f.id))
      }
    }

    // Soft delete
    const { error } = await db
      .from('lancamentos')
      .update({
        deleted_at: new Date().toISOString(),
        status_pagamento: 'cancelado',
        updated_at: new Date().toISOString(),
      })
      .in('id', idsParaExcluir)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    // Remover da tabela parcelas se existir (tanto sob o id quanto sob o pai)
    await db.from('parcelas').delete().in('lancamento_id', [id, paiId])

    // Recalcular fatura do cartão se aplicável
    if (anterior.cartao_id && anterior.competencia) {
      await faturaService.recalcularValorFatura(
        workspaceId,
        anterior.cartao_id,
        anterior.competencia,
      )
    }

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'lancamentos',
      entidade_id: id,
      acao: 'cancel_transaction',
      estado_anterior: anterior,
      created_by: userId,
    })
  },

  async toggleConciliado(
    id: string,
    workspaceId: string,
    conciliado: boolean,
    userId?: string,
  ): Promise<void> {
    const anterior = await this.getById(id)
    const { error } = await db
      .from('lancamentos')
      .update({
        conciliado: conciliado,
        data_conciliacao: conciliado ? new Date().toISOString() : null,
        conciliado_por: conciliado ? userId : null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('workspace_id', workspaceId)

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'lancamentos',
      entidade_id: id,
      acao: conciliado ? 'conciliar' : 'desconciliar',
      estado_anterior: anterior,
      created_by: userId,
    })
  },

  async togglePago(id: string, workspaceId: string, pago: boolean, userId?: string): Promise<any> {
    // 1. Verificação prévia no banco
    const anterior = await this.getById(id)
    if (!anterior) throw new Error('Lançamento não encontrado')

    if (anterior.meio_pagamento_tipo === 'CARTAO') {
      throw new Error(
        'Lançamentos em cartão de crédito são quitados através do pagamento da fatura.',
      )
    }

    const statusAtualPago = anterior.status_pagamento === 'pago'
    if ((pago && statusAtualPago) || (!pago && !statusAtualPago)) {
      // Já está no estado pretendido, nenhuma ação necessária
      return { sucesso: true, ja_no_estado: true }
    }

    // 2. Executar via RPC atômica e idempotente no PostgreSQL (com FOR UPDATE)
    const { data, error } = await db.rpc('toggle_pago_lancamento_rpc', {
      p_workspace_id: workspaceId,
      p_lancamento_id: id,
      p_pago: pago,
      p_user_id: userId || null,
    })

    if (error) {
      throw new Error(
        error.message ||
          'Não foi possível alterar o status do pagamento — verifique e clique novamente; se persistir, atualize a página.',
      )
    }

    await auditoriaService.registrar({
      workspace_id: workspaceId,
      entidade: 'lancamentos',
      entidade_id: id,
      acao: pago ? 'pay_transaction' : 'unpay_transaction',
      estado_anterior: anterior,
      estado_posterior: { ...anterior, status_pagamento: pago ? 'pago' : 'pendente' },
      created_by: userId,
    })

    return data
  },
}

// ----------------------------------------------------
// BUILD 2: SERVIÇO DE CONCILIAÇÃO BANCÁRIA
// ----------------------------------------------------
export const conciliacaoService = {
  async getHistorico(workspaceId: string, contaId: string): Promise<any[]> {
    const { data, error } = await db
      .from('conciliacoes_conta')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('conta_id', contaId)
      .order('created_at', { ascending: false })

    if (error) throw error
    return data || []
  },

  async registrarConciliacaoComAjuste(dados: {
    workspace_id: string
    conta_id: string
    saldo_extrato: number
    data_extrato: string
    observacao?: string
    ajustarSaldo: boolean
    userId?: string
  }): Promise<any> {
    const conta = await contaService.getById(dados.conta_id)
    if (!conta) throw new Error('Conta não encontrada')

    const saldoSistema = Number(conta.saldo_atual)
    const saldoExtrato = Number(dados.saldo_extrato)
    const divergencia = saldoExtrato - saldoSistema

    let lancAjusteId: string | null = null

    // Se o usuário pediu ajuste e há divergência, cria lançamento auditado de ajuste
    if (dados.ajustarSaldo && Math.abs(divergencia) > 0.001) {
      const tipo = divergencia > 0 ? 'receita' : 'despesa'
      const valorAjuste = Math.abs(divergencia)

      const lancAjuste = await lancamentoService.create({
        workspace_id: dados.workspace_id,
        tipo: tipo,
        regime: 'unico',
        data: dados.data_extrato,
        descricao: `Ajuste de Conciliação Bancária (${conta.nome})`,
        valor: valorAjuste,
        meio_pagamento_tipo: 'CONTA',
        conta_origem_id: dados.conta_id,
        status_pagamento: 'pago',
        observacao: `Ajuste automático para igualar ao extrato bancário de ${dados.data_extrato}. Divergência apurada: R$ ${divergencia.toFixed(2)}`,
        created_by: dados.userId,
      })

      lancAjusteId = lancAjuste.id
    }

    const { data: conc, error } = await db
      .from('conciliacoes_conta')
      .insert({
        workspace_id: dados.workspace_id,
        conta_id: dados.conta_id,
        data_extrato: dados.data_extrato,
        saldo_sistema: saldoSistema,
        saldo_extrato: saldoExtrato,
        divergencia: divergencia,
        ajustado: dados.ajustarSaldo && Math.abs(divergencia) > 0.001,
        lancamento_ajuste_id: lancAjusteId,
        observacao: dados.observacao || null,
        created_by: dados.userId,
      })
      .select()
      .single()

    if (error) throw error

    await auditoriaService.registrar({
      workspace_id: dados.workspace_id,
      entidade: 'conciliacoes_conta',
      entidade_id: conc.id,
      acao: 'create_reconciliation',
      estado_posterior: conc,
      created_by: dados.userId,
    })

    return conc
  },
}
