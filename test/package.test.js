import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'

const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8')

test('all UI references resolve and no unexpected third-party scripts are used', () => {
  const html = read('index.html')
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1])
  assert.equal(new Set(ids).size, ids.length)
  for (const [, id] of read('app.js').matchAll(/\$\('([^']+)'\)/g)) {
    assert.ok(ids.includes(id), id)
  }
  for (const [, target] of html.matchAll(/data-open="(.*?)"/g)) assert.ok(ids.includes(target))
  for (const file of ['index.html', 'style.css', 'app.js', 'record.js', 'renders.js', 'worker.js', 'zip.js', 'engine-plan.js', 'engine-mp4.js']) {
    assert.doesNotMatch(read(file), /https?:\/\/(?!www.w3.org\/2000\/svg)/)
  }
})

test('worker returns a sanitized error for malformed input and accepts the demo', async () => {
  const source = (read('route.js') + read('zip.js') + read('worker.js'))
    .replace(/^export /gm, '')
    .replace(/^import .*$/gm, '')
  let result
  const self = { postMessage: v => { result = v } }
  new Script(source).runInNewContext({ self, Uint8Array, DataView, TextDecoder, DecompressionStream, Response })
  await self.onmessage({ data: { text: async () => '{invalid-private-input' } })
  assert.match(result.error, /incomplete/)
  assert.doesNotMatch(result.error, /invalid-private-input/)
  await self.onmessage({ data: { text: async () => read('demo.json') } })
  assert.equal(result.points.length, 2322)
})
