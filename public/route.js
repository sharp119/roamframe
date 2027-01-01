// Keep only geometry and timing. Never import place IDs, venue names or home/work labels.
export const MAX_POINTS = 500_000
const list = x => Array.isArray(x) ? x : []
const number = x => typeof x === 'number' || (typeof x === 'string' && x.trim()) ? Number(x) : NaN
const minute = 60_000

function coordinates(value) {
  const pair = value?.latLng ?? value?.LatLng ?? value
  if (typeof pair === 'string') {
    const match = /^\s*(?:geo:)?([+-]?[\d.]+)°?\s*,\s*([+-]?[\d.]+)°?\s*$/i.exec(pair)
    return [Number(match?.[1]), Number(match?.[2])]
  }
  return [number(pair?.latitudeE7 ?? pair?.latE7) / 1e7, number(pair?.longitudeE7 ?? pair?.lngE7) / 1e7]
}

// Sort by the instant, filter by the recorded calendar day. Never use the viewer's zone.
function instant(value, offsetHint) {
  const hint = number(offsetHint)
  let offset = Math.abs(hint) <= 840 ? hint : 0
  let t
  if (typeof value === 'number' || (typeof value === 'string' && /^-?\d+$/.test(value))) {
    t = Number(value) // Records.timestampMs
  } else {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(value)) return {offset}
    // Date.parse rolls impossible dates such as February 31 into the next month.
    const day = Number(value.slice(8, 10))
    if (day > 28 && day > new Date(Date.UTC(+value.slice(0, 4), +value.slice(5, 7), 0)).getUTCDate()) {
      return {offset}
    }
    const zone = /([+-])(\d\d):?(\d\d)$/.exec(value)
    if (zone) offset = (zone[1] === '-' ? -1 : 1) * (+zone[2] * 60 + +zone[3])
    t = zone || /Z$/i.test(value) ? Date.parse(value) : Date.parse(value + 'Z') - offset * minute
  }
  return {t, offset}
}

export function distance(a, b) {
  const rad = Math.PI / 180
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)))
}

function spike(a, b, c) {
  if (b.flight) return false
  const left = distance(a, b)
  const right = distance(b, c)
  if (Math.min(left, right) < 1.3) return false
  const incoming = left * 3_600_000 / (b.t - a.t)
  const outgoing = right * 3_600_000 / (c.t - b.t)
  // Leave room for genuine round trips when flight annotations are missing.
  const rapidReturn = c.t - a.t < 60 * minute && Math.min(incoming, outgoing) > 240
  return (rapidReturn || Math.max(incoming, outgoing) > 1250) &&
    distance(a, c) < 0.35 * (left + right)
}

export function parseTimeline(data, year) {
  const parser = timelineParser(year)
  parser.consume(data)
  return parser.finish()
}

