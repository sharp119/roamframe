import test from 'node:test'
import { createHash } from 'node:crypto'
import { onRequest as report } from '../functions/api/report.js'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onRequest } from '../functions/api/[action].js'
import { createMetrics } from '../public/metrics.js'
import { buildStaticSite } from '../scripts/build.js'

const origin = 'https://example.org'
function database(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(readFileSync(new URL('../migrations/0001_roamframe.sql', import.meta.url), 'utf8'))
  db.exec(readFileSync(new URL('../migrations/0002_sessions.sql', import.meta.url), 'utf8'))
  const DB = {
    batch: queries => queries.map(query => query.execute()),
    prepare(sql) {
      const query = db.prepare(sql)
      const bind = (...params) => ({
        first: () => query.get(...params),
        run: () => ({ meta: query.run(...params) }),
        execute: () => ({ results: query.all(...params) }),
        bind
      })
      return bind()
    }
  }
  function post(action, payload, extra = {}) {
    const body = JSON.stringify(payload)
    const headers = { origin, 'content-type': 'application/json', 'user-agent': 'Test browser',
      'content-length': String(Buffer.byteLength(body)), ...extra }
    const request = new Request(origin + '/api/' + action, { method: 'POST', body, headers })
    return onRequest({ request, env: { DB }, params: { action } })
  }
  return { DB, post, rows: sql => db.prepare(sql).all().map(row => ({ ...row })) }
}

test('signup bursts are limited independently from other clients and page views', async t => {
  const { post, rows } = database(t)
  const headers = { 'CF-Connecting-IP': '192.0.2.8' }
  const signup = { consent: true, email: 'test@example.org' }
  for (let i = 0; i < 5; i++) assert.equal((await post('subscribe', signup, headers)).status, 200)
  assert.equal((await post('subscribe', signup, headers)).status, 429)
  assert.equal((await post('visit', {}, headers)).status, 200)
  assert.equal((await post('subscribe', signup, { 'CF-Connecting-IP': '192.0.2.9' })).status, 200)
  assert.equal(rows('SELECT email FROM subscribers').length, 1)
})

function client(options = {}) {
  const requests = [], preview = []
  const metrics = createMetrics({
    location: new URL(origin), navigator: {}, hosted: true,
    send: async (path, init) => {
      assert.equal(path, '/api/metrics')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.referrerPolicy, 'no-referrer')
      requests.push(JSON.parse(init.body))
    },
    preview: event => preview.push(event), ...options
  })
  return { ...metrics, requests, preview }
}

test('Cloudflare build only routes API requests to Functions', t => {
  const outputDir = mkdtempSync(join(tmpdir(), 'roamframe-cf-'))
  t.after(() => rmSync(outputDir, { recursive: true, force: true }))
  buildStaticSite({ outputDir, cloudflare: true })
  const read = path => readFileSync(join(outputDir, path), 'utf8')
  assert.match(read('index.html'), /name="roamframe-cloudflare"/)
  assert.deepEqual(JSON.parse(read('_routes.json')), { version: 1, include: ['/api/*'], exclude: [] })
  assert.match(read('insights.html'), /Studio insights/)
  assert.doesNotMatch(read('insights.js'), /REPORT_KEY_HASH|[a-f0-9]{64}/)
  assert.match(read('_headers'), /Referrer-Policy: no-referrer/)
})

test('no stats before opt-in, on insecure or static sites, or with privacy signals', () => {
  for (const options of [{ hosted: false }, { location: new URL('http://example.org') },
    { navigator: { doNotTrack: '1' } }, { navigator: { globalPrivacyControl: true } }]) {
    const m = client(options)
    m.consent(true)
    m.track('demo_start')
    assert.deepEqual(m.requests, [])
  }
  const m = client()
  m.track('demo_start')
  m.consent(true)
  m.track('guide_open')
  m.track('guide_open')
  m.consent(false)
  m.track('demo_start')
  assert.deepEqual(m.requests.map(r => r.event), ['visit', 'guide_open'])
})

test('local preview never sends events and first actions reset after inactivity', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const m = client({ location: new URL('http://localhost/?metrics=preview') })
  m.consent(true)
  for (const source of ['demo', 'demo', 'import']) m.track('preview_ready', { source })
  t.mock.timers.tick(1800000)
  m.track('preview_ready', { source: 'import' })
  assert.deepEqual(m.preview, ['visit', 'preview_ready', 'preview_ready', 'visit', 'preview_ready'])
  assert.deepEqual(m.requests, [])
})

