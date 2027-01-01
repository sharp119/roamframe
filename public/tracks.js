// GPS files are read locally. Retain only coordinates and the recorded clock.
export function trackRows(text,format) {
  if (format === 'csv') {
    const lines = text.trim().split(/\r?\n/)
    const fields = line => line.split(',').map(v=>v.trim().replace(/^"|"$/g,''))
    const header = fields(lines.shift().toLowerCase())
    const lat = header.findIndex(v=>/^(lat|latitude)$/.test(v))
    const lon = header.findIndex(v=>/^(lon|lng|longitude)$/.test(v))
    const time = header.findIndex(v=>/^(time|timestamp|date|datetime)$/.test(v))
    if (lat<0 || lon<0) throw new Error('CSV needs latitude and longitude columns. Use an optional ISO timestamp column.')
    return lines.filter(line=>line.trim()).map(line=>{
      const values = fields(line)
      return [values[lat],values[lon],values[time]]
    })
  }
  if (/<!DOCTYPE/i.test(text)) throw new Error('Use a plain GPX or KML export.')
  const xml = new DOMParser().parseFromString(text,'application/xml')
  const find = (node,name) => Array.from(node.getElementsByTagNameNS('*',name))
  if (find(xml,'parsererror').length) throw new Error('Could not read this track file.')
  if (format === 'gpx') {
    for (const tag of ['trkpt','rtept','wpt']) {
      const nodes = find(xml,tag)
      if (nodes.length) return nodes.map(n=>[n.getAttribute('lat'),n.getAttribute('lon'),find(n,'time')[0]?.textContent])
    }
  }
  const rows = []
  for (const node of find(xml,'Track')) {
    const times = find(node,'when')
    find(node,'coord').forEach((p,i)=>{
      const [lon,lat] = p.textContent.trim().split(/\s+/)
      rows.push([lat,lon,times[i]?.textContent])
    })
  }
  if (!rows.length) for (const node of find(xml,'coordinates')) {
    const time = find(node.closest('Placemark') || node,'when')[0]?.textContent
    for (const pair of node.textContent.trim().split(/\s+/)) {
      const [lon,lat] = pair.split(',')
      rows.push([lat,lon,time])
    }
  }
  return rows
}

export function trackData(rows,day) {
  if (rows.length > 100000) throw new Error('Split the track into files of up to 100,000 points.')
  const points = []
  let skipped = 0
  for (const [a,b,time] of rows) {
    const lat = Number(a), lon = Number(b)
    const value = (time || day || '').trim()
    const date = value.slice(0,10)
    const zone = /([+-])(\d\d):?(\d\d)$/.exec(value)
    const offset = zone ? (zone[1]==='-' ? -1 : 1)*(Number(zone[2])*60+Number(zone[3])) : 0
    const estimated = value.length === 10
    const t = estimated ? Date.parse(date)+43200000+points.length :
      Date.parse(value + (zone || /Z$/i.test(value) ? '' : 'Z'))
    if (!a?.trim() || !b?.trim() || !(Math.abs(lat)<=85.05 && Math.abs(lon)<=180) ||
        !Number.isFinite(t) || date<'1900-01-01' || Math.abs(offset)>840 ||
        new Date(t+offset*60000).toISOString().slice(0,10)!==date) { skipped++; continue }
    points.push({lat,lon,t,zone:offset,day:date,estimated,flight:false,track:true})
  }
  if (points.length<2) throw new Error('Choose a track with at least two valid points and ISO dates.')
  return {points:points.sort((a,b)=>a.t-b.t),activities:[],skipped,track:true}
}
