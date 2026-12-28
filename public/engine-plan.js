// Exact browser replica of TimelineFilm/route.py:
// Web Mercator projection, GPS bounce-spike cleaning, flight arc interpolation,
// Gaussian & monotonic-deque maximum camera filters, 65k-city regional gazetteer,
// Ramer-Douglas-Peucker multi-scale trail simplification, and chapter sequencing.

export const R = 6378.137
export const WORLD = 2 * Math.PI * R
const DEG = Math.PI / 180

export function project(lat, lon) {
  return [R * DEG * lon, -R * Math.asinh(Math.tan(DEG * lat))]
}

export function ease(x) {
  const c = x < 0 ? 0 : x > 1 ? 1 : x
  return c * c * (3 - 2 * c)
}

export function frameRange(total, fps, clipFrame = null) {
  if (clipFrame === null || clipFrame === undefined) return [0, total]
  const length = Math.min(5 * fps, total)
  const start = Math.max(0, Math.min(clipFrame, total - length))
  return [start, start + length]
}

// 1D Gaussian filter with nearest-edge clamping (matches scipy.ndimage.gaussian_filter1d(..., mode="nearest", truncate=4.0))
export function gauss1d(src, sigma) {
  const n = src.length
  const out = new Float64Array(n)
  if (n === 0) return out
  if (sigma <= 1e-6 || n === 1) {
    out.set(src)
    return out
  }
  const radius = Math.max(1, Math.round(4.0 * sigma))
  const kernel = new Float64Array(2 * radius + 1)
  const inv2s2 = -0.5 / (sigma * sigma)
  let sum = 0
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(k * k * inv2s2)
    kernel[k + radius] = w
    sum += w
  }
  for (let k = 0; k < kernel.length; k++) kernel[k] /= sum

  for (let i = 0; i < n; i++) {
    let acc = 0
    for (let k = -radius; k <= radius; k++) {
      let idx = i + k
      if (idx < 0) idx = 0
      else if (idx >= n) idx = n - 1
      acc += src[idx] * kernel[k + radius]
    }
    out[i] = acc
  }
  return out
}

// O(N) 1D sliding-window maximum filter with nearest-edge clamping (matches scipy.ndimage.maximum_filter1d(..., mode="nearest"))
export function maxFilter1d(src, size) {
  const n = src.length
  const out = new Float64Array(n)
  if (n === 0) return out
  const win = Math.max(1, Math.round(size))
  if (win <= 1 || n === 1) {
    out.set(src)
    return out
  }
  const leftOff = Math.floor(win / 2)
  const rightOff = win - 1 - leftOff
  const deque = new Int32Array(n + win + 2)
  let head = 0, tail = 0
  let nextPush = 0

  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - leftOff)
    const hi = Math.min(n - 1, i + rightOff)
    while (nextPush <= hi) {
      const val = src[nextPush]
      while (tail > head && src[deque[tail - 1]] <= val) tail--
      deque[tail++] = nextPush
      nextPush++
    }
    while (tail > head && deque[head] < lo) head++
    out[i] = src[deque[head]]
  }
  return out
}

// Linear interpolation matching numpy.interp / scipy interp1d(..., bounds_error=False, fill_value=(y[0], y[-1]))
function interpLinear(xq, xp, yp) {
  const m = xq.length, n = xp.length
  const out = new Float64Array(m)
  if (n === 1) {
    out.fill(yp[0])
    return out
  }
  let j = 0
  for (let i = 0; i < m; i++) {
    const x = xq[i]
    if (x <= xp[0]) {
      out[i] = yp[0]
      continue
    }
    if (x >= xp[n - 1]) {
      out[i] = yp[n - 1]
      continue
    }
    while (j + 1 < n - 1 && xp[j + 1] < x) j++
    if (xp[j] > x) {
      let lo = 0, hi = j
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1
        if (xp[mid] <= x) lo = mid
        else hi = mid
      }
      j = lo
    }
    const span = xp[j + 1] - xp[j]
    const f = span > 0 ? (x - xp[j]) / span : 0
    out[i] = yp[j] + f * (yp[j + 1] - yp[j])
  }
  return out
}

function searchSorted(arr, val, right = false) {
  let lo = 0, hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (right ? arr[mid] <= val : arr[mid] < val) lo = mid + 1
    else hi = mid
  }
  return lo
}

