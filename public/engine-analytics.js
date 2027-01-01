// Offline hierarchical journey clustering (Month -> Region/City Hub -> Sub-place -> Date visits),
// non-destructive tick/untick place & date filtering, and multi-dimensional travel analytics.

import { distance } from './route.js'
import { R, WORLD, project } from './engine-plan.js'

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
]
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function formatLocalHM(point) {
  const d = new Date(point.t + (point.zone || 0) * 60000)
  return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0')
}

function localHour(point) {
  return new Date(point.t + (point.zone || 0) * 60000).getUTCHours()
}

function formatDayNice(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  return `${String(d).padStart(2, '0')} ${SHORT_MONTHS[(m || 1) - 1]} ${y}`
}

function formatMonthNice(ym) {
  const [y, m] = ym.split('-').map(Number)
  return `${MONTH_NAMES[(m || 1) - 1]} ${y}`
}

export function isSparsePoint(point) {
  return point.source === 'manual' || point.source === 'photo' || !!point.monthOnly
}

function legMode(prev, point, km, estimated) {
  if (estimated) {
    switch (point.mode) {
      case 'walk':
      case 'bike': return 'localKm'
      case 'road':
      case 'rail':
      case 'boat': return 'roadRailKm'
      case 'flight': return 'airKm'
      default: return 'unknownKm'
    }
  }
  const dtHours = Math.max(1 / 3600, (point.t - prev.t) / 3_600_000)
  const speed = km / dtHours
  if (point.flight || prev.flight || speed > 230 || km > 320) return 'airKm'
  if (speed >= 28 || km > 18) return 'roadRailKm'
  return 'localKm'
}

// Lookup both the exact local sub-place (e.g. Gurugram, Merano, Bormio) and the parent Metro/Region Hub (e.g. Delhi, Bolzano, Milan)
function classifyCell(px, py, gaz) {
  const { xs, ys, ranks, nameAt, head, next, CELL, COLS } = gaz
  const coshLat = Math.cosh(py / R)
  const searchKm = 55.0
  const maxMerc = searchKm * coshLat
  const radCells = Math.min(8, Math.ceil(maxMerc / CELL))

  let wx = px % WORLD
  if (wx < 0) wx += WORLD
  const gx0 = Math.min(COLS - 1, Math.floor(wx / CELL))
  const gy0 = Math.floor((py + WORLD) / CELL)

  let bestSubId = -1, bestSubScore = Infinity, bestSubDist = Infinity
  let bestHubId = -1, bestHubScore = Infinity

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
        const ddy = Math.abs(py - ys[cid])
        if (ddx <= maxMerc && ddy <= maxMerc) {
          const gd = Math.hypot(ddx, ddy) / coshLat
          const rank = ranks[cid]

          // Nearest local sub-place within 36 km (slight preference against micro-hamlets only when nearly tied)
          if (gd <= 36.0) {
            const subScore = gd + rank * 0.35
            if (subScore < bestSubScore) {
              bestSubScore = subScore
              bestSubDist = gd
              bestSubId = cid
            }
          }

          // Parent metro/regional hub: rank 0/1 within 52 km, or rank 2 within 30 km
          if ((rank <= 1 && gd <= 52.0) || (rank === 2 && gd <= 30.0)) {
            const hubScore = gd + rank * 11.0
            if (hubScore < bestHubScore) {
              bestHubScore = hubScore
              bestHubId = cid
            }
          }
        }
        cid = next[cid]
      }
    }
  }

  let subName, hubName
  if (bestSubId !== -1) {
    subName = nameAt(bestSubId)
    hubName = bestHubId !== -1 ? nameAt(bestHubId) : subName
    // If hub is far (>32 km) and the sub-place itself is already a well-known town (rank <= 2) closer than 8 km, keep it as its own hub
    if (bestHubId !== -1 && bestHubId !== bestSubId && ranks[bestSubId] <= 2 && bestSubDist < 8 && bestHubScore > 36) {
      hubName = subName
    }
  } else {
    // Remote mountain / ocean / desert fallback without leaking to external geocoders
    const lat = (Math.atan(Math.sinh(-py / R)) * 180) / Math.PI
    const lon = ((wx > WORLD / 2 ? wx - WORLD : wx) / R * 180) / Math.PI
    const ns = lat >= 0 ? 'N' : 'S'
    const ew = lon >= 0 ? 'E' : 'W'
    subName = `${Math.abs(lat).toFixed(1)}°${ns}, ${Math.abs(lon).toFixed(1)}°${ew}`
    hubName = bestHubId !== -1 ? nameAt(bestHubId) : 'Remote transit'
  }
  return { hubName, subName, distance: bestSubDist }
}

