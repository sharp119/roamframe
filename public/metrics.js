// Product events only. Never pass project objects, user text or exceptions to the network.
const metricsFields = {
  photo_count: [5,10,30,100,500,1000,2000,'2000+'],
  gps_missing_pct: [0,10,25,50,75,100],
  unreadable_pct: [0,10,25,50,75,100],
  reason:['photo_limit','size','invalid','no_points','map_failed','recorder','lower_quality','timeout','codec','abandoned','draft_recovered','track_error','unsupported'],
  quality:['720','1080','2160'],
  device: ['phone', 'tablet', 'desktop', 'unknown'],
  browser: ['Chrome', 'Safari', 'Firefox', 'Edge', 'Samsung', 'Opera', 'other'],
  os: ['Windows', 'macOS', 'iOS', 'Android', 'Linux', 'ChromeOS', 'other'],
  channel: ['direct', 'google', 'bing', 'duckduckgo', 'github', 'instagram', 'facebook', 'youtube', 'reddit', 'x', 'linkedin', 'whatsapp', 'telegram', 'chatgpt', 'other'],
  encoder: ['WebCodecs', 'MediaRecorder', 'unavailable'],
  style: ['satellite', 'midnight', 'paper', 'terrain', 'atlas', 'trails'],
  elapsed_seconds: [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, '300+'],
  size_mb: [1, 10, 50, 200, '200+'],
  point_count: [1000, 10000, 50000, 200000, '200000+'],
  source: ['demo', 'import', 'shelf', 'manual', 'photos', 'mixed'],
  format: ['tall', 'wide'],
  kind: ['clip', 'full', 'poster', 'png', 'pdf'],
  file_type: ['json', 'zip', 'gpx', 'kml', 'csv', 'other'],
  outcome: ['success', 'cancel', 'error'],
  stage: ['validation', 'worker', 'parse', 'maps', 'rendering', 'finalizing'],
  container: ['mp4', 'webm'],
  seconds: [5, 15, 30, 60, 90, 180, 'custom'],
  fps: [30, 60],
  music: [true, false],
  feature: ['trim', 'exclude', 'music', 'reopen', 'manual', 'photos', 'google'],
  action: ['copy', 'native']
}
const metricsEvents = {
  photo_scan:['photos','missing','unsupported'], reliability:['reason'],
  visit: ['device','os','browser','channel','encoder'], guide_open: [], demo_start: ['source'],
  import_start: ['file_type', 'bytes'], import_end: ['outcome', 'stage', 'ms', 'points'],
  studio_ready: ['source'], preview_ready: ['source', 'format', 'style', 'ms'], preview_play: ['source', 'format', 'style'],
  style_view: ['source', 'style'],
  export_start: ['source', 'kind', 'style', 'format', 'quality', 'fps', 'seconds', 'music'],
  export_end: ['source', 'kind', 'style', 'format', 'quality', 'fps', 'seconds', 'music', 'outcome', 'stage', 'ms', 'bytes', 'container'],
  first_film_ready: ['source', 'format'], save_click: ['source', 'kind'],
  share_action: ['action', 'outcome'], feature_use: ['source', 'feature']
}

// Both sides use the same schema. Only the browser may convert raw numbers to buckets.
const buckets = { photos:'photo_count',missing:'gps_missing_pct',unsupported:'unreadable_pct', ms: 'elapsed_seconds', bytes: 'size_mb', points: 'point_count' }

export function metricsProperties(event, fields, encoded = false) {
  if (typeof event !== 'string' || !Object.hasOwn(metricsEvents, event) ||
      !fields || typeof fields !== 'object' || Array.isArray(fields)) return null
  const result = {}
  for (const key of metricsEvents[event]) {
    const name = buckets[key] || key
    const value = fields[encoded ? name : key]
    const choices = metricsFields[name]
    if (!encoded && buckets[key]) {
      if (!Number.isFinite(value) || value < 0) continue
      const scaled = key === 'ms' ? value / 1000 : key === 'bytes' ? value / 1024 ** 2 : value
      result[name] = choices.find(limit => scaled <= limit) ?? choices.at(-1)
    } else if (choices.includes(value)) result[name] = value
  }
  if (encoded && Object.keys(fields).length !== Object.keys(result).length) return null
  return result
}

// Keep URL and user agent parsing on the device. Unrecognized sources collapse to "other".
function trafficChannel(location, referrer) {
  const campaign = new URLSearchParams(location.search).get('utm_source')?.toLowerCase()
  let host = campaign
  if (!host) {
    try {
      const url = new URL(referrer)
      if (url.origin === location.origin) return 'direct'
      host = url.hostname
    } catch { return 'direct' }
  }
  if (metricsFields.channel.includes(host)) return host
  if (/(^|\.)(twitter\.com|t\.co)$/.test(host) || host === 'twitter') return 'x'
  if (host === 't.me') return 'telegram'
  if (host === 'youtu.be') return 'youtube'
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return 'google'
  return metricsFields.channel.find(key => host === key + '.com' || host.endsWith('.' + key + '.com')) || 'other'
}