test('only approved categories reach the API, identical results increment one daily row', async t => {
  const { post, rows } = database(t)
  const m = client()
  m.consent(true)
  m.track('constructor')
  m.track('export_end', { style: 'terrain', source: 'demo', kind: 'full', outcome: 'success',
    ms: 1200, bytes: 2300000, title: 'private', lat: 23, fps: 42, email: 'private' })
  assert.equal(m.requests.length, 2)
  const data = m.requests[1]
  assert.deepEqual(data, { consent: true, event: 'export_end', properties: {
    style: 'terrain', source: 'demo', kind: 'full', outcome: 'success', elapsed_seconds: 2, size_mb: 10
  } })
  for (let i = 0; i < 2; i++) assert.equal((await post('metrics', data)).status, 200)
  assert.deepEqual(rows('SELECT event, total FROM daily_usage'), [{ event: 'export_end', total: 2 }])
  assert.deepEqual(rows('SELECT style, outcome, total FROM export_results'), [{ style: 'terrain', outcome: 'success', total: 2 }])
  assert.equal(rows('SELECT * FROM usage_counts').length, 1)
})

test('the API validates consent, origin, payload size and property values independently', async t => {
  const { post, rows } = database(t)
  const data = { consent: true, event: 'import_end', properties: {} }
  for (const invalid of [{ event: 'unknown' }, { event: ['visit'] }, { consent: false }, { title: 'private' },
    { properties: { email: 'private' } }, { properties: { elapsed_seconds: 4.71 } },
    { properties: { stage: 'private' } }, { properties: { ms: 238 } }]) {
    assert.ok((await post('metrics', { ...data, ...invalid })).status >= 400)
  }
  for (const extra of [{ origin: 'https://other.example' }, { DNT: '1' }, { 'Sec-GPC': '1' }]) {
    assert.equal((await post('metrics', data, extra)).status, 403)
  }
  assert.equal((await post('metrics', { text: 'x'.repeat(1500) })).status, 413)
  assert.deepEqual(rows('SELECT * FROM usage_counts'), [])
})

test('page views count reloads independently of product metrics and skip bots and privacy signals', async t => {
  const { post, rows } = database(t)
  for (const headers of [{}, {}, { DNT: '1' }, { 'user-agent': 'TestBot' }]) await post('visit', {}, headers)
  assert.deepEqual(rows('SELECT views FROM page_views'), [{ views: 2 }])
  assert.deepEqual(rows('SELECT * FROM usage_counts'), [])
})

test('subscription needs consent, deduplicates and stores only the hash of the removal token', async t => {
  const { post, rows } = database(t)
  const email = 'Test@example.org'
  const form = { email, consent: true, website: '' }
  for (const invalid of [{ email }, { ...form, website: 'x' }, { ...form, email: 'x' }]) {
    assert.equal((await post('subscribe', invalid)).status, 400)
  }
  const { token } = await (await post('subscribe', form)).json()
  assert.match(token, /^[a-f0-9]{64}$/)
  assert.deepEqual(await (await post('subscribe', { ...form, email: email.toLowerCase() })).json(), {})
  await post('unsubscribe', { token: '0'.repeat(64) })
  const records = rows('SELECT * FROM subscribers')
  assert.equal(records.length, 1)
  assert.notEqual(records[0].token_hash, token)
  await post('unsubscribe', { token })
  assert.deepEqual(rows('SELECT * FROM subscribers'), [])
})

test('style changes count revisits, ignore redraws and keep export style independent', () => {
  const m = client()
  m.consent(true)
  for (const style of ['satellite', 'satellite', 'terrain', 'paper', 'paper', 'terrain']) {
    m.track('style_view', { source: 'import', style })
  }
  m.track('style_view', { source: 'import', style: 'custom' })
  m.track('export_start', { style: 'terrain', kind: 'full', source: 'import' })
  m.track('export_end', { style: 'terrain', kind: 'full', source: 'import', outcome: 'success' })
  assert.deepEqual(m.requests.slice(1).map(r=>r.properties.style),
    ['satellite','terrain','paper','terrain','terrain','terrain'])
})

