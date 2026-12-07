import React, { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { ARKAD_SIMBOLO, ARKAD_NOME_INSTITUCIONAL } from '@/lib/arkadBrand'
import { Eye, EyeOff, Lock, MailX, ShieldCheck } from 'lucide-react'

type EstadoPagina = 'validando' | 'invalido' | 'formulario' | 'sucesso'

const ERRO_LINK_INVALIDO =
  'Link de recuperação inválido ou expirado. Não foi possível validar o link de recuperação. Solicite um novo e-mail para redefinir sua senha.'

const CHAVE_SESSAO_RECOVERY = 'arkad_recovery_ativo'

function limparParametrosSensiveisDaUrl() {
  // Remove hash (access_token) e query (?code) sem recarregar a página.
  window.history.replaceState({}, document.title, window.location.pathname)
}

export default function RedefinirSenha() {
  const [estado, setEstado] = useState<EstadoPagina>('validando')
  const [novaSenha, setNovaSenha] = useState('')
  const [confirmarSenha, setConfirmarSenha] = useState('')
  const [mostrarSenhas, setMostrarSenhas] = useState(false)
  const [erroForm, setErroForm] = useState<string | null>(null)
  const [erroNova, setErroNova] = useState<string | null>(null)
  const [erroConfirmacao, setErroConfirmacao] = useState<string | null>(null)
  const [enviando, setEnviando] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    document.title = 'Redefinir Senha | ARKAD Consciência Financeira'
  }, [])

  // Estabelece a sessão de recuperação ANTES de mostrar o formulário.
  // Suporta fluxo implícito (hash com access_token) e PKCE (query com code).
  useEffect(() => {
    const hash = window.location.hash || ''
    const paramsHash = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
    const searchParams = new URLSearchParams(window.location.search)

    const temTokenImplicito = Boolean(paramsHash.get('access_token'))
    const temCodigoPkce = Boolean(searchParams.get('code'))

    let cancelado = false

    const marcarSessaoEstabelecida = () => {
      sessionStorage.setItem(CHAVE_SESSAO_RECOVERY, '1')
      limparParametrosSensiveisDaUrl()
      setEstado('formulario')
    }

    const estabelecerSessao = async () => {
      if (temCodigoPkce) {
        // Fluxo PKCE: troca o código por sessão antes de liberar o formulário.
        const { error } = await supabase.auth.exchangeCodeForSession(window.location.href)
        if (cancelado) return
        if (error) {
          limparParametrosSensiveisDaUrl()
          setEstado('invalido')
          return
        }
        marcarSessaoEstabelecida()
        return
      }

      if (temTokenImplicito) {
        // Fluxo implícito: o cliente Supabase detecta e consome o token do hash
        // (emitindo PASSWORD_RECOVERY no onAuthStateChange). Aguarda a sessão.
        const { data, error } = await supabase.auth.getSession()
        if (cancelado) return
        if (error || !data?.session) {
          limparParametrosSensiveisDaUrl()
          setEstado('invalido')
          return
        }
        marcarSessaoEstabelecida()
        return
      }

      // Sem token na URL: permite continuar somente se a sessão de recuperação
      // já foi estabelecida nesta aba (ex.: F5 no meio do fluxo). Caso contrário,
      // é acesso direto sem token → orientação, nunca 404.
      const recoveryEmAndamento = sessionStorage.getItem(CHAVE_SESSAO_RECOVERY) === '1'
      if (recoveryEmAndamento) {
        const { data } = await supabase.auth.getSession()
        if (cancelado) return
        if (data?.session) {
          setEstado('formulario')
          return
        }
        sessionStorage.removeItem(CHAVE_SESSAO_RECOVERY)
      }
      setEstado('invalido')
    }

    estabelecerSessao()

    return () => {
      cancelado = true
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (enviando) return // bloqueio de envio duplicado

    // Validações locais (requisitos do Supabase: mínimo de 6 caracteres)
    if (!novaSenha) {
      setErroNova('Informe a nova senha')
      return
    }
    if (novaSenha.length < 6) {
      setErroNova('A senha deve ter no mínimo 6 caracteres')
      return
    }
    if (!confirmarSenha) {
      setErroConfirmacao('Confirme a nova senha')
      return
    }
    if (novaSenha !== confirmarSenha) {
      setErroConfirmacao('As senhas não coincidem')
      return
    }

    setErroNova(null)
    setErroConfirmacao(null)
    setErroForm(null)
    setEnviando(true)

    try {
      const { error } = await supabase.auth.updateUser({ password: novaSenha })
      if (error) {
        const msg = (error.message || '').toLowerCase()
        if (
          msg.includes('password') &&
          (msg.includes('short') || msg.includes('weak') || msg.includes('least'))
        ) {
          setErroForm('A senha não atende aos requisitos de segurança (mínimo de 6 caracteres).')
        } else if (
          msg.includes('session') ||
          msg.includes('not authenticated') ||
          msg.includes('login_required')
        ) {
          sessionStorage.removeItem(CHAVE_SESSAO_RECOVERY)
          setErroForm(ERRO_LINK_INVALIDO)
          setEstado('invalido')
        } else {
          setErroForm('Não foi possível redefinir a senha: ' + (error.message || 'erro inesperado'))
        }
        return
      }
      sessionStorage.removeItem(CHAVE_SESSAO_RECOVERY)
      limparParametrosSensiveisDaUrl()
      setEstado('sucesso')
    } catch {
      setErroForm('Ocorreu um erro inesperado ao redefinir a senha.')
    } finally {
      setEnviando(false)
    }
  }

  const handleSolicitarNovoLink = () => {
    sessionStorage.removeItem(CHAVE_SESSAO_RECOVERY)
    limparParametrosSensiveisDaUrl()
    navigate('/recuperar-senha')
  }

  if (estado === 'validando') {
    return (
      <main className="min-h-dvh bg-slate-100 flex flex-col justify-center items-center p-4">
        <div className="w-full max-w-md text-center space-y-3">
          <img
            src={ARKAD_SIMBOLO}
            alt="ARKAD Consciência Financeira"
            width={512}
            height={512}
            className="mx-auto w-14 h-14 object-contain"
          />
          <div
            className="w-10 h-10 mx-auto border-2 border-teal-600 border-t-transparent rounded-full animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <p className="text-xs text-slate-500">Validando seu link de recuperação…</p>
        </div>
      </main>
    )
  }

  if (estado === 'invalido') {
    return (
      <main className="min-h-dvh bg-slate-100 flex flex-col justify-center items-center p-4">
        <div className="w-full max-w-md space-y-6">
          <div className="text-center space-y-2">
            <img
              src={ARKAD_SIMBOLO}
              alt="ARKAD Consciência Financeira"
              width={512}
              height={512}
              className="mx-auto w-14 h-14 object-contain"
            />
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Redefinição de Senha
            </h1>
            <p className="text-xs text-slate-500">{ARKAD_NOME_INSTITUCIONAL}</p>
          </div>

          <Card className="border-slate-200 shadow-sm bg-white">
            <div className="p-6 text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
                <MailX className="w-6 h-6" aria-hidden="true" />
              </div>
              <h2 className="text-base font-semibold text-slate-900">
                Link de recuperação inválido ou expirado
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed" role="alert">
                {ERRO_LINK_INVALIDO}
              </p>
              <div className="flex flex-col gap-2 pt-2">
                <Button
                  type="button"
                  onClick={handleSolicitarNovoLink}
                  className="w-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
                >
                  Solicitar novo link
                </Button>
                <Link
                  to="/entrar"
                  className="text-xs text-slate-500 hover:text-slate-800 hover:underline"
                >
                  Voltar ao login
                </Link>
              </div>
            </div>
          </Card>
        </div>
      </main>
    )
  }

  if (estado === 'sucesso') {
    return (
      <main className="min-h-dvh bg-slate-100 flex flex-col justify-center items-center p-4">
        <div className="w-full max-w-md space-y-6">
          <div className="text-center space-y-2">
            <img
              src={ARKAD_SIMBOLO}
              alt="ARKAD Consciência Financeira"
              width={512}
              height={512}
              className="mx-auto w-14 h-14 object-contain"
            />
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Redefinição de Senha
            </h1>
            <p className="text-xs text-slate-500">{ARKAD_NOME_INSTITUCIONAL}</p>
          </div>

          <Card className="border-slate-200 shadow-sm bg-white">
            <div className="p-6 text-center space-y-4">
              <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                <ShieldCheck className="w-6 h-6" aria-hidden="true" />
              </div>
              <h2 className="text-base font-semibold text-slate-900">
                Senha redefinida com sucesso
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed" role="status">
                Senha redefinida com sucesso. Você já pode entrar no Arkad utilizando sua nova
                senha.
              </p>
              <div className="pt-2">
                <Button
                  type="button"
                  onClick={() => navigate('/entrar')}
                  className="w-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
                >
                  Voltar ao login
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </main>
    )
  }

  // estado === 'formulario'
  return (
    <main className="min-h-dvh bg-slate-100 flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <img
            src={ARKAD_SIMBOLO}
            alt="ARKAD Consciência Financeira"
            width={512}
            height={512}
            className="mx-auto w-14 h-14 object-contain"
          />
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Redefinição de Senha</h1>
          <p className="text-xs text-slate-500">{ARKAD_NOME_INSTITUCIONAL}</p>
        </div>

        <Card className="border-slate-200 shadow-sm bg-white">
          <form onSubmit={handleSubmit} noValidate>
            <CardHeader className="space-y-1">
              <CardTitle className="text-lg">Redefinir senha</CardTitle>
              <CardDescription className="text-xs">
                Defina uma nova senha para acessar sua conta no Arkad.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="nova-senha" className="text-xs flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                  Nova senha
                  <span className="text-red-500" aria-hidden="true">
                    *
                  </span>
                </Label>
                <div className="relative">
                  <Input
                    id="nova-senha"
                    type={mostrarSenhas ? 'text' : 'password'}
                    name="nova-senha"
                    autoComplete="new-password"
                    value={novaSenha}
                    onChange={(e) => {
                      setNovaSenha(e.target.value)
                      if (erroNova) setErroNova(null)
                    }}
                    className={`text-xs pr-10 ${
                      erroNova ? 'border-red-500 focus-visible:ring-red-500' : ''
                    }`}
                    aria-invalid={Boolean(erroNova)}
                    aria-describedby={erroNova ? 'erro-nova-senha' : undefined}
                    required
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute right-0 top-0 h-8 w-8"
                    aria-label={mostrarSenhas ? 'Ocultar senhas' : 'Mostrar senhas'}
                    aria-pressed={mostrarSenhas}
                    onClick={() => setMostrarSenhas((v) => !v)}
                  >
                    {mostrarSenhas ? (
                      <EyeOff className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Eye className="w-4 h-4" aria-hidden="true" />
                    )}
                  </Button>
                </div>
                {erroNova && (
                  <p id="erro-nova-senha" className="text-[11px] text-red-600" role="alert">
                    {erroNova}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="confirmar-senha" className="text-xs">
                  Confirmar nova senha
                  <span className="text-red-500" aria-hidden="true">
                    *
                  </span>
                </Label>
                <Input
                  id="confirmar-senha"
                  type={mostrarSenhas ? 'text' : 'password'}
                  name="confirmar-senha"
                  autoComplete="new-password"
                  value={confirmarSenha}
                  onChange={(e) => {
                    setConfirmarSenha(e.target.value)
                    if (erroConfirmacao) setErroConfirmacao(null)
                  }}
                  className={`text-xs ${
                    erroConfirmacao ? 'border-red-500 focus-visible:ring-red-500' : ''
                  }`}
                  aria-invalid={Boolean(erroConfirmacao)}
                  aria-describedby={erroConfirmacao ? 'erro-confirmar-senha' : undefined}
                  required
                />
                {erroConfirmacao && (
                  <p id="erro-confirmar-senha" className="text-[11px] text-red-600" role="alert">
                    {erroConfirmacao}
                  </p>
                )}
              </div>

              {erroForm && (
                <p className="text-[11px] text-red-600 text-center" role="alert">
                  {erroForm}
                </p>
              )}
            </CardContent>
            <CardFooter className="flex flex-col gap-3">
              <Button
                type="submit"
                disabled={enviando}
                className="w-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
              >
                {enviando ? 'Salvando…' : 'Redefinir senha'}
              </Button>
              <Link
                to="/entrar"
                className="text-xs text-slate-500 hover:text-slate-800 hover:underline"
              >
                Voltar ao login
              </Link>
            </CardFooter>
          </form>
        </Card>
      </div>
    </main>
  )
}
