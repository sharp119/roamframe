import { metricsProperties } from '../../public/metrics.js'

// Best-effort burst protection per warm Pages instance. No IPs go to D1.
const bursts = new Map()
let minute = 0
function overLimit(ip, action) {
  if (!ip) return false
  const now = Math.floor(Date.now() / 60000)
  if (minute !== now) {
    minute = now
    bursts.clear()
  }
  const key = action + ':' + ip
  const count = (bursts.get(key) || 0) + 1
  if (count === 1 && bursts.size >= 4096) bursts.delete(bursts.keys().next().value)
  bursts.set(key, count)
  return count > ({ subscribe: 5, unsubscribe: 15, visit: 60, metrics: 180, session: 120 })[action]
}

function reply(status, data) {
  return Response.json(typeof data === 'string' ? { error: data } : data, {
    status, headers: { 'Cache-Control': 'no-store' }
  })
}

async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function onRequest({ request, params: { action }, env: { DB } }) {
  if (!['visit', 'metrics', 'session', 'subscribe', 'unsubscribe'].includes(action)) return reply(404, 'Unknown action.')
  if (request.method !== 'POST') return reply(405, 'Use POST.')
  const headers = request.headers
  if (headers.get('Origin') !== new URL(request.url).origin) return reply(403, 'Use this site.')
  if (!/^application\/json(?:;|$)/i.test(headers.get('Content-Type'))) return reply(415, 'Use JSON.')
  if (!headers.has('Content-Length') || Number(headers.get('Content-Length')) > 1024) return reply(413, 'Invalid body length.')
  if (overLimit(headers.get('CF-Connecting-IP'), action)) return reply(429, 'Too many requests. Try again in a minute.')
  const data = await request.json().catch(() => null)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return reply(400, 'Invalid request.')
  if (!DB) return reply(503, 'Storage unavailable.')
  const optedOut = headers.get('DNT') === '1' || headers.get('Sec-GPC') === '1'
  const day = new Date().toISOString().slice(0, 10)
  try {
    if (action === 'visit') {
      if (Object.keys(data).length) return reply(400, 'Invalid request.')
      const agent = headers.get('User-Agent')
      if (!optedOut && agent && !/bot|crawl|spider|preview|headless|curl|wget|python|^node$|monitor|lighthouse/i.test(agent)) {
        await DB.prepare('INSERT INTO page_views VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET views = views + 1').bind(day).run()
      }
      return reply(200, await DB.prepare('SELECT COALESCE(sum(views), 0) AS visits FROM page_views').first())
    }
    if (action === 'session') {
      if (optedOut || data.consent !== true) return reply(403, 'Permission required.')
      const validId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
      if (Object.keys(data).length !== 5 || !validId(data.id) || !validId(data.visitor) ||
          !Number.isInteger(data.seconds) || data.seconds < 0 || data.seconds > 86400 ||
          !Number.isInteger(data.step) || data.step < 0 || data.step > 6) return reply(400, 'Invalid session.')
      const [id, visitor] = await Promise.all([hashToken(data.id), hashToken(data.visitor)])
      const save = DB.prepare(`INSERT INTO sessions(id, visitor, day, seconds, step) VALUES (?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET seconds=max(seconds,excluded.seconds), step=max(step,excluded.step)
        WHERE visitor=excluded.visitor`).bind(id, visitor, day, data.seconds, data.step)
      if (data.seconds === 0 && data.step === 0) {
        await DB.batch([DB.prepare("DELETE FROM sessions WHERE day < date('now','-29 days')"), save])
      } else await save.run()
      return reply(200, {})
    }
    if (action === 'metrics') {
      if (optedOut || data.consent !== true) return reply(403, 'Permission required.')
      const properties = metricsProperties(data.event, data.properties, true)
      if (!properties || Object.keys(data).length !== 3) return reply(400, 'Unknown metric.')
      if (data.event === 'visit') {
        const country = request.cf?.country
        properties.country = /^[A-Z]{2}$/.test(country) ? country : 'XX'
      }
      if (data.event === 'style_view' && (!properties.source || !properties.style)) return reply(400, 'Missing style.')
      await DB.prepare('INSERT INTO usage_counts VALUES (?, ?, ?, 1) ON CONFLICT(day, event, properties) DO UPDATE SET total = total + 1')
        .bind(day, data.event, JSON.stringify(properties)).run()
      return reply(200, {})
    }
    if (action === 'subscribe') {
      if (data.website || data.consent !== true) return reply(400, 'Please confirm you want updates.')
      const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : ''
      if (email.length > 254 || /(^\.|\.\.|\.@)/.test(email) ||
          !/^[a-z0-9.!#$%&'*+/=?^_{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(email)) {
        return reply(400, 'Check your email address.')
      }
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
      const result = await DB.prepare('INSERT OR IGNORE INTO subscribers(email, token_hash) VALUES (?, ?)')
        .bind(email, await hashToken(token)).run()
      return reply(200, result.meta.changes ? { token } : {})
    }
    if (typeof data.token !== 'string' || !/^[a-f0-9]{64}$/.test(data.token)) return reply(400, 'Invalid removal link.')
    await DB.prepare('DELETE FROM subscribers WHERE token_hash = ?').bind(await hashToken(data.token)).run()
    return reply(200, {})
  } catch {
    return reply(503, 'Storage unavailable. Please try again later.')
  }
}