test('session summaries persist consent, count visible time and ignore demo and clip conversions', t => {
  t.mock.timers.enable({ apis: ['Date','setInterval'], now: 1000 })
  const page = new EventTarget()
  page.referrer = 'https://github.com/private?secret=xxx'
  const store = new Map()
  const storage = { setItem: (k,v)=>store.set(k,v), getItem:k=>store.get(k), removeItem:k=>store.delete(k) }
  const records = []
  const make = () => client({ page, storage, navigator: { userAgent: 'Android Mobile Chrome/102.0' },
    send: async (path,init) => records.push([path,JSON.parse(init.body)]) })
  const session = () => records.filter(([p])=>p==='/api/session').at(-1)[1]
  const m = make()
  assert.equal(store.size,0)
  m.consent(true)
  const original = session()
  assert.equal(original.step,0)
  assert.deepEqual(records[1][1].properties, {device:'phone',browser:'Chrome',os:'Android',channel:'github',encoder:'unavailable'})
  assert.doesNotMatch(JSON.stringify(records),/private|secret|Chrome\/102/)
  t.mock.timers.tick(1000)
  m.track('style_view', {source:'demo',style:'paper'})
  assert.equal(session().seconds,1)
  t.mock.timers.tick(3000)
  m.track('export_end', { source:'demo',kind:'full',outcome:'success' })
  assert.equal(session().seconds,4)
  m.track('export_end', { source:'import',kind:'clip',outcome:'success' })
  t.mock.timers.tick(1000)
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(25000)
  assert.equal(session().seconds,5)
  assert.equal(session().step,0)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(2000)
  m.track('export_end',{ source:'import',kind:'full',outcome:'success' })
  assert.equal(session().step,6)
  assert.equal(session().seconds,7)
  const next = make()
  next.consent(true,true)
  assert.equal(session().visitor,original.visitor)
  assert.notEqual(session().id,original.id)
  next.consent(false)
  m.consent(false)
  assert.equal(next.readChoice().visitor,undefined)
  t.mock.timers.tick(31 * 86400000)
  assert.equal(next.readChoice(),undefined)
})

test('private report rolls up unique browsers, revisits and conversions without leaking ids or emails',async t=>{
  const {DB,post,rows} = database(t)
  const key = 'a'.repeat(64)
  const env = { DB, REPORT_KEY_HASH: createHash('sha256').update(key).digest('hex') }
  const get = (token,days=7) => report({env,request:new Request(origin+'/api/report?days='+days,
    {headers:token?{Authorization:'Bearer '+token}:{}})})
  assert.equal((await get()).status,401)
  assert.equal((await get('b'.repeat(64))).status,401)
  assert.equal((await get(key,100)).status,400)
  const visit = {id:crypto.randomUUID(),visitor:crypto.randomUUID(),step:0,seconds:0,consent:true}
  for(const patch of [{consent:false},{step:7},{id:'private'}, {seconds:-1}, {route:'private'}]){
    assert.ok((await post('session',{...visit,...patch})).status>=400)
  }
  assert.equal((await post('session',visit,{'Sec-GPC':'1'})).status,403)
  for(const patch of [{},{step:6,seconds:60},{step:2,seconds:10},{id:crypto.randomUUID(),seconds:30},
    {id:crypto.randomUUID(),visitor:crypto.randomUUID(),step:3,seconds:20}]) {
    assert.equal((await post('session',{...visit,...patch})).status,200)
  }
  assert.equal((await (await get(key)).json()).returning,0)
  DB.prepare("UPDATE sessions SET day=date('now','-1 day') WHERE seconds=30").bind().run()
  await post('subscribe',{email:'dummy@example.org',consent:true})
  const result = await get(key)
  assert.equal(result.status,200)
  assert.match(result.headers.get('cache-control'), /no-store/)
  const summary = await result.json()
  assert.equal(summary.visitors,2)
  assert.equal(summary.returning,1)
  assert.equal(summary.visits,3)
  assert.equal(summary.converted,1)
  assert.equal(summary.seconds,110)
  assert.equal(summary.subscribers,1)
  assert.ok(!JSON.stringify(summary).includes('dummy@example.org'))
  for(const row of rows('SELECT * FROM sessions')) {
    assert.notEqual(row.visitor,visit.visitor)
    assert.ok(!JSON.stringify(summary).includes(row.visitor))
    assert.ok(!JSON.stringify(summary).includes(row.id))
  }
})

test('D1 separates creation methods and map styles without recording stop or photo details', async t => {
  const {post, rows} = database(t)
  const m = client()
  m.consent(true)
  for (const source of ['manual', 'photos', 'mixed']) {
    m.track('style_view', {source, style:'paper', name:'Private stop'})
    m.track('export_end', {source, style:'atlas', kind:'full', outcome:'success', filename:'private.jpg'})
  }
  const events = m.requests.filter(r => r.event !== 'visit')
  assert.equal(events.length, 6)
  assert.doesNotMatch(JSON.stringify(events), /private/i)
  for (const event of events) assert.equal((await post('metrics', event)).status, 200)
  assert.deepEqual(rows("SELECT source FROM export_results WHERE style='atlas' ORDER BY source").map(r=>r.source),
    ['manual','mixed','photos'])
  assert.equal((await post('metrics', { consent:true, event:'style_view',
    properties:{source:'photos',style:'atlas',lat:5} })).status, 400)
})
