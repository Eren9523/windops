// Shared by the release page and its scoped service worker. Only static
// build artifacts with known hashes can be fetched from the two networks.
function windNetwork(scope) {
  const origins = {
    pages: 'https://eren9523.github.io/windops/',
    primary: 'https://windops.eren9523.fun/',
    alt: 'https://windops.eren9523.fun:8443/'
  }
  const manifest = {"app-3e059ee85dff64237c.js":"sha256-PgWe6F3/ZCN8x8Xy3SXqxmCnv9kde2KQvgkznW+N/IU=","TrendChart-DJ59E2Vq.js":"sha256-LEt7waJyzVBCkcrLkSFoACNWElwwbAyD2cU7Y16V6/g=","nacelle-CqBPimz_.webp":"sha256-VLusjBLjPiguSUFexFmkfdnZQ94X9kNfJXqlKRPYiX8=","motor-Di_t2SlX.webp":"sha256-9vimX6P8QmJcHv9Vp5nO4Irezo1YhTRYDQG8rd6oKIA=","kelmarsh-DA8iaHum.json":"sha256-0pE34mpdGOpT6Az38n9svnbB3Ufs5VwObCJbpCZuXbk="}
  const prefix = 'windops-static-v3:' + new URL(scope).pathname + ':'
  const cacheName = prefix + 'bc77baa054c2afb493'
  const local = Object.keys(origins).find(id => origins[id] === scope)
  const pending = new Map()
  const key = name => new URL(name, scope).href
  const cache = async () => {
    try { return await caches.open(cacheName) } catch { return null }
  }
  async function valid(bytes, expected) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return 'sha256-' + btoa(String.fromCharCode(...hash)) === expected
  }
  function asResponse(name, bytes) {
    const type = name.endsWith('.webp') ? 'image/webp' :
      name.endsWith('.json') ? 'application/json' : 'text/javascript; charset=utf-8'
    return new Response(bytes, {headers: {'Content-Type': type}})
  }
  async function download(name, source, signal) {
    const url = source === 'local' ? key(name) : new URL(name, origins[source]).href
    const response = await fetch(url, {
      signal, credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
      cache:'force-cache', integrity:manifest[name]
    })
    if (response.status !== 200) throw Error('Missing release asset')
    const bytes = await response.arrayBuffer()
    if (!await valid(bytes, manifest[name])) throw Error('Wrong release')
    return {source, bytes}
  }
  async function load(name, prefer) {
    const saved = await cache()
    if (saved) {
      try {
        const hit = await saved.match(key(name))
        if (hit) {
          const bytes = await hit.arrayBuffer()
          if (await valid(bytes, manifest[name])) return {source:'cache', bytes}
          await saved.delete(key(name))
        }
      } catch { /* Storage is optional. */ }
    }
    const stop = new AbortController()
    const deadline = setTimeout(() => stop.abort(), 20000)
    const timers = []
    // The first file races end to end. Use the winner for later requests and
    // hedge only after a delay or a failure. Avoid extra data on slow devices.
    const order = local ? ['pages','primary','alt'] : ['local']
    if (order.includes(prefer)) order.unshift(...order.splice(order.indexOf(prefer),1))
    const delays = prefer ? [0,900,2400] : [0,0,1800]
    const wake = []
    try {
      const attempts = order.map((source, i) => {
        const start = new Promise(resolve => {
          wake[i] = resolve
          if (!delays[i]) resolve()
          else timers.push(setTimeout(resolve,delays[i]))
        })
        return start.then(() => download(name,source,stop.signal)).catch(error => {
          if (!stop.signal.aborted) wake.slice(i+1).forEach(go => go())
          throw error
        })
      })
      const winner = await Promise.any(attempts)
      stop.abort()
      if (saved) {
        try { await saved.put(key(name),asResponse(name,winner.bytes)) } catch { /* Quota */ }
      }
      return winner
    } finally {
      timers.forEach(clearTimeout)
      stop.abort()
    }
  }
  function get(name, prefer) {
    if (!Object.hasOwn(manifest,name)) return Promise.reject(Error('Unknown release asset'))
    if (!pending.has(name)) pending.set(name,load(name,prefer).finally(() => pending.delete(name)))
    return pending.get(name)
  }
  return {manifest,cacheName,prefix,local,origins,get,asResponse,valid}
}

// One installation per WindOps scope. Never intercept sibling project paths.
const scope = self.registration.scope
const net = windNetwork(scope)
const home = 'sha256-4IGwwQ9+c4Zx9YieESRVsqjKrob/QuyWJN+DeCyNFvk='
const page = new URL(scope)
let prefer = net.local
async function storePage() {
  const cache = await caches.open(net.cacheName)
  const get = policy => fetch(scope, {integrity:home,cache:policy,credentials:'omit',redirect:'error'})
  const response = await get('force-cache').catch(() => get('reload'))
  if (!response.ok || !await net.valid(await response.clone().arrayBuffer(),home)) throw Error('Incomplete update')
  await cache.put(scope,response)
}
self.addEventListener('install',event => {
  event.waitUntil(storePage().then(() => self.skipWaiting()))
})
self.addEventListener('activate',event => {
  event.waitUntil((async () => {
    const previous = (await caches.keys()).filter(k => k.startsWith(net.prefix) && k !== net.cacheName)
    await Promise.all(previous.slice(0,-1).map(k => caches.delete(k)))
    await self.clients.claim()
  })())
})
self.addEventListener('fetch',event => {
  const req = event.request, url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== page.origin || !url.pathname.startsWith(page.pathname) ||
      url.search || req.headers.has('Range') || req.headers.has('Authorization')) return
  const name = url.pathname.slice(page.pathname.length)
  if (req.mode === 'navigate' && (name === '' || name === 'index.html')) {
    event.respondWith(caches.match(scope,{cacheName:net.cacheName}).then(r => r || fetch(req)))
  } else if (Object.hasOwn(net.manifest,name) && req.destination === 'image') {
    // Network module downloads use fetch with an empty destination. Do not
    // recursively proxy them back through the same race.
    event.respondWith(net.get(name,prefer).then(r => net.asResponse(name,r.bytes)))
  }
})
self.addEventListener('message',event => {
  if (event.data?.type !== 'wind-warm' || !event.source?.url?.startsWith(scope)) return
  if (Object.hasOwn(net.origins,event.data.prefer)) prefer = event.data.prefer
  event.waitUntil((async () => {
    for (const name of Object.keys(net.manifest)) await net.get(name,prefer).catch(() => {})
  })())
})