// Resolve stops separately from the capped list of background cities.
export function filmStops(route, frames, gaz, hiddenNames, fps) {
  const stops = []
  for (const idx of route.stopIndices) {
    const x = route.ptx[idx], y = route.pty[idx]
    const customName = route.stopNames?.get(idx)
    const { subName, distance } = customName
      ? { subName: customName, distance: 0 }
      : classifyCell(x, y, gaz)
    if (!Number.isFinite(distance) || hiddenNames.has(subName)) continue
    const frame = idx === 0 ? 0 : Math.round(frames.fulltick[idx] * fps)
    const prev = stops.at(-1)
    if (!customName && prev?.name === subName && Math.hypot(prev.x - x, prev.y - y) < 25 && idx !== route.tn.length - 1) continue
    const label = distance > 8 ? 'Near ' + subName : subName
    stops.push({ frame, x, y, name: subName, label })
  }
  return stops
}

export function buildJourneyHierarchy(points, gaz) {
  const n = points.length
  const cellCache = new Map()
  const pointLeafIds = new Array(n)
  const leavesMap = new Map()

  for (let i = 0; i < n; i++) {
    const p = points[i]
    const [px, py] = project(p.lat, p.lon)
    // Cache by ~1.5 km grid cell so 100,000 GPS points classify in < 10 ms
    const cKey = Math.round(px / 1.5) + ',' + Math.round(py / 1.5)
    let place = cellCache.get(cKey)
    if (!place) {
      place = classifyCell(px, py, gaz)
      cellCache.set(cKey, place)
    }

    const ym = p.day.slice(0, 7)
    const estimated = isSparsePoint(p)
    const monthOnly = !!p.monthOnly
    const day = monthOnly ? ym : p.day
    const leafId = estimated ? `${p.source}:${p.stopId}` : `${day}|${place.hubName}|${place.subName}`
    pointLeafIds[i] = leafId

    const prev = points[i - 1]
    const stepKm = prev && !p.afterTrim ? distance(prev, p) : 0
    const timeLabel = estimated ? '' : formatLocalHM(p)
    let leaf = leavesMap.get(leafId)
    if (!leaf) {
      leaf = {
        id: leafId,
        day,
        dayLabel: monthOnly ? formatMonthNice(ym) : formatDayNice(day),
        ym,
        monthLabel: formatMonthNice(ym),
        monthIndex: Number(ym.slice(5, 7)) - 1,
        hub: place.hubName,
        sub: estimated && p.name ? p.name : place.subName,
        estimated,
        monthOnly,
        startHM: timeLabel,
        endHM: timeLabel,
        firstT: p.t,
        lastT: p.t,
        pointsCount: 0,
        km: 0,
        latSum: 0,
        lonSum: 0
      }
      leavesMap.set(leafId, leaf)
    }
    leaf.endHM = timeLabel
    leaf.lastT = p.t
    leaf.pointsCount++
    // Attribute local GPS movement or the estimated incoming leg to the destination.
    if (estimated || (prev && isSparsePoint(prev)) || stepKm < 150) leaf.km += stepKm
    leaf.latSum += p.lat
    leaf.lonSum += p.lon
  }

  const leaves = Array.from(leavesMap.values()).sort((a, b) => a.firstT - b.firstT)
  for (const l of leaves) {
    l.lat = l.latSum / l.pointsCount
    l.lon = l.lonSum / l.pointsCount
  }

  // Tree 1: Chronological Month -> Hub Group -> Sub-place & Date Leaves
  const monthMap = new Map()
  for (const leaf of leaves) {
    let mGroup = monthMap.get(leaf.ym)
    if (!mGroup) {
      mGroup = {
        ym: leaf.ym,
        label: leaf.monthLabel,
        monthIndex: leaf.monthIndex,
        km: 0,
        pointsCount: 0,
        daysSet: new Set(),
        hubsMap: new Map(),
        leafIds: []
      }
      monthMap.set(leaf.ym, mGroup)
    }
    mGroup.km += leaf.km
    mGroup.pointsCount += leaf.pointsCount
    if (!leaf.monthOnly) mGroup.daysSet.add(leaf.day)
    mGroup.leafIds.push(leaf.id)

    let hGroup = mGroup.hubsMap.get(leaf.hub)
    if (!hGroup) {
      hGroup = {
        hub: leaf.hub,
        km: 0,
        pointsCount: 0,
        daysSet: new Set(),
        subSet: new Set(),
        leaves: [],
        leafIds: []
      }
      mGroup.hubsMap.set(leaf.hub, hGroup)
    }
    hGroup.km += leaf.km
    hGroup.pointsCount += leaf.pointsCount
    if (!leaf.monthOnly) hGroup.daysSet.add(leaf.day)
    hGroup.subSet.add(leaf.sub)
    hGroup.leaves.push(leaf)
    hGroup.leafIds.push(leaf.id)
  }

  const monthTree = Array.from(monthMap.values()).map(m => ({
    ym: m.ym,
    label: m.label,
    monthIndex: m.monthIndex,
    km: m.km,
    pointsCount: m.pointsCount,
    daysCount: m.daysSet.size,
    leafIds: m.leafIds,
    hubs: Array.from(m.hubsMap.values()).map(h => ({
      hub: h.hub,
      km: h.km,
      pointsCount: h.pointsCount,
      daysCount: h.daysSet.size,
      subCount: h.subSet.size,
      leaves: h.leaves,
      leafIds: h.leafIds
    }))
  }))

  // Tree 2: Place Hierarchy Hub Group (e.g. Delhi) -> Sub-place Subgroup (e.g. Gurugram, Noida) -> Visit Date Leaves
  const hubRootMap = new Map()
  for (const leaf of leaves) {
    let hNode = hubRootMap.get(leaf.hub)
    if (!hNode) {
      hNode = {
        hub: leaf.hub,
        km: 0,
        pointsCount: 0,
        daysSet: new Set(),
        subsMap: new Map(),
        leafIds: []
      }
      hubRootMap.set(leaf.hub, hNode)
    }
    hNode.km += leaf.km
    hNode.pointsCount += leaf.pointsCount
    if (!leaf.monthOnly) hNode.daysSet.add(leaf.day)
    hNode.leafIds.push(leaf.id)

    let sNode = hNode.subsMap.get(leaf.sub)
    if (!sNode) {
      sNode = {
        sub: leaf.sub,
        hub: leaf.hub,
        km: 0,
        pointsCount: 0,
        daysSet: new Set(),
        leaves: [],
        leafIds: []
      }
      hNode.subsMap.set(leaf.sub, sNode)
    }
    sNode.km += leaf.km
    sNode.pointsCount += leaf.pointsCount
    if (!leaf.monthOnly) sNode.daysSet.add(leaf.day)
    sNode.leaves.push(leaf)
    sNode.leafIds.push(leaf.id)
  }

  const placeTree = Array.from(hubRootMap.values())
    .sort((a, b) => b.daysSet.size - a.daysSet.size || b.pointsCount - a.pointsCount)
    .map(h => ({
      hub: h.hub,
      km: h.km,
      pointsCount: h.pointsCount,
      daysCount: h.daysSet.size,
      leafIds: h.leafIds,
      subs: Array.from(h.subsMap.values())
        .sort((a, b) => b.daysSet.size - a.daysSet.size || b.pointsCount - a.pointsCount)
        .map(s => ({
          sub: s.sub,
          hub: s.hub,
          km: s.km,
          pointsCount: s.pointsCount,
          daysCount: s.daysSet.size,
          leaves: s.leaves,
          leafIds: s.leafIds
        }))
    }))

  return { leaves, leavesMap, pointLeafIds, monthTree, placeTree }
}

