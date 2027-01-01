// Pack world.csv + cities.csv into a compact gzipped Structure-of-Arrays binary
// and bundle TimelineFilm/demo-map/*.jpg into one indexed demo-tiles.pack archive.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const R = 6378.137
const project = (lat, lon) => [
  R * (Math.PI / 180) * lon,
  -R * Math.asinh(Math.tan((Math.PI / 180) * lat))
]

function parsePlacesCsv(filePath) {
  const raw = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  const lines = raw.split(/\r?\n/)
  const header = lines[0].split(',')
  const iName = header.indexOf('name')
  const iLat = header.indexOf('latitude')
  const iLon = header.indexOf('longitude')
  const iRank = header.indexOf('rank')
  const rows = []
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    // Handle quoted CSV fields if present
    const parts = []
    let cur = '', inQuotes = false
    for (let j = 0; j < line.length; j++) {
      const ch = line[j]
      if (ch === '"') inQuotes = !inQuotes
      else if (ch === ',' && !inQuotes) { parts.push(cur); cur = '' }
      else cur += ch
    }
    parts.push(cur)
    const name = parts[iName]?.trim()
    const lat = Number(parts[iLat])
    const lon = Number(parts[iLon])
    const rank = Number(parts[iRank])
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || !(rank >= 0 && rank <= 4)) continue
    const [x, y] = project(lat, lon)
    rows.push({ name, x, y, rank })
  }
  rows.sort((a, b) => a.rank - b.rank)
  return rows
}

export function packAssets(outDir = join(import.meta.dirname, '..', 'public', 'assets')) {
  mkdirSync(outDir, { recursive: true })
  const root = join(import.meta.dirname, '..')
  const world = parsePlacesCsv(join(root, 'data', 'world.csv'))
  const cities = parsePlacesCsv(join(root, 'data', 'cities.csv'))
  const all = [...world, ...cities]
  const total = all.length
  const encoder = new TextEncoder()

  const xs = new Int32Array(total)
  const ys = new Int32Array(total)
  const ranks = new Uint8Array(total)
  const lengths = new Uint8Array(total)
  const encodedNames = new Array(total)
  let nameByteTotal = 0

  for (let i = 0; i < total; i++) {
    const row = all[i]
    xs[i] = Math.round(row.x * 100)
    ys[i] = Math.round(row.y * 100)
    ranks[i] = row.rank
    let bytes = encoder.encode(row.name)
    if (bytes.length > 255) bytes = bytes.subarray(0, 255)
    lengths[i] = bytes.length
    encodedNames[i] = bytes
    nameByteTotal += bytes.length
  }

  const headerSize = 12
  const coordSize = total * 4
  const rawSize = headerSize + coordSize * 2 + total * 2 + nameByteTotal
  const buf = Buffer.allocUnsafe(rawSize)
  buf.writeUInt32LE(0x5246504c, 0) // "RFPL"
  buf.writeUInt32LE(total, 4)
  buf.writeUInt32LE(world.length, 8)

  let offset = headerSize
  Buffer.from(xs.buffer).copy(buf, offset); offset += coordSize
  Buffer.from(ys.buffer).copy(buf, offset); offset += coordSize
  Buffer.from(ranks.buffer).copy(buf, offset); offset += total
  Buffer.from(lengths.buffer).copy(buf, offset); offset += total
  for (let i = 0; i < total; i++) {
    const b = encodedNames[i]
    buf.set(b, offset)
    offset += b.length
  }

  const compressed = gzipSync(buf, { level: 9 })
  const placesOut = join(outDir, 'places.pack')
  writeFileSync(placesOut, compressed)

  // Pack data/demo-map/*.jpg into one indexed binary pack
  const demoDir = join(root, 'data', 'demo-map')
  const files = readdirSync(demoDir).filter(f => f.endsWith('.jpg')).sort()
  const entries = files.map(name => {
    const [z, x, y] = name.slice(0, -4).split('-').map(Number)
    const data = readFileSync(join(demoDir, name))
    return { z, x, y, data }
  })

  const indexBytes = 8 + entries.length * 20
  let dataOffset = indexBytes
  const totalPackBytes = indexBytes + entries.reduce((sum, e) => sum + e.data.length, 0)
  const pack = Buffer.allocUnsafe(totalPackBytes)
  pack.writeUInt32LE(0x52465432, 0) // RFT2: pre-graded EOxCloudless 2016 demo
  pack.writeUInt32LE(entries.length, 4)
  let idxPos = 8
  for (const e of entries) {
    pack.writeUInt32LE(e.z, idxPos)
    pack.writeUInt32LE(e.x, idxPos + 4)
    pack.writeUInt32LE(e.y, idxPos + 8)
    pack.writeUInt32LE(dataOffset, idxPos + 12)
    pack.writeUInt32LE(e.data.length, idxPos + 16)
    e.data.copy(pack, dataOffset)
    dataOffset += e.data.length
    idxPos += 20
  }
  const tilesOut = join(outDir, 'demo-tiles.pack')
  writeFileSync(tilesOut, pack)

  return {
    placesCount: total,
    worldCount: world.length,
    placesBytes: compressed.length,
    demoTiles: entries.length,
    demoPackBytes: pack.length
  }
}

if (import.meta.main) {
  const info = packAssets()
  console.log(`Packed ${info.placesCount.toLocaleString()} places (${(info.placesBytes / 1024).toFixed(1)} KiB) and ${info.demoTiles} demo tiles (${(info.demoPackBytes / 1024 / 1024).toFixed(2)} MiB).`)
}
