import { createTileAtlas } from './engine-tiles.js'

// Natural Earth layers in painting order: land, built-up areas, lakes,
// rivers, roads, borders and major highways. Labels belong to the film.
const colors = {
  midnight: ['#182939','#263c4e','#071420','#316180','#425764','#577086','#7c93a1'],
  paper: ['#faf8ef','#e3dfd5','#9acbd4','#85bbc9','#c3bdb0','#a6acaf','#b9a88c'],
  terrain: ['#254738','#486652','#113643','#6faeaf','#778c70','#92a283','#9ca77b'],
  atlas: ['#eddbaf','#d7b68a','#80b3b6','#55939f','#b79776','#a0644c','#b37656']
}

const resources = new Map()
const mapFiles = { geography: 'assets/geography.pack', relief: 'assets/relief.pack', contours: 'assets/contours.pack' }
function loadPack(name, count) {
  if (!resources.has(name)) {
    const task = fetch(mapFiles[name]).then(async response => {
      if (!response.ok) throw new Error('Map download failed. Retry or choose Trails.')
      let raw = await response.arrayBuffer()
      if (name !== 'relief' && new Uint8Array(raw)[0] === 31) {
        raw = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      }
      const lengths = new Uint32Array(raw, 0, count)
      let offset = count * 4
      const cells = Array.from(lengths, size => {
        const start = offset
        offset += size
        return name !== 'relief' ? new Uint16Array(raw, start, size / 2) : new Uint8Array(raw, start, size)
      })
      if (offset !== raw.byteLength) throw new Error('Map file is incomplete. Refresh and retry.')
      return cells
    }).catch(error => { resources.delete(name); throw error })
    resources.set(name, task)
  }
  return resources.get(name)
}

// Decode deltas on demand and skip geometry outside the requested tile.
function mapPaths(cells, z, x, y, contours = false) {
  const paths = Array.from({ length: contours ? 1 : 8 }, () => new Path2D())
  const n = z < 5 ? 4 : 32
  const ratio = n / (2 ** z)
  const scale = 256 / (ratio * 65535)
  for (let row = Math.floor(y * ratio); row < (y + 1) * ratio; row++) {
    for (let col = Math.floor(x * ratio); col < (x + 1) * ratio; col++) {
      const cell = cells[(n === 32 ? 16 : 0) + row * n + col]
      const left = (x * ratio - col) * 65535
      const top = (y * ratio - row) * 65535
      for (let p = 0; p < cell.length;) {
        const type = cell[p], end = p + 6 + cell[p + 1] * 2
        if (cell[p + 4] >= left - 3 / scale && cell[p + 5] >= top - 3 / scale &&
            cell[p + 2] <= left + 259 / scale && cell[p + 3] <= top + 259 / scale) {
          const path = paths[type]
          let px = 0, py = 0
          for (let j = p + 6; j < end; j += 2) {
            px = (px + cell[j]) & 65535
            py = (py + cell[j + 1]) & 65535
            const dx = (px - left) * scale, dy = (py - top) * scale
            if (j === p + 6) path.moveTo(dx, dy)
            else path.lineTo(dx, dy)
          }
          if (!contours && type <= 2) path.closePath()
        }
        p = end
      }
    }
  }
  return paths
}

// A single relief bitmap can cover hundreds of high-zoom vector tiles.
const hills = new Map()
async function shade(ctx, relief, z, x, y, style) {
  const level = Math.min(5, z), n = 2 ** level, factor = 2 ** (z - level)
  const index = (n * n - 1) / 3 + Math.floor(y / factor) * n + Math.floor(x / factor)
  if (!hills.has(index)) {
    if (hills.size >= 16) hills.delete(hills.keys().next().value)
    hills.set(index, createImageBitmap(new Blob([relief[index]], { type: 'image/webp' }))
      .catch(error => { hills.delete(index); throw error }))
  }
  const bitmap = await hills.get(index)
  const side = bitmap.width / factor
  ctx.save()
  ctx.globalCompositeOperation = style === 'terrain' ? 'overlay' : 'multiply'
  // Above native relief resolution, let crisp contours and roads take over.
  const detail = Math.max(0.34, Math.min(1, (13 - z) / 5))
  ctx.globalAlpha = (style === 'terrain' ? 0.85 : 0.55) * detail
  ctx.drawImage(bitmap, (x % factor) * side, (y % factor) * side, side, side, 0, 0, 256, 256)
  ctx.restore()
}

