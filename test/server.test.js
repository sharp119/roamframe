import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough, Readable } from 'node:stream'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localServer } from '../server.js'

function fixture(t, lanAddresses = []) {
  const temp = mkdtempSync(join(tmpdir(), 'timeline-test-'))
  const root = join(temp, 'public')
  const directory = join(temp, '.local')
  mkdirSync(root)
  writeFileSync(join(root, 'index.html'), 'Test page')
  let time = 0
  const url = 'http://127.0.0.1:4173'
  let app
  function start() {
    app?.emit('close')
    app = localServer({ root, directory, lanAddresses, now: () => time })
  }
  t.after(() => {
    app?.emit('close')
    rmSync(temp, { recursive: true, force: true })
  })
  start()
  // Dispatch the Node request event directly, so tests need no network permissions.
  function request(path, options = {}) {
    const req = Object.assign(Readable.from([options.body || '']), {
      method: options.method || 'GET', url: path, socket: { localPort: 4173, localAddress: options.localAddress ?? '127.0.0.1' },
      headers: { host: '127.0.0.1:4173', ...options.headers }
    })
    const res = new PassThrough()
    const headers = new Headers()
    res.setHeader = (key, value) => headers.set(key, value)
    return new Promise(resolve => {
      res.writeHead = (status, extra) => {
        for (const [key, value] of Object.entries(extra)) headers.set(key, value)
        resolve(new Response(Readable.toWeb(res), { status, headers }))
      }
      app.emit('request', req, res)
    })
  }
  const post = (name, data = {}, extra = {}) => request('/api/' + name, {
    method: 'POST', body: JSON.stringify(data),
    headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0', origin: url, ...extra }
  })
  return { root, temp, start, post, get: request, advance: minutes => { time += minutes * 60000 } }
}

test('serves only public assets with no cookies or cross-origin resources', async t => {
  const { root, temp, get, post } = fixture(t)
  writeFileSync(join(temp, 'private.json'), '{}')
  writeFileSync(join(root, '.hidden.json'), '{}')
  symlinkSync(join(temp, 'private.json'), join(root, 'link.json'), 'file')
  symlinkSync(temp, join(root, 'nested'), 'dir')
  const page = await get('/')
  assert.equal(await page.text(), 'Test page')
  assert.equal(page.headers.get('set-cookie'), null)
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/)
  for (const path of ['/private.json', '/.hidden.json', '/link.json', '/nested/private.json', '/..%2Fprivate.json']) {
    assert.equal((await get(path)).status, 404)
  }
  assert.equal((await get('/api/visit')).status, 405)
  assert.equal((await post('visit', {}, { origin: 'https://example.org' })).status, 403)
  assert.equal((await post('visit', {}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post('visit', { excess: 'a'.repeat(1050) })).status, 413)
})

test('visits ignore common bots, merge reloads and survive server restarts', async t => {
  const { post, advance, start } = fixture(t)
  const count = async agent => (await (await post('visit', {}, agent && { 'user-agent': agent })).json()).visits
  assert.equal(await count('ExampleBot'), 0)
  assert.deepEqual(await Promise.all([count(), count()]), [1, 1])
  advance(20)
  start()
  assert.equal(await count(), 1)
  advance(20)
  assert.equal(await count(), 1)
  advance(30)
  assert.equal(await count(), 2)
})

test('subscriptions require consent, deduplicate and support token removal', async t => {
  const { post, start } = fixture(t)
  const input = { email: 'Test+news@example.org', consent: true, website: '' }
  const signup = overrides => post('subscribe', { ...input, ...overrides })
  for (const invalid of [{ consent: false }, { consent: 'yes' }, { website: 'x' }, { email: 'oops' }, { email: 'a@bad..com' }]) {
    assert.equal((await signup(invalid)).status, 400)
  }
  const { token } = await (await signup()).json()
  assert.match(token, /^[a-f0-9]{64}$/)
  start()
  assert.deepEqual(await (await signup({ email: 'test+news@example.org' })).json(), {})
  assert.equal((await post('unsubscribe', { token: 'short' })).status, 400)
  await post('unsubscribe', { token: 'a'.repeat(64) })
  assert.deepEqual(await (await signup()).json(), {})
  assert.equal((await post('unsubscribe', { token })).status, 200)
  assert.match((await (await signup()).json()).token, /^[a-f0-9]{64}$/)
})

test('sign-up requests are limited independently from visits and reset after one minute', async t => {
  const { post, advance } = fixture(t)
  for (let i = 0; i < 10; i++) assert.equal((await post('subscribe')).status, 400)
  assert.equal((await post('subscribe')).status, 429)
  assert.equal((await post('visit')).status, 200)
  advance(1)
  assert.equal((await post('subscribe')).status, 400)
})

test('phone preview is opt-in, serves static assets and keeps APIs on loopback', async t => {
  const localAddress = '192.168.1.23'
  const headers = { host: localAddress + ':4173' }
  const phone = { localAddress, headers }
  assert.equal((await fixture(t).get('/', phone)).status, 403)
  const { get } = fixture(t, [localAddress])
  assert.equal(await (await get('/', phone)).text(), 'Test page')
  assert.equal((await get('/', { localAddress })).status, 403)
  assert.equal((await get('/', { headers })).status, 403)
  assert.equal((await get('/api/visit', { ...phone, method: 'POST' })).status, 403)
  assert.equal((await get('/api/subscribe', { localAddress, method: 'POST' })).status, 403)
})

test('feature counters only accept a single known event name', async t => {
  const {post} = fixture(t)
  for (const event of ['photos','manual','google','view_local','export_satellite']) {
    assert.equal((await post('feature',{event})).status,200)
  }
  assert.equal((await post('feature',{event:'photos',day:'2026-01-01'})).status,400)
  assert.equal((await post('feature',{event:'Delhi'})).status,400)
})
