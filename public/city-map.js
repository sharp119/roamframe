import { createTileAtlas } from './engine-tiles.js'

// All places use a single Natural Earth dataset. Fetching this file never
// reveals a viewport, search term or location to the server.
let mapPromise
export function cityAtlas() {
  if (!mapPromise) mapPromise = loadCityMap().catch(error => {
    mapPromise = null
    throw error
  })
  return mapPromise
}

async function loadCityMap() {
  const res = await fetch('assets/geography.pack')
  if (!res.ok) throw new Error('Could not load the offline map. Try again.')
  let raw = await res.arrayBuffer()
  if (new Uint8Array(raw)[0] === 31) {
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))
    raw = await new Response(stream).arrayBuffer()
  }
  const sizes = new Uint32Array(raw, 0, 16 + 1024)
  let offset = sizes.byteLength
  const cells = Array.from(sizes,size => {
    const cell = new Uint16Array(raw, offset, size/2)
    offset += size
    return cell
  })
  if (offset !== raw.byteLength) throw new Error('The offline map is incomplete.')
  return createTileAtlas({paintTile(ctx,z,x,y) {
    const paths = mapPaths(cells,z,x,y)
    ctx.fillStyle = '#081927'
    ctx.fillRect(0,0,256,256)
    ctx.fillStyle = '#19333a'
    ctx.fill(paths[0],'evenodd')
    ctx.fillStyle = '#304952'
    ctx.fill(paths[1])
    ctx.fillStyle = '#081927'
    ctx.fill(paths[2])
    const colors = ['','','','#337180','#476068','#779396','#769399']
    for (const layer of [3,5,4,6]) {
      if ((layer === 4 || layer === 6) && z < 5) continue
      ctx.strokeStyle = colors[layer]
      ctx.lineWidth = layer === 6 ? 1.6 : 1
      ctx.globalAlpha = layer === 3 ? 0.9 : 0.6
      ctx.setLineDash(layer === 5 ? [4,3] : [])
      ctx.stroke(paths[layer])
    }
  }})
}

// Decode deltas on demand and skip geometry outside the requested tile.
function mapPaths(cells, z, x, y) {
  const paths = Array.from({ length: 8 }, () => new Path2D())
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
          if (type <= 2) path.closePath()
        }
        p = end
      }
    }
  }
  return paths
}
