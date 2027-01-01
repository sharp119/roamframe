// Exact browser replica of TimelineFilm/background.py:
// EOX Sentinel-2 cloudless WMTS tile fetcher with persistent CacheStorage,
// offline demo-tiles.pack archive loader, OpenCV-equivalent unsharp mask + warm-teal cinema LUT,
// smooth dual-zoom level crossfading, and recursive parent-quadrant fallback.

import { WORLD } from './engine-plan.js'

// EOX's unnumbered WMTS layer is the CC BY 4.0 2016 mosaic.
// Never fall back to the newer, non-commercial layers.
const TILE_URL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g'
const CACHE_NAME = 'roamframe-eox-2016-v1'

// Exact match to OpenCV BGR: (v/255)^1.16 * [181, 182, 174] + [26, 17, 4]
const LUT_R = new Uint8Array(256)
const LUT_G = new Uint8Array(256)
const LUT_B = new Uint8Array(256)
for (let v = 0; v < 256; v++) {
  const p = Math.pow(v / 255, 1.16)
  LUT_R[v] = Math.min(255, Math.max(0, Math.round(p * 174 + 4)))
  LUT_G[v] = Math.min(255, Math.max(0, Math.round(p * 182 + 17)))
  LUT_B[v] = Math.min(255, Math.max(0, Math.round(p * 181 + 26)))
}

// Separable 9-tap Gaussian kernel for sigma = 1.55
const G_RAD = 4
const G_KER = new Float32Array(2 * G_RAD + 1)
{
  let sum = 0
  for (let k = -G_RAD; k <= G_RAD; k++) {
    const w = Math.exp((-0.5 * k * k) / (1.55 * 1.55))
    G_KER[k + G_RAD] = w
    sum += w
  }
  for (let k = 0; k < G_KER.length; k++) G_KER[k] /= sum
}

const tmpBlur = new Float32Array(256 * 256 * 3)

export function shadeTilePixels(rgba) {
  // Horizontal pass
  for (let y = 0; y < 256; y++) {
    const rowOff = y * 256
    for (let x = 0; x < 256; x++) {
      let r = 0, g = 0, b = 0
      for (let k = -G_RAD; k <= G_RAD; k++) {
        const sx = x + k < 0 ? 0 : x + k > 255 ? 255 : x + k
        const si = (rowOff + sx) * 4
        const w = G_KER[k + G_RAD]
        r += rgba[si] * w
        g += rgba[si + 1] * w
        b += rgba[si + 2] * w
      }
      const di = (rowOff + x) * 3
      tmpBlur[di] = r
      tmpBlur[di + 1] = g
      tmpBlur[di + 2] = b
    }
  }
  // Vertical pass + unsharp mask (1.52 * src - 0.52 * blur) + cinema LUT
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      let r = 0, g = 0, b = 0
      for (let k = -G_RAD; k <= G_RAD; k++) {
        const sy = y + k < 0 ? 0 : y + k > 255 ? 255 : y + k
        const bi = (sy * 256 + x) * 3
        const w = G_KER[k + G_RAD]
        r += tmpBlur[bi] * w
        g += tmpBlur[bi + 1] * w
        b += tmpBlur[bi + 2] * w
      }
      const idx = (y * 256 + x) * 4
      const sr = Math.min(255, Math.max(0, Math.round(1.52 * rgba[idx] - 0.52 * r)))
      const sg = Math.min(255, Math.max(0, Math.round(1.52 * rgba[idx + 1] - 0.52 * g)))
      const sb = Math.min(255, Math.max(0, Math.round(1.52 * rgba[idx + 2] - 0.52 * b)))
      rgba[idx] = LUT_R[sr]
      rgba[idx + 1] = LUT_G[sg]
      rgba[idx + 2] = LUT_B[sb]
      rgba[idx + 3] = 255
    }
  }
}

export function unpackDemoTiles(buffer) {
  const view = new DataView(buffer)
  if (view.getUint32(0, true) !== 0x52465432) throw new Error('Invalid demo tile pack.')
  const count = view.getUint32(4, true)
  const map = new Map()
  let pos = 8
  for (let i = 0; i < count; i++) {
    const z = view.getUint32(pos, true)
    const x = view.getUint32(pos + 4, true)
    const y = view.getUint32(pos + 8, true)
    const offset = view.getUint32(pos + 12, true)
    const len = view.getUint32(pos + 16, true)
    map.set(`${z}-${x}-${y}`, new Uint8Array(buffer, offset, len))
    pos += 20
  }
  return map
}

export function* tilesInView(cx, cy, width, aspect, z) {
  const n = 1 << z
  const hw = width * 0.5
  const hh = hw * aspect
  const loX = Math.floor(((cx - hw) / WORLD + 0.5) * n)
  const hiX = Math.floor(((cx + hw) / WORLD + 0.5) * n)
  const loY = Math.max(0, Math.floor(((cy - hh) / WORLD + 0.5) * n))
  const hiY = Math.min(n - 1, Math.floor(((cy + hh) / WORLD + 0.5) * n))
  for (let y = loY; y <= hiY; y++) {
    for (let x = loX; x <= hiX; x++) {
      yield [z, x, y]
    }
  }
}