function cleanSpikes(times, px, py, legs) {
  const keep = new Uint8Array(times.length)
  keep.fill(1)
  for (let pass = 0; pass < 3; pass++) {
    const ii = []
    for (let i = 0; i < keep.length; i++) if (keep[i]) ii.push(i)
    const m = ii.length
    if (m < 3) break
    const d = new Float64Array(m - 1)
    const speed = new Float64Array(m - 1)
    for (let i = 0; i < m - 1; i++) {
      const a = ii[i], b = ii[i + 1]
      const dx = px[b] - px[a], dy = py[b] - py[a]
      const gd = Math.hypot(dx, dy) / Math.cosh((py[a] + py[b]) / (2 * R))
      d[i] = gd
      const dt = times[b] - times[a]
      speed[i] = dt > 0 ? (gd * 3600) / dt : 0
    }
    const suspect = new Uint8Array(m - 2)
    const score = new Float64Array(m - 2)
    let any = false
    for (let i = 0; i < m - 2; i++) {
      const a = ii[i], mid = ii[i + 1], b = ii[i + 2]
      const direct = Math.hypot(px[b] - px[a], py[b] - py[a]) / Math.cosh(py[mid] / R)
      const d0 = d[i], d1 = d[i + 1]
      const s0 = speed[i], s1 = speed[i + 1]
      const extreme = Math.max(s1, s0) > 1200 && Math.min(d1, d0) > 100
      const bounce = Math.min(s1, s0) > 160 && Math.min(d1, d0) > 1.3
      if (direct < 0.35 * (d1 + d0) && (extreme || bounce)) {
        const tMid = times[mid]
        let onFlight = false
        for (const leg of legs) {
          if (leg.kind === 'FLYING' && tMid >= leg.left && tMid <= leg.right) {
            onFlight = true
            break
          }
        }
        if (!onFlight) {
          suspect[i] = 1
          score[i] = d1 + d0 - direct
          any = true
        }
      }
    }
    if (!any) break
    for (let i = 0; i < m - 2; i++) {
      if (!suspect[i]) continue
      const prev = i > 0 ? score[i - 1] : 0
      const next = i + 1 < m - 2 ? score[i + 1] : 0
      if (score[i] > prev && score[i] >= next) keep[ii[i + 1]] = 0
    }
  }
  return keep
}