async function paintMap(ctx, style, cells, relief, contours, z, x, y) {
  const palette = colors[style]
  const water = palette[2]
  ctx.fillStyle = water
  ctx.fillRect(0, 0, 256, 256)
  const paths = mapPaths(cells, z, x, y)
  ctx.fillStyle = palette[0]
  ctx.fill(paths[0], 'evenodd')
  if (relief) {
    ctx.save()
    ctx.clip(paths[0], 'evenodd')
    await shade(ctx, relief, z, x, y, style)
    if (contours && z >= 7) {
      ctx.strokeStyle = '#e4f2cb'
      ctx.lineWidth = 1
      ctx.globalAlpha = Math.min(0.56, (z - 6) * 0.11)
      ctx.stroke(mapPaths(contours, z, x, y, true)[0])
    }
    ctx.restore()
  }
  ctx.globalAlpha = relief ? 0.45 : 1
  ctx.fillStyle = palette[1]
  ctx.fill(paths[1])
  ctx.globalAlpha = 1
  ctx.fillStyle = water
  ctx.fill(paths[2])
  ctx.lineCap = ctx.lineJoin = 'round'
  for (const type of [3, 5, 4, 6]) {
    const road = type === 4 || type === 6
    if (road && (z < 5 || style === 'terrain' && type === 4)) continue
    ctx.globalAlpha = road ? Math.min(1, (z - 4) / 4) * (relief ? 0.58 : 0.95) : 0.9
    ctx.lineWidth = type === 6 ? 2.1 : type === 5 ? 1.25 : type === 3 ? 1.8 : 1.25
    ctx.strokeStyle = palette[type]
    ctx.setLineDash(type === 5 ? [4, 3] : [])
    ctx.stroke(paths[type])
  }
  if (z >= 8 && !relief) {
    ctx.globalAlpha = 0.7
    ctx.strokeStyle = palette[5]
    ctx.lineWidth = 1.2
    ctx.setLineDash([3, 2])
    ctx.stroke(paths[7])
  }
  if (style === 'atlas') {
    ctx.globalAlpha = 0.1
    ctx.strokeStyle = '#815b36'
    ctx.lineWidth = 0.85
    ctx.setLineDash([])
    ctx.strokeRect(0, 0, 256, 256)
  }
}

function trailBackdrop() {
  let background
  return {
    isLoading: () => false,
    prefetchWindow: async (_, portrait, mode, start, end) => end,
    draw(ctx, x, y, width, w, h) {
      if (!background || background.width !== w || background.height !== h) {
        background = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w,h) :
          Object.assign(document.createElement('canvas'), { width: w, height: h })
        const c = background.getContext('2d')
        const light = c.createRadialGradient(w * 0.48, h * 0.47, 0, w / 2, h / 2, 1120)
        light.addColorStop(0, '#212042')
        light.addColorStop(0.64, '#101127')
        light.addColorStop(1, '#060815')
        c.fillStyle = light
        c.fillRect(0, 0, w, h)
        c.fillStyle = '#bcbce32e'
        for (let j = 0; j < h; j += 38) for (let i = 0; i < w; i += 38) c.fillRect(i, j, 2, 2)
      }
      ctx.drawImage(background, 0, 0)
      return true
    }
  }
}

export async function createStyledAtlas(style) {
  if (style === 'trails') return trailBackdrop()
  if (!Object.hasOwn(colors, style)) throw new Error('Choose a map style.')
  const [cells, relief, contours] = await Promise.all([
    loadPack('geography', 1040),
    style === 'terrain' || style === 'atlas' ? loadPack('relief', 1365) : null,
    style === 'terrain' ? loadPack('contours', 1040) : null
  ])
  return createTileAtlas({
    paintTile: (ctx, z, x, y) => paintMap(ctx, style, cells, relief, contours, z, x, y)
  })
}
