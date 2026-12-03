/* ARKAD Consciência Financeira — service worker conservador.
 *
 * REGRA: NUNCA cachear respostas autenticadas, dados financeiros, dados
 * sensíveis ou tokens. Apenas o app shell estático (build do Vite) é
 * pré-cacheado; tudo que é request para Supabase (auth, REST, storage,
 * functions) ou qualquer chamada autenticada passa SEMPRE direto pela rede.
 * Sem operações financeiras offline nesta entrega.
 */
const CACHE_NAME = 'arkad-shell-v1'

// Apenas artefatos estáticos do build (hash no nome pelo Vite).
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

const HOST_NUNCA_CACHEADO = [
  'dagtlwojkqyivnjgveda.supabase.co', // Supabase (auth, REST, storage, edge functions)
  'sap.goskip.app', // publicação oficial
  'goskip.dev', // skip.js da plataforma
]

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)

  // 1) Hosts sensíveis/autenticados: SEMPRE rede, sem tocar no cache.
  if (HOST_NUNCA_CACHEADO.includes(url.hostname)) return

  // 2) API/sessão em qualquer host: SEMPRE rede.
  if (
    url.pathname.startsWith('/auth/') ||
    url.pathname.startsWith('/rest/') ||
    url.pathname.startsWith('/functions/') ||
    url.pathname.startsWith('/storage/') ||
    url.pathname.startsWith('/api/')
  ) {
    return
  }

  // 3) Same-origin, estático do build (assets com hash, ícones, manifest):
  //    cache-first, caindo para a rede e populando o cache.
  if (req.mode === 'same-origin' || url.origin === self.location.origin) {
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
  }
})
