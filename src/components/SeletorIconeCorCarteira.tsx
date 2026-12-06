import React from 'react'
import { Banknote, Check, Coins, Home, PiggyBank, ShoppingBag, Wallet } from 'lucide-react'
import { Label } from '@/components/ui/label'

/**
 * B2.2 — Seletor visual (ícone + cor) das carteiras de dinheiro em espécie,
 * no padrão visual do formulário "Incluir nova conta bancária" da ContasPage
 * (paleta + grid de ícones; sem dependência do picker de instituições, que é
 * específico de contas/cartões).
 */

export const PALETA_CORES_CARTEIRA = [
  '#10B981', // Verde Emerald (padrão do dinheiro em espécie)
  '#0EA5E9', // Azul Sky
  '#6366F1', // Indigo
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#8B5CF6', // Purple
  '#14B8A6', // Teal
  '#E11D48', // Rose
  '#64748B', // Slate
]

export const COR_PADRAO_CARTEIRA = '#10B981'
export const ICONE_PADRAO_CARTEIRA = 'wallet'

const ICONES_CARTEIRA: { id: string; label: string; Icon: any }[] = [
  { id: 'wallet', label: 'Carteira', Icon: Wallet },
  { id: 'banknote', label: 'Notas', Icon: Banknote },
  { id: 'coins', label: 'Troco', Icon: Coins },
  { id: 'piggy-bank', label: 'Cofrinho', Icon: PiggyBank },
  { id: 'shopping-bag', label: 'Compras', Icon: ShoppingBag },
  { id: 'home', label: 'Casa', Icon: Home },
]

/** Ícone renderizável a partir do id salvo (fallback = ícone padrão Wallet) */
export const IconeCarteira: React.FC<{ id?: string | null; className?: string }> = ({
  id,
  className = 'w-5 h-5',
}) => {
  const item = ICONES_CARTEIRA.find((i) => i.id === id) || ICONES_CARTEIRA[0]
  const Icon = item.Icon
  return <Icon className={className} aria-hidden="true" />
}

export interface SeletorVisualIconeCorCarteiraProps {
  icone: string
  cor: string
  onIconeChange: (id: string) => void
  onCorChange: (cor: string) => void
}

export const SeletorVisualIconeCorCarteira: React.FC<SeletorVisualIconeCorCarteiraProps> = ({
  icone,
  cor,
  onIconeChange,
  onCorChange,
}) => {
  return (
    <div className="space-y-4">
      <div>
        <Label className="text-xs font-semibold text-slate-700">Ícone da Carteira</Label>
        <div
          className="grid grid-cols-6 gap-2 mt-2"
          role="radiogroup"
          aria-label="Ícone da carteira"
        >
          {ICONES_CARTEIRA.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={icone === id}
              aria-label={`Ícone ${label}`}
              title={label}
              onClick={() => onIconeChange(id)}
              className={`h-10 rounded-xl border-2 flex items-center justify-center transition ${
                icone === id
                  ? 'border-slate-900 bg-slate-900/5'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <Icon className="w-4.5 h-4.5 text-slate-700" />
            </button>
          ))}
        </div>
      </div>

      <div>
        <Label className="text-xs font-semibold text-slate-700">Cor da Carteira</Label>
        <div
          className="flex items-center gap-2 mt-2 flex-wrap"
          role="radiogroup"
          aria-label="Cor da carteira"
        >
          {PALETA_CORES_CARTEIRA.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={cor === c}
              aria-label={`Cor ${c}`}
              onClick={() => onCorChange(c)}
              className="w-7 h-7 rounded-full border-2 transition flex items-center justify-center text-white"
              style={{ backgroundColor: c, borderColor: cor === c ? '#0f172a' : 'transparent' }}
            >
              {cor === c && <Check className="w-3.5 h-3.5 stroke-[3]" />}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export { SeletorVisualIconeCorCarteira as default }
