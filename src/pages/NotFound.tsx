import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { ARKAD_SIMBOLO, ARKAD_NOME_INSTITUCIONAL } from '@/lib/arkadBrand'

export default function NotFound() {
  return (
    <div className="min-h-screen bg-[#0A0F1E] flex flex-col items-center justify-center p-6 text-[#F3F6FB] text-center">
      <img
        src={ARKAD_SIMBOLO}
        alt="ARKAD Consciência Financeira"
        width={512}
        height={512}
        className="w-14 h-14 object-contain mb-6 bg-white rounded-2xl p-1"
      />

      <h1 className="text-6xl font-black font-mono text-[#17C3B2] mb-2">404</h1>
      <h2 className="text-xl font-bold mb-2">Página não encontrada</h2>
      <p className="sr-only">{ARKAD_NOME_INSTITUCIONAL}</p>
      <p className="text-xs text-[#96A3B8] max-w-sm mb-6 leading-relaxed">
        O ativo ou a rota que você tentou acessar não foi localizada em nossa base.
      </p>

      <Link
        to="/"
        className="px-5 py-2.5 rounded-xl bg-[#17C3B2] text-[#0A0F1E] font-semibold text-xs hover:bg-[#13A796] transition-all flex items-center gap-2 shadow-lg shadow-[#17C3B2]/20"
      >
        <ArrowLeft className="w-4 h-4" /> Voltar para a Visão Geral
      </Link>
    </div>
  )
}
