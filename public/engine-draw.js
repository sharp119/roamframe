// Browser Canvas 2D compositor based on TimelineFilm/draw.py (Skia compositor):
// 12-month trail palette, continuous route history, 4-stage glowing wake + white filament,
// pulsing radial orb, anchored city labels, vignette gradients,
// 16-ray compass rose, north wedge, sliding chapter transitions, tabular odometer, and 12-month ruler.

import { ease, buildChapters } from './engine-plan.js'

const NIGHT = [
  '#ffb236', '#f75f9a', '#39e7fc', '#aaff65',
  '#ff745c', '#ff57bf', '#ffd245', '#00efd6',
  '#b69aff', '#5bd2ff', '#ff8069', '#d2fb56'
]
const DAY = [
  '#b3460d', '#a92465', '#006489', '#22723a',
  '#bd332d', '#9a2779', '#a05409', '#006458',
  '#654698', '#155897', '#b73b28', '#547014'
]
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

function hexRgba(hex, alpha) {
  const a = Math.max(0, Math.min(1, alpha))
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r},${g},${b},${a.toFixed(4)})`
}

function fontSpec(face, size) {
  if (face === 0) return `700 ${size}px Sans, sans-serif`
  if (face === 1) return `400 ${size}px Mono, monospace`
  if (face === 2) return `700 ${size}px Space, sans-serif`
  return `400 ${size}px Lora, Georgia, serif`
}

function daysInMonth(year, month0) {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate()
}

function formatOffsetDate(baseMs, offsetMin, sec) {
  // Shift epoch by offsetMin so UTC getters yield exact local wall-clock calendar fields
  const d = new Date(baseMs + sec * 1000 + offsetMin * 60000)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth()
  const day = d.getUTCDate()
  const hour = d.getUTCHours()
  const minute = d.getUTCMinutes()
  const dd = String(day).padStart(2, '0')
  return {
    year,
    month,
    day,
    hour,
    minute,
    short: `${dd} ${MONTHS[month]}`,
    full: `${dd} ${MONTHS[month]} ${year}`
  }
}

function searchRight(arr, val) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid] <= val) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function createFilmRenderer({ route, frames, places, stops = [], portrait, fps, title, mode, atlas, style = 'satellite', resolution = 1080, language = 'en' }) {
  const light = style === 'paper' || style === 'atlas'
  const foreground = light ? '#202c30' : '#fffef6'
  const haloColor = light ? '#fff9e9' : '#02101a'
  const PAL = light ? DAY : NIGHT
  const W = portrait ? 1080 : 1920
  const H = portrait ? 1920 : 1080
  const centerX = W * 0.5
  const centerY = H * (portrait ? 0.5 : 0.456)
  const scale = resolution / 1080
  const width = Math.round(W * scale), height = Math.round(H * scale)
  const filmLabels = {en:'My year in motion',hi:'मेरे साल का सफ़र',es:'Mi año en movimiento',fr:'Mon année en mouvement'}
  const months = language === 'en' ? MONTHS : MONTHS.map((_,m) =>
    new Date(Date.UTC(2020,m,1)).toLocaleString(language,{month:'short',timeZone:'UTC'}))
  const upperTitle = title.toUpperCase()
  const totalFrames = frames.t.length

  // Precompute neighbor-aware static label placement sides matching TimelineFilm/draw.py
  const locSides = places.map((p, idx) => {
    let below = false, shiftX = 0.0
    for (let j = 0; j < idx; j++) {
      const q = places[j]
      const dyKm = p.y - q.y
      const dxKm = p.x - q.x
      if (dyKm >= -5 && dyKm < 65 && Math.abs(dxKm) < 95) {
        below = true
        break
      }
      if (Math.abs(dyKm) < 35 && Math.abs(dxKm) > 0 && Math.abs(dxKm) < 95 && shiftX === 0.0) {
        shiftX = dxKm > 0 ? 0.28 : -0.28
      }
    }
    return { below, shiftX }
  })

  const pins = stops.slice().reverse()
  // A town under an estimated connection isn't evidence of a visit.
  const chap = buildChapters(frames, route.hasSparseStops ? [] : places, fps, stops)
  const chapterIdx = Int32Array.from(chap.map(c => c[0]))

  const dates = new Array(totalFrames)
  const frameMonths = new Uint8Array(totalFrames)
  for (let i = 0; i < totalFrames; i++) {
    const d = formatOffsetDate(route.baseMs, route.offset, frames.tx[i])
    if (language !== 'en') {
      d.short = d.day + ' ' + months[d.month]
      d.full = d.short + ' ' + d.year
    }
    if (route.hasMonthOnly) {
      d.short = months[d.month]
      d.full = d.short + ' ' + d.year
    }
    dates[i] = d
    frameMonths[i] = d.month
  }
  const firstD = dates[0], lastD = dates[totalFrames - 1]
  const period = `${firstD.year !== lastD.year ? firstD.full : firstD.short}  –  ${lastD.full}`

  // Keep recorded turns that fall between two output frames. Split on the
  // route clock so scrubbing, real-time playback and export reveal the same line.
  const { tn } = route
  const ptx = frames.trailX ?? route.ptx, pty = frames.trailY ?? route.pty
  const ticks = frames.fulltick
  const history = []
  const monthAt = j => new Date(route.baseMs + route.offset * 60000 + tn[j] * 1000).getUTCMonth()
  for (let first = 0; first < ticks.length - 1;) {
    const month = monthAt(first)
    let last = first
    let left = ptx[first], right = left, top = pty[first], bottom = top
    do {
      last++
      left = Math.min(left, ptx[last])
      right = Math.max(right, ptx[last])
      top = Math.min(top, pty[last])
      bottom = Math.max(bottom, pty[last])
    } while (last < ticks.length - 1 && ticks[last] - ticks[first] < 0.8 && monthAt(last) === month)
    history.push({ first, last, month, left, right, top, bottom })
    first = last
  }

  function measureText(ctx, str, face, size) {
    ctx.font = fontSpec(face, size)
    return ctx.measureText(str).width
  }

  function drawText(ctx, s, x, y, size, face = 0, alpha = 1, align = 0, col = foreground, halo = 0, spacing = 0) {
    if (alpha <= 0.004 || !s) return
    if (/[^\x00-\x7F]/.test(s)) spacing = 0
    ctx.font = fontSpec(face, size)
    ctx.textBaseline = 'alphabetic'
    ctx.textAlign = 'left'
    const totalW = ctx.measureText(s).width + (s.length > 1 ? (s.length - 1) * spacing : 0)
    let px = x - align * totalW

    if (spacing) {
      ctx.fillStyle = hexRgba(col, alpha)
      for (const ch of s) {
        ctx.fillText(ch, px, y)
        px += ctx.measureText(ch).width + spacing
      }
    } else {
      if (halo > 0) {
        ctx.lineJoin = 'round'
        ctx.lineCap = 'round'
        ctx.lineWidth = halo
        ctx.strokeStyle = hexRgba(haloColor, alpha * 0.88)
        ctx.strokeText(s, px, y + 1)
      }
      ctx.fillStyle = hexRgba(col, alpha)
      ctx.fillText(s, px, y)
    }
  }

  function drawGrad(ctx, y1, y2, vals) {
    const g = ctx.createLinearGradient(0, y1, 0, y2)
    const tint = style === 'paper' ? '#faf9f3' : style === 'atlas' ? '#faebca' : '#010913'
    for (let i = 0; i < vals.length; i++) {
      g.addColorStop(i / (vals.length - 1), hexRgba(tint, vals[i]))
    }
    ctx.fillStyle = g
    ctx.fillRect(0, Math.min(y1, y2), W, Math.abs(y2 - y1))
  }

  function drawRoutes(ctx, i, sc, col) {
    const current = frames.t[i]
    const tip = searchRight(ticks, current) - 1
    if (tip < 0) return
    const sw = (portrait ? 4.1 : 3.1) + frames.z[i] * 1.75
    const cx = frames.camX[i], cy = frames.camY[i]

    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = sw

    for (let h = 0; h < history.length; h++) {
      const seg = history[h]
      if (seg.first > tip) break
      // Skip entire completed stretches outside the current map.
      if (seg.last <= tip && (seg.right < cx - (centerX + sw) / sc ||
          seg.left > cx + (W - centerX + sw) / sc || seg.bottom < cy - (centerY + sw) / sc ||
          seg.top > cy + (H - centerY + sw) / sc)) continue
      const age = Math.max(0, current - ticks[seg.last])
      let strength = 0.48 + 0.38 * frames.z[i] + (0.47 - 0.38 * frames.z[i]) * Math.exp(-age / 3.3)
      if (seg.month === frameMonths[i]) strength += 0.13 * (1 - frames.z[i])
      ctx.strokeStyle = hexRgba(PAL[seg.month], Math.min(1, strength))
      ctx.beginPath()
      const last = Math.min(tip, seg.last)
      for (let k = seg.first; k <= last; k++) {
        const sx = (ptx[k] - cx) * sc + centerX
        const sy = (pty[k] - cy) * sc + centerY
        if (k === seg.first) ctx.moveTo(sx, sy)
        else ctx.lineTo(sx, sy)
      }
      if (tip < seg.last) ctx.lineTo((frames.pathX[i] - cx) * sc + centerX, (frames.pathY[i] - cy) * sc + centerY)
      ctx.stroke()
    }

    // Bright moving wake with fine inner light filament
    const nWake = Math.round(fps * (portrait ? 0.29 : 0.51))
    const wStart = Math.max(0, i - nWake)
    const wLen = i - wStart + 1
    if (wLen < 2) return
    const stages = [[0, 0.25, 0.32], [0.25, 0.5, 0.53], [0.5, 0.75, 0.77], [0.75, 1, 1]]
    const layers = [[22, 0.09], [12, 0.23], [6.3, 0.95]]

    for (const [a, b, op] of stages) {
      const s0 = wStart + Math.floor((wLen - 1) * a)
      const s1 = wStart + Math.floor((wLen - 1) * b)
      if (s1 <= s0) continue
      ctx.beginPath()
      ctx.moveTo((frames.pathX[s0] - cx) * sc + centerX, (frames.pathY[s0] - cy) * sc + centerY)
      const end = searchRight(ticks, frames.t[s1])
      for (let k = searchRight(ticks, frames.t[s0]); k < end; k++) {
        ctx.lineTo((ptx[k] - cx) * sc + centerX, (pty[k] - cy) * sc + centerY)
      }
      ctx.lineTo((frames.pathX[s1] - cx) * sc + centerX, (frames.pathY[s1] - cy) * sc + centerY)
      for (const [thick, al] of layers) {
        ctx.lineWidth = thick
        ctx.strokeStyle = hexRgba(col, al * op)
        ctx.stroke()
      }
      ctx.lineWidth = 2.15
      ctx.strokeStyle = hexRgba(foreground, 0.78 * op)
      ctx.stroke()
    }
  }

  // Plan visible runs once so seeking and playback use the same fades.
  let labels
  function planLabels(ctx) {
    const sizes = portrait ? [35, 30, 27, 25, 23] : [32, 27, 25, 23, 21]
    const minScale = [0, 0.6, 2, 6, 16]
    const pinSize = portrait ? 32 : 29
    const widths = new Map()
    for (const pin of pins) widths.set(pin, measureText(ctx, pin.label, 0, pinSize))
    for (const p of places) widths.set(p, measureText(ctx, p.name, 0, sizes[p.rank]))
    const runs = new Map()
    return Array.from(frames.t, (_, i) => {
      const sc = W / frames.width[i]
      const cx = frames.camX[i], cy = frames.camY[i]
      const used = []
      function place(item, tx, ty, fs, anchor) {
        const tw = widths.get(item)
        if (used.some(u => u.item.name === item.name ||
          (Math.abs(tx - u.tx) < (tw + u.tw) / 2 + 22 && Math.abs(ty - u.ty) < fs + 28))) return false
        const above = anchor && ty < anchor.y
        let run = runs.get(item)
        if (!run || run.last !== i - 1 || run.above !== above) {
          run = { first: i, above }
          runs.set(item, run)
        }
        run.last = i
        used.push({ item, tx, ty, tw, fs, anchor, run })
        return true
      }

      // Prefer recent visits. Each leader ends at a recorded position.
      const upper = portrait ? 454 : 128, lower = H - (portrait ? 474 : 260)
      for (const pin of pins) {
        if (used.length >= 4) break
        if (pin.frame > i) continue
        const x = (pin.x - cx) * sc + centerX
        const y = (pin.y - cy) * sc + centerY
        if (x < 24 || x > W - 24 || y < upper - 85 || y > lower + 60) continue
        const pad = widths.get(pin) / 2 + 22
        const tx = Math.max(pad, Math.min(W - pad, x))
        for (const ty of [Math.min(lower, y - 62), Math.max(upper, y + 88)]) {
          if (ty >= upper && ty <= lower && place(pin, tx, ty, pinSize, { x, y })) break
        }
      }

      // Background towns are context. Keep at most two, away from the marker.
      const limit = Math.min(4, used.length + 2)
      for (let idx = 0; idx < places.length && used.length < limit; idx++) {
        const p = places[idx]
        if (sc < minScale[p.rank]) continue
        const fs = sizes[p.rank], tw = widths.get(p)
        const x = (p.x - cx) * sc + centerX + locSides[idx].shiftX * tw
        const y = (p.y - cy) * sc + centerY + (locSides[idx].below ? fs + 16 : -19)
        if (x < tw / 2 + 30 || x > W - tw / 2 - 30 || y < upper || y > lower) continue
        if (Math.abs(x - centerX - (frames.pathX[i] - cx) * sc) < tw / 2 + 26 &&
            Math.abs(y - centerY - (frames.pathY[i] - cy) * sc) < fs + 18) continue
        place(p, x, y, fs)
      }
      return used
    })
  }

  function drawLabels(ctx, i) {
    labels ??= planLabels(ctx)
    for (const { item, tx, ty, fs, anchor, run } of labels[i]) {
      if (run.last - run.first + 1 < fps * (anchor ? 0.72 : 1.15)) continue
      const fade = fps * 0.22
      const alpha = Math.min(run.first === 0 ? 1 : ease((i - run.first) / fade),
        run.last === totalFrames - 1 ? 1 : ease((run.last - i) / fade))
      if (!anchor) {
        drawText(ctx, item.name, tx, ty, fs, 0, alpha * 0.76, 0.5, foreground, 5)
        continue
      }
      const { x, y } = anchor
      ctx.strokeStyle = hexRgba(foreground, alpha * 0.9)
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(tx, ty < y ? ty + 8 : ty - fs)
      ctx.stroke()
      ctx.fillStyle = hexRgba(PAL[frameMonths[item.frame]], alpha)
      ctx.beginPath()
      ctx.arc(x, y, 7, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
      drawText(ctx, item.label, tx, ty, fs, 0, alpha, 0.5, foreground, 7)
    }
  }

  function drawRose(ctx, x, y, r, col) {
    ctx.strokeStyle = col
    ctx.lineWidth = 3.3
    ctx.lineCap = 'round'
    ctx.beginPath()
    for (let j = 0; j < 16; j++) {
      const ang = (Math.PI * j) / 8
      const cosa = Math.cos(ang), sina = Math.sin(ang)
      const len = r * (j % 4 === 0 ? 1.05 : j % 2 === 0 ? 0.77 : 0.60)
      ctx.moveTo(x + r * 0.24 * cosa, y + r * 0.24 * sina)
      ctx.lineTo(x + len * cosa, y + len * sina)
    }
    ctx.stroke()
  }

  function drawRuler(ctx, i, y, marg) {
    const m = frameMonths[i]
    const d = dates[i]
    const frac = (d.day - 1 + (d.hour + d.minute / 60) / 24) / daysInMonth(d.year, m)
    const gap = 7
    const dx = (W - 2 * marg + gap) / 12

    for (let q = 0; q < 12; q++) {
      const x = marg + q * dx
      const w = dx - gap
      const f = m > q ? 1 : m < q ? 0 : frac
      ctx.fillStyle = hexRgba(foreground, 0.23)
      ctx.fillRect(x, y, w, 5)
      if (f > 0) {
        ctx.fillStyle = PAL[q]
        ctx.fillRect(x, y, w * f, 5)
      }
      drawText(
        ctx,
        months[q],
        x + w * 0.5,
        y + (portrait ? 38 : 32),
        portrait ? 22 : 18,
        1,
        q === m ? 1 : 0.66,
        0.5,
        q === m ? PAL[q] : foreground
      )
    }
    const pos = marg + dx * m + (dx - gap) * frac
    ctx.strokeStyle = foreground
    ctx.lineWidth = 3
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(pos, y - 6)
    ctx.lineTo(pos, y + 10)
    ctx.stroke()
  }

  function drawHud(ctx, i, col) {
    const zi = frames.z[i]
    const a = 1 - ease((zi - 0.56) / 0.33)
    if (portrait) {
      drawGrad(ctx, 0, 660, [0.95, 0.78, 0.47, 0.17, 0])
      drawGrad(ctx, H, H - 680, [0.98, 0.88, 0.62, 0.28, 0])
    } else {
      drawGrad(ctx, 0, 240, [0.84, 0.55, 0.2, 0])
      drawGrad(ctx, H, H - 342, [0.97, 0.80, 0.45, 0.14, 0])
    }

    const margin = portrait ? 68 : 80
    const top = portrait ? 200 : 92
    drawRose(ctx, margin + 26, top - 12, 27, col)
    const headSize = portrait ? 33 : 30
    drawText(ctx, upperTitle, margin + 72, top, headSize, 2, 1, 0, foreground, 0, 5)
    const titleW = measureText(ctx, upperTitle, 2, headSize) + (/[^\x00-\x7F]/.test(upperTitle) ? 0 : 5 * upperTitle.length)
    drawText(ctx, String(dates[i].year), margin + 94 + titleW, top, headSize, 2, 1, 0, col, 0, 3)

    // North indicator
    const xx = W - margin - 24
    const ny = top - 10
    drawText(ctx, 'N', xx, ny - 24, 19, 1, 0.93, 0.5)
    ctx.fillStyle = hexRgba(foreground, 0.94)
    ctx.beginPath()
    ctx.moveTo(xx, ny - 13)
    ctx.lineTo(xx - 13, ny + 24)
    ctx.lineTo(xx, ny + 16)
    ctx.lineTo(xx + 13, ny + 24)
    ctx.closePath()
    ctx.fill()

    // Chapter cross-fade
    const j = Math.max(0, searchRight(chapterIdx, i) - 1)
    const start = chapterIdx[j]
    const dur = Math.max(1, Math.round(0.21 * fps))
    const by = portrait ? 329 : H - 132
    const transitions = j > 0 && i - start < dur
      ? [
          [j - 1, 1 - ease((i - start) / dur), -ease((i - start) / dur) * 19],
          [j, ease((i - start) / dur), (1 - ease((i - start) / dur)) * 19]
        ]
      : [[j, 1, 0]]

    for (const [cIdx, fade, shift] of transitions) {
      const s = chap[cIdx][1]
      const baseSz = portrait ? 89 : 77
      const measured = Math.max(1, measureText(ctx, s, 0, baseSz))
      const sz = Math.min(baseSz, Math.floor(((portrait ? 920 : 990) * baseSz) / measured))
      drawText(ctx, s, margin - 2, by + shift, sz, 0, a * fade, 0, foreground, 1.6)
    }
    drawText(ctx, filmLabels[language] || filmLabels.en, margin - 2, by, language === 'en' ? (portrait ? 87 : 74) : 57, 3, 1 - a)

    const dy = portrait ? 396 : H - 222
    drawText(ctx, dates[i].full, margin, dy, portrait ? 36 : 30, 1, a, 0, col, 0, 2)
    drawText(ctx, period, margin, dy, portrait ? 34 : 29, 1, 1 - a, 0, col, 0, 2)

    // Tabular odometer (fixed advance per character so numbers never shift horizontally)
    const numStr = frames.k[i].toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    const odoSize = portrait ? 116 : 92
    const cy = portrait ? H - 380 : H - 132
    let numLen = 0
    for (const ch of numStr) numLen += (ch >= '0' && ch <= '9' ? 0.628 : 0.268) * odoSize
    let ox = portrait ? margin : W - margin - numLen - 90
    for (const ch of numStr) {
      const step = odoSize * (ch >= '0' && ch <= '9' ? 0.628 : 0.268)
      drawText(ctx, ch, ox + step * 0.5, cy, odoSize, 2, 1, 0.5)
      ox += step
    }
    drawText(ctx, 'km', ox + 13, cy, portrait ? 55 : 47, 2, 1, 0, col)

    drawRuler(ctx, i, portrait ? H - 306 : H - 83, margin)

    // The canvas is also the source of clips, full films and share posters.
    if (style !== 'satellite') {
      const source = style === 'trails' ? '' : style === 'terrain' ? 'Natural Earth · NOAA ETOPO 2022 · ' : 'Natural Earth · '
      const credit = source + 'Places © GeoNames · CC BY 4.0'
      drawText(ctx, credit, centerX, H - (portrait ? 92 : 15), portrait ? 23 : 17, 1, 0.84, 0.5)
      return
    }
    const source = 'EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH'
    const licence = 'Contains modified Copernicus Sentinel data 2016'
    const credit = 'CC BY 4.0 · https://creativecommons.org/licenses/by/4.0/'
    if (portrait) {
      drawText(ctx, source, centerX, H - 152, 23, 1, 0.91, 0.5)
      drawText(ctx, licence, centerX, H - 122, 23, 1, 0.91, 0.5)
      drawText(ctx, credit, centerX, H - 92, 23, 1, 0.91, 0.5)
    } else {
      drawText(ctx, source + ' · ' + licence + ' · ' + credit, centerX, H - 15, 17, 1, 0.91, 0.5)
    }
  }

  function drawOrb(ctx, i, x, y, col) {
    const r = portrait ? 16.5 : 13
    const f = Math.sin((2 * Math.PI * frames.t[i]) / 1.38)
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r * 5)
    rg.addColorStop(0, foreground)
    rg.addColorStop(0.15, hexRgba(col, 0.88))
    rg.addColorStop(0.36, hexRgba(col, 0.31))
    rg.addColorStop(0.66, hexRgba(col, 0.07))
    rg.addColorStop(1.0, hexRgba(col, 0))
    ctx.fillStyle = rg
    ctx.beginPath()
    ctx.arc(x, y, r * 5, 0, Math.PI * 2)
    ctx.fill()

    ctx.strokeStyle = hexRgba(foreground, 0.6 - 0.19 * f)
    ctx.lineWidth = 1.8
    ctx.beginPath()
    ctx.arc(x, y, r * (1.83 + 0.2 * f), 0, Math.PI * 2)
    ctx.stroke()

    ctx.fillStyle = col
    ctx.beginPath()
    ctx.arc(x, y, r * 1.25, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }

  function renderFrame(canvas, frameIndex, onAsyncTile) {
    const i = Math.max(0, Math.min(frames.pauseFrame ?? totalFrames - 1, frameIndex))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const ctx = canvas.getContext('2d', { alpha: false })
    if (scale !== 1) ctx.setTransform(scale,0,0,scale,0,0)
    const sc = W / frames.width[i]
    const col = PAL[frameMonths[i]]
    const tipX = (frames.pathX[i] - frames.camX[i]) * sc + centerX
    const tipY = (frames.pathY[i] - frames.camY[i]) * sc + centerY

    const sharp = atlas.draw(ctx, frames.camX[i], frames.camY[i], frames.width[i], W, H, portrait, mode, onAsyncTile)
    if (style === 'trails') {
      // Stop positions accumulate along the path, including stops whose
      // labels have faded. Never reveal a destination before arrival.
      for (const pin of pins) {
        if (pin.frame > i) continue
        const x = (pin.x - frames.camX[i]) * sc + centerX
        const y = (pin.y - frames.camY[i]) * sc + centerY
        if (x < -18 || y < -18 || x > W + 18 || y > H + 18) continue
        const color = PAL[frameMonths[pin.frame]]
        ctx.fillStyle = hexRgba(color, 0.13)
        ctx.beginPath()
        ctx.arc(x, y, 14, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(x, y, 4.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    drawRoutes(ctx, i, sc, col)
    drawLabels(ctx, i)
    drawHud(ctx, i, col)
    drawOrb(ctx, i, tipX, tipY, col)
    return sharp
  }

  return { W:width, H:height, totalFrames, renderFrame }
}