export function timelineParser(year) {
  let raw = [], rawOverflow = false
  let reduced = 0
  const fixes = []
  const flights = []
  const activities = []
  const pathYears = new Set()
  let skipped = 0
  let observations = 0

  function add(value, {t, offset}, estimated = false) {
    const [lat, lon] = coordinates(value)
    const local = t + offset * minute
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180 &&
          local >= -2208988800000 && local < 253402300800000) ||
          number(value?.accuracyMeters ?? value?.accuracy) > 500) {
      skipped++
      return
    }
    const day = new Date(local).toISOString().slice(0, 10)
    if (year && !day.startsWith(year + '-')) return
    // Only thin dense stationary samples on large imports. Keep visits, turns and gaps.
    const last = fixes.at(-1)
    if (fixes.length >= 100000 && !estimated && !last.estimated && last.day === day &&
        t > last.t && t - last.t < 15000 && distance(last,{lat,lon}) < 0.005) {
      reduced++
      return
    }
    if (fixes.length >= MAX_POINTS) throw new Error('Over 500,000 points. Import one year at a time.')
    fixes.push({lat, lon, t, day, zone:offset, estimated, flight: false})
    if (!estimated) observations++
  }

  function consume(data) {
    const segments = Array.isArray(data) ? data : list(data?.semanticSegments)
    for (const row of segments) {
      const start = instant(row?.startTime, row?.startTimeTimezoneUtcOffsetMinutes)
      const end = instant(row?.endTime, row?.endTimeTimezoneUtcOffsetMinutes ?? start.offset)
      for (const p of list(row?.timelinePath)) {
        const minutes = number(p?.durationMinutesOffsetFromStartTime)
        const time = p?.time != null ? instant(p.time, start.offset) :
          {t: minutes >= 0 ? start.t + minutes * minute : NaN, offset: start.offset}
        add(p?.point, time)
        if (data?.semanticSegments && p?.time && typeof p.point === 'string' && fixes.at(-1)?.t === time.t)
          pathYears.add(fixes.at(-1).day.slice(0,4))
      }
      if (row?.visit) add(row.visit.topCandidate?.placeLocation, start, true)
      if (row?.activity) {
        const activity = row.activity
        const km = Number(activity.distanceMeters) / 1000
        if (km > 0 && Number.isFinite(km) && start.t < end.t) activities.push([start.t,end.t,km,activity.topCandidate?.type||''])
        const type = activity.topCandidate?.type
        if (typeof type === 'string' && /flight|flying|airplane/i.test(type) && start.t < end.t) {
          flights.push([start.t, end.t])
        }
        if (activity.start) add(activity.start, start, true)
        if (activity.end) add(activity.end, end, true)
      }
    }

    for (const row of list(data?.locations)) add(row, instant(row?.timestamp ?? row?.timestampMs))
    for (const row of list(data?.timelineObjects)) {
      const leg = row?.activitySegment ?? row?.placeVisit
      const duration = leg?.duration
      const start = instant(duration?.startTimestamp ?? duration?.startTimestampMs)
      const end = instant(duration?.endTimestamp ?? duration?.endTimestampMs)
      if (row?.placeVisit) {
        add(leg.location, start, true)
      } else if (leg) {
        if (leg.activityType === 'FLYING' && start.t < end.t) flights.push([start.t, end.t])
        add(leg.startLocation, start, true)
        for (const p of list(leg.simplifiedRawPath?.points)) add(p, instant(p?.timestamp ?? p?.timestampMs))
        add(leg.endLocation, end, true)
      }
    }

    if (observations >= 2) { if (raw.length) raw = [] }
    else for (const row of list(data?.rawSignals)) {
      const p = row?.position
      if (!p) continue
      const time = instant(p.timestamp ?? row.timestamp)
      if (year && new Date(time.t + time.offset * minute).getUTCFullYear() !== Number(year)) continue
      if (raw.length >= MAX_POINTS) rawOverflow = true
      else raw.push([coordinates(p).join(','),time,number(p.accuracyMeters ?? p.accuracy)])
    }
  }
  function finish() {
    if (observations < 2 && rawOverflow) throw new Error('Over 500,000 raw points. Import one year at a time.')
    if (observations < 2) for (const [point,time,accuracy] of raw) {
      if (accuracy > 500) skipped++
      else add(point,time)
    }
    fixes.sort((a, b) => a.t - b.t || a.estimated - b.estimated)
    flights.sort((a, b) => a[0] - b[0])

    const points = []
    let flight = 0
    let removed = 0
    let lastFix
    let next = 0
    for (let i = 0; i < fixes.length; i++) {
      const p = fixes[i]
      if (p.t === fixes[i - 1]?.t) {
        skipped++
        continue
      }
      // Don't zig-zag to a visit centroid or inferred endpoint beside an actual GPS fix.
      if (p.estimated) {
        next = Math.max(i + 1, next)
        while (fixes[next]?.estimated) next++
        if (p.t - lastFix?.t < 5 * minute || fixes[next]?.t - p.t < 5 * minute) continue
      } else {
        lastFix = p
      }
      while (flight < flights.length && flights[flight][1] < p.t) flight++
      p.flight = flight < flights.length && flights[flight][0] <= p.t
      if (points.length >= 2 && spike(points.at(-2), points.at(-1), p)) {
        points.pop()
        removed++
      }
      points.push(p)
    }
    if (points.length < 2) {
      throw new Error('No usable journey found. Choose a Timeline JSON with at least two dated locations.')
    }
    return {points, skipped, removed, reduced, activities, pathYears: [...pathYears]}
  }
  return {consume,finish}
}

// Use one consistent estimate for all formats, including missing spans.
export function buildRoute(samples) {
  if (samples.length < 2) throw new Error('Too few locations. Choose a longer date range.')
  let km = 0
  const days = new Set()
  const points = samples.map((p, i) => {
    days.add(p.day)
    const prev = samples[i - 1]
    const d = prev ? distance(prev, p) : 0
    km += d
    const gap = !!prev && (p.afterTrim || p.estimated || prev.estimated || d > 80 ||
      p.t - prev.t > 90 * minute || d * 3_600_000 > 1250 * (p.t - prev.t))
    return {...p, km, gap}
  })
  if (km < 0.001) throw new Error('No movement found. Choose a longer date range.')
  return {points, km, days: days.size}
}

// Filter before recomputing distance and framing. Mark new links across hidden
// points explicitly so they can never be mistaken for an observed GPS path.
export function trimEnds(samples) {
  if(!samples.length)return []
  const first=samples[0],last=samples.at(-1)
  const visible=[]
  let hidden=false
  for(const p of samples){
    if(distance(p,first)<=1||distance(p,last)<=1){hidden=true;continue}
    visible.push(hidden&&visible.length?{...p,afterTrim:true}:p)
    hidden=false
  }
  return visible
}

// Only selected samples and motion totals go to the local renderer. Exclude account
// data, place identifiers, private extra fields and any trimmed observations.
export function selectedTimeline(samples,activities,period){
  const first=samples[0],last=samples.at(-1)
  const offset=Math.round((Date.parse(first.day)-first.t)/60000)
  const zone=first.zone??Math.max(-840,Math.min(840,offset))
  const year=Number(first.day.slice(0,4)),lastYear=Number(last.day.slice(0,4))
  const annual=/^\d{4}$/.test(period)
  const start=annual?Date.UTC(year,0,1)-zone*60000:first.t
  const end=annual?Date.UTC(year+1,0,1)-zone*60000:last.t
  const iso=t=>new Date(t).toISOString()
  const semanticSegments=[{timelinePath:samples.map(p=>({
    point:p.lat.toFixed(7)+', '+p.lon.toFixed(7),time:iso(p.t)
  }))}]
  let km=0
  for(const [a,b,d,type] of activities){
    const left=Math.max(start,a),right=Math.min(end,b)
    if(left>=right)continue
    const amount=d*(right-left)/(b-a)
    km+=amount
    semanticSegments.push({startTime:iso(left),endTime:iso(right),
      activity:{distanceMeters:1000*amount,topCandidate:{type:type==='FLYING'||type==='IN_TRAIN'?type:''}}})
  }
  return {timeline:{semanticSegments},year,lastYear,offset:zone,km}
}
