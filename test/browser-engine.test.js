import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { deflateRawSync, gunzipSync } from 'node:zlib'

import { parseTimeline } from '../public/route.js'
import {
  project,
  frameRange,
  prepareRoute,
  planFrames,
  decodeGazetteer,
  journeyPlaces,
  buildChapters
} from '../public/engine-plan.js'
import { shadeTilePixels, unpackDemoTiles } from '../public/engine-tiles.js'
import { muxMp4 } from '../public/engine-mp4.js'
import { extractTimelineJsonText } from '../public/zip.js'
import {
  RENDER_TTL_MS,
  MAX_SAVED_RENDERS,
  loadSavedRenders,
  saveRenderedFilm,
  deleteSavedRender,
  clearAllSavedRenders,
  formatBytes,
  formatRemainingTtl
} from '../public/renders.js'
import { buildStaticSite } from '../scripts/build.js'

const ROOT = join(import.meta.dirname, '..')

test('browser TimelineFilm planner matches Python route, frame clock, camera bounds and regional cities', () => {
  const demoRaw = JSON.parse(readFileSync(join(ROOT, 'public', 'demo.json'), 'utf8'))
  const parsed = parseTimeline(demoRaw)
  const route = prepareRoute(parsed.points, parsed.activities, '2026')
  assert.equal(route.year, 2026)
  assert.equal(route.days, 12)
  assert.ok(route.totalKm > 1500 && route.totalKm < 5000)

  for (const [portrait, sec, fps] of [[false, 180, 30], [true, 90, 60]]) {
    const frames = planFrames(route, portrait, sec, fps)
    assert.equal(frames.t.length, 5400)
    assert.equal(frames.z[5399], 1)
    for (let i = 1; i < frames.k.length; i++) {
      assert.ok(frames.k[i] >= frames.k[i - 1], `Distance not monotone at frame ${i}`)
    }
    assert.ok(Math.abs(frames.k[5399] - route.totalKm) < 1e-4)
    for (let i = 0; i < 5400; i++) {
      assert.ok(frames.width[i] > 0 && Number.isFinite(frames.width[i]))
      const dx = Math.abs(frames.pathX[i] - frames.camX[i]) / frames.width[i]
      const dy = Math.abs(frames.pathY[i] - frames.camY[i]) / frames.width[i]
      assert.ok(dx < 0.44)
      assert.ok(dy < (portrait ? 0.60 : 0.241))
    }
  }

  assert.deepEqual(frameRange(5400, 30, 765), [765, 915])
  assert.deepEqual(frameRange(5400, 60, 5350), [5100, 5400])
  assert.deepEqual(frameRange(5400, 60, null), [0, 5400])
})

test('packed 65k-place binary gazetteer and demo tiles unpack and select sparse distant stops', () => {
  const rawPack = gunzipSync(readFileSync(join(ROOT, 'public', 'assets', 'places.pack')))
  const gaz = decodeGazetteer(rawPack.buffer.slice(rawPack.byteOffset, rawPack.byteOffset + rawPack.byteLength))
  assert.ok(gaz.total > 64000)

  // 5,000 stationary points in Delhi + 1 brief stop each in Roanoke and Missoula
  const ptx = new Float64Array(5002)
  const pty = new Float64Array(5002)
  const [hx, hy] = project(28.6139, 77.2090)
  for (let i = 0; i < 5000; i++) { ptx[i] = hx; pty[i] = hy }
  ;[ptx[5000], pty[5000]] = project(37.2707, -79.9414)
  ;[ptx[5001], pty[5001]] = project(46.87, -113.99)

  const places = journeyPlaces({ ptx, pty }, gaz)
  const byName = new Map(places.map(p => [p.name, p.rank]))
  assert.ok(byName.has('Roanoke'), 'Expected Roanoke in selected places')
  assert.ok(byName.has('Missoula'), 'Expected Missoula in selected places')
  assert.ok(byName.get('Roanoke') <= 1)
  assert.ok(byName.get('Missoula') <= 1)

  const chapters = buildChapters({ pathX: Float64Array.from([hx, hx, ptx[5000], ptx[5000]]), pathY: Float64Array.from([hy, hy, pty[5000], pty[5000]]) }, places, 2)
  assert.ok(chapters.length >= 1)

  // Unpack demo-tiles.pack and verify JPEG SOI magic on every bundled tile
  const tileBuf = readFileSync(join(ROOT, 'public', 'assets', 'demo-tiles.pack'))
  const tiles = unpackDemoTiles(tileBuf.buffer.slice(tileBuf.byteOffset, tileBuf.byteOffset + tileBuf.byteLength))
  assert.equal(tiles.size, 162)
  for (const bytes of tiles.values()) {
    assert.equal(bytes[0], 0xff)
    assert.equal(bytes[1], 0xd8)
  }

  // Verify cinema LUT maps pure black [0,0,0] -> [R=4, G=17, B=26] (matching OpenCV BGR [26,17,4])
  const pixels = new Uint8ClampedArray(256 * 256 * 4)
  shadeTilePixels(pixels)
  assert.deepEqual([pixels[0], pixels[1], pixels[2], pixels[3]], [4, 17, 26, 255])
})