// Replicates read_export + prepare in TimelineFilm/route.py directly from parsed browser points & activities.
export function prepareRoute(samples, activities, period, filterGps = true) {
  const first = samples[0], last = samples.at(-1)
  const approxOffset = Math.round((Date.parse(first.day) - first.t) / 60000)
  const offset = first.zone ?? Math.max(-840, Math.min(840, approxOffset))
  const year = Number(first.day.slice(0, 4))
  const lastYear = Number(last.day.slice(0, 4))
  const baseMs = Date.UTC(year, 0, 1) - offset * 60000
  const endLimitMs = Date.UTC(lastYear + 1, 0, 1) - offset * 60000
  const limitSec = (endLimitMs - baseMs) / 1000
  const annual = /^\d{4}$/.test(period)
  const actStartMs = annual ? baseMs : first.t
  const actEndMs = annual ? Date.UTC(year + 1, 0, 1) - offset * 60000 : last.t

  const bySec = new Map()
  for (const p of samples) {
    if (p.lat < -85.05 || p.lat > 85.05 || p.lon < -180 || p.lon > 180) continue
    const sec = (p.t - baseMs) / 1000
    if (sec >= 0 && sec < limitSec && !bySec.has(sec)) {
      bySec.set(sec, project(p.lat, p.lon))
    }
  }
  if (bySec.size < 2) throw new Error('Too few locations in the selected dates.')

  const sortedSec = Array.from(bySec.keys()).sort((a, b) => a - b)
  const nRaw = sortedSec.length
  const times = Float64Array.from(sortedSec)
  const px = new Float64Array(nRaw)
  const py = new Float64Array(nRaw)
  let unwrapShift = 0
  for (let i = 0; i < nRaw; i++) {
    const [x, y] = bySec.get(sortedSec[i])
    if (i > 0) {
      const rawPrev = px[i - 1] - unwrapShift
      const diff = x - rawPrev
      if (diff > WORLD / 2) unwrapShift -= WORLD
      else if (diff < -WORLD / 2) unwrapShift += WORLD
    }
    px[i] = x + unwrapShift
    py[i] = y
  }

  const legs = []
  for (const [aMs, bMs, kmTotal, rawType] of activities) {
    const leftMs = Math.max(actStartMs, aMs)
    const rightMs = Math.min(actEndMs, bMs)
    if (leftMs >= rightMs || !(kmTotal >= 0) || !Number.isFinite(kmTotal)) continue
    const startSec = Math.max(0, (leftMs - baseMs) / 1000)
    const endSec = Math.min(limitSec - 0.001, (rightMs - baseMs) / 1000)
    if (endSec <= startSec) continue
    const km = kmTotal * ((rightMs - leftMs) / (bMs - aMs))
    const kind = rawType === 'FLYING' || rawType === 'IN_TRAIN' ? rawType : ''
    legs.push({ left: startSec, right: endSec, km, kind })
  }
  legs.sort((a, b) => a.left - b.left || a.right - b.right)

  const keep = filterGps ? cleanSpikes(times, px, py, legs) : new Uint8Array(nRaw).fill(1)
  const tiArr = [], xiArr = [], yiArr = []
  for (let i = 0; i < nRaw; i++) {
    if (keep[i]) {
      tiArr.push(times[i])
      xiArr.push(px[i])
      yiArr.push(py[i])
    }
  }
  const ti = Float64Array.from(tiArr)
  const xi = Float64Array.from(xiArr)
  const yi = Float64Array.from(yiArr)

  const tnSet = new Set(tiArr)
  for (const leg of legs) {
    tnSet.add(leg.left)
    tnSet.add(leg.right)
  }
  let tn = Array.from(tnSet).sort((a, b) => a - b)
  const tnF = Float64Array.from(tn)
  let ptx = Array.from(interpLinear(tnF, ti, xi))
  let pty = Array.from(interpLinear(tnF, ti, yi))

  const segCount = tn.length - 1
  const d = new Float64Array(segCount)
  for (let i = 0; i < segCount; i++) {
    d[i] = Math.hypot(ptx[i + 1] - ptx[i], pty[i + 1] - pty[i]) / Math.cosh((pty[i] + pty[i + 1]) / (2 * R))
  }

  const increments = new Float64Array(segCount)
  const flying = new Uint8Array(segCount)
  const rail = new Uint8Array(segCount)
  for (const leg of legs) {
    const a = searchSorted(tn, leg.left, false)
    const b = searchSorted(tn, leg.right, false)
    if (b <= a) continue
    let wSum = 0
    for (let i = a; i < b; i++) wSum += d[i]
    const useTime = wSum < 0.01
    if (useTime) {
      wSum = 0
      for (let i = a; i < b; i++) wSum += tn[i + 1] - tn[i]
    }
    if (wSum > 0) {
      for (let i = a; i < b; i++) {
        const w = useTime ? (tn[i + 1] - tn[i]) : d[i]
        increments[i] += (leg.km * w) / wSum
      }
    }
    if (leg.kind === 'FLYING') for (let i = a; i < b; i++) flying[i] = 1
    if (leg.kind === 'IN_TRAIN') for (let i = a; i < b; i++) rail[i] = 1
  }

  let totalInc = 0
  for (let i = 0; i < segCount; i++) totalInc += increments[i]
  const estimated = totalInc === 0
  if (estimated) increments.set(d)

  let distance = [0]
  let accKm = 0
  for (let i = 0; i < segCount; i++) {
    accKm += increments[i]
    distance.push(accKm)
  }

  let timing = new Array(segCount)
  let sumTiming = 0
  for (let i = 0; i < segCount; i++) {
    const spd = flying[i] ? 195.0 : rail[i] ? 150.0 : d[i] > 22 ? 98.0 : 49.0
    const clip = Math.max(0.08, Math.min(1.0, d[i] / 0.135))
    const val = (d[i] * clip) / spd + 1e-6
    timing[i] = val
    sumTiming += val
  }
  const dayFactor = Math.max(0.005, sumTiming / 3800)
  for (let i = 0; i < segCount; i++) {
    timing[i] += ((tn[i + 1] - tn[i]) / 86400) * dayFactor
  }

  // Curved illustrative flight arcs for tagged flights > 80 km
  const arcFracs = new Float64Array(99)
  const arcWeights = new Float64Array(100)
  for (let k = 0; k < 99; k++) arcFracs[k] = (k + 1) / 100
  for (let k = 0; k < 100; k++) {
    const a0 = Math.acos(1 - 2 * (k / 100))
    const a1 = Math.acos(1 - 2 * ((k + 1) / 100))
    arcWeights[k] = (a1 - a0) / Math.PI
  }

  for (let idx = segCount - 1; idx >= 0; idx--) {
    if (!(flying[idx] && d[idx] > 80)) continue
    const vx = ptx[idx + 1] - ptx[idx]
    const vy = pty[idx + 1] - pty[idx]
    const sign = vx >= 0 ? 1 : -1
    const nx = vy * sign
    const ny = -vx * sign
    const insX = new Array(99), insY = new Array(99), insT = new Array(99), insD = new Array(99)
    const t0 = tn[idx], dtSeg = tn[idx + 1] - t0
    const d0 = distance[idx], ddSeg = distance[idx + 1] - d0
    for (let k = 0; k < 99; k++) {
      const f = arcFracs[k]
      const bulge = 0.28 * f * (1 - f)
      insX[k] = ptx[idx] + f * vx + bulge * nx
      insY[k] = pty[idx] + f * vy + bulge * ny
      insT[k] = t0 + f * dtSeg
      insD[k] = d0 + f * ddSeg
    }
    ptx.splice(idx + 1, 0, ...insX)
    pty.splice(idx + 1, 0, ...insY)
    tn.splice(idx + 1, 0, ...insT)
    distance.splice(idx + 1, 0, ...insD)
    const wOrig = timing[idx]
    const subW = new Array(100)
    for (let k = 0; k < 100; k++) subW[k] = arcWeights[k] * wOrig
    timing.splice(idx, 1, ...subW)
  }

  const daysSet = new Set()
  for (let i = 0; i < times.length; i++) daysSet.add(Math.floor(times[i] / 86400))

  return {
    year,
    lastYear,
    offset,
    baseMs,
    days: daysSet.size,
    tn: Float64Array.from(tn),
    ptx: Float64Array.from(ptx),
    pty: Float64Array.from(pty),
    km: Float64Array.from(distance),
    weights: Float64Array.from(timing),
    estimated,
    totalKm: distance[distance.length - 1]
  }
}