export async function clearTileCache() {
  if (typeof caches !== 'undefined') {
    await Promise.all([caches.delete(CACHE_NAME), caches.delete('roamframe-eox-2025-v1')])
  }
}

function makeSurface(w = 256, h = 256) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  return c
}

export function createTileAtlas({ demoTiles = null, paintTile = null } = {}) {
  const gradedCache = new Map() // key "z-x-y" -> 256x256 canvas
  const inflight = new Map()    // key -> Promise<canvas|null>
  const missing = new Set()
  let liveQueue = []
  let activeWorkers = 0
  let notifyUpdate = null

  function putLru(key, surface) {
    if (gradedCache.has(key)) gradedCache.delete(key)
    gradedCache.set(key, surface)
    if (gradedCache.size > 520) {
      const oldest = gradedCache.keys().next().value
      gradedCache.delete(oldest)
    }
  }

  async function decodeTile(blob, graded = false) {
    const bmp = await createImageBitmap(blob)
    if (bmp.width !== 256 || bmp.height !== 256) {
      bmp.close()
      return null
    }
    const surf = makeSurface(256, 256)
    const ctx = surf.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
    if (graded) return surf // Offline demo already has the same colour grade baked in.
    const imgData = ctx.getImageData(0, 0, 256, 256)
    shadeTilePixels(imgData.data)
    ctx.putImageData(imgData, 0, 0)
    return surf
  }

  async function fetchTile(z, x, y, mode) {
    const key = `${z}-${x}-${y}`
    if (gradedCache.has(key)) return gradedCache.get(key)
    if (missing.has(key)) return null
    if (inflight.has(key)) return inflight.get(key)

    const job = (async () => {
      try {
        if (paintTile) {
          const tile = makeSurface()
          await paintTile(tile.getContext('2d'), z, x, y)
          putLru(key, tile)
          return tile
        }
        if (demoTiles?.has(key)) {
          const bytes = demoTiles.get(key)
          const surf = await decodeTile(new Blob([bytes], { type: 'image/jpeg' }), true)
          if (surf) { putLru(key, surf); return surf }
        }
        if (mode !== 'satellite') {
          missing.add(key)
          return null
        }
        const url = `${TILE_URL}/${z}/${y}/${x}.jpg`
        let res = null
        const cacheApi = typeof caches !== 'undefined' ? await caches.open(CACHE_NAME).catch(() => null) : null
        if (cacheApi) res = await cacheApi.match(url)
        if (!res) {
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const net = await fetch(url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' })
              if (net.status === 403 || net.status === 404) { missing.add(key); return null }
              if (net.ok) {
                if (cacheApi) await cacheApi.put(url, net.clone()).catch(() => {})
                res = net
                break
              }
            } catch {
              // Transient offline / network glitch
            }
            await new Promise(r => setTimeout(r, 250 * (attempt + 1)))
          }
        }
        if (!res) return null
        const surf = await decodeTile(await res.blob())
        if (!surf) { missing.add(key); return null }
        putLru(key, surf)
        return surf
      } finally {
        inflight.delete(key)
      }
    })()

    inflight.set(key, job)
    return job
  }

  function pumpLiveQueue(mode) {
    while (activeWorkers < 4 && liveQueue.length) {
      const [z, x, y] = liveQueue.shift()
      const key = `${z}-${x}-${y}`
      if (gradedCache.has(key) || missing.has(key) || inflight.has(key)) continue
      activeWorkers++
      fetchTile(z, x, y, mode).then(surf => {
        if (!surf) missing.add(key)
      }).catch(() => missing.add(key)).finally(() => {
        activeWorkers--
        pumpLiveQueue(mode)
        notifyUpdate?.()
      })
    }
  }

  function queueBackgroundTile(z, x, y, mode) {
    if (!notifyUpdate) return
    const key = `${z}-${x}-${y}`
    if (gradedCache.has(key) || missing.has(key) || inflight.has(key)) return
    if (liveQueue.length > 64) liveQueue.length = 32
    liveQueue.push([z, x, y])
    pumpLiveQueue(mode)
  }

  function adjustY(cy, width, portrait) {
    return portrait ? cy : cy + width * 0.044 * (1080 / 1920)
  }

  function levels(width, portrait, maxZoom) {
    const pixels = portrait ? 1080 : 1920
    const aim = Math.max(0, Math.min(maxZoom, Math.log2((pixels * WORLD) / width / 256) - (paintTile ? 0.25 : 0.72)))
    const z = Math.floor(aim)
    const f = aim - z
    const out = [[z, 1.0]]
    if (f > 0.001 && z + 1 <= maxZoom) out.push([z + 1, f * f * (3 - 2 * f)])
    return out
  }

  // Wider shots can cross the edge of the demo's detailed map. Use the
  // bundled parent tile there, both while playing and while exporting.
  function bundledZoom(z, x, y) {
    let level = z
    while (level > 0 && !demoTiles?.has(`${level}-${x >> (z - level)}-${y >> (z - level)}`)) level--
    return level
  }

  // Draw best available tile synchronously from LRU cache (recursing to parent quadrants while queueing exact tile)
  function drawTileOrParent(ctx, z, wx, y, dx, dy, dw, dh, mode) {
    const target = mode === 'cached' ? bundledZoom(z, wx, y) : z
    let curZ = z, curX = wx, curY = y
    let scale = 1, subX = 0, subY = 0
    while (curZ >= 0) {
      const key = `${curZ}-${curX}-${curY}`
      const surf = gradedCache.get(key)
      if (surf) {
        const sw = 256 / scale
        ctx.drawImage(surf, subX * 256, subY * 256, sw, sw, dx, dy, dw, dh)
        return curZ === target
      }
      if (curZ === target) queueBackgroundTile(curZ, curX, curY, mode)
      else if (mode === 'satellite' && curZ === z - 1 && curZ >= 4) queueBackgroundTile(curZ, curX, curY, mode)
      subX = (curX & 1) * 0.5 + subX * 0.5
      subY = (curY & 1) * 0.5 + subY * 0.5
      scale *= 2
      curX >>= 1
      curY >>= 1
      curZ--
    }
    return false
  }

  function draw(ctx, camX, camY, width, W, H, portrait, mode, onUpdate, editor = false) {
    notifyUpdate = onUpdate || null
    let sharp = true
    ctx.fillStyle = paintTile ? '#71848b' : '#0d2231'
    ctx.fillRect(0, 0, W, H)

    const aspect = H / W
    const maxZoom = paintTile ? 13 : mode === 'cached' ? 9 : 11
    const cy = editor ? camY : adjustY(camY, width, portrait)
    const lvls = levels(editor ? width * 1920 / W : width, portrait, maxZoom)

    for (const [z, alpha] of lvls) {
      const n = 1 << z
      const side = ((WORLD / n) * W) / width
      const left = W * 0.5 - ((camX + WORLD * 0.5) * W) / width
      const top = H * 0.5 - ((cy + WORLD * 0.5) * W) / width
      ctx.save()
      ctx.globalAlpha = alpha
      for (const [, x, y] of tilesInView(camX, cy, width, aspect, z)) {
        let wx = x % n
        if (wx < 0) wx += n
        if (!drawTileOrParent(ctx, z, wx, y, left + x * side, top + y * side, side + 0.4, side + 0.4, mode)) sharp = false
      }
      ctx.restore()
    }
    return sharp
  }

  // Return the exclusive end of a batch that fits entirely in the decoded cache.
  // Stop between frames, leaving room for the last frame and outstanding preview requests.
  async function prefetchWindow(frames, portrait, mode, startFrame, stopFrame, signal, onProgress) {
    const aspect = portrait ? 1920 / 1080 : 1080 / 1920
    const maxZoom = paintTile ? 13 : mode === 'cached' ? 9 : 11
    liveQueue.length = 0
    notifyUpdate = null
    const keys = new Map()
    let end = startFrame

    for (let i = startFrame; i < stopFrame && keys.size < 320; i++) {
      end = i + 1
      const cx = frames.camX[i]
      const width = frames.width[i]
      const cy = adjustY(frames.camY[i], width, portrait)
      for (const [z] of levels(width, portrait, maxZoom)) {
        const n = 1 << z
        for (const [, x, y] of tilesInView(cx, cy, width, aspect, z)) {
          let wx = x % n
          if (wx < 0) wx += n
          const level = mode === 'cached' ? bundledZoom(z, wx, y) : z
          const tx = wx >> (z - level), ty = y >> (z - level)
          const k = `${level}-${tx}-${ty}`
          if (!keys.has(k)) keys.set(k, [level, tx, ty])
        }
      }
    }

    // Refresh even warm entries or the next load could evict part of this batch.
    const pending = []
    for (const [key, tile] of keys) {
      if (gradedCache.has(key)) putLru(key, gradedCache.get(key))
      else if (mode !== 'cached' || demoTiles?.has(key)) {
        missing.delete(key) // An explicit retry should also retry a failed preview request.
        pending.push(tile)
      }
    }
    if (pending.length) onProgress?.(0, pending.length)
    let cursor = 0, completed = 0
    const workers = Array.from({ length: Math.min(4, pending.length) }, async () => {
      while (cursor < pending.length) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        const [z, x, y] = pending[cursor++]
        const surface = await fetchTile(z, x, y, mode).catch(() => null)
        if (!surface) {
          cursor = pending.length
          throw new Error('Map detail is unavailable. Check your connection and retry, or choose a shorter date range.')
        }
        completed++
        if (completed % 12 === 0 || completed === pending.length) {
          onProgress?.(completed, pending.length)
        }
      }
    })
    await Promise.all(workers)
    return end
  }

  return { draw, prefetchWindow, isLoading: () => activeWorkers > 0 || liveQueue.length > 0 }
}
