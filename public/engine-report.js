// Interactive dashboard route-map renderer + high-resolution PNG Infographic
// and zero-dependency multi-page ISO PDF-1.4 Travel Analytics Report generator.

import { project, WORLD } from './engine-plan.js'
import { isSparsePoint } from './engine-analytics.js'

export const MONTH_PALETTE = [
  '#ffb236', '#f75f9a', '#39e7fc', '#aaff65',
  '#ff745c', '#ff57bf', '#ffd245', '#00efd6',
  '#b69aff', '#5bd2ff', '#ff8069', '#d2fb56'
]

const HEAT_COLORS = ['#0b1c26', '#113a3a', '#1b6b61', '#3cb89f', '#8ff3db']

// Draw a crisp 2D cartographic route preview highlighting included legs in month colors and excluded stops dimmed
export function drawAnalyticsMap(canvas, analytics, widthCss = 720, heightCss = 300, mosaic = null) {
  const ratio = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1
  const W = Math.round(widthCss * ratio)
  const H = Math.round(heightCss * ratio)
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W
    canvas.height = H
  }
  const ctx = canvas.getContext('2d')
  ctx.setTransform(1, 0, 0, 1, 0, 0)

  // Deep slate cartographic background with subtle graticule grid
  const bg = ctx.createLinearGradient(0, 0, 0, H)
  bg.addColorStop(0, '#071620')
  bg.addColorStop(1, '#040d13')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  ctx.strokeStyle = 'rgba(143,243,219,0.055)'
  ctx.lineWidth = 1
  const step = Math.round(36 * ratio)
  ctx.beginPath()
  for (let x = step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H) }
  for (let y = step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y) }
  ctx.stroke()

  const pts = analytics.keptPoints
  const ex = analytics.excludedLeaves || []
  if (!pts.length && !ex.length) {
    ctx.fillStyle = '#8aa2a6'
    ctx.font = `400 ${13 * ratio}px Mono, monospace`
    ctx.textAlign = 'center'
    ctx.fillText('No stops selected', W * 0.5, H * 0.5)
    return
  }

  // Project kept points and excluded centroids to Web Mercator for aspect-true framing
  const projKept = pts.map(p => {
    const [x, y] = project(p.lat, p.lon)
    return { x, y, m: Number(p.day.slice(5, 7)) - 1, gap: !!p.afterTrim, sparse: isSparsePoint(p), name: p.name }
  })
  const projEx = ex.map(l => {
    const [x, y] = project(l.lat, l.lon)
    return { x, y, name: l.sub }
  })

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of projKept) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y
  }
  for (const p of projEx) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y
  }

  const padX = 48 * ratio, padY = 38 * ratio
  const spanX = Math.max(4, maxX - minX)
  const spanY = Math.max(4, maxY - minY)
  const sc = Math.min((W - padX * 2) / spanX, (H - padY * 2) / spanY)
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5
  const toScreen = (x, y) => [(x - cx) * sc + W * 0.5, (y - cy) * sc + H * 0.5]

  // The bundled demo mosaic covers columns 264–275 and rows 177–185 at zoom 9.
  if (mosaic) {
    const side = WORLD / 512
    const [left, top] = toScreen(8 * side, -79 * side)
    ctx.save()
    ctx.globalAlpha = 0.72
    ctx.drawImage(mosaic, left, top, 12 * side * sc, 9 * side * sc)
    ctx.restore()
    // Blend the finite demo mosaic into the map at very wide aspect ratios.
    const right = left + 12 * side * sc
    for (const [edge, dir] of [[left, 1], [right, -1]]) {
      const shade = ctx.createLinearGradient(edge, 0, edge + dir * side * sc * 1.8, 0)
      shade.addColorStop(0, '#0b100f')
      shade.addColorStop(1, '#0b100f00')
      ctx.fillStyle = shade
      ctx.fillRect(0, 0, W, H)
    }
  }

  // Draw unticked/excluded stops as muted hollow markers first
  for (const p of projEx) {
    const [sx, sy] = toScreen(p.x, p.y)
    ctx.strokeStyle = 'rgba(255,117,93,0.42)'
    ctx.lineWidth = 1.4 * ratio
    ctx.beginPath()
    ctx.arc(sx, sy, 4 * ratio, 0, Math.PI * 2)
    ctx.stroke()
  }

  // Draw included route legs grouped by month with soft glow
  if (projKept.length >= 2) {
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const dashes = [5 * ratio, 6 * ratio]
    const stride = Math.max(1, Math.floor(projKept.length / 3500))
    let i = 0
    while (i < projKept.length - 1) {
      const m = projKept[i].m
      const estimated = projKept[i].sparse || projKept[i + 1].sparse
      const col = MONTH_PALETTE[m] || '#8ff3db'
      if (analytics.hasEstimates) ctx.setLineDash(estimated ? dashes : [])
      ctx.beginPath()
      const [x0, y0] = toScreen(projKept[i].x, projKept[i].y)
      ctx.moveTo(x0, y0)
      let j = i + 1
      while (j < projKept.length) {
        const p = projKept[j]
        const next = projKept[j + 1]
        const boundary = !next || p.m !== m || (p.sparse || next.sparse) !== estimated
        if (p.gap || boundary || next.gap || (j - i) % stride === 0) {
          const [sx, sy] = toScreen(p.x, p.y)
          if (p.gap) ctx.moveTo(sx, sy)
          else ctx.lineTo(sx, sy)
        }
        if (boundary) break
        j++
      }
      ctx.strokeStyle = col + '38'
      ctx.lineWidth = 6.5 * ratio
      ctx.stroke()
      ctx.strokeStyle = col
      ctx.lineWidth = 2.2 * ratio
      ctx.stroke()
      i = j
    }
    if (analytics.hasEstimates) ctx.setLineDash([])
  }

  // Label supplied stop names and top hubs without overlap.
  const labels = []
  for (const p of projKept) {
    if (p.sparse && p.name) labels.push(p)
    if (labels.length >= 64) break
  }
  for (const h of analytics.topHubs.slice(0, 7)) {
    const [x, y] = project(h.lat, h.lon)
    labels.push({ x, y, name: h.hub, hub: true })
  }
  if (analytics.hasEstimates || projKept.length === 1) {
    for (const p of projKept) {
      if (!p.sparse && projKept.length > 1) continue
      const [sx, sy] = toScreen(p.x, p.y)
      ctx.fillStyle = MONTH_PALETTE[p.m] || '#8ff3db'
      ctx.beginPath(); ctx.arc(sx, sy, 3.2 * ratio, 0, Math.PI * 2); ctx.fill()
    }
  }
  const placed = []
  ctx.font = `700 ${11.5 * ratio}px Sans, sans-serif`
  ctx.textAlign = 'center'
  for (const { x, y, name, hub } of labels) {
    const [sx, sy] = toScreen(x, y)
    if (hub && (!analytics.hasEstimates || analytics.hasHourlyData)) {
      ctx.fillStyle = '#05131b'
      ctx.beginPath(); ctx.arc(sx, sy, 5 * ratio, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = '#fffef6'
      ctx.beginPath(); ctx.arc(sx, sy, 3.2 * ratio, 0, Math.PI * 2); ctx.fill()
    }

    const tw = ctx.measureText(name).width
    const ly = sy - 10 * ratio
    if (sx - tw * 0.5 < 10 || sx + tw * 0.5 > W - 10 || ly < 16 * ratio) continue
    if (placed.some(([ux, uy, uw]) => Math.abs(sx - ux) < (tw + uw) * 0.5 + 10 * ratio && Math.abs(ly - uy) < 16 * ratio)) continue
    placed.push([sx, ly, tw])
    ctx.strokeStyle = 'rgba(3,10,15,0.9)'
    ctx.lineWidth = 3.5 * ratio
    ctx.strokeText(name, sx, ly)
    ctx.fillStyle = '#fffef6'
    ctx.fillText(name, sx, ly)
  }
}