// Exact replica of plan(route, portrait, duration, fps) in TimelineFilm/route.py
export function planFrames(route, portrait, duration, fps) {
  const { ptx, pty, tn, km, weights } = route
  const nSeg = tn.length - 1
  const tail = Math.min(duration * 0.18, portrait ? 6 : 8)
  const lead = Math.min(0.35, duration * 0.025)
  const end = duration - tail
  const totalFrames = duration * fps
  const t = new Float64Array(totalFrames)
  for (let i = 0; i < totalFrames; i++) t[i] = i / fps

  const dayCounts = new Map()
  const segDay = new Int32Array(nSeg)
  for (let i = 0; i < nSeg; i++) {
    const day = Math.floor(tn[i] / 86400)
    segDay[i] = day
    dayCounts.set(day, (dayCounts.get(day) || 0) + 1)
  }
  const reserve = Math.min(1.1 / fps, ((end - lead) * 0.4) / Math.max(1, dayCounts.size))
  let dailySum = 0, weightSum = 0
  const daily = new Float64Array(nSeg)
  for (let i = 0; i < nSeg; i++) {
    const dVal = reserve / dayCounts.get(segDay[i])
    daily[i] = dVal
    dailySum += dVal
    weightSum += weights[i]
  }

  const fulltick = new Float64Array(nSeg + 1)
  fulltick[0] = lead
  const rem = end - lead - dailySum
  for (let i = 0; i < nSeg; i++) {
    fulltick[i + 1] = fulltick[i] + daily[i] + (rem * weights[i]) / Math.max(1e-12, weightSum)
  }

  const tx = interpLinear(t, fulltick, tn)
  const k = interpLinear(t, fulltick, km)

  const hLen = (totalFrames - 1) * 6 + 1
  const ht = new Float64Array(hLen)
  const tMax = t[totalFrames - 1]
  for (let i = 0; i < hLen; i++) ht[i] = (tMax * i) / Math.max(1, hLen - 1)

  const trackX = interpLinear(ht, fulltick, ptx)
  const trackY = interpLinear(ht, fulltick, pty)
  const pathSigma = 6 * fps * (portrait ? 0.02 : 0.031)
  const smoothTrackX = gauss1d(trackX, pathSigma)
  const smoothTrackY = gauss1d(trackY, pathSigma)

  const pathX = new Float64Array(totalFrames)
  const pathY = new Float64Array(totalFrames)
  for (let i = 0; i < totalFrames; i++) {
    pathX[i] = smoothTrackX[i * 6]
    pathY[i] = smoothTrackY[i * 6]
  }

  const sig = fps * (portrait ? 0.48 : 0.70)
  const camX = gauss1d(pathX, sig)
  const camY = gauss1d(pathY, sig)

  const guard = new Float64Array(totalFrames)
  const vel = new Float64Array(totalFrames)
  const cv = new Float64Array(totalFrames)
  const gyDiv = portrait ? 0.43 : 0.22
  for (let i = 0; i < totalFrames; i++) {
    guard[i] = Math.max(Math.abs(pathX[i] - camX[i]) / 0.31, Math.abs(pathY[i] - camY[i]) / gyDiv)
    if (i > 0) {
      vel[i] = Math.hypot(pathX[i] - pathX[i - 1], pathY[i] - pathY[i - 1]) * fps
      cv[i] = Math.hypot(camX[i] - camX[i - 1], camY[i] - camY[i - 1]) * fps
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < ptx.length; i++) {
    if (ptx[i] < minX) minX = ptx[i]
    if (ptx[i] > maxX) maxX = ptx[i]
    if (pty[i] < minY) minY = pty[i]
    if (pty[i] > maxY) maxY = pty[i]
  }
  const spanX = maxX - minX, spanY = maxY - minY
  const whole = Math.max(spanX / 0.78, spanY / (portrait ? 0.82 : 0.345), 14.0)
  const lo = Math.min(portrait ? 35 : 49, whole * 0.6)

  const smoothVel = gauss1d(vel, sig * 0.45)
  const vMul = portrait ? 0.85 : 1.64
  const cMul = portrait ? 1.25 : 2.05
  const aim = new Float64Array(totalFrames)
  for (let i = 0; i < totalFrames; i++) {
    aim[i] = Math.max(guard[i], smoothVel[i] * vMul, cv[i] * cMul, lo)
  }

  const maxAim = maxFilter1d(aim, Math.max(1, Math.round(2.5 * sig)))
  const logAim = new Float64Array(totalFrames)
  for (let i = 0; i < totalFrames; i++) logAim[i] = Math.log(Math.max(1e-9, maxAim[i]))
  const smoothLog = gauss1d(logAim, sig)

  const width = new Float64Array(totalFrames)
  const maxWhole = whole * 1.25
  for (let i = 0; i < totalFrames; i++) {
    let w = Math.exp(smoothLog[i])
    w = Math.max(w, guard[i] * 1.04)
    w = Math.min(w, maxWhole)
    w = Math.max(w, guard[i])
    width[i] = w
  }

  const z = new Float64Array(totalFrames)
  const zDen = Math.max(1e-6, tail * 0.68)
  for (let i = 0; i < totalFrames; i++) z[i] = ease((t[i] - end) / zDen)

  const centerX = (maxX + minX) * 0.5
  const centerY = (maxY + minY) * 0.5
  const endIdx = Math.min(totalFrames - 1, searchSorted(t, end, false))
  const finalWidth = Math.max(whole, width[endIdx] * 1.1)

  const target = new Float64Array(totalFrames)
  const offYDiv = portrait ? 0.53 : 0.224
  for (let i = 0; i < totalFrames; i++) {
    const zi = z[i]
    let tw = width[i] * Math.pow(finalWidth / width[i], zi)
    const blend = (zi * tw) / finalWidth
    camX[i] = camX[i] + (centerX - camX[i]) * blend
    camY[i] = camY[i] + (centerY - camY[i]) * blend
    const ox = Math.abs(pathX[i] - camX[i]) / 0.425
    const oy = Math.abs(pathY[i] - camY[i]) / offYDiv
    target[i] = Math.max(tw, ox, oy)
  }

  return { t, tx, k, pathX, pathY, camX, camY, width: target, z, fulltick }
}

// Unpack binary Structure-of-Arrays gazetteer (places.pack) and build a 40 km Web Mercator spatial hash index.
export function decodeGazetteer(buffer) {
  const view = new DataView(buffer)
  if (view.getUint32(0, true) !== 0x5246504c) throw new Error('Invalid places pack.')
  const total = view.getUint32(4, true)
  const worldCount = view.getUint32(8, true)

  let offset = 12
  const xsI32 = new Int32Array(buffer, offset, total); offset += total * 4
  const ysI32 = new Int32Array(buffer, offset, total); offset += total * 4
  const ranks = new Uint8Array(buffer, offset, total); offset += total
  const lengths = new Uint8Array(buffer, offset, total); offset += total
  const nameBytes = new Uint8Array(buffer, offset)

  const xs = new Float32Array(total)
  const ys = new Float32Array(total)
  const nameOffsets = new Uint32Array(total)
  let strPos = 0

  // 40 km Web Mercator grid over wrapped X in [0, WORLD)
  const CELL = 40.0
  const COLS = Math.ceil(WORLD / CELL)
  const head = new Map()
  const next = new Int32Array(total)
  next.fill(-1)

  for (let i = 0; i < total; i++) {
    const x = xsI32[i] * 0.01
    const y = ysI32[i] * 0.01
    xs[i] = x
    ys[i] = y
    nameOffsets[i] = strPos
    strPos += lengths[i]

    let wx = x % WORLD
    if (wx < 0) wx += WORLD
    const gx = Math.min(COLS - 1, Math.floor(wx / CELL))
    const gy = Math.floor((y + WORLD) / CELL)
    const key = gy * COLS + gx
    const prev = head.get(key)
    if (prev !== undefined) next[i] = prev
    head.set(key, i)
  }

  const decoder = new TextDecoder()
  const nameAt = idx => decoder.decode(nameBytes.subarray(nameOffsets[idx], nameOffsets[idx] + lengths[idx]))

  return { total, worldCount, xs, ys, ranks, nameAt, head, next, CELL, COLS }
}

// Select route labels from the offline spatial index.
export function journeyPlaces(route, gaz) {
  const { ptx, pty } = route
  const n = ptx.length
  const cellMap = new Map()
  for (let i = 0; i < n; i++) {
    const cx = Math.round(ptx[i] / 2.0)
    const cy = Math.round(pty[i] / 2.0)
    const key = cx + ',' + cy
    const entry = cellMap.get(key)
    if (entry) entry.count++
    else cellMap.set(key, { idx: i, count: 1 })
  }

  let unique = Array.from(cellMap.values())
  if (unique.length > 15000) {
    const step = Math.ceil(unique.length / 15000)
    // A fixed stride alone can drop an entire short excursion. Keep the
    // first sample in each scoring region as well as the regular samples.
    const seenRegions = new Set()
    unique = unique.filter(({ idx }, row) => {
      const region = Math.floor(ptx[idx] / 45) + ',' + Math.floor(pty[idx] / 45)
      const first = !seenRegions.has(region)
      seenRegions.add(region)
      return first || row % step === 0
    })
  }

  const { xs, ys, ranks, nameAt, head, next, CELL, COLS, worldCount } = gaz
  const scores = new Map()
  const meta = new Map()
  const regionBest = new Map()

  const topIdx = new Int32Array(8)
  const topDist = new Float64Array(8)

  for (let row = 0; row < unique.length; row++) {
    const ptIdx = unique[row].idx
    const px = ptx[ptIdx], py = pty[ptIdx]
    const weight = 1.0 + Math.log2(unique[row].count)
    const coshLat = Math.cosh(py / R)
    const maxMercDist = 35.0 * coshLat
    const radCells = Math.min(8, Math.ceil(maxMercDist / CELL))

    let wx = px % WORLD
    if (wx < 0) wx += WORLD
    const gx0 = Math.min(COLS - 1, Math.floor(wx / CELL))
    const gy0 = Math.floor((py + WORLD) / CELL)

    topDist.fill(Infinity)
    let found = 0

    for (let dy = -radCells; dy <= radCells; dy++) {
      const gy = gy0 + dy
      for (let dx = -radCells; dx <= radCells; dx++) {
        let gx = (gx0 + dx) % COLS
        if (gx < 0) gx += COLS
        let cid = head.get(gy * COLS + gx)
        while (cid !== undefined && cid !== -1) {
          let cx = xs[cid] % WORLD
          if (cx < 0) cx += WORLD
          let ddx = Math.abs(wx - cx)
          if (ddx > WORLD * 0.5) ddx = WORLD - ddx
          const ddy = py - ys[cid]
          if (ddx <= maxMercDist && Math.abs(ddy) <= maxMercDist) {
            const groundDist = Math.hypot(ddx, ddy) / coshLat
            if (groundDist <= 35.0) {
              // Insert into sorted top-8
              if (found < 8 || groundDist < topDist[7]) {
                let pos = Math.min(found, 7)
                while (pos > 0 && groundDist < topDist[pos - 1]) {
                  topDist[pos] = topDist[pos - 1]
                  topIdx[pos] = topIdx[pos - 1]
                  pos--
                }
                topDist[pos] = groundDist
                topIdx[pos] = cid
                if (found < 8) found++
              }
            }
          }
          cid = next[cid]
        }
      }
    }

    const regKey = Math.floor(px / 45.0) + ',' + Math.floor(py / 45.0)
    for (let j = 0; j < found; j++) {
      const idx = topIdx[j]
      const distance = topDist[j]
      const rank = ranks[idx]
      const shift = Math.round((px - xs[idx]) / WORLD)
      const key = idx + ':' + shift
      if (!meta.has(key)) meta.set(key, { idx, shift })
      const prominence = 1.0 + 0.28 * (4 - rank)
      const gain = (weight * prominence * (j === 0 ? 4.0 : 1.2)) / (1.5 + distance)
      scores.set(key, (scores.get(key) || 0) + gain)
      if (distance < 30.0) {
        const closeness = prominence / (1.0 + distance)
        const prev = regionBest.get(regKey)
        if (!prev || closeness > prev.closeness) regionBest.set(regKey, { closeness, key })
      }
    }
  }

  for (const { key } of regionBest.values()) {
    scores.set(key, (scores.get(key) || 0) + 250.0)
  }

  const ordered = Array.from(scores.keys()).sort((a, b) => scores.get(b) - scores.get(a))
  const result = [], deferred = [], anchors = []

  for (const key of ordered) {
    const { idx, shift } = meta.get(key)
    const name = nameAt(idx)
    const lower = name.toLowerCase()
    const x = xs[idx] + shift * WORLD
    const y = ys[idx]
    const rank = ranks[idx]

    let dup = false
    for (const item of result) {
      if (item.lower === lower && Math.hypot(x - item.x, y - item.y) < 25) { dup = true; break }
    }
    if (!dup) {
      for (const item of deferred) {
        if (item.lower === lower && Math.hypot(x - item.x, y - item.y) < 25) { dup = true; break }
      }
    }
    if (dup) continue

    let nearby = 0
    for (const item of result) if (Math.hypot(x - item.x, y - item.y) < 22) nearby++
    if (nearby >= 2) {
      deferred.push({ name, lower, x, y, rank: Math.min(rank, 2) })
      continue
    }

    let farAnchor = true
    for (const a of anchors) {
      if (Math.hypot(x - a.x, y - a.y) < 120) { farAnchor = false; break }
    }
    const effRank = Math.min(rank, farAnchor ? 1 : 2)
    if (effRank <= 1) anchors.push({ x, y })
    result.push({ name, lower, x, y, rank: effRank })
    if (result.length >= 95) break
  }

  for (const item of deferred) {
    if (result.length >= 95) break
    result.push(item)
  }

  const seen = new Set(result.map(r => r.lower))
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < n; i++) {
    if (ptx[i] < minX) minX = ptx[i]
    if (ptx[i] > maxX) maxX = ptx[i]
    if (pty[i] < minY) minY = pty[i]
    if (pty[i] > maxY) maxY = pty[i]
  }
  minX -= 220; maxX += 220; minY -= 220; maxY += 220

  for (let i = 0; i < worldCount; i++) {
    const rank = ranks[i]
    if (rank >= 3) continue
    const y = ys[i]
    if (y < minY || y > maxY) continue
    const shift = Math.round(((minX + maxX) * 0.5 - xs[i]) / WORLD)
    const x = xs[i] + shift * WORLD
    if (x < minX || x > maxX) continue
    const name = nameAt(i)
    const lower = name.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    result.push({ name, lower, x, y, rank })
    if (result.length >= 125) break
  }

  return result
}