test('client-side ISO-BMFF MP4 muxer outputs valid fast-start H.264 + AAC container verified by ffprobe', async () => {
  // Minimal valid AVCDecoderConfigurationRecord (High Profile 1920x1080) + synthetic IDR length-prefixed NAL
  const sps = new Uint8Array([0x67, 0x64, 0x00, 0x28, 0xac, 0xd9, 0x40, 0x78, 0x02, 0x27, 0xe5, 0xc0, 0x44, 0x00, 0x00, 0x03, 0x00, 0x04, 0x00, 0x00, 0x03, 0x00, 0xf0, 0x3c, 0x60, 0xc6, 0x58])
  const pps = new Uint8Array([0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0])
  const avcC = new Uint8Array(11 + sps.length + pps.length)
  avcC.set([0x01, 0x64, 0x00, 0x28, 0xff, 0xe1, 0x00, sps.length], 0)
  avcC.set(sps, 8)
  avcC.set([0x01, 0x00, pps.length], 8 + sps.length)
  avcC.set(pps, 11 + sps.length)

  const nal = new Uint8Array([0x00, 0x00, 0x00, 0x05, 0x65, 0x88, 0x84, 0x00, 0x10])
  const videoSamples = [
    { data: nal, key: true, timestamp: 0 },
    { data: nal, key: false, timestamp: 66667 }, // Out-of-order B-frame PTS to exercise CTTS box
    { data: nal, key: false, timestamp: 33333 }
  ]
  const audioSamples = [new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]), new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c])]
  const blob = muxMp4({
    width: 1920,
    height: 1080,
    fps: 30,
    avcC,
    videoSamples,
    audio: { sampleRate: 48000, channels: 2, asc: new Uint8Array([0x11, 0x90]), samples: audioSamples }
  })

  const bytes = new Uint8Array(await blob.arrayBuffer())
  // Verify fast-start order: `ftyp` at byte 4, `moov` before `mdat`
  const ascii = new TextDecoder('latin1').decode(bytes)
  assert.equal(ascii.slice(4, 8), 'ftyp')
  assert.ok(ascii.indexOf('moov') < ascii.indexOf('mdat'), 'Expected fast-start moov before mdat')
  assert.ok(ascii.includes('ctts'), 'Expected CTTS box for reordered B-frame timestamps')

  // Validate container structure with ffprobe when installed
  const dir = mkdtempSync(join(tmpdir(), 'roamframe-mp4-'))
  try {
    const file = join(dir, 'sample.mp4')
    writeFileSync(file, bytes)
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,sample_rate,channels', '-of', 'json', file], { encoding: 'utf8' })
    const info = JSON.parse(probe)
    assert.equal(info.streams.length, 2)
    assert.equal(info.streams[0].codec_name, 'h264')
    assert.equal(info.streams[0].width, 1920)
    assert.equal(info.streams[1].codec_name, 'aac')
    assert.equal(info.streams[1].sample_rate, '48000')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('ZIP auto-extractor unpacks deflated Takeout Timeline.json directly in memory', async () => {
  const payload = readFileSync(join(ROOT, 'public', 'demo.json'))
  const compressed = deflateRawSync(payload)
  const entryName = Buffer.from('Takeout/Timeline/Timeline.json', 'utf8')

  // Construct a minimal standard PKZIP archive (Local File Header + Deflated Data + Central Directory + EOCD)
  const lfh = Buffer.alloc(30 + entryName.length)
  lfh.writeUInt32LE(0x04034b50, 0)
  lfh.writeUInt16LE(20, 4)
  lfh.writeUInt16LE(8, 8) // method = 8 (Deflate)
  lfh.writeUInt32LE(compressed.length, 18)
  lfh.writeUInt32LE(payload.length, 22)
  lfh.writeUInt16LE(entryName.length, 26)
  entryName.copy(lfh, 30)

  const cdOffset = lfh.length + compressed.length
  const cdh = Buffer.alloc(46 + entryName.length)
  cdh.writeUInt32LE(0x02014b50, 0)
  cdh.writeUInt16LE(20, 4)
  cdh.writeUInt16LE(20, 6)
  cdh.writeUInt16LE(8, 10)
  cdh.writeUInt32LE(compressed.length, 20)
  cdh.writeUInt32LE(payload.length, 24)
  cdh.writeUInt16LE(entryName.length, 28)
  cdh.writeUInt32LE(0, 42)
  entryName.copy(cdh, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cdh.length, 12)
  eocd.writeUInt32LE(cdOffset, 16)

  const zipBlob = new Blob([lfh, compressed, cdh, eocd], { type: 'application/zip' })
  const extractedText = await extractTimelineJsonText(zipBlob)
  const parsed = parseTimeline(JSON.parse(extractedText))
  assert.equal(parsed.points.length, 2322)
})

test('static Vercel build produces mangled, source-map-free dist bundle and functional worker', async () => {
  const info = buildStaticSite()
  const files = readdirSync(info.distDir)
  assert.ok(files.includes('index.html'))
  assert.ok(files.includes(info.appFile))
  assert.ok(files.includes(info.workerFile))
  assert.ok(!files.some(f => f.endsWith('.map') || f.endsWith('.py') || f === 'server.js'))

  const appCode = readFileSync(join(info.distDir, info.appFile), 'utf8')
  // Internal symbols and source comments should be stripped/mangled
  assert.ok(!appCode.includes('prepareRoute'))
  assert.ok(!appCode.includes('journeyPlaces'))
  assert.ok(!appCode.includes('muxMp4'))
  assert.ok(!appCode.includes('Exact browser replica'))

  // Execute the mangled worker bundle end-to-end on demo.json inside an isolated VM context
  const workerCode = readFileSync(join(info.distDir, info.workerFile), 'utf8')
  let workerOut = null
  const self = { postMessage: msg => { workerOut = msg } }
  new Script(workerCode).runInNewContext({
    self, Blob, Response, DecompressionStream, Uint8Array, DataView, TextDecoder, ArrayBuffer, Math, Date, Set, Map, Number, String, Object, Array, RegExp, Error, SyntaxError, JSON
  })
  const demoBlob = new Blob([readFileSync(join(ROOT, 'public', 'demo.json'))])
  await self.onmessage({ data: demoBlob })
  assert.equal(workerOut.points.length, 2322)
})

test('recent renders vault persists videos, caps at 8 entries, and auto-clears after 24 hours', async () => {
  await clearAllSavedRenders()
  const t0 = 1_700_000_000_000
  const blob = new Blob([new Uint8Array(2048)], { type: 'video/mp4' })

  for (let i = 0; i < MAX_SAVED_RENDERS + 2; i++) {
    await saveRenderedFilm({
      title: `Trip ${i}`,
      filename: `Trip_${i}.mp4`,
      kind: 'Full film',
      spec: '16:9 · 30s',
      videoBlob: blob
    }, t0 + i * 1000)
  }

  const active = await loadSavedRenders(t0 + 20_000)
  assert.equal(active.length, MAX_SAVED_RENDERS)
  assert.equal(active[0].title, 'Trip 9')

  await deleteSavedRender(active[0].id)
  assert.equal((await loadSavedRenders(t0 + 20_000)).length, MAX_SAVED_RENDERS - 1)

  // Advance past 24h TTL -> auto-clears completely
  const expired = await loadSavedRenders(t0 + RENDER_TTL_MS + 50_000)
  assert.equal(expired.length, 0)

  assert.equal(formatBytes(512 * 1024), '512 KB')
  assert.equal(formatBytes(12.4 * 1024 * 1024), '12.4 MB')
  assert.equal(formatRemainingTtl(t0 + 23 * 3600_000, t0), '23h left')
})