// Pure binary ISO PDF-1.4 document writer embedding one or more high-DPI JPEG page streams (/DCTDecode)
export function buildPdfFromJpegs(pages) {
  if (!pages.length) throw new Error('At least one PDF page is required.')
  const ascii = s => {
    const b = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i)
    return b
  }

  const chunks = []
  let bytePos = 0
  const push = bytes => { chunks.push(bytes); bytePos += bytes.byteLength }

  push(ascii('%PDF-1.4\n'))
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])) // Binary PDF marker

  const totalObjs = 2 + pages.length * 3
  const offsets = new Array(totalObjs + 1).fill(0)
  const startObj = id => {
    offsets[id] = bytePos
    push(ascii(`${id} 0 obj\n`))
  }
  const endObj = () => push(ascii('\nendobj\n'))

  // 1: Catalog
  startObj(1)
  push(ascii('<< /Type /Catalog /Pages 2 0 R >>'))
  endObj()

  // 2: Pages root (A4 portrait: 595 x 842 pt)
  const kids = pages.map((_, idx) => `${3 + idx * 3} 0 R`).join(' ')
  startObj(2)
  push(ascii(`<< /Type /Pages /Kids [ ${kids} ] /Count ${pages.length} >>`))
  endObj()

  for (let i = 0; i < pages.length; i++) {
    const { jpegBytes, width, height } = pages[i]
    const pageId = 3 + i * 3
    const contentId = pageId + 1
    const imgId = pageId + 2

    startObj(pageId)
    push(ascii(
      `<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 595 842 ] ` +
      `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
    ))
    endObj()

    const drawCmd = 'q 595 0 0 842 0 0 cm /Im0 Do Q\n'
    startObj(contentId)
    push(ascii(`<< /Length ${drawCmd.length} >>\nstream\n${drawCmd}endstream`))
    endObj()

    startObj(imgId)
    push(ascii(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`
    ))
    push(jpegBytes)
    push(ascii('\nendstream'))
    endObj()
  }

  const xrefOffset = bytePos
  push(ascii(`xref\n0 ${totalObjs + 1}\n0000000000 65535 f \n`))
  for (let id = 1; id <= totalObjs; id++) {
    push(ascii(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`))
  }
  push(ascii(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`))

  const out = new Uint8Array(bytePos)
  let p = 0
  for (const c of chunks) { out.set(c, p); p += c.byteLength }
  return out
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function drawCompassMark(ctx, cx, cy, r) {
  ctx.save()
  ctx.strokeStyle = '#8ff3db'
  ctx.lineWidth = 2.4
  ctx.lineCap = 'round'
  ctx.beginPath()
  for (let j = 0; j < 16; j++) {
    const a = (Math.PI * j) / 8
    const len = r * (j % 4 === 0 ? 1.0 : j % 2 === 0 ? 0.74 : 0.56)
    ctx.moveTo(cx + r * 0.25 * Math.cos(a), cy + r * 0.25 * Math.sin(a))
    ctx.lineTo(cx + len * Math.cos(a), cy + len * Math.sin(a))
  }
  ctx.stroke()
  ctx.fillStyle = '#8ff3db'
  ctx.beginPath(); ctx.arc(cx, cy, 2.5, 0, Math.PI * 2); ctx.fill()
  ctx.restore()
}

// Render Page 1 (Executive Visual Analytics Dashboard) onto a 1600 x 2263 A4-proportioned canvas
function renderDashboardPageCanvas(analytics, title) {
  const W = 1600, H = 2263
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')

  // Page background
  const bg = ctx.createLinearGradient(0, 0, 0, H)
  bg.addColorStop(0, '#050f15')
  bg.addColorStop(1, '#040a0e')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  const M = 72
  const approx = analytics.hasEstimates ? '≈ ' : ''
  const hasHourlyData = analytics.hasHourlyData ?? analytics.hourlyKm.some(km => km > 0)
  // Header
  drawCompassMark(ctx, M + 22, 86, 22)
  ctx.fillStyle = '#8ff3db'
  ctx.font = '400 17px Mono, monospace'
  ctx.fillText('ROAMFRAME  ·  TRAVEL ANALYTICS REPORT', M + 58, 78)
  ctx.fillStyle = '#fafaf4'
  ctx.font = '700 46px Sans, sans-serif'
  ctx.fillText(`${title || 'Journey'} — Movement Summary`, M + 58, 126)

  ctx.textAlign = 'right'
  ctx.fillStyle = '#9ab0b4'
  ctx.font = '400 18px Mono, monospace'
  ctx.fillText(analytics.dateSpan.toUpperCase(), W - M, 92)
  ctx.fillStyle = '#8ff3db'
  ctx.fillText(`${analytics.keptLeavesCount} CURATED STOPS  ·  100% ON-DEVICE`, W - M, 122)
  ctx.textAlign = 'left'

  ctx.strokeStyle = 'rgba(205,231,237,0.16)'
  ctx.lineWidth = 1.5
  ctx.beginPath(); ctx.moveTo(M, 158); ctx.lineTo(W - M, 158); ctx.stroke()

  // Section 1: 2D Route Map Card (y = 186 .. 646)
  const mapCanvas = document.createElement('canvas')
  mapCanvas.width = W - M * 2
  mapCanvas.height = 450
  // Excluded stops belong only in the interactive editor.
  drawAnalyticsMap(mapCanvas, { ...analytics, excludedLeaves: [] }, W - M * 2, 450)
  ctx.save()
  roundRect(ctx, M, 186, W - M * 2, 450, 20)
  ctx.clip()
  ctx.drawImage(mapCanvas, M, 186, W - M * 2, 450)
  ctx.restore()
  ctx.strokeStyle = 'rgba(143,243,219,0.25)'
  roundRect(ctx, M, 186, W - M * 2, 450, 20)
  ctx.stroke()

  // Section 2: 6 KPI Bento Cards (2 rows x 3 cols, y = 664 .. 950)
  const kpis = [
    ['TOTAL DISTANCE', `${approx}${analytics.totalKm.toLocaleString('en-US', { maximumFractionDigits: 1 })} km`, analytics.hasEstimates ? 'Includes straight-line stop estimates' : `${(analytics.earthLaps * 100).toFixed(1)}% of Earth's equator`],
    [analytics.hasEstimates ? 'DAYS WITH DATED STOPS' : 'RECORDED DAYS', `${analytics.activeDays} ${analytics.activeDays === 1 ? 'day' : 'days'}`, analytics.hasMonthOnly ? 'Some stops have month precision' : `Longest streak: ${analytics.longestStreak} ${analytics.longestStreak === 1 ? 'day' : 'days'}`],
    ['PLACES VISITED', `${analytics.hubCount} regions · ${analytics.subPlaceCount} areas`, analytics.hasEstimates ? `${analytics.keptLeavesCount.toLocaleString()} curated stops` : `${analytics.keptPointsCount.toLocaleString()} GPS observations`],
    ['FARTHEST REACHED', analytics.farthest ? analytics.farthest.sub : '—', analytics.farthest && analytics.homeBase ? `${approx}${Math.round(analytics.farthest.km).toLocaleString()} km from ${analytics.homeBase.hub}` : 'Single region'],
    ['PEAK MONTH', analytics.peakMonth ? analytics.peakMonth.label : '—', analytics.peakMonth ? `${approx}${Math.round(analytics.peakMonth.km).toLocaleString()} km${analytics.hasEstimates ? '' : ` across ${analytics.peakMonth.daysCount} days`}` : '—'],
    [analytics.hasEstimates ? 'PEAK ARRIVAL DATE' : 'BIGGEST TRAVEL DAY', analytics.peakDay ? `${approx}${Math.round(analytics.peakDay.km).toLocaleString()} km` : '—', analytics.peakDay ? `${analytics.peakDay.dayLabel} (${analytics.peakDay.place})` : '—']
  ]

  const gap = 20
  const cardW = (W - M * 2 - gap * 2) / 3
  const cardH = 132
  kpis.forEach(([label, val, sub], idx) => {
    const col = idx % 3, row = Math.floor(idx / 3)
    const x = M + col * (cardW + gap)
    const y = 666 + row * (cardH + 18)
    ctx.fillStyle = '#091822'
    roundRect(ctx, x, y, cardW, cardH, 16)
    ctx.fill()
    ctx.strokeStyle = 'rgba(205,231,237,0.14)'
    ctx.stroke()

    ctx.fillStyle = '#8ff3db'
    ctx.font = '400 14px Mono, monospace'
    ctx.fillText(label, x + 22, y + 34)
    ctx.fillStyle = '#fafaf4'
    ctx.font = '700 31px Space, sans-serif'
    ctx.fillText(val.slice(0, 22), x + 22, y + 76)
    ctx.fillStyle = '#9ab0b4'
    ctx.font = '400 15px Mono, monospace'
    ctx.fillText(sub.slice(0, 38), x + 22, y + 108)
  })

  // Section 3: Monthly Distance Bar Chart (y = 988 .. 1358)
  const chartY = 988, chartH = 350, chartW = W - M * 2
  ctx.fillStyle = '#091822'
  roundRect(ctx, M, chartY, chartW, chartH, 18)
  ctx.fill()
  ctx.strokeStyle = 'rgba(205,231,237,0.14)'
  ctx.stroke()

  ctx.fillStyle = '#fafaf4'
  ctx.font = '700 22px Sans, sans-serif'
  ctx.fillText('Monthly Distance Profile', M + 28, chartY + 40)
  ctx.fillStyle = '#9ab0b4'
  ctx.font = '400 15px Mono, monospace'
  ctx.fillText(analytics.hasEstimates ? 'Estimated kilometres by arrival month' : 'Kilometres travelled per calendar month', M + 305, chartY + 40)

  const months = analytics.monthly.slice(-16) // Up to 16 bars cleanly
  const maxMonthKm = Math.max(1, ...months.map(m => m.km))
  const plotLeft = M + 36, plotRight = W - M - 36, plotBottom = chartY + chartH - 48, plotTop = chartY + 86
  const barSlot = (plotRight - plotLeft) / Math.max(1, months.length)
  const barW = Math.min(64, barSlot * 0.62)

  months.forEach((m, idx) => {
    const bx = plotLeft + idx * barSlot + (barSlot - barW) * 0.5
    const bh = Math.max(4, (m.km / maxMonthKm) * (plotBottom - plotTop))
    const by = plotBottom - bh
    ctx.fillStyle = m.km > 0 ? MONTH_PALETTE[m.monthIndex % 12] : '#132836'
    roundRect(ctx, bx, by, barW, bh, 6)
    ctx.fill()

    ctx.textAlign = 'center'
    if (m.km > 0) {
      ctx.fillStyle = '#d7e7e9'
      ctx.font = '400 13px Mono, monospace'
      ctx.fillText(Math.round(m.km).toLocaleString(), bx + barW * 0.5, by - 9)
    }
    ctx.fillStyle = '#9ab0b4'
    ctx.font = '400 14px Mono, monospace'
    ctx.fillText(m.short.toUpperCase(), bx + barW * 0.5, plotBottom + 26)
  })
  ctx.textAlign = 'left'

  // Section 4: 365-Day Activity Heatmap (y = 1366 .. 1612)
  const heatY = 1366, heatH = 236
  ctx.fillStyle = '#091822'
  roundRect(ctx, M, heatY, chartW, heatH, 18)
  ctx.fill()
  ctx.strokeStyle = 'rgba(205,231,237,0.14)'
  ctx.stroke()

  ctx.fillStyle = '#fafaf4'
  ctx.font = '700 22px Sans, sans-serif'
  ctx.fillText(`${analytics.anchorYear} ${analytics.hasEstimates ? 'Dated Stops' : 'Daily Movement Heatmap'}`, M + 28, heatY + 40)
  if (analytics.hasMonthOnly) {
    ctx.fillStyle = '#9ab0b4'
    ctx.font = '400 15px Mono, monospace'
    ctx.fillText('Month-only stops appear in monthly totals', M + 300, heatY + 40)
  }

  const cellSz = 19, cellGap = 5
  const gridLeft = M + 68, gridTop = heatY + 68
  const dowLabels = ['M', '', 'W', '', 'F', '', 'S']
  ctx.fillStyle = '#7e969a'
  ctx.font = '400 13px Mono, monospace'
  for (let d = 0; d < 7; d++) {
    if (dowLabels[d]) ctx.fillText(dowLabels[d], M + 34, gridTop + d * (cellSz + cellGap) + 14)
  }
  for (const cell of analytics.heatmapCells) {
    const cx = gridLeft + cell.week * (cellSz + cellGap)
    const cy = gridTop + cell.dow * (cellSz + cellGap)
    if (cx + cellSz > W - M - 24) continue
    ctx.fillStyle = HEAT_COLORS[cell.level]
    roundRect(ctx, cx, cy, cellSz, cellSz, 4)
    ctx.fill()
  }

  // Section 5: Bottom Split — Left: Top Regions & Sub-places | Right: Transport & 24h Rhythm (y = 1628 .. 2165)
  const botY = 1628, botH = 532
  const halfW = (chartW - 24) / 2

  // Left card: Top Regions
  ctx.fillStyle = '#091822'
  roundRect(ctx, M, botY, halfW, botH, 18)
  ctx.fill()
  ctx.strokeStyle = 'rgba(205,231,237,0.14)'
  ctx.stroke()

  ctx.fillStyle = '#fafaf4'
  ctx.font = '700 22px Sans, sans-serif'
  ctx.fillText('Top Regions & Sub-places', M + 28, botY + 42)

  const hubs = analytics.topHubs.slice(0, 6)
  hubs.forEach((h, idx) => {
    const ry = botY + 84 + idx * 72
    ctx.fillStyle = '#fafaf4'
    ctx.font = '700 18px Sans, sans-serif'
    ctx.fillText(h.hub, M + 28, ry)

    ctx.textAlign = 'right'
    ctx.fillStyle = '#8ff3db'
    ctx.font = '400 15px Mono, monospace'
    const span = analytics.hasEstimates ? `${h.stopsCount} ${h.stopsCount === 1 ? 'stop' : 'stops'}` : `${h.daysCount}d`
    ctx.fillText(`${span}  ·  ${h.subCount} ${h.subCount === 1 ? 'area' : 'areas'}`, M + halfW - 28, ry)
    ctx.textAlign = 'left'

    const subsPreview = h.subPlaces.slice(0, 4).join(', ') + (h.subPlaces.length > 4 ? ` +${h.subPlaces.length - 4}` : '')
    ctx.fillStyle = '#9ab0b4'
    ctx.font = '400 14px Mono, monospace'
    ctx.fillText(subsPreview.slice(0, 46), M + 28, ry + 21)

    const barMax = halfW - 56
    ctx.fillStyle = '#0e2533'
    roundRect(ctx, M + 28, ry + 31, barMax, 9, 4)
    ctx.fill()
    ctx.fillStyle = MONTH_PALETTE[idx % 12]
    const share = analytics.hasEstimates ? h.stopsCount / analytics.maxHubStops : h.daysCount / analytics.maxHubDays
    roundRect(ctx, M + 28, ry + 31, Math.max(10, share * barMax), 9, 4)
    ctx.fill()
  })

  // Right card: Transport Split + 24-Hour Clock Rhythm
  const rx = M + halfW + 24
  ctx.fillStyle = '#091822'
  roundRect(ctx, rx, botY, halfW, botH, 18)
  ctx.fill()
  ctx.strokeStyle = 'rgba(205,231,237,0.14)'
  ctx.stroke()

  ctx.fillStyle = '#fafaf4'
  ctx.font = '700 22px Sans, sans-serif'
  ctx.fillText(hasHourlyData ? 'Transport Split & Time of Day' : 'Transport Split', rx + 28, botY + 42)

  const modeRows = [
    [analytics.hasEstimates ? 'Local Travel' : 'Local & Urban (<28 km/h)', analytics.modes.localKm, '#8ff3db'],
    [analytics.hasEstimates ? 'Road, Rail & Boat' : 'Road & Rail (28–230 km/h)', analytics.modes.roadRailKm, '#5bd2ff'],
    [hasHourlyData ? 'Flights & High-Speed' : 'Flights', analytics.modes.airKm, '#ff629f']
  ]
  if (analytics.hasEstimates) modeRows.push(['Unspecified mode', analytics.modes.unknownKm, '#a3aeb4'])
  const modeSum = modeRows.reduce((sum, row) => sum + row[1], 0) || 1
  modeRows.forEach(([name, kmVal, col], idx) => {
    const my = botY + 86 + idx * 57
    const pct = Math.round((kmVal / modeSum) * 100)
    ctx.fillStyle = '#d7e7e9'
    ctx.font = '400 15px Mono, monospace'
    ctx.fillText(name, rx + 28, my)
    ctx.textAlign = 'right'
    ctx.fillStyle = col
    ctx.fillText(`${approx}${Math.round(kmVal).toLocaleString()} km (${pct}%)`, rx + halfW - 28, my)
    ctx.textAlign = 'left'

    const bw = halfW - 56
    ctx.fillStyle = '#0e2533'
    roundRect(ctx, rx + 28, my + 12, bw, 11, 5)
    ctx.fill()
    if (kmVal > 0) {
      ctx.fillStyle = col
      roundRect(ctx, rx + 28, my + 12, Math.max(6, (kmVal / modeSum) * bw), 11, 5)
      ctx.fill()
    }
  })

  if (hasHourlyData) {
    ctx.fillStyle = '#fafaf4'
    ctx.font = '700 18px Sans, sans-serif'
    ctx.fillText(analytics.hasEstimates ? '24-Hour Activity Rhythm (GPS Samples)' : '24-Hour Activity Rhythm (Local Time)', rx + 28, botY + 312)

    const maxHr = Math.max(0.01, ...analytics.hourlyKm)
    const hLeft = rx + 28, hWidth = halfW - 56, hBase = botY + 474, hMaxH = 128
    const hSlot = hWidth / 24
    for (let hr = 0; hr < 24; hr++) {
      const bh = Math.max(4, (analytics.hourlyKm[hr] / maxHr) * hMaxH)
      const hx = hLeft + hr * hSlot + 2
      ctx.fillStyle = hr >= 6 && hr < 18 ? '#8ff3db' : '#5bd2ff'
      roundRect(ctx, hx, hBase - bh, hSlot - 4, bh, 3)
      ctx.fill()
      if (hr % 6 === 0) {
        ctx.fillStyle = '#8aa2a6'
        ctx.font = '400 13px Mono, monospace'
        ctx.fillText(`${String(hr).padStart(2, '0')}h`, hx, hBase + 24)
      }
    }
  } else if (analytics.hasEstimates) {
    ctx.fillStyle = '#9ab0b4'
    ctx.font = '400 15px Mono, monospace'
    ctx.fillText('Time of day is unavailable for these stops.', rx + 28, botY + 345)
  }

  // Footer attribution
  ctx.fillStyle = '#758c90'
  ctx.font = '400 15px Mono, monospace'
  ctx.fillText('Generated 100% locally in-browser by Roamframe  ·  Place data © GeoNames (CC BY 4.0)', M, H - 42)
  ctx.textAlign = 'right'
  ctx.fillText('Page 1', W - M, H - 42)
  ctx.textAlign = 'left'

  return canvas
}

// Render Page 2+ (Chronological Month -> City Hub -> Sub-places Directory Log) for multi-page PDF reports
function* renderLogPagesCanvases(analytics, title) {
  const rows = analytics.chronologicalLog
  if (!rows.length) return []
  const perPage = 22
  const totalLogPages = Math.ceil(rows.length / perPage)

  for (let p = 0; p < totalLogPages; p++) {
    const slice = rows.slice(p * perPage, (p + 1) * perPage)
    const W = 1600, H = 2263
    const canvas = document.createElement('canvas')
    canvas.width = W; canvas.height = H
    const ctx = canvas.getContext('2d')

    ctx.fillStyle = '#050f15'
    ctx.fillRect(0, 0, W, H)

    const M = 72
    drawCompassMark(ctx, M + 20, 84, 20)
    ctx.fillStyle = '#8ff3db'
    ctx.font = '400 16px Mono, monospace'
    ctx.fillText('ROAMFRAME  ·  CURATED JOURNEY DIRECTORY', M + 54, 78)
    ctx.fillStyle = '#fafaf4'
    ctx.font = '700 38px Sans, sans-serif'
    ctx.fillText(`${title || 'Journey'} — Month & Sub-place Log`, M + 54, 122)

    // Table header
    const tableTop = 180
    ctx.fillStyle = '#0b1e2a'
    roundRect(ctx, M, tableTop, W - M * 2, 52, 10)
    ctx.fill()

    ctx.fillStyle = '#8ff3db'
    ctx.font = '400 15px Mono, monospace'
    ctx.fillText('MONTH', M + 24, tableTop + 32)
    ctx.fillText('REGION / CITY', M + 240, tableTop + 32)
    ctx.fillText('VISITED SUB-PLACES', M + 540, tableTop + 32)
    ctx.fillText('DATES', M + 1090, tableTop + 32)
    ctx.textAlign = 'right'
    ctx.fillText(analytics.hasEstimates ? 'DISTANCE' : 'LOCAL KM', W - M - 24, tableTop + 32)
    ctx.textAlign = 'left'

    slice.forEach((r, idx) => {
      const y = tableTop + 88 + idx * 84
      if (idx % 2 === 1) {
        ctx.fillStyle = 'rgba(13,33,46,0.45)'
        roundRect(ctx, M, y - 34, W - M * 2, 72, 10)
        ctx.fill()
      }
      ctx.fillStyle = MONTH_PALETTE[r.monthIndex % 12]
      ctx.beginPath(); ctx.arc(M + 16, y - 5, 5, 0, Math.PI * 2); ctx.fill()

      ctx.fillStyle = '#d6e6e8'
      ctx.font = '400 16px Mono, monospace'
      ctx.fillText(r.month.slice(0, 16), M + 32, y)

      ctx.fillStyle = '#fafaf4'
      ctx.font = '700 20px Sans, sans-serif'
      ctx.fillText(r.hub.slice(0, 20), M + 240, y)

      ctx.fillStyle = '#9ab0b4'
      ctx.font = '400 16px Mono, monospace'
      ctx.fillText(r.subsText.slice(0, 44), M + 540, y)

      ctx.fillStyle = '#c8d9dc'
      ctx.fillText(r.dateSpan, M + 1090, y)
      if (r.hasMonthOnly && r.daysCount) ctx.fillText('Includes month-only stops', M + 1090, y + 22)

      ctx.textAlign = 'right'
      ctx.fillStyle = '#8ff3db'
      ctx.fillText(`${r.estimated ? '≈ ' : ''}${r.km.toFixed(1)} km`, W - M - 24, y)
      ctx.textAlign = 'left'
    })

    ctx.fillStyle = '#758c90'
    ctx.font = '400 15px Mono, monospace'
    ctx.fillText('Generated 100% locally in-browser by Roamframe', M, H - 42)
    ctx.textAlign = 'right'
    ctx.fillText(`Page ${p + 2} of ${totalLogPages + 1}`, W - M, H - 42)
    ctx.textAlign = 'left'

    yield canvas
  }
}

async function canvasToJpegBytes(canvas, quality = 0.93) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
  return new Uint8Array(await blob.arrayBuffer())
}

export async function generateAnalyticsPngBlob(analytics, title) {
  const page1 = renderDashboardPageCanvas(analytics, title)
  return await new Promise(resolve => page1.toBlob(resolve, 'image/png'))
}

export async function generateAnalyticsPdfBlob(analytics, title) {
  if (analytics.chronologicalLog.length > 2200) throw new Error('PDF supports 2,200 log rows per report. Choose a shorter date range to include every row.')
  function* canvases() {
    yield renderDashboardPageCanvas(analytics, title)
    yield* renderLogPagesCanvases(analytics, title)
  }
  const pages = []
  for (const c of canvases()) {
    pages.push({
      width: c.width,
      height: c.height,
      jpegBytes: await canvasToJpegBytes(c, 0.93)
    })
    c.width = c.height = 1
  }
  const pdfBytes = buildPdfFromJpegs(pages)
  return new Blob([pdfBytes], { type: 'application/pdf' })
}