// Exact replica of chapters(plan, loc, fps) in TimelineFilm/route.py
export function buildChapters(frames, places, fps) {
  if (!places.length) return [[0, 'On the move']]
  const total = frames.pathX.length
  const raw = new Array(total)

  for (let f = 0; f < total; f++) {
    const px = frames.pathX[f], py = frames.pathY[f]
    const cosh = Math.cosh(py / R)
    let bestD = Infinity, bestIdx = 0
    for (let j = 0; j < places.length; j++) {
      const d = Math.hypot(places[j].x - px, places[j].y - py) / cosh
      if (d < bestD) { bestD = d; bestIdx = j }
    }
    raw[f] = bestD < 28 ? places[bestIdx].name : 'On the move'
  }

  const runs = []
  const minRun = 0.60 * fps
  let i = 0
  while (i < total) {
    let j = i + 1
    while (j < total && raw[j] === raw[i]) j++
    if (j - i >= minRun) runs.push([i, j, raw[i]])
    i = j
  }
  if (!runs.length) return [[0, 'On the move']]

  const out = []
  const add = (frame, name) => {
    if (!out.length || out[out.length - 1][1] !== name) out.push([frame, name])
  }
  let prev = 0
  const minGap = 0.8 * fps
  for (const [start, stop, name] of runs) {
    if (start - prev >= minGap) add(prev, 'On the move')
    add(out.length ? start : 0, name)
    prev = stop
  }
  for (let j = 1; j < out.length - 1; j++) {
    const [frame, name] = out[j]
    const a = out[j - 1][1], b = out[j + 1][1]
    if (name === 'On the move' && a !== b) out[j] = [frame, `${a} to ${b}`]
  }
  return out
}

