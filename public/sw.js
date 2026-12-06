/* ARKAD Consciência Financeira — service worker conservador.
 *
 * REGRA: NUNCA cachear respostas autenticadas, dados financeiros, dados
 * sensíveis ou tokens. Tudo que é request para Supabase (auth, REST, storage,
 * functions), qualquer chamada com credencial ou qualquer API passa SEMPRE
 * direto pela rede, sem tocar no cache.
 *
 * Estratégia de cache (a partir de arkad-shell-v2):
 * - Navegações ("/", rotas do SPA) e demais estáticos NÃO-hashados:
 *   NETWORK-FIRST — tenta a rede primeiro; o cache só entra como fallback
 *   offline; toda resposta de rede atualiza o cache. Assim um novo deploy
 *   aparece nos dispositivos com apenas um recarregar.
 * - Assets estáticos com hash no nome (js/css/imagens do build): CACHE-FIRST,
 *   pois são imutáveis — nomes novos a cada build, nunca ficam velhos.
 * Sem operações financeiras offline nesta entrega.
 */
const CACHE_NAME = 'arkad-shell-v2'

// Apenas artefatos estáticos do build (hash no nome pelo Vite) + shell offline.
const PRECACHE_URLS = ['/', '/manifest.webmanifest']

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  )
})

// Hosts de dados sensíveis/plataforma: requisições CROSS-ORIGIN para eles
// nunca passam pelo cache (vão sempre à rede). Same-origin continua coberto
// pelas regras de navegação/asset abaixo.
const HOST_NUNCA_CACHEADO = [
  'dagtlwojkqyivnjgveda.supabase.co', // Supabase (auth, REST, storage, edge functions)
  'arkad.goskip.app', // publicação oficial (origem atual)
  'sap.goskip.app', // publicação histórica (compatibilidade)
  'goskip.dev', // skip.js da plataforma
]

const PREFIXOS_API_SEM_CACHE = ['/auth/', '/rest/', '/functions/', '/storage/', '/api/']

// Assets imutáveis do build: /assets/* e qualquer nome com hash do Vite
// (ex.: /assets/index-D9xK3q2f.js, /assets/logo-B1cA9x.png).
function ehAssetImutavel(pathname) {
  return pathname.startsWith('/assets/') || /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/i.test(pathname)
}

function ehNavegacao(req, url) {
  return req.mode === 'navigate' || req.destination === 'document' || url.pathname === '/'
}

async function servirRedePrimeiro(req) {
  try {
    const res = await fetch(req)
    if (res && res.ok && res.type === 'basic') {
      const copia = res.clone()
      const cache = await caches.open(CACHE_NAME)
      await cache.put(req, copia)
    }
    return res
  } catch (err) {
    // Offline: cai para o cache; navegação sem match usa o shell pré-cacheado.
    const cached = (await caches.match(req)) || (await caches.match('/'))
    if (cached) return cached
    throw err
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)

  // 1) API/sessão em qualquer host: SEMPRE rede.
  if (PREFIXOS_API_SEM_CACHE.some((p) => url.pathname.startsWith(p))) return

  // 2) Qualquer request autenticado: SEMPRE rede.
  if (req.headers.has('authorization')) return

  // 3) Hosts sensíveis/plataforma (cross-origin): SEMPRE rede, sem tocar no cache.
  if (url.origin !== self.location.origin && HOST_NUNCA_CACHEADO.includes(url.hostname)) return

  // 4) Same-origin:
  if (url.origin === self.location.origin) {
    if (!ehNavegacao(req, url) && ehAssetImutavel(url.pathname)) {
      // 4a) Asset com hash: CACHE-FIRST (imutável, seguro).
      event.respondWith(
        caches.match(req).then((cached) => {
          if (cached) return cached
          return fetch(req).then((res) => {
            if (res && res.ok && res.type === 'basic') {
              const copia = res.clone()
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copia))
            }
            return res
          })
        }),
      )
      return
    }
    // 4b) Navegações e demais estáticos: NETWORK-FIRST com fallback offline.
    event.respondWith(servirRedePrimeiro(req))
  }
})
