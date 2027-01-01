// A project stores observations and editable stops separately. Thumbnails and
// original files live only in the open tab and are never part of the download.
import { distance, MAX_POINTS } from './route.js'

export const travelModes = { walk:'Walk', bike:'Bike', road:'Road', rail:'Train', flight:'Flight', boat:'Boat' }

export function validJourneyDate(value) {
  if (typeof value !== 'string' || !/^(19|[2-9]\d)\d\d-\d\d(-\d\d)?$/.test(value)) return false
  const date = value.length === 7 ? value + '-01' : value
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date
}

function checkCoordinates(p) {
  if (!Number.isFinite(p.lat) || Math.abs(p.lat) > 90 || !Number.isFinite(p.lon) || Math.abs(p.lon) > 180) {
    throw new Error('Check the location in your project.')
  }
}

export function mergeTimeline(previous, next) {
  if (!previous) return next
  const byTime = new Map(previous.points.map(p => [p.t, p]))
  for (const p of next.points) if (!byTime.has(p.t) || byTime.get(p.t).estimated) byTime.set(p.t,p)
  if (byTime.size > MAX_POINTS) throw new Error('Try a smaller Timeline export.')
  const acts = new Map()
  for (const a of [...previous.activities, ...next.activities]) acts.set(a[0] + '/' + a[1], a)
  return { points:[...byTime.values()].sort((a,b) => a.t - b.t), activities:[...acts.values()] }
}

export function journeyData(project) {
  const { google, stops } = project
  const points = [...(google?.points || [])]
  if (points.length + stops.length > MAX_POINTS) throw new Error('Choose a smaller collection of locations.')
  // Noon is an internal ordering anchor only. Preserve insertion order for
  // undated-within-day stops. Never infer duration or speed from this clock.
  for (const stop of stops) {
    checkCoordinates(stop)
    if (!validJourneyDate(stop.day)) throw new Error('Check the date of your stop.')
    const monthOnly = stop.day.length === 7
    const day = monthOnly ? stop.day + '-01' : stop.day
    const start = Date.parse(day)
    const t = Number.isFinite(stop.time) && stop.time >= start && stop.time < start + 86400000
      ? stop.time : start + 43200000
    points.push({t,day,monthOnly,lat:stop.lat,lon:stop.lon,zone:0,estimated:true,
      source:stop.source,stopId:stop.id,mode:stop.mode || '',flight:stop.mode === 'flight',name:stop.name || ''})
  }
  points.sort((a,b) => a.t - b.t)
  // Keep co-timed stops separate for the film planner, without modifying inputs.
  for (let i=1; i<points.length; i++) {
    if (points[i].t <= points[i-1].t) points[i] = {...points[i], t:points[i-1].t + 1}
  }
  return {points,activities:google?.activities || [],project}
}

// Offer a reversible merge for nearby observations from different sources.
// Only compare neighboring visits, so a return to a place remains distinct.
export function overlappingStops(points) {
  const matches = new Set()
  for (let i=1; i<points.length; i++) {
    const a = points[i-1], b = points[i]
    if (a.day !== b.day || a.monthOnly || b.monthOnly || a.source === b.source || distance(a,b) > 0.3) continue
    const extra = a.source === 'photo' ? a : b.source === 'photo' ? b : a.source ? a : b
    if (extra.stopId) matches.add(extra.stopId)
  }
  return matches
}

export function packJourney(project, excluded, preferences) {
  return JSON.stringify({roamframe:1,google:project.google,stops:project.stops.map(
    ({id,lat,lon,name,day,mode,time,source}) => ({id,lat,lon,name,day,mode,time,source})
  ),excluded:[...excluded],preferences})
}

export function unpackJourney(text) {
  const invalid = () => { throw new Error('Choose a valid Roamframe project file.') }
  let raw
  try { raw = JSON.parse(text) } catch { invalid() }
  if (raw?.roamframe !== 1 || !Array.isArray(raw.stops) || !Array.isArray(raw.excluded) ||
      raw.stops.length + (raw.google?.points?.length || 0) > MAX_POINTS || raw.excluded.length > MAX_POINTS) invalid()
  let google = null
  if (raw.google) {
    if (!Array.isArray(raw.google.points) || !Array.isArray(raw.google.activities) || raw.google.activities.length > MAX_POINTS) invalid()
    const points = raw.google.points.map(p => {
      if (!p || !Number.isFinite(p.t) || !validJourneyDate(p.day) || p.day.length !== 10 ||
          !Number.isFinite(p.zone) || Math.abs(p.zone)>840 || Math.abs(p.t + p.zone*60000 - Date.parse(p.day)) >= 86400000) invalid()
      checkCoordinates(p)
      return {lat:p.lat,lon:p.lon,day:p.day,t:p.t,zone:p.zone,estimated:!!p.estimated,flight:!!p.flight,...(p.track ? {track:true} : {})}
    })
    const activities = raw.google.activities.map(a => {
      if (!Array.isArray(a) || ![a[0],a[1],a[2]].every(Number.isFinite) || a[1]<=a[0] || a[2]<0) invalid()
      return [a[0],a[1],a[2],['FLYING','IN_TRAIN'].includes(a[3]) ? a[3] : '']
    })
    google = {points,activities}
  }
  const ids = new Set()
  const stops = raw.stops.map(s => {
    if (!s || typeof s.id !== 'string' || !s.id || s.id.length>160 || ids.has(s.id) ||
        !['manual','photo'].includes(s.source) || !validJourneyDate(s.day)) invalid()
    ids.add(s.id)
    checkCoordinates(s)
    return {id:s.id,day:s.day,source:s.source,lat:s.lat,lon:s.lon,
      name:typeof s.name === 'string' ? s.name.slice(0,100) : '',time:Number.isFinite(s.time) ? s.time : null,
      mode:Object.hasOwn(travelModes,s.mode) ? s.mode : ''}
  })
  if (!stops.length && !google?.points.length) invalid()
  const prefs = raw.preferences || {}
  return {project:{google,stops,photos:[]},excluded:raw.excluded.filter(x => typeof x === 'string' && x.length < 300),
    preferences:{title:typeof prefs.title === 'string' ? prefs.title.slice(0,12) : 'Travels',
      format:prefs.format === 'tall' ? 'tall' : 'wide',duration:Number(prefs.duration),trim:!!prefs.trim}}
}
