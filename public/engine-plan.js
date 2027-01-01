// Browser film planner based on TimelineFilm/route.py:
// Web Mercator projection, GPS bounce-spike cleaning, flight arc interpolation,
// camera framing in film time, 65k-city regional gazetteer and chapter sequencing.

import { distance as surfaceDistance } from './route.js'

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

  const sparse = samples.some(p => p.stopId)
  const bySec = new Map()
  const stopSamples = new Map()
  for (const p of samples) {
    if (p.lat < -85.05 || p.lat > 85.05 || p.lon < -180 || p.lon > 180) continue
    const sec = (p.t - baseMs) / 1000
    if (sec >= 0 && sec < limitSec && !bySec.has(sec)) {
      bySec.set(sec, project(p.lat, p.lon))
      if (sparse) stopSamples.set(sec,p)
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
  for (const [aMs, bMs, kmTotal, rawType] of (sparse ? [] : activities)) {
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

  const keep = filterGps && !sparse ? cleanSpikes(times, px, py, legs) : new Uint8Array(nRaw).fill(1)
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

  // A mixed journey may have no activity records for entire legs. Use
  // surface distances consistently with the dashboard, including flights.
  if (sparse) {
    for (let i=0; i<segCount; i++) {
      const a = stopSamples.get(tn[i]), b = stopSamples.get(tn[i+1])
      d[i] = surfaceDistance(a,b)
      flying[i] = b.flight && !b.afterTrim ? 1 : 0
      rail[i] = b.mode === 'rail' ? 1 : 0
    }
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

  // Use only retained fixes for destination pins. Interpolated flight
  // arcs and activity boundaries aren't evidence of a stop.
  const stopIndices = []
  for (let j = 0; j < ti.length; j++) {
    const scale = Math.cosh(yi[j] / R)
    const before = j ? Math.hypot(xi[j] - xi[j - 1], yi[j] - yi[j - 1]) / scale : 0
    const after = j + 1 < ti.length ? Math.hypot(xi[j] - xi[j + 1], yi[j] - yi[j + 1]) / scale : 0
    const stayed = j && ti[j] - ti[j - 1] >= 1800 && before <= 4
    const isolated = before > 40 && after > 40 &&
      Math.hypot(xi[j - 1] - xi[j + 1], yi[j - 1] - yi[j + 1]) / scale < (before + after) * 0.8
    if (stopSamples.get(ti[j])?.illustration) continue
    if (!j || j === ti.length - 1 || stayed || isolated || stopSamples.get(ti[j])?.stopId) stopIndices.push(searchSorted(tn, ti[j]))
  }

  const daysSet = new Set()
  for (let i = 0; i < times.length; i++) daysSet.add(Math.floor(times[i] / 86400))

  return {
    year,
    lastYear,
    offset,
    baseMs,
    days: sparse ? new Set(samples.filter(p => !p.monthOnly).map(p => p.day)).size : daysSet.size,
    hasSparseStops: sparse,
    hasMonthOnly: samples.some(p => p.monthOnly),
    stopNames: new Map(stopIndices.map(i => [i,stopSamples.get(tn[i])?.name]).filter(([,name]) => name)),
    stopIndices,
    tn: Float64Array.from(tn),
    ptx: Float64Array.from(ptx),
    pty: Float64Array.from(pty),
    km: Float64Array.from(distance),
    weights: Float64Array.from(timing),
    estimated,
    totalKm: distance[distance.length - 1]
  }
}

// Plan the entire film once so playback, seeking and export use the same camera.
export function planFrames(route, portrait, duration, fps, { demo = false } = {}) {
  const { ptx, pty, tn, km, weights } = route
  const nSeg = tn.length - 1
  // Bookends are part of the selected duration. Keep the five-second
  // overview compact, so it still has time to trace the route.
  const short = duration <= 8
  const lead = short ? 0.25 : 1.5
  const pause = short ? 0.5 : 2
  const pullback = short ? 0.5 : Math.min(duration * 0.12, portrait ? 5 : 6)
  const end = duration - pause - pullback
  const startIdx = Math.round(lead * fps)
  const pauseFrame = Math.round((duration - pause) * fps)
  const totalFrames = duration * fps
  const t = new Float64Array(totalFrames)
  for (let i = 0; i < totalFrames; i++) t[i] = i / fps

  // Share the running time between active days. A transcontinental
  // crossing should not steal a month's worth of neighborhood trips.
  const days = new Map()
  for (let i = 0; i < nSeg; i++) {
    const day = Math.floor(tn[i] / 86400)
    days.set(day, (days.get(day) || 0) + weights[i])
  }
  const fulltick = new Float64Array(nSeg + 1)
  for (let i = 0; i < nSeg; i++) {
    const dayWeight = days.get(Math.floor(tn[i] / 86400))
    fulltick[i + 1] = fulltick[i] + weights[i] / Math.sqrt(Math.max(dayWeight, 0.01))
  }
  const timeScale = (end - lead) / fulltick[nSeg]
  for (let i = 0; i <= nSeg; i++) fulltick[i] = lead + fulltick[i] * timeScale

  const tx = interpLinear(t, fulltick, tn)
  const k = interpLinear(t, fulltick, km)

  // Use a low-pass guide for framing, independent of the detailed trail.
  const turnSigma = fps * Math.min(0.047, duration / 300)
  const rawX = interpLinear(t, fulltick, ptx)
  const rawY = interpLinear(t, fulltick, pty)
  const pathX = gauss1d(rawX, turnSigma)
  const pathY = gauss1d(rawY, turnSigma)
  const endIdx = Math.min(totalFrames - 1, searchSorted(t, end, false))
  for (const [path, raw] of [[pathX, ptx], [pathY, pty]]) {
    // Ease into the exact endpoints without a last-frame snap.
    const ramp = 2.4 * turnSigma
    path.fill(raw[0], 0, startIdx + 1)
    for (let i = 0; i < ramp; i++) {
      const j = startIdx + i
      path[j] = raw[0] + (path[j] - raw[0]) * ease(i / ramp)
      path[endIdx - i] = raw.at(-1) + (path[endIdx - i] - raw.at(-1)) * ease(i / ramp)
    }
    path.fill(raw.at(-1), endIdx)
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (let i = 0; i < ptx.length; i++) {
    minX = Math.min(minX, ptx[i])
    maxX = Math.max(maxX, ptx[i])
    minY = Math.min(minY, pty[i])
    maxY = Math.max(maxY, pty[i])
  }
  const whole = Math.max((maxX - minX) / 0.78, (maxY - minY) / (portrait ? 0.82 : 0.345), 14)
  const centerX = (maxX + minX) / 2
  const centerY = (maxY + minY) / 2

  // A full journey compressed into a few seconds leaves too little time
  // for a pan and a return to overview. Hold the whole route in view.
  const z = t.map(time => ease((time - end) / pullback))
  if (short) {
    const camX = new Float64Array(totalFrames).fill(centerX)
    const camY = new Float64Array(totalFrames).fill(centerY)
    const width = new Float64Array(totalFrames).fill(whole)
    return { t, tx, k, pathX, pathY, camX, camY, width, z, fulltick, pauseFrame }
  }

  // Frame a local run once. A box that fits the route, including its turns,
  // is a much steadier target than the current GPS position.
  const focusX = pathX.slice(), focusY = pathY.slice()
  const hold = new Float64Array(totalFrames)
  const localWidth = Math.min(whole * 1.26, portrait ? 46 : 70)
  // The offline demo stops two tile levels earlier than a real import.
  const minWidth = demo ? Math.min(whole, portrait ? 76 : 124) : 0
  const transitWidth = Math.max(localWidth, minWidth)
  const desired = new Float64Array(totalFrames).fill(transitWidth)
  const minStay = Math.round(fps * 0.75)
  const aspect = portrait ? 16 / 9 : 9 / 16
  const height = portrait ? 0.96 : 0.36
  for (let start = 0; start < endIdx;) {
    let left = pathX[start], right = left, top = pathY[start], bottom = top
    let stop = start + 1
    for (; stop < endIdx; stop++) {
      const x = pathX[stop], y = pathY[stop]
      if (Math.max(right, x) - Math.min(left, x) > localWidth * 0.71 ||
          Math.max(bottom, y) - Math.min(top, y) > localWidth * height) break
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
    const fullTrip = start === 0 && stop === endIdx
    if (fullTrip || stop - start >= minStay) {
      // Exclude the highway at either end when deciding whether this is a
      // stay. Otherwise a long departure can hide a small neighborhood loop.
      const margin = Math.min(Math.round(fps * 0.85), Math.floor((stop - start) / 5))
      const first = start === 0 ? start : start + margin
      const last = stop === endIdx ? stop : stop - margin
      const xs = pathX.subarray(first, last), ys = pathY.subarray(first, last)
      let distance = 0
      for (let j = 1; j < xs.length; j++) {
        distance += Math.hypot(xs[j] - xs[j - 1], ys[j] - ys[j - 1])
      }
      const displacement = Math.hypot(xs.at(-1) - xs[0], ys.at(-1) - ys[0])
      // Keep following sustained travel instead of stopping along a straight road.
      if (!fullTrip && displacement > 0.2 * localWidth && displacement > 0.75 * distance) {
        start = stop
        continue
      }
      left = Math.min(...xs)
      right = Math.max(...xs)
      top = Math.min(...ys)
      bottom = Math.max(...ys)
      // Include turns shorter than a frame when sizing a stationary shot.
      const firstFix = searchSorted(fulltick, t[first])
      for (let j = firstFix; j < fulltick.length && fulltick[j] < t[last - 1]; j++) {
        left = Math.min(left, ptx[j])
        right = Math.max(right, ptx[j])
        top = Math.min(top, pty[j])
        bottom = Math.max(bottom, pty[j])
      }
      // Use the unsmoothed trip to release a shot. The rounded marker
      // can start turning a few frames before the recorded departure.
      let until = stop
      while (until > last) {
        const x = rawX[until - 1], y = rawY[until - 1]
        if (x >= left - 0.1 && x <= right + 0.1 && y >= top - 0.1 && y <= bottom + 0.1) break
        until--
      }
      if (stop === endIdx) until = totalFrames
      focusX.fill((left + right) / 2, start, until)
      focusY.fill((top + bottom) / 2, start, until)
      // Fit the actual local fixes inside the same margins used for tracking.
      // Rapid loops inside the box should never change zoom or move the camera.
      const fit = Math.max(minWidth, (right - left) / 0.55, (bottom - top) / (0.49 * aspect),
        Math.min(whole * 1.6, portrait ? 23 : 28))
      for (let i = start; i < until; i++) {
        hold[i] = start === 0 ? 1 : ease((i - start) / (fps * 0.65))
        // Keep the frame just wide enough to contain these local loops.
        desired[i] = fit
      }
    }
    start = stop
  }

  // Follow the route more closely in transit, with a fixed center in town.
  const compressed = ease((50 - duration) / 35)
  const sigma = fps * (0.36 + compressed * 0.2)
  const panX = gauss1d(focusX, sigma)
  const panY = gauss1d(focusY, sigma)
  const width = new Float64Array(totalFrames)
  const release = new Float64Array(totalFrames)
  const distance = new Float64Array(ptx.length)
  for (let i = 1; i < ptx.length; i++) {
    distance[i] = distance[i - 1] + Math.hypot(ptx[i] - ptx[i - 1], pty[i] - pty[i - 1])
  }
  const travelled = interpLinear(t, fulltick, distance)
  const span = Math.max(1, Math.round(fps * 0.35))
  let lastHeld = -fps
  let zoom = Math.log(desired[0])
  let velocity = 0
  const response = 1 - Math.exp(-10 / fps)
  for (let i = 0; i < totalFrames; i++) {
    // Measure progress over the preceding frames only. Future legs must
    // never pull the zoom out while the traveller is still in town.
    const prev = Math.max(0, i - span)
    const speed = Math.hypot(rawX[i] - rawX[prev], rawY[i] - rawY[prev]) * fps / span
    const moving = speed * (portrait ? 1.95 : 2.35)
    // Only a crossing outside the local shot should drive the zoom.
    const crossing = (travelled[i] - travelled[prev]) * fps / span
    const target = Math.max(desired[i], Math.min(whole, Math.max(moving, crossing * 0.72)) * (1 - hold[i]))
    const rate = Math.max(-2.1, Math.min(2.1, (Math.log(target) - zoom) * 4))
    velocity += (rate - velocity) * response
    zoom += velocity / fps
    width[i] = Math.exp(zoom)

    // Release the fixed center from rest, then limit the catch-up pan.
    if (hold[i] === 1) lastHeld = i
    release[i] = ease((i - lastHeld) / (fps * 0.64))
    const x = panX[i] + (focusX[i] - panX[i]) * hold[i]
    const y = panY[i] + (focusY[i] - panY[i]) * hold[i]
    panX[i] = release[i] === 1 ? x : focusX[lastHeld] + (x - focusX[lastHeld]) * release[i]
    panY[i] = release[i] === 1 ? y : focusY[lastHeld] + (y - focusY[lastHeld]) * release[i]
  }

  // Round sudden direction changes without letting the camera drift out
  // of a held shot or filtering the zoom backwards in time.
  const camX = gauss1d(panX, fps * 0.13)
  const camY = gauss1d(panY, fps * 0.13)
  for (let i = 0; i < totalFrames; i++) {
    camX[i] = panX[i] + (camX[i] - panX[i]) * release[i]
    camY[i] = panY[i] + (camY[i] - panY[i]) * release[i]
    // Land on the actual starting point, then widen slightly to the
    // movement in the first shot. The trip clock stays still during the dive.
    const intoTrip = ease((t[i] - lead) / 1.15)
    if (intoTrip < 1) {
      const near = desired[0] * 0.82
      const intro = near * Math.pow(2.25, 1 - ease(t[i] / lead))
      width[i] = intro + (width[i] - intro) * intoTrip
      camX[i] = ptx[0] + (camX[i] - ptx[0]) * intoTrip
      camY[i] = pty[0] + (camY[i] - pty[0]) * intoTrip
    }
    // On a fast departure widen the view only as the marker travels.
    // Keep the edge of the usable map clear of the date and distance.
    const dx = pathX[i] - camX[i], dy = pathY[i] - camY[i]
    const needed = Math.max(Math.abs(dx) / 0.39, Math.abs(dy) / (portrait ? 0.5 : 0.2))
    width[i] = Math.max(width[i], needed, i > startIdx ? width[i - 1] * Math.exp(-2.6 / fps) : 0)
  }

  // Pay for movement in screen widths, including loops that end back at
  // their starting point. Share the clock across pan, zoom and the route
  // so a long, nearly stationary overview doesn't consume the whole film.
  const clock = t.slice()
  let extra = 0
  for (let i = startIdx + 1; i <= endIdx; i++) {
    const pan = Math.hypot(camX[i] - camX[i - 1], camY[i] - camY[i - 1]) / width[i]
    const zoomStep = Math.abs(Math.log(width[i] / width[i - 1]))
    const progress = (travelled[i] - travelled[i - 1]) / width[i]
    extra += Math.max(0, pan / 0.56 - 1 / fps, zoomStep / 0.33 - 1 / fps, progress / 0.7 - 1 / fps)
    clock[i] += extra
  }
  if (extra > 0) {
    const scale = (t[endIdx] - lead) / (t[endIdx] - lead + extra)
    for (let i = startIdx; i <= endIdx; i++) clock[i] = lead + (clock[i] - lead) * scale
    for (const axis of [camX, camY, width, release]) axis.set(interpLinear(t, clock, axis))
    fulltick.set(interpLinear(fulltick, t, clock))
    tx.set(interpLinear(t, fulltick, tn))
    k.set(interpLinear(t, fulltick, km))
  }

  // As in the original renderer, sample the route six times per frame.
  // Do it on the final clock so short visits survive transition retiming.
  const times = new Float64Array((totalFrames - 1) * 6 + 1)
  for (let i = 0; i < times.length; i++) times[i] = i / (fps * 6)
  const radius = fps * 6 * (portrait ? 0.02 : 0.031)
  for (const [path, points] of [[pathX, ptx], [pathY, pty]]) {
    const track = gauss1d(interpLinear(times, fulltick, points), radius)
    for (let i = startIdx + 1; i < endIdx; i++) path[i] = track[i * 6]
  }

  // Smooth sustained crossings only. Require distance on both sides of a
  // frame so a long flight never rounds off the local trips at either end.
  const reach = Math.round(fps * 1.25)
  const transit = new Float64Array(totalFrames)
  for (let i = startIdx; i < endIdx; i++) {
    const travel = j => Math.hypot(pathX[i] - pathX[j], pathY[i] - pathY[j])
    const before = travel(Math.max(startIdx, i - reach))
    const after = travel(Math.min(endIdx, i + reach))
    const ground = Math.min(before, after) / Math.cosh(pathY[i] / R)
    transit[i] = release[i] * ease((ground - 20) / 45) * ease((width[i] - 55) / 60)
  }
  const blend = interpLinear(fulltick, t, transit)
  // Keep the trail on every arrival, even in highly compressed films.
  for (const index of route.stopIndices ?? []) blend[index] = 0
  function smoothCrossings(path, points) {
    const smooth = gauss1d(path, fps * 0.095)
    const line = interpLinear(fulltick, t, smooth)
    for (let i = 0; i < line.length; i++) {
      const delta = line[i] - points[i]
      line[i] = points[i] + Math.max(-0.75, Math.min(0.75, delta)) * blend[i]
    }
    for (let i = startIdx; i < endIdx; i++) {
      const limit = width[i] * 0.018
      path[i] += Math.max(-limit, Math.min(limit, smooth[i] - path[i])) * transit[i]
    }
    return line
  }
  const trailX = smoothCrossings(pathX, ptx)
  const trailY = smoothCrossings(pathY, pty)

  // Keep the center steady for small loops, then gently follow the marker.
  // Limit its screen offset even when it outruns the smoothed pan.
  for (const [path, camera, scale, margin] of [[pathX, camX, 1, 0.29], [pathY, camY, aspect, 0.26]]) {
    const target = camera.slice()
    for (let i = startIdx; i <= endIdx; i++) {
      const radius = width[i] * scale * margin * 0.96
      target[i] = Math.max(path[i] - radius, Math.min(path[i] + radius, camera[i]))
    }
    const follow = gauss1d(target, fps * 0.09)
    for (let i = startIdx + 1; i <= endIdx; i++) {
      const weight = ease(release[i] + Math.abs(target[i] - camera[i]) / (width[i] * scale * 0.2))
      const center = camera[i] + (follow[i] - camera[i]) * weight
      const edge = margin * width[i] * scale
      camera[i] = Math.max(path[i] - edge, Math.min(path[i] + edge, center))
    }
  }

  const finalWidth = Math.max(whole, width[endIdx])
  for (let i = endIdx; i < pauseFrame; i++) {
    const blend = z[i]
    // Blend with the moving camera so there's no hard stop on arrival.
    // Use the same fraction of the width change for panning to keep the
    // marker inside the view throughout the final pullback.
    const base = width[i]
    width[i] = base * Math.pow(finalWidth / base, blend)
    const pan = Math.abs(finalWidth - base) < 1e-6 ? blend : (width[i] - base) / (finalWidth - base)
    camX[i] += (centerX - camX[i]) * pan
    camY[i] += (centerY - camY[i]) * pan
  }
  camX.fill(centerX, pauseFrame)
  camY.fill(centerY, pauseFrame)
  width.fill(finalWidth, pauseFrame)
  z.fill(1, pauseFrame)
  return { t, tx, k, pathX, pathY, camX, camY, width, z, fulltick, pauseFrame, trailX, trailY }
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

// Give recorded stops time to be read even if the marker crosses a town
// in fewer frames than a normal chapter.
export function buildChapters(frames, places, fps, stops = []) {
  if (!places.length && !stops.length) return [[0, 'On the move']]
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

  const mapped = new Set(places.map(p => p.name))
  let nextTitle = 0
  for (const [index, stop] of stops.entries()) {
    if (stop.frame < nextTitle && stop !== stops.at(-1)) continue
    // When two arrivals are too close to read separately, give the title
    // to the mapped destination. Both visits still get their own pins.
    const next = stops[index + 1]
    if (index && next && next.frame - stop.frame < fps * 0.6 &&
        !mapped.has(stop.name) && mapped.has(next.name)) continue
    nextTitle = stop.frame + Math.round(fps * 1.15)
    raw.fill(stop.label, stop.frame, nextTitle)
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
  const minGap = 1.5 * fps
  for (const [start, stop, name] of runs) {
    if (start - prev >= minGap) add(prev, 'On the move')
    const last = out.at(-1)
    if (last && name === 'On the move' && stop - start < minGap) continue
    // Nearby stops get pins without cycling the headline across suburbs.
    if (last && last[1] !== 'On the move' && name !== 'On the move') {
      const j = last[0]
      const km = Math.hypot(frames.pathX[start] - frames.pathX[j],
        frames.pathY[start] - frames.pathY[j]) / Math.cosh(frames.pathY[start] / R)
      const destination = mapped.has(name) && !mapped.has(last[1])
      if (!destination && km < 20 && start - j < fps * 4) {
        prev = stop
        continue
      }
    }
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
