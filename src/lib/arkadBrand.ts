/**
 * Identidade oficial ARKAD Consciência Financeira (rebrand SAP → ARKAD).
 *
 * REGRA FUNDAMENTAL: os assets abaixo são os PNGs OFICIAIS — proibido
 * recriar, vetorizar, redesenhar ou substituir por letra/emoji/ícone genérico.
 * Marca completa, símbolo, 1024, 180, 192 e 512 apontam para os arquivos
 * oficiais anexados à conversa (storage de anexos do projeto);
 * favicons 16/32 e maskable-512 são os uploads oficiais salvos em src/assets/.
 */

const BASE =
  'https://dagtlwojkqyivnjgveda.supabase.co/storage/v1/object/public/message-attachments/062e6ffe-ba75-4f27-8246-a3fa644180a7'

/** Marca completa (símbolo + ARKAD + Consciência Financeira + slogan) — tela de login/identidade institucional */
export const ARKAD_MARCA_COMPLETA = `${BASE}/arkad-marca-completa-original-f0de4.png`

/** Símbolo isolado (A + sol nascente + horizonte) — menu lateral/cabeçalho */
export const ARKAD_SIMBOLO = `${BASE}/arkad-simbolo-original-recorte-61217.png`

/** Alta resolução (1024) */
export const ARKAD_ICON_1024 = `${BASE}/arkad-icon-1024-82d2d.png`

/** Apple Touch Icon (180) — também referenciado no index.html */
export const ARKAD_ICON_180 = `${BASE}/arkad-180-60a56.png`

/** Ícone PWA 192 — também referenciado no manifest.webmanifest */
export const ARKAD_ICON_192 = `${BASE}/arkad-icon-192-61276.png`

/** Ícone PWA 512 — também referenciado no manifest.webmanifest */
export const ARKAD_ICON_512 = `${BASE}/arkad-icon-512-fc189.png`

/** Favicon oficial 32 (upload oficial em src/assets/) */
export const ARKAD_FAVICON_32 = '/src/assets/arkad-32-95ac1.png'

/** Favicon oficial 16 (upload oficial em src/assets/) */
export const ARKAD_FAVICON_16 = '/src/assets/arkad-16-bfe59.png'

/** Ícone adaptável Android (upload oficial em src/assets/) */
export const ARKAD_MASKABLE_512 = '/src/assets/arkad-maskable-512-8ce52.png'

/** Nome curto (interface, PWA short_name) */
export const ARKAD_NOME_CURTO = 'ARKAD'

/** Nome institucional (títulos, tela de login, PWA name) */
export const ARKAD_NOME_INSTITUCIONAL = 'ARKAD Consciência Financeira'

/** Slogan oficial */
export const ARKAD_SLOGAN = 'Clareza para prosperar. Liberdade para viver.'

/** Cor institucional do tema (PWA theme_color) */
export const ARKAD_THEME_COLOR = '#164E59'
