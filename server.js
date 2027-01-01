import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, lstatSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { extname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { domainToASCII } from 'node:url'

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.mp4': 'video/mp4', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.pack': 'application/octet-stream'
}

function asset(root, path) {
  if (!path.startsWith('/') || !lstatSync(root).isDirectory()) return
  let file = root
  let info
  for (const part of path.slice(1).split('/')) {
    if (!part || part.startsWith('.') || /[\\:\0]/.test(part) || info?.isFile()) return
    file = join(file, part)
    info = lstatSync(file, { throwIfNoEntry: false })
    if (!info || info.isSymbolicLink()) return
  }
  if (info?.isFile()) return info
}

function emailAddress(value) {
  if (typeof value !== 'string') return
  const [user, raw, ...extra] = value.trim().toLowerCase().split('@')
  if (!user || !raw || extra.length || user.length > 64 || /(^\.|\.\.|\.$|[^a-z0-9.!#$%&'*+/=?^_`{|}~-])/.test(user)) return
  if (/[\s/\\?#:%\0]/.test(raw)) return
  const domain = domainToASCII(raw)
  const email = user + '@' + domain
  if (email.length <= 254 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(domain)) return email
}

const digest = token => createHash('sha256').update(token).digest('hex')
const bot = /bot|crawl|spider|preview|headless|curl|wget|python|^node$|monitor|lighthouse/i

export function localServer({
  root = join(import.meta.dirname, 'public'), directory = join(import.meta.dirname, '.local'), now = Date.now,
  lanAddresses = []
} = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'site.sqlite'))
  db.exec(`
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS features (event TEXT PRIMARY KEY, uses INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY, visits INTEGER, last INTEGER);
    INSERT OR IGNORE INTO counter VALUES (1, 0, NULL);
    CREATE TABLE IF NOT EXISTS subscribers (email TEXT PRIMARY KEY, consented INTEGER, token_hash TEXT UNIQUE);
  `)
  const limits = new Map()
  const server = createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(typeof value === 'string' ? { error: value } : value))
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tiles.maps.eox.at; connect-src 'self' https://tiles.maps.eox.at; media-src 'self' blob:; worker-src 'self' blob:")
    const { host, origin } = req.headers
    const port = ':' + req.socket.localPort
    const address = req.socket.localAddress
    const local = address === '127.0.0.1' && ['localhost' + port, address + port].includes(host)
    const shared = lanAddresses.includes(address) && host === address + port
    if (!local && !shared) return reply(403, 'Use the local address.')
    let path
    try { path = decodeURIComponent(req.url.split('?')[0]) } catch { return reply(400, 'Invalid URL.') }
    try {
      if (!path.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) return reply(405, 'Use GET.')
        if (path === '/') path = '/index.html'
        const type = types[extname(path)]
        const info = type && asset(root, path)
        if (!info) return reply(404, 'File unavailable.')
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'no-cache' })
        if (req.method === 'HEAD') return res.end()
        return createReadStream(join(root, path)).on('error', () => res.destroy()).pipe(res)
      }
      if (!local) return reply(403, 'Local requests only.')
      if (req.method !== 'POST') return reply(405, 'Use POST.')
      if (origin !== undefined && origin !== 'http://' + host) return reply(403, 'Local requests only.')
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'])) return reply(415, 'Use JSON.')
      if (!['/api/visit', '/api/feature', '/api/subscribe', '/api/unsubscribe'].includes(path)) return reply(404, 'Unknown action.')
      const time = now()
      const quota = limits.get(path)
      if (!quota || time >= quota.reset) limits.set(path, { count: 0, reset: time + 60000 })
      if (++limits.get(path).count > (path === '/api/feature' ? 120 : path === '/api/visit' ? 60 : 10)) return reply(429, 'Try again in a minute.')
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (Buffer.byteLength(body) > 1024) return reply(413, 'Request too large.')
      }
      let data
      try { data = JSON.parse(body) } catch { return reply(400, 'Invalid JSON.') }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return reply(400, 'Invalid request.')
      if (path === '/api/visit') {
        // One local instance, one session. No IPs, browser identifiers or cookies.
        const agent = req.headers['user-agent']
        if (agent && !bot.test(agent)) {
          db.prepare('UPDATE counter SET visits = visits + (last IS NULL OR ? - last >= 1800000), last = ? WHERE id = 1').run(time, time)
        }
        return reply(200, db.prepare('SELECT visits FROM counter WHERE id = 1').get())
      }
      if (path === '/api/feature') {
        // Fixed aggregate counters, no visitor IDs, file properties or journey data.
        const allowed = ['manual','photos','google','view_local','view_satellite','export_local','export_satellite']
        if (Object.keys(data).length !== 1 || !allowed.includes(data.event)) return reply(400, 'Unknown event.')
        db.prepare('INSERT INTO features VALUES (?,1) ON CONFLICT(event) DO UPDATE SET uses=uses+1').run(data.event)
        return reply(200, {ok:true})
      }
      if (path === '/api/subscribe') {
        if (data.website) return reply(400, 'Leave the website field empty.')
        if (data.consent !== true) return reply(400, 'Please confirm you want updates.')
        const email = emailAddress(data.email)
        if (!email) return reply(400, 'Check your email address.')
        const token = randomBytes(32).toString('hex')
        const result = db.prepare('INSERT OR IGNORE INTO subscribers VALUES (?, ?, ?)').run(email, time, digest(token))
        return reply(200, result.changes ? { token } : {})
      }
      if (typeof data.token !== 'string' || !/^[a-f0-9]{64}$/.test(data.token)) return reply(400, 'Invalid removal link.')
      db.prepare('DELETE FROM subscribers WHERE token_hash = ?').run(digest(data.token))
      return reply(200, {})
    } catch {
      reply(500, 'Local storage unavailable. Please try again.')
    }
  })
  server.on('close', () => db.close())
  return server
}

if (import.meta.main) {
  const lan = process.argv.includes('--lan')
  const lanAddresses = lan ? Object.values(networkInterfaces()).flat()
    .filter(net => !net.internal && net.family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(net.address))
    .map(net => net.address) : []
  const app = localServer({ lanAddresses })
  app.listen(Number(process.env.PORT || 4173), lanAddresses.length ? '0.0.0.0' : '127.0.0.1', () => {
    const port = app.address().port
    console.log('Local preview at http://127.0.0.1:' + port)
    for (const address of lanAddresses) console.log('Phone preview at http://' + address + ':' + port)
    if (lan && !lanAddresses.length) console.log('No private IPv4 address found. Check your Wi-Fi connection.')
  })
}