// Filter raw points by unticked leaf IDs while marking omitted spans cleanly as gaps
export function filterCuratedPoints(points, pointLeafIds, excludedSet) {
  if (!excludedSet || excludedSet.size === 0) return points
  const visible = []
  let skippedAny = false
  for (let i = 0; i < points.length; i++) {
    if (excludedSet.has(pointLeafIds[i])) {
      skippedAny = true
      continue
    }
    visible.push(skippedAny && visible.length ? { ...points[i], afterTrim: true } : points[i])
    skippedAny = false
  }
  return visible
}

// Filter activity segments so unticked day/time spans do not inflate total film km
export function filterCuratedActivities(activities, keptPoints, excludedSet) {
  if (!excludedSet || excludedSet.size === 0 || keptPoints.length < 2) return activities
  // Keep activities whose endpoints overlap kept days/intervals within 45 minutes of a kept sample
  const times = keptPoints.map(p => p.t)
  const nearKept = t => {
    let lo = 0, hi = times.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const diff = times[mid] - t
      if (Math.abs(diff) <= 45 * 60_000) return true
      if (diff < 0) lo = mid + 1
      else hi = mid - 1
    }
    return false
  }
  return activities.filter(([a, b]) => nearKept(a) && nearKept(b))
}

// Compute comprehensive travel statistics & chart series for the Analytics Dashboard and PDF/PNG reports
export function computeTravelAnalytics(allPoints, hierarchy, excludedSet = new Set()) {
  const { leaves, pointLeafIds } = hierarchy
  const keptPoints = filterCuratedPoints(allPoints, pointLeafIds, excludedSet)
  const keptLeaves = leaves.filter(l => !excludedSet.has(l.id))
  const excludedLeaves = leaves.filter(l => excludedSet.has(l.id))

  let totalKm = 0
  let hasEstimates = false, hasMonthOnly = false, hasHourlyData = false
  const modes = { localKm: 0, roadRailKm: 0, airKm: 0, unknownKm: 0 }
  const hourlyKm = new Float64Array(24)
  const dailyKm = new Map()
  const dailyPlace = new Map()
  const monthBuckets = new Map()
  const legKmByLeaf = new Map()
  const estimatedLeafIds = new Set()

  let source
  let keptIndex = 0
  for (let i = 0; i < allPoints.length; i++) {
    const leafId = pointLeafIds[i]
    if (excludedSet.has(leafId)) continue
    const p = keptPoints[keptIndex++]
    const method = p.source === 'photo' ? 'photos' : p.source === 'manual' ? 'manual' : 'import'
    source = source && source !== method ? 'mixed' : method
    const prev = keptPoints[keptIndex - 2]
    const estimated = isSparsePoint(p)
    hasEstimates ||= estimated
    hasMonthOnly ||= !!p.monthOnly
    const ym = p.day.slice(0, 7)
    if (!monthBuckets.has(ym)) {
      monthBuckets.set(ym, {
        ym,
        short: SHORT_MONTHS[Number(ym.slice(5, 7)) - 1],
        label: formatMonthNice(ym),
        monthIndex: Number(ym.slice(5, 7)) - 1,
        km: 0,
        monthOnly: false,
        days: new Set(),
        hubs: new Set()
      })
    }
    const mb = monthBuckets.get(ym)
    mb.monthOnly ||= !!p.monthOnly
    if (!p.monthOnly) {
      mb.days.add(p.day)
      const leaf = hierarchy.leavesMap.get(leafId)
      if (leaf && !dailyPlace.has(p.day)) dailyPlace.set(p.day, leaf.sub)
    }

    let dayKm = 0
    if (prev && !p.afterTrim) {
      const km = distance(prev, p)
      const estimatedLeg = estimated || isSparsePoint(prev)
      totalKm += km
      mb.km += km
      modes[legMode(prev, p, km, estimatedLeg)] += km
      if (estimatedLeg) estimatedLeafIds.add(leafId)
      if (estimatedLeg || km < 150) legKmByLeaf.set(leafId, (legKmByLeaf.get(leafId) || 0) + km)
      if (!estimatedLeg) {
        hasHourlyData = true
        hourlyKm[localHour(p)] += km
      }
      if (!prev.monthOnly) dayKm = km
    } else if (!estimated) {
      hasHourlyData = true
      hourlyKm[localHour(p)] += 0.05
    }
    if (!p.monthOnly) dailyKm.set(p.day, (dailyKm.get(p.day) || 0) + dayKm)
  }

  for (const l of keptLeaves) {
    monthBuckets.get(l.ym)?.hubs.add(l.hub)
  }

  // Recorded days & longest consecutive streak
  const sortedDays = Array.from(dailyKm.keys()).sort()
  let longestStreak = sortedDays.length ? 1 : 0
  let curStreak = sortedDays.length ? 1 : 0
  for (let i = 1; i < sortedDays.length; i++) {
    const diffDays = Math.round((Date.parse(sortedDays[i]) - Date.parse(sortedDays[i - 1])) / 86_400_000)
    if (diffDays === 1) {
      curStreak++
      if (curStreak > longestStreak) longestStreak = curStreak
    } else {
      curStreak = 1
    }
  }

  // Peak travel day
  let peakDay = null
  for (const [day, km] of dailyKm.entries()) {
    if ((!hasEstimates || km > 0) && (!peakDay || km > peakDay.km)) {
      peakDay = { day, dayLabel: formatDayNice(day), km, place: dailyPlace.get(day) || '' }
    }
  }

  // Hub & sub-place rankings + Home Base & Farthest Destination
  const hubStats = new Map()
  const allSubSet = new Set()
  for (const l of keptLeaves) {
    allSubSet.add(`${l.hub}|${l.sub}`)
    let hs = hubStats.get(l.hub)
    if (!hs) {
      hs = { hub: l.hub, days: new Set(), subs: new Set(), stops: 0, points: 0, km: 0, latSum: 0, lonSum: 0 }
      hubStats.set(l.hub, hs)
    }
    if (!l.monthOnly) hs.days.add(l.day)
    hs.subs.add(l.sub)
    hs.stops++
    hs.points += l.pointsCount
    hs.km += legKmByLeaf.get(l.id) || 0
    hs.latSum += l.lat * l.pointsCount
    hs.lonSum += l.lon * l.pointsCount
  }

  const rankedHubs = Array.from(hubStats.values())
    .map(h => ({
      hub: h.hub,
      daysCount: h.days.size,
      stopsCount: h.stops,
      subPlaces: Array.from(h.subs),
      subCount: h.subs.size,
      points: h.points,
      km: h.km,
      lat: h.latSum / Math.max(1, h.points),
      lon: h.lonSum / Math.max(1, h.points)
    }))
    .sort((a, b) => hasEstimates
      ? b.stopsCount - a.stopsCount || b.daysCount - a.daysCount
      : b.daysCount - a.daysCount || b.points - a.points)

  let maxHubDays = 1, maxHubStops = 1
  for (const h of rankedHubs) {
    maxHubDays = Math.max(maxHubDays, h.daysCount)
    maxHubStops = Math.max(maxHubStops, h.stopsCount)
    const share = hasEstimates ? h.stopsCount / keptLeaves.length : h.daysCount / sortedDays.length
    h.sharePct = Math.round(share * 100)
  }

  const homeBase = rankedHubs[0] || null
  let farthest = null
  if (homeBase && (!hasEstimates || keptLeaves.length > 1)) {
    for (const l of keptLeaves) {
      const distFromHome = distance({ lat: homeBase.lat, lon: homeBase.lon }, { lat: l.lat, lon: l.lon })
      if (!farthest || distFromHome > farthest.km) {
        farthest = { sub: l.sub, hub: l.hub, day: l.dayLabel, km: distFromHome }
      }
    }
  }

  // Monthly series: always populate 12 months when within a single year, or chronological months across multi-year spans
  const months = Array.from(monthBuckets.keys()).sort()
  const years = [...new Set(months.map(ym => ym.slice(0, 4)))]
  let monthly = []
  if (years.length === 1) {
    const y = years[0]
    for (let m = 0; m < 12; m++) {
      const ym = `${y}-${String(m + 1).padStart(2, '0')}`
      const found = monthBuckets.get(ym)
      monthly.push({
        ym,
        short: SHORT_MONTHS[m],
        label: `${MONTH_NAMES[m]} ${y}`,
        monthIndex: m,
        km: found ? found.km : 0,
        daysCount: found ? found.days.size : 0,
        hubsCount: found ? found.hubs.size : 0
      })
    }
  } else {
    monthly = Array.from(monthBuckets.values())
      .sort((a, b) => a.ym.localeCompare(b.ym))
      .map(m => ({
        ym: m.ym,
        short: `${m.short} '${m.ym.slice(2, 4)}`,
        label: m.label,
        monthIndex: m.monthIndex,
        km: m.km,
        daysCount: m.days.size,
        hubsCount: m.hubs.size
      }))
  }

  let peakMonth = null
  for (const m of monthly) {
    if (m.km > 0 && (!peakMonth || m.km > peakMonth.km)) peakMonth = m
  }

  // Build 53-week x 7-day calendar heatmap anchored to the latest active year
  const anchorYear = Number(years.at(-1) || new Date().getUTCFullYear())
  const jan1 = Date.UTC(anchorYear, 0, 1)
  const dec31 = Date.UTC(anchorYear, 11, 31)
  const startDow = (new Date(jan1).getUTCDay() + 6) % 7 // Monday = 0 .. Sunday = 6
  const heatmapCells = []
  for (let ms = jan1; ms <= dec31; ms += 86_400_000) {
    const ymd = new Date(ms).toISOString().slice(0, 10)
    const dayIdx = Math.round((ms - jan1) / 86_400_000) + startDow
    const week = Math.floor(dayIdx / 7)
    const dow = dayIdx % 7
    const km = dailyKm.has(ymd) ? dailyKm.get(ymd) : -1
    const level = km < 0 ? 0 : km < 5 ? 1 : km < 35 ? 2 : km < 150 ? 3 : 4
    heatmapCells.push({ ymd, week, dow, km: Math.max(0, km), active: km >= 0, level })
  }

  // Chronological summary rows for PDF report Page 2
  const chronologicalLog = []
  for (const m of hierarchy.monthTree) {
    for (const h of m.hubs) {
      const keptInHub = h.leaves.filter(l => !excludedSet.has(l.id))
      if (!keptInHub.length) continue
      const subs = [...new Set(keptInHub.map(l => l.sub))]
      const days = Array.from(new Set(keptInHub.filter(l => !l.monthOnly).map(l => l.day))).sort()
      const d0 = days.length ? formatDayNice(days[0]) : m.label
      const d1 = days.length ? formatDayNice(days.at(-1)) : m.label
      const kmSum = keptInHub.reduce((s, l) => s + (legKmByLeaf.get(l.id) || 0), 0)
      chronologicalLog.push({
        month: m.label,
        monthIndex: m.monthIndex,
        hub: h.hub,
        subsText: subs.slice(0, 6).join(', ') + (subs.length > 6 ? ` +${subs.length - 6}` : ''),
        dateSpan: d0 === d1 ? d0 : `${d0.slice(0, 6)} – ${d1}`,
        daysCount: days.length,
        hasMonthOnly: keptInHub.some(l => l.monthOnly),
        estimated: keptInHub.some(l => l.estimated || estimatedLeafIds.has(l.id)),
        km: kmSum
      })
    }
  }

  let dateSpan = 'No dates selected'
  if (months.length) {
    const firstMonth = monthBuckets.get(months[0])
    const lastMonth = monthBuckets.get(months.at(-1))
    const first = firstMonth.monthOnly ? firstMonth.label : formatDayNice(sortedDays[0])
    const last = lastMonth.monthOnly ? lastMonth.label : formatDayNice(sortedDays.at(-1))
    dateSpan = hasEstimates && first === last ? first : `${first} – ${last}`
  }

  return {
    totalKm,
    source,
    hasEstimates,
    hasMonthOnly,
    hasHourlyData,
    earthLaps: totalKm / 40075,
    activeDays: sortedDays.length,
    longestStreak,
    dateSpan,
    anchorYear,
    hubCount: rankedHubs.length,
    subPlaceCount: allSubSet.size,
    keptPointsCount: keptPoints.length,
    totalPointsCount: allPoints.length,
    keptLeavesCount: keptLeaves.length,
    totalLeavesCount: leaves.length,
    excludedLeavesCount: excludedLeaves.length,
    homeBase,
    farthest,
    peakMonth,
    peakDay,
    monthly,
    topHubs: rankedHubs.slice(0, 8),
    maxHubDays,
    maxHubStops,
    modes,
    hourlyKm,
    heatmapCells,
    keptPoints,
    excludedLeaves,
    chronologicalLog
  }
}
