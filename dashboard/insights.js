const el = id => document.getElementById(id)
const names = ['Satellite', 'Midnight', 'Paper', 'Terrain', 'Atlas', 'Trails']
const number = n => n.toLocaleString()
let key, data, events, pending

function add(parent, tag, text, cls) {
  const child = document.createElement(tag)
  if (text !== undefined) child.textContent = text
  if (cls) child.className = cls
  parent.append(child)
  return child
}
function reset(id) {
  const node = el(id)
  node.replaceChildren()
  return node
}
function group(parent, heading, items, field, unit = '') {
  const counts = new Map()
  for (const item of items) {
    const label = item[field]
    if (label !== undefined) counts.set(label, (counts.get(label) || 0) + item.total)
  }
  const box = add(parent, 'div', undefined, 'group')
  add(box, 'h3', heading)
  const max = Math.max(1, ...counts.values())
  if (!counts.size) add(box, 'small', 'No observations yet')
  for (const [label, count] of [...counts].sort((a,b) => b[1] - a[1])) {
    const line = add(box, 'div', undefined, 'row')
    line.style.setProperty('--width', (100 * count / max) + '%')
    add(line, 'span', String(label).replaceAll('_',' ') + unit)
    add(line, 'b', number(count))
  }
}
function renderStyles() {
  const source = el('source').value
  const rows = events.filter(e => !source || e.source === source)
  const body = reset('styles')
  names.forEach((name, index) => {
    const set = rows.filter(e => e.style === name.toLowerCase())
    const sum = (event, outcome, kind) => set.reduce((n,e) => n + (e.event === event &&
      (!outcome || outcome === e.outcome) && (!kind || kind === e.kind) ? e.total : 0), 0)
    const tr = add(body, 'tr')
    const label = add(add(tr,'td'), 'div', undefined, 'style')
    add(label,'i').style.backgroundPositionX = index * 20 + '%'
    add(label,'span',name)
    for (const n of [sum('style_view'), sum('export_start'), sum('export_end','success','clip'),
      sum('export_end','success','full'), sum('export_end','error'), sum('export_end','cancel')]) add(tr,'td',number(n))
  })
  const render = reset('render')
  const outcomes = rows.filter(e => e.event === 'export_end')
  group(render,'Export results',outcomes,'outcome')
  group(render,'Failure stage',outcomes.filter(e => e.outcome === 'error'),'stage')
  group(render,'Render time · upper bounds',outcomes.filter(e => e.outcome === 'success'),'elapsed_seconds',' s')
}
function render() {
  events = data.events.map(row => ({ ...JSON.parse(row.properties), event: row.event, total: row.total }))
  el('asof').textContent = 'Since ' + data.since + ' UTC · Updated ' + new Date().toLocaleTimeString() + ' · Usage stats cover opt-ins only'
  const seconds = data.visits ? Math.round(data.seconds / data.visits) : null
  const counters = reset('numbers')
  for (const [name,value] of [
    ['Visitors',number(data.visitors)], ['Returning',number(data.returning)], ['Visits',number(data.visits)],
    ['Avg. time in tab',seconds === null ? '—' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'],
    ['Visitor → film',data.visitors ? (100 * data.converted / data.visitors).toFixed(1) + '%' : '—'],
    ['Subscribers · current',number(data.subscribers)]
  ]) {
    const cell = add(counters,'div')
    add(cell,'small',name)
    add(cell,'strong',value)
  }
  renderStyles()
  const chart = reset('chart')
  const max = Math.max(...data.views.map(e => e.views),1)
  for (let i=0; i<data.days; i++) {
    const day = new Date(Date.parse(data.since) + 86400000 * i).toISOString().slice(0,10)
    const views = data.views.find(r => r.day === day)?.views || 0
    const bar = add(chart,'div')
    bar.title = day + ' · ' + number(views) + ' views'
    bar.style.height = views ? Math.max(11, views * 100 / max) + '%' : '2px'
    if (views) add(bar,'span',number(views))
    else bar.style.background = '#354039'
  }
  const dates = reset('dates')
  add(dates, 'div',data.since)
  add(dates, 'div',number(data.views.reduce((n,r) => n+r.views,0)) + ' total views')
  const body = reset('steps')
  const stages = ['Visit','Journey started','Data added','Editor ready','Map viewed','Full export started','Film exported']
  stages.forEach((name,i) => {
    const tr = add(body,'tr')
    add(tr,'td',name)
    add(tr,'td',number(data.steps.reduce((n,r)=>n+(r.step>=i?r.total:0),0)))
    add(tr,'td',i===6?'—':number(data.steps.find(r=>r.step===i)?.total||0))
  })
  const audience = reset('audience')
  const visits = events.filter(e=>e.event==='visit')
  for (const [label, field] of [['Country','country'],['Channel','channel'],['Device','device'],['Browser','browser'],['Operating system','os'],['Encoding API','encoder']]) group(audience,label,visits,field)
  const activity = reset('activity')
  const byEvent = name => events.filter(e=>e.event===name)
  group(activity,'Editor by source',byEvent('studio_ready'),'source')
  group(activity,'Import and export issues & recovery',byEvent('reliability'),'reason')
  group(activity,'Photos per batch · upper bound',byEvent('photo_scan'),'photo_count')
  group(activity,'Missing GPS · up to %',byEvent('photo_scan'),'gps_missing_pct')
  group(activity,'Unreadable photos · up to %',byEvent('photo_scan'),'unreadable_pct')
  group(activity,'Export resolution',byEvent('export_start'),'quality')
  group(activity,'Feature use',byEvent('feature_use'),'feature')
  group(activity,'Save clicks',byEvent('save_click'),'kind')
  group(activity,'Share results',byEvent('share_action'),'outcome')
  group(activity,'Import results',byEvent('import_end'),'outcome')
  group(activity,'Import time',byEvent('import_end'),'elapsed_seconds',' s')
  group(activity,'Preview preparation',byEvent('preview_ready'),'elapsed_seconds',' s')
  group(activity,'Output size',byEvent('export_end'),'size_mb',' MB')
  group(activity,'Format',byEvent('export_start'),'format')
  group(activity,'Container',byEvent('export_end'),'container')
  group(activity,'Length',byEvent('export_start'),'seconds',' s')
  group(activity,'Frame rate',byEvent('export_start'),'fps',' fps')
  group(activity,'With music',byEvent('export_start'),'music')
  group(activity,'All events',events,'event')
}
function lock() {
  pending?.abort()
  key = data = events = undefined
  el('key').value = ''
  for (const id of ['numbers','chart','dates','steps','styles','render','audience','activity']) reset(id)
  el('report').hidden = el('lock').hidden = true
  el('login').hidden = false
  el('message').textContent = ''
}
async function load() {
  pending?.abort()
  const task = pending = new AbortController()
  el('message').textContent = 'Reading daily counts…'
  try {
    const result = await fetch('/api/report?days=' + el('period').value, {
      headers: { Authorization: 'Bearer ' + key }, credentials: 'omit', redirect: 'error', cache: 'no-store', signal: task.signal
    })
    if (!result.ok) {
      lock()
      el('message').textContent = result.status === 401 ? 'Check your dashboard key.' : 'Report unavailable. Try again later.'
      return
    }
    const report = await result.json()
    if (task.signal.aborted) return
    data = report
    render()
    el('login').hidden = true
    el('message').textContent = ''
    el('report').hidden = el('lock').hidden = false
  } catch {
    if (task.signal.aborted) return
    lock()
    el('message').textContent = 'Could not load the report. Check your connection.'
  }
}
el('login').onsubmit = e => {
  e.preventDefault()
  key = el('key').value.trim()
  el('key').value = ''
  load()
}
el('lock').onclick = lock
el('period').onchange = el('refresh').onclick = load
el('source').onchange = renderStyles
window.addEventListener('pagehide',lock)
