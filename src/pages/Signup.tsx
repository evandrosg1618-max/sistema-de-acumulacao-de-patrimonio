import React, { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'
import { invitationService } from '@/services/sap'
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
import { toast } from 'sonner'
import { ShieldCheck, User, Lock, Mail, Users } from 'lucide-react'
import { ARKAD_MARCA_COMPLETA, ARKAD_SLOGAN, ARKAD_NOME_INSTITUCIONAL } from '@/lib/arkadBrand'

export default function Signup() {
  const [searchParams] = useSearchParams()
  const inviteToken = searchParams.get('invite')
  const emailParam = searchParams.get('email')

  const [nome, setNome] = useState('')
  const [email, setEmail] = useState(emailParam || '')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const { signUp, refreshProfileAndWorkspaces } = useAuth()
  const navigate = useNavigate()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email || !password || !nome) {
      toast.error('Preencha todos os campos obrigatórios')
      return
    }

    if (password.length < 8) {
      toast.error('A senha deve conter no mínimo 8 caracteres')
      return
    }

    setLoading(true)
    try {
      const { error } = await signUp(email, password, nome)
      if (error) {
        toast.error('Erro ao cadastrar: ' + (error.message || 'Verifique seus dados'))
      } else {
        // Se houver inviteToken, redireciona para a rota do convite para aceitá-lo automaticamente
        if (inviteToken) {
          // Verifica se o convite é destinado ao e-mail do usuário recém-autenticado
          let emailConfere = false
          try {
            const convite = await invitationService.getByToken(inviteToken)
            const emailConvite = String(convite?.email ?? '')
              .trim()
              .toLowerCase()
            const emailUsuario = email.trim().toLowerCase()
            emailConfere =
              Boolean(convite?.encontrado) && emailConvite !== '' && emailConvite === emailUsuario
          } catch (verErr) {
            console.warn('Falha ao verificar convite antes do aceite:', verErr)
            toast.error(
              'Não foi possível verificar o convite. Tente novamente pelo link do convite.',
            )
            return
          }
          if (!emailConfere) {
            toast.error(
              'Este convite foi enviado para outro e-mail. Use o e-mail convidado para aceitá-lo.',
            )
            return
          }

          try {
            await invitationService.aceitar(inviteToken)
            toast.success('Cadastro realizado e convite aceito com sucesso!')
            await refreshProfileAndWorkspaces()
            navigate('/')
            return
          } catch (invErr) {
            console.warn('Auto-aceite falhou, direcionando para tela de convite:', invErr)
            navigate(`/convite/${inviteToken}`)
            return
          }
        }

        toast.success('Cadastro realizado! Seu espaço familiar foi gerado.')
        navigate('/')
      }
    } catch (err: any) {
      toast.error('Ocorreu um erro inesperado.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-2">
          <img
            src={ARKAD_MARCA_COMPLETA}
            alt="ARKAD Consciência Financeira"
            width={1024}
            height={1024}
            className="mx-auto w-40 md:w-48 h-auto rounded-xl bg-white object-contain shadow-sm ring-1 ring-slate-200"
          />
          <h1 className="sr-only">{ARKAD_NOME_INSTITUCIONAL}</h1>
          <p className="text-sm font-semibold text-slate-700">Criar Espaço Familiar</p>
          <p className="text-xs text-slate-500">{ARKAD_SLOGAN}</p>
        </div>

        <Card className="border-slate-200 shadow-sm bg-white">
          <form onSubmit={handleSubmit}>
            <CardHeader className="space-y-1">
              <CardTitle className="text-lg flex items-center justify-between">
                <span>Novo Cadastro</span>
                {inviteToken && (
                  <span className="text-[11px] font-semibold text-teal-600 bg-teal-50 px-2 py-0.5 rounded border border-teal-200">
                    Com Convite
                  </span>
                )}
              </CardTitle>
              <CardDescription className="text-xs">
                {inviteToken
                  ? 'Cadastre-se para aceitar o convite e acessar o espaço familiar compartilhado.'
                  : 'Ao se cadastrar, seu perfil e seu primeiro workspace familiar são provisionados automaticamente.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="nome" className="text-xs flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-slate-400" />
                  Nome Completo
                </Label>
                <Input
                  id="nome"
                  type="text"
                  placeholder="Ex: Carlos Oliveira"
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  className="text-xs"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="email" className="text-xs flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  E-mail
                </Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="seu@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="text-xs"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password" className="text-xs flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                  Senha (mínimo 8 dígitos)
                </Label>
                <Input
                  id="password"
                  type="password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="text-xs"
                  required
                />
              </div>
            </CardContent>

            <CardFooter className="flex flex-col gap-3">
              <Button
                type="submit"
                disabled={loading}
                className="w-full bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold"
              >
                {loading ? 'Cadastrando...' : 'Criar Conta e Iniciar'}
              </Button>

              <div className="text-center text-xs text-slate-500">
                Já possui uma conta?{' '}
                <Link
                  to="/entrar"
                  className="text-teal-600 hover:text-teal-700 font-medium hover:underline"
                >
                  Fazer login
                </Link>
              </div>
            </CardFooter>
          </form>
        </Card>

        <div className="text-center flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
          <ShieldCheck className="w-3.5 h-3.5 text-teal-600" />
          <span>Isolamento total por Workspace e Row-Level Security</span>
        </div>
      </div>
    </div>
  )
}
