import React from 'react'
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom'
import { Toaster } from '@/components/ui/toaster'
import { Toaster as Sonner } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider, useAuth } from '@/hooks/use-auth'
import { GlobalLoadingProvider } from '@/contexts/LoadingContext'
import Layout from './components/Layout'
import Index from './pages/Index'
import Settings from './pages/Settings'
import Auditoria from './pages/Auditoria'
import Usuarios from './pages/Usuarios'
import ContasPage from './pages/ContasPage'
import CartoesPage from './pages/CartoesPage'
import MeiosPagamentoPage from './pages/MeiosPagamentoPage'
import CategoriasPage from './pages/CategoriasPage'
import OrcamentosPage from './pages/OrcamentosPage'
import LancamentosPage from './pages/LancamentosPage'
import CalculadoraDecisaoPage from './pages/CalculadoraDecisaoPage'
import { ImportarFaturaPage } from './pages/ImportarFaturaPage'
import { ImportarFaturaErrorBoundary } from './components/ImportarFaturaErrorBoundary'
import CapturarNfcePage from './pages/CapturarNfcePage'
import PlaceholderPage from './pages/PlaceholderPage'
import Login from './pages/Login'
import Signup from './pages/Signup'
import ForgotPassword from './pages/ForgotPassword'
import RedefinirSenha from './pages/RedefinirSenha'
import ConvitePage from './pages/ConvitePage'
import NotFound from './pages/NotFound'

import { CapturaNfceErrorBoundary } from './components/captura/CapturaNfceErrorBoundary'

// Protected Route Guard
const ProtectedRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, loading } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center text-teal-400 gap-3">
        <div className="w-10 h-10 border-2 border-teal-400 border-t-transparent rounded-full animate-spin" />
        <span className="text-xs font-semibold text-slate-300">
          Carregando ARKAD Consciência Financeira…
        </span>
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/entrar" replace />
  }

  return <>{children}</>
}

// Public Route Guard (redirects to / if logged in)
const PublicRoute = ({ children }: { children: React.ReactNode }) => {
  const { user, loading } = useAuth()

  if (loading) {
    return null
  }

  if (user) {
    return <Navigate to="/" replace />
  }

  return <>{children}</>
}

const AppRoutes = () => {
  // C1 — a edição/ajuste/conciliação da carteira acontece DENTRO de Minhas
  // Contas/Carteira; o lápis da carteira navega de volta à Página Inicial,
  // que abre o modal de edição (via evento arkad:editar-carteira).
  const navigate = useNavigate()
  return (
    <Routes>
      {/* Public Auth Routes */}
      <Route
        path="/entrar"
        element={
          <PublicRoute>
            <Login />
          </PublicRoute>
        }
      />
      <Route
        path="/criar-conta"
        element={
          <PublicRoute>
            <Signup />
          </PublicRoute>
        }
      />
      <Route
        path="/signup"
        element={
          <PublicRoute>
            <Signup />
          </PublicRoute>
        }
      />
      <Route
        path="/recuperar-senha"
        element={
          <PublicRoute>
            <ForgotPassword />
          </PublicRoute>
        }
      />
      {/* Rota pública de redefinição de senha — destino do link do e-mail de recuperação.
        Fora da guarda de autenticação: durante o recovery o usuário tem sessão temporária,
        e PublicRoute redirecionaria para "/" antes de a nova senha ser definida. */}
      <Route path="/redefinir-senha" element={<RedefinirSenha />} />
      {/* Rota Pública de Convite */}
      <Route path="/convite/:token" element={<ConvitePage />} />

      {/* Protected Application Routes wrapped in Layout */}
      <Route
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route path="/" element={<Index />} />
        <Route path="/configuracoes" element={<Settings />} />
        <Route path="/auditoria" element={<Auditoria />} />
        <Route path="/usuarios" element={<Usuarios />} />

        {/* Build 1: Cadastros Essenciais Reais (CRUDs completos conectados ao Supabase) */}
        {/* Build C1 — a edição/ajuste/conciliação da carteira acontece DENTRO de
          Minhas Contas/Carteira: o modal da carteira vive no Index (Página Inicial)
          e é acionado via prop ao voltar da rota. */}
        <Route
          path="/contas"
          element={
            <ContasPage
              aoEditarCarteira={(carteira) => {
                window.dispatchEvent(new CustomEvent('arkad:editar-carteira', { detail: carteira }))
                navigate('/')
              }}
            />
          }
        />
        <Route path="/cartoes" element={<CartoesPage />} />
        <Route
          path="/importar-fatura"
          element={
            <ImportarFaturaErrorBoundary>
              <ImportarFaturaPage />
            </ImportarFaturaErrorBoundary>
          }
        />
        <Route
          path="/capturar-nfce"
          element={
            <CapturaNfceErrorBoundary>
              <CapturarNfcePage />
            </CapturaNfceErrorBoundary>
          }
        />
        <Route path="/meios-pagamento" element={<MeiosPagamentoPage />} />
        <Route path="/categorias" element={<CategoriasPage />} />
        <Route path="/orcamento" element={<OrcamentosPage />} />

        {/* Build 2: Lançamentos Financeiros Reais */}
        <Route path="/lancamentos" element={<LancamentosPage />} />
        {/* Calculadora Pix × Cartão */}
        <Route path="/calculadora" element={<CalculadoraDecisaoPage />} />
        <Route
          path="/relatorios"
          element={
            <PlaceholderPage
              title="Relatórios & Gráficos Gerenciais"
              description="Distribuição por categorias, fluxo de caixa, evolução de patrimônio e comparativos."
              buildNumber={7}
              buildName="Relatórios & Metas"
              deliverables={[
                'Comprometimento geral da renda familiar',
                'Acumulação de Patrimônio e Liberdade Financeira',
                'Relatórios detalhados com gráficos por período e centro de custo',
              ]}
            />
          }
        />
        <Route
          path="/fixos"
          element={
            <PlaceholderPage
              title="Lançamentos Fixos & Recorrentes"
              description="Séries recorrentes materializadas mês a mês sem antecipar faturas futuras de cartão."
              buildNumber={5}
              buildName="Fixos & Projeções"
              deliverables={[
                'Séries fixas com prazo determinado ou indeterminado',
                'Materialização idempotente por competência',
                'Escopos de alteração: Apenas este, Este e próximos, Todos',
              ]}
            />
          }
        />
      </Route>

      {/* Fallback 404 */}
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}

const App = () => (
  <BrowserRouter>
    <AuthProvider>
      <GlobalLoadingProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <AppRoutes />
        </TooltipProvider>
      </GlobalLoadingProvider>
    </AuthProvider>
  </BrowserRouter>
)

export default App