// Iterative Ramer-Douglas-Peucker polyline simplification matching cv2.approxPolyDP(s, eps, False)
export function simplifyPolyline(ptx, pty, start, stop, eps) {
  const count = stop - start + 1
  if (count <= 2) {
    const out = new Float64Array(count * 2)
    for (let i = 0; i < count; i++) {
      out[i * 2] = ptx[start + i]
      out[i * 2 + 1] = pty[start + i]
    }
    return out
  }
  const keep = new Uint8Array(count)
  keep[0] = 1
  keep[count - 1] = 1
  const eps2 = eps * eps
  const stack = [[0, count - 1]]

  while (stack.length) {
    const [a, b] = stack.pop()
    if (b <= a + 1) continue
    const ax = ptx[start + a], ay = pty[start + a]
    const bx = ptx[start + b], by = pty[start + b]
    const vx = bx - ax, vy = by - ay
    const len2 = vx * vx + vy * vy
    let maxD2 = -1, best = -1
    for (let i = a + 1; i < b; i++) {
      const px = ptx[start + i] - ax, py = pty[start + i] - ay
      let d2
      if (len2 > 1e-12) {
        let t = (px * vx + py * vy) / len2
        if (t < 0) t = 0
        else if (t > 1) t = 1
        const dx = px - t * vx, dy = py - t * vy
        d2 = dx * dx + dy * dy
      } else {
        d2 = px * px + py * py
      }
      if (d2 > maxD2) { maxD2 = d2; best = i }
    }
    if (maxD2 > eps2 && best !== -1) {
      keep[best] = 1
      stack.push([a, best], [best, b])
    }
  }

  let m = 0
  for (let i = 0; i < count; i++) if (keep[i]) m++
  const out = new Float64Array(m * 2)
  let pos = 0
  for (let i = 0; i < count; i++) {
    if (keep[i]) {
      out[pos++] = ptx[start + i]
      out[pos++] = pty[start + i]
    }
  }
  return out
}
