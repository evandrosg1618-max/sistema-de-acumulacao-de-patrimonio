import React, { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '@/hooks/use-auth'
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
import { ShieldCheck, Lock, Mail } from 'lucide-react'
import { supabase } from '@/lib/supabase/client'
import {
  ARKAD_MARCA_COMPLETA,
  ARKAD_SLOGAN,
  ARKAD_NOME_INSTITUCIONAL,
  ARKAD_NOME_CURTO,
} from '@/lib/arkadBrand'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const { signIn } = useAuth()
  const navigate = useNavigate()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email || !password) {
      toast.error('Preencha e-mail e senha')
      return
    }

    setLoading(true)
    try {
      const { error } = await signIn(email, password)
      if (error) {
        toast.error('Falha ao autenticar: ' + (error.message || 'Verifique seus dados'))
      } else {
        toast.success('Login realizado com sucesso!')
        navigate('/')
      }
    } catch (err: any) {
      toast.error('Ocorreu um erro inesperado.')
    } finally {
      setLoading(false)
    }
  }

  const handleEntrarComGoogle = async () => {
    setLoading(true)
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin },
      })
      if (error) {
        toast.error('Entrar com Google indisponível no momento')
      }
      // Em caso de sucesso o usuário é redirecionado para o provedor
    } catch {
      toast.error('Entrar com Google indisponível no momento')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md space-y-6">
        {/* LOGOMARCA OFICIAL ARKAD — marca completa, sem animação concorrente */}
        <div className="text-center space-y-2">
          <img
            src={ARKAD_MARCA_COMPLETA}
            alt="ARKAD Consciência Financeira"
            width={1024}
            height={1024}
            className="mx-auto w-48 md:w-56 h-auto rounded-xl bg-white object-contain shadow-sm ring-1 ring-slate-200"
          />
          <h1 className="sr-only">{ARKAD_NOME_INSTITUCIONAL}</h1>
          <p className="text-xs text-slate-500">{ARKAD_SLOGAN}</p>
        </div>

        <Card className="border-slate-200 shadow-sm bg-white">
          <form onSubmit={handleSubmit}>
            <CardHeader className="space-y-1">
              <CardTitle className="text-lg">Acessar Conta</CardTitle>
              <CardDescription className="text-xs">
                Entre com seu e-mail e senha para acessar seu espaço patrimonial.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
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
                <div className="flex items-center justify-between">
                  <Label htmlFor="password" className="text-xs flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-slate-400" />
                    Senha
                  </Label>
                  <Link
                    to="/recuperar-senha"
                    className="text-[11px] text-teal-600 hover:text-teal-700 hover:underline"
                  >
                    Esqueceu a senha?
                  </Link>
                </div>
                <Input
                  id="password"
                  type="password"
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
                {loading ? 'Entrando...' : `Entrar no ${ARKAD_NOME_CURTO}`}
              </Button>

              <div className="flex items-center gap-3 w-full" role="separator" aria-label="ou">
                <span className="h-px flex-1 bg-slate-200" aria-hidden="true" />
                <span className="text-[11px] uppercase tracking-wide text-slate-400">ou</span>
                <span className="h-px flex-1 bg-slate-200" aria-hidden="true" />
              </div>

              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={handleEntrarComGoogle}
                className="w-full border-slate-300 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900 text-xs font-semibold"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path
                    fill="#4285F4"
                    d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.57 5.57 0 0 1-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09A11.99 11.99 0 0 0 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.27 14.29A7.2 7.2 0 0 1 4.89 12c0-.8.14-1.57.38-2.29V6.62H1.29a11.99 11.99 0 0 0 0 10.76l3.98-3.09Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.25 2.69 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75Z"
                  />
                </svg>
                Entrar com Google
              </Button>

              <div className="text-center text-xs text-slate-500">
                Não tem uma conta?{' '}
                <Link
                  to="/criar-conta"
                  className="text-teal-600 hover:text-teal-700 font-medium hover:underline"
                >
                  Cadastre-se
                </Link>
              </div>
            </CardFooter>
          </form>
        </Card>

        <div className="text-center flex items-center justify-center gap-1.5 text-[11px] text-slate-400">
          <ShieldCheck className="w-3.5 h-3.5 text-teal-600" />
          <span>Autenticação real via Supabase Auth com RLS</span>
        </div>
      </div>
    </div>
  )
}