function audience(navigator, location, referrer) {
  const ua = navigator.userAgent || ''
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  const os = ipad || /iPhone|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' :
    /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'other'
  const browser = /Edg[AiOS]*\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung' :
    /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'other'
  const device = ipad || /Android(?!.*Mobile)|Tablet/.test(ua) ? 'tablet' : /Mobile|iPhone|iPod/.test(ua) ? 'phone' : ua ? 'desktop' : 'unknown'
  const encoder = typeof VideoEncoder !== 'undefined' ? 'WebCodecs' : typeof MediaRecorder !== 'undefined' ? 'MediaRecorder' : 'unavailable'
  return { device, browser, os, encoder, channel: trafficChannel(location, referrer) }
}

export function createMetrics({ location, navigator, hosted, preview, send = fetch, page, storage }) {
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  const dryRun = loopback && new URLSearchParams(location.search).get('metrics') === 'preview'
  const live = hosted && (loopback || location.protocol === 'https:')
  const blocked = () => navigator.globalPrivacyControl === true || navigator.doNotTrack === '1'
  const available = Boolean((dryRun || (live && globalThis.crypto?.randomUUID)) && !blocked())
  const key = 'roamframe.stats.v2'
  const seen = new Set()
  const idle = 30 * 60 * 1000
  const lifetime = 30 * 86400000
  let choice, session, last, visibleSince, elapsed, timer, lastStyle

  function readChoice() {
    if (dryRun || !storage) return
    try {
      const value = JSON.parse(storage.getItem(key))
      if (value?.expires > Date.now() && value.expires <= Date.now() + lifetime && (value.allowed === false ||
          (value.allowed === true && typeof value.visitor === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.visitor)))) return value
      storage.removeItem(key)
    } catch {}
  }
  function post(path, body) {
    try {
      send(path, {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }).catch(() => {})
    } catch {}
  }
  function allowed() {
    return choice?.allowed && choice.expires > Date.now() && !blocked()
  }
  function report() {
    if (!session || !allowed()) return
    const now = Math.min(Date.now(), last + idle)
    const active = elapsed + (visibleSince == null ? 0 : Math.max(0, now - visibleSince))
    const seconds = Math.min(86400, Math.round(active / 1000))
    if (seconds === session.seconds && session.reported === session.step) return
    session.seconds = seconds
    session.reported = session.step
    post('/api/session', { consent: true, visitor: choice.visitor, id: session.id, seconds, step: session.step })
  }
  function visibility() {
    if (!session || !allowed()) return
    if (page.hidden) {
      if (visibleSince != null) elapsed += Math.max(0, Math.min(Date.now(), last + idle) - visibleSince)
      visibleSince = null
      report()
    } else visibleSince = Date.now()
  }
  function begin() {
    seen.clear()
    lastStyle = null
    last = Date.now()
    elapsed = 0
    visibleSince = page?.hidden ? null : last
    if (!dryRun && page) {
      session = { id: crypto.randomUUID(), step: 0 }
      report()
    }
    track('visit', audience(navigator, location, page?.referrer))
  }
  function consent(allow, restore = false) {
    clearInterval(timer)
    session = null
    choice = undefined
    if (!available || blocked()) return
    choice = restore ? readChoice() : { allowed: allow === true, expires: Date.now() + lifetime }
    if (!restore) {
      if (allow && !dryRun && page) choice.visitor = crypto.randomUUID()
      if (!dryRun) {
        try { storage?.setItem(key, JSON.stringify(choice)) } catch {}
      }
    }
    if (allowed()) {
      begin()
      if (session) timer = setInterval(() => {
        if (allowed()) report()
        else {
          clearInterval(timer)
          session = null
          readChoice()
        }
      }, 60000)
    }
  }

  function track(event, fields = {}) {
    if (!allowed()) return
    const properties = metricsProperties(event, fields)
    if (!properties) return
    if (Date.now() - last >= idle && event !== 'visit') {
      report()
      begin()
    }
    last = Date.now()
    if (event === 'style_view') {
      if (!properties.style || !properties.source) return
      const current = properties.source + '/' + properties.style
      if (current === lastStyle) return
      lastStyle = current
    }
    if (['guide_open', 'first_film_ready', 'feature_use', 'preview_play', 'preview_ready', 'studio_ready'].includes(event)) {
      const once = [event, properties.source, properties.feature, properties.style].join('/')
      if (seen.has(once)) return
      seen.add(once)
    }
    if (dryRun) return preview(event, properties)
    post('/api/metrics', { consent: true, event, properties })
    if (!session) return
    // Furthest milestone reached with a personal journey. Exclude demos and short clips.
    let step = 0
    if (event === 'import_start') step = 1
    if (event === 'import_end' && properties.outcome === 'success') step = 2
    if (['import', 'photos', 'manual', 'mixed'].includes(properties.source)) {
      if (event === 'feature_use' && ['manual','photos'].includes(properties.feature)) step = 2
      if (event === 'studio_ready') step = 3
      if (event === 'style_view') step = 4
      if (properties.kind === 'full' && event === 'export_start') step = 5
      if (properties.kind === 'full' && event === 'export_end' && properties.outcome === 'success') step = 6
    }
    // Short demos may finish before the first timed update.
    if (step > session.step || event === 'style_view' || event === 'export_end') {
      session.step = Math.max(step, session.step)
      report()
    }
  }
  if (!dryRun && page) {
    if (blocked()) {
      try { storage?.removeItem(key) } catch {}
    }
    page.addEventListener('visibilitychange', visibility)
    page.defaultView?.addEventListener('pagehide', report)
  }
  return { available, dryRun, consent, track, readChoice, resetStyle() { lastStyle = null } }
}
