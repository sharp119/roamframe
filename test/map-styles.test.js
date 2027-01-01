import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createStyledAtlas } from '../public/map-styles.js'
import { project } from '../public/engine-plan.js'
import { saveRenderedFilm } from '../public/renders.js'

const read = url => readFileSync(new URL('../public/' + url, import.meta.url))

test('all illustrated maps use only local packs, share resources and render in both formats', async t => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
    delete globalThis.OffscreenCanvas
    delete globalThis.createImageBitmap
    delete globalThis.Path2D
  })
  const requests = []
  globalThis.fetch = async url => {
    assert.match(url, /^assets\/(geography|relief|contours)\.pack$/)
    requests.push(url)
    if (requests.length === 1) return new Response(null, { status: 503 })
    return new Response(read(url))
  }
  let segments = 0, tiles = 0
  const ctx = {
    fillRect() {}, fill() {}, stroke() {}, strokeRect() {}, clip() {}, setLineDash() {},
    drawImage() { tiles++ }, save() {}, restore() {},
    createRadialGradient: () => ({ addColorStop() {} })
  }
  globalThis.OffscreenCanvas = class { getContext() { return ctx } }
  globalThis.Path2D = class {
    moveTo() {}
    closePath() {}
    lineTo(x, y) { assert.ok(Number.isFinite(x + y)); segments++ }
  }
  globalThis.createImageBitmap = async blob => {
    assert.equal(blob.type, 'image/webp')
    assert.equal((await blob.slice(8, 12).text()), 'WEBP')
    return { width: 512 }
  }
  const [cx, cy] = project(47.27, 11.4)
  const frames = { camX: [cx], camY: [cy], width: [70] }
  await assert.rejects(createStyledAtlas('unknown'), /Choose/)
  for (const style of ['trails', 'midnight', 'paper', 'atlas', 'terrain']) {
    if (style === 'midnight') {
      assert.deepEqual(requests, [])
      await assert.rejects(createStyledAtlas(style), /Retry/)
    }
    const atlas = await createStyledAtlas(style)
    const before = segments
    for (const portrait of [false, true]) {
      const count = tiles
      assert.equal(await atlas.prefetchWindow(frames, portrait, 'styled', 0, 1), 1)
      assert.ok(atlas.draw(ctx, cx, cy, 70, portrait ? 1080 : 1920, portrait ? 1920 : 1080, portrait, 'styled'))
      assert.ok(tiles > count)
    }
    if (style !== 'trails') assert.ok(segments > before)
  }
  assert.deepEqual(requests, ['assets/geography.pack','assets/geography.pack','assets/relief.pack','assets/contours.pack'])
})

test('saved films retain their map style without assigning a satellite year', async () => {
  const result = await saveRenderedFilm({ videoBlob: new Blob(['film']), mapStyle: 'paper', imageryYear: null })
  assert.equal(result.mapStyle, 'paper')
  assert.equal(result.imageryYear, null)
})
