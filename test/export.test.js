import test from 'node:test'
import assert from 'node:assert/strict'
import { createTileAtlas } from '../public/engine-tiles.js'
import { saveRenderedFilm } from '../public/renders.js'

test('long exports keep every visible tile in memory until its frame is drawn', async t => {
  const pixels = new Uint8ClampedArray(256 * 256 * 4)
  const context = { drawImage() {}, getImageData: () => ({ data: pixels }), putImageData() {} }
  globalThis.OffscreenCanvas = class { getContext() { return context } }
  globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} })
  t.after(() => { delete globalThis.OffscreenCanvas; delete globalThis.createImageBitmap })
  const demoTiles = { has: () => true, get: () => new Uint8Array([0]) }
  const atlas = createTileAtlas({ demoTiles })
  const n = 12
  const frames = { camX: Array.from({ length: n }, (_, i) => -1000 + i * 400), camY: Array(n).fill(2200), width: Array(n).fill(130) }
  const ctx = { drawImage() {}, save() {}, restore() {}, fillRect() {} }
  let first = 0, batches = 0
  while (first < n) {
    const end = await atlas.prefetchWindow(frames, false, 'satellite', first, n)
    assert.ok(end > first)
    for (let i = first; i < end; i++) {
      assert.equal(atlas.draw(ctx, frames.camX[i], 2200, 130, 1920, 1080, false, 'satellite'), true)
    }
    batches++
    first = end
  }
  assert.ok(batches > 1)
})

test('only confirmed database commits count as persistent saves', async t => {
  t.after(() => { delete globalThis.indexedDB })
  const entry = { videoBlob: new Blob(['test']) }
  assert.equal((await saveRenderedFilm(entry)).persisted, false)
  for (const outcome of ['onerror', 'onabort', 'oncomplete']) {
    globalThis.indexedDB = {
      open() {
        const tx = { objectStore: () => ({ put: () => queueMicrotask(() => tx[outcome]()) }) }
        const req = { result: { transaction: () => tx, close() {} } }
        queueMicrotask(() => req.onsuccess())
        return req
      }
    }
    assert.equal((await saveRenderedFilm(entry)).persisted, outcome === 'oncomplete')
  }
})

test('a missing satellite tile stops the export before a blank frame is recorded', async t => {
  const previous = globalThis.fetch
  globalThis.fetch = async () => ({ status: 404, ok: false })
  t.after(() => { globalThis.fetch = previous })
  const frames = { camX: [2], camY: [2], width: [130] }
  await assert.rejects(createTileAtlas().prefetchWindow(frames, false, 'satellite', 0, 1), /Map detail is unavailable/)
})

test('live maps use only the 2016 WMTS layer and a separate cache', async t => {
  const requests = [], opened = []
  const original = { fetch: globalThis.fetch, caches: globalThis.caches }
  t.after(() => {
    globalThis.fetch = original.fetch
    if (original.caches) globalThis.caches = original.caches
    else delete globalThis.caches
  })
  globalThis.caches = { open: async name => { opened.push(name); return { match: async () => undefined } } }
  globalThis.fetch = async (url, options) => { requests.push({ url, options }); return { status: 404, ok: false } }
  const frames = { camX: [2], camY: [2], width: [130] }
  await assert.rejects(createTileAtlas().prefetchWindow(frames, false, 'satellite', 0, 1), /Map detail is unavailable/)
  assert.ok(requests.length && opened.length)
  assert.deepEqual([...new Set(opened)], ['roamframe-eox-2016-v1'])
  for (const { url, options } of requests) {
    assert.match(url, /^https:\/\/tiles\.maps\.eox\.at\/wmts\/1\.0\.0\/s2cloudless_3857\/default\/g\/\d+\/\d+\/\d+\.jpg$/)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
  }
})
