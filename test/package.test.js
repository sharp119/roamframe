import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'

const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8')

const ALLOWED_URLS = /^https?:\/\/(www\.w3\.org\/2000\/svg|github\.com\/sharp119|cloudless\.eox\.at\/$|creativecommons\.org\/licenses\/by\/4\.0\/$|www\.linkedin\.com\/in\/cs-aditya58\/$|x\.com\/intent\/tweet|wa\.me\/|www\.linkedin\.com\/sharing|www\.reddit\.com\/submit|t\.me\/share)/

test('all UI references resolve and no unexpected third-party scripts or trackers are used', () => {
  const html = read('index.html')
  const footer = html.split('<footer')[1].split('</footer>')[0]
  assert.ok(footer.includes('Roamframe by <strong>sharp119</strong>'))
  assert.ok(footer.includes('href="https://github.com/sharp119"'))
  assert.ok(footer.includes('href="https://www.linkedin.com/in/cs-aditya58/"'))
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1])
  assert.equal(new Set(ids).size, ids.length)
  for (const [, id] of read('app.js').matchAll(/\$\('([^']+)'\)/g)) {
    assert.ok(ids.includes(id), `Missing DOM id: ${id}`)
  }
  for (const [, target] of html.matchAll(/data-open="(.*?)"/g)) {
    assert.ok(ids.includes(target), `Missing dialog target: ${target}`)
  }
  // Forbid external <script src="http..."> or <link href="http...">
  assert.doesNotMatch(html, /<(?:script|link)\b[^>]*https?:\/\//i)

  for (const file of ['index.html', 'style.css', 'app.js', 'record.js', 'renders.js', 'worker.js', 'zip.js', 'engine-plan.js', 'engine-analytics.js', 'engine-report.js', 'engine-mp4.js']) {
    for (const [url] of read(file).matchAll(/https?:\/\/[^\s"'`)<]+/g)) {
      assert.match(url, ALLOWED_URLS, `Unexpected external URL in ${file}: ${url}`)
    }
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

test('the 2016 map credits cover the landing page, exports and licence links', () => {
  for (const file of ['index.html', 'engine-draw.js']) {
    const text = read(file)
    assert.match(text, /EOxCloudless/)
    assert.match(text, /Contains modified Copernicus Sentinel data 2016/)
    assert.match(text, /creativecommons\.org\/licenses\/by\/4\.0\//)
    assert.doesNotMatch(text, /Sentinel data 2025|BY-NC-SA/)
  }
})

test('the three journey choices work across screen sizes and use a single map picker', () => {
  const html = read('index.html')
  for (const method of ['google', 'photos', 'manual']) {
    assert.ok(html.includes('data-method="' + method + '"'))
  }
  for (const [, id] of read('builder.js').matchAll(/el\('([^']+)'\)/g)) {
    assert.ok(html.includes('id="' + id + '"'), 'Missing builder element ' + id)
  }
  const beforeChoices = read('style.css').split('#landing[hidden] ~ #ways')[0]
  assert.equal(beforeChoices.split('{').length, beforeChoices.split('}').length)
  assert.equal(html.match(/name="mapStyle"/g).length, 6)
  assert.doesNotMatch(html, /id="mapStyle"/)
})
