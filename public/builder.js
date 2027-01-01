import {trackRows, trackData} from './tracks.js'
import {draftSlot} from './drafts.js'
import { editStop } from './stop-editor.js'
import { scanPhotos, photoStops, reviewPhotos, mobilePhotos, uniquePhotos } from './photos.js'
import { journeyData, mergeTimeline, packJourney, unpackJourney, overlappingStops, travelModes } from './journey.js'

const el = id => document.getElementById(id)
const emptyProject = () => ({google:null,photos:[],stops:[]})
const newId = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2)
const leafKey = stop => stop.source + ':' + stop.id

function actions(title, note, choices) {
  el('actionTitle').textContent = title
  el('actionDate').textContent = note
  const box = el('actionList')
  box.replaceChildren()
  for (const [label, callback] of choices) {
    const button = document.createElement('button')
    button.textContent = label
    button.onclick = () => {
      el('stopActions').close()
      callback()
    }
    box.append(button)
  }
  el('stopActions').showModal()
}

// Photo previews stay in memory. Rebuild groups after corrections, carrying
// travel modes across changes to the first photo of each visit.
function regroup(project, photos) {
  const fixed = project.stops.filter(s => !s.photoIds)
  const modeByPhoto = new Map()
  for (const stop of project.stops) {
    if (stop.mode && stop.photoIds) for (const id of stop.photoIds) modeByPhoto.set(id,stop.mode)
  }
  const visits = photoStops(photos)
  for (const visit of visits) visit.mode = modeByPhoto.get(visit.id) || ''
  return {...project,photos,stops:[...fixed,...visits]}
}

export function createBuilder({current, apply, loadPlaces, readTimeline, statusBox, fail, refresh, count, track, setIncluded}) {
  let undo = [], redo = [], scan
  let stopsByKey = new Map()
  let draftTimer, generation = 0
  const draftChoice = el('autosave')
  const draftInfo = el('draftStatus')
  function checkDraft() {
    draftSlot('check').then(found => { el('draftOptions').hidden = !found }).catch(()=>{})
  }
  checkDraft()
  setInterval(checkDraft,60000)
  async function deleteDraft() {
    generation++
    clearTimeout(draftTimer)
    await draftSlot('delete')
    draftChoice.checked = false
    el('draftOptions').hidden = true
    draftInfo.textContent = 'Draft deleted from this browser.'
  }
  function saveDraft(immediate = false) {
    if (!draftChoice.checked) return
    clearTimeout(draftTimer)
    const version = ++generation
    const save = async () => {
      draftTimer = null
      const state = current()
      if (!state.project || version !== generation) return
      try {
        if (!state.points.length) {
          await draftSlot('delete')
          draftInfo.textContent = 'Add a dated location to save a draft.'
          el('draftOptions').hidden = true
          return
        }
        const text = packJourney(state.project,state.excluded,state.prefs)
        await draftSlot('save',text)
        if (version !== generation) return
        el('draftOptions').hidden = false
        draftInfo.textContent = 'Saved here for 24h. Uncheck to delete. Incomplete photos and audio are omitted.'
      } catch {
        draftInfo.textContent = 'Could not save changes. Download a project from ••• instead.'
      }
    }
    if (immediate) save()
    else draftTimer = setTimeout(save,500)
  }
  draftChoice.onchange = attempt(async () => {
    if (!draftChoice.checked) return deleteDraft()
    if (!el('draftOptions').hidden && !confirm('Replace the previous draft on this device?')) {
      draftChoice.checked = false
      return
    }
    saveDraft(true)
  })
  el('deleteDraft').onclick = attempt(deleteDraft)
  el('recover').onclick = attempt(async () => {
    const text = await draftSlot('load')
    if (!text) { checkDraft(); throw new Error('This draft expired.') }
    const {project,excluded,preferences} = unpackJourney(text)
    await update(project,new Set(excluded),preferences)
    if (current().project === project) {
      draftChoice.checked = true
      saveDraft()
      track('reliability',{reason:'draft_recovered'})
    }
  })
  for (const id of ['title','duration','seconds','format','trim']) el(id).addEventListener('input',()=>saveDraft())
  document.addEventListener('visibilitychange',()=>{ if (document.hidden && draftTimer) saveDraft(true) })
  function remember() {
    const state = current()
    if (!state.project) return
    undo.push(state)
    if (undo.length > 20) undo.shift()
    redo = []
  }
  async function update(project, excluded = current().excluded, prefs) {
    const input = journeyData(project)
    const previous = current()
    if (previous.project) remember()
    else { undo = []; redo = [] }
    await apply(input,excluded,prefs)
  }
  function attempt(task) {
    return async () => {
      try { await task() }
      catch (e) { if (e.name !== 'AbortError') fail(e.message || 'Could not update your journey.') }
    }
  }
  function restore(from,to) {
    if (!from.length) return
    to.push(current())
    const state = from.pop()
    return apply(journeyData(state.project),state.excluded,state.prefs)
  }
  el('undoEdit').onclick = attempt(() => restore(undo,redo))
  el('redoEdit').onclick = attempt(() => restore(redo,undo))
  el('sourceFilter').onchange = () => refresh()

  async function edit(initial,options) {
    return editStop(initial,{gazetteer:await loadPlaces(),...options})
  }
  async function addStop() {
    const {project,points} = current()
    const result = await edit({day:project?.stops.at(-1)?.day || ''},{first:!points.length})
    if (!result) return
    const start = project || emptyProject()
    await update({...start,stops:[...start.stops,{...result,id:newId(),source:'manual'}]})
    count('manual')
  }
  el('addStop').onclick = attempt(addStop)

  function openStop(leaf) {
    const {project,points,excluded} = current()
    const stop = stopsByKey.get(leaf.id)
    const initial = stop || {day:leaf.day,lat:leaf.lat,lon:leaf.lon,name:leaf.sub}
    const first = points[0]?.stopId === stop?.id && !!stop
    const choices = [['Edit stop',attempt(async () => {
      const detail = await edit(initial,{first,title:'Edit stop'})
      if (!detail) return
      if (!stop) {
        // Replacing an imported group hides the original observations. They
        // remain recoverable by undo or by ticking the original group.
        excluded.add(leaf.id)
        await update({...project,stops:[...project.stops,{...detail,id:newId(),source:'manual'}]},excluded)
      } else if (stop.photoIds) {
        const ids = new Set(stop.photoIds)
        const photos = project.photos.map(p => ids.has(p.id) ? {...p,...detail,time:p.day === detail.day ? p.time : null} : p)
        const next = detail.day.length === 7 ? null : regroup(project,photos)
        if (next) {
          next.stops = next.stops.map(s => s.photoIds?.some(id => ids.has(id)) ? {...s,mode:detail.mode} : s)
          await update(next)
        } else {
          const kept = project.photos.map(p => ids.has(p.id) ? {...p,excluded:true} : p)
          const revised = regroup(project,kept)
          await update({...revised,stops:[...revised.stops,{...detail,id:newId(),source:'manual'}]})
        }
      } else {
        const stops = project.stops.map(s => s === stop ? {...s,...detail} : s)
        await update({...project,stops})
      }
    })]]
    if (stop) {
      const {stops} = project
      const index = stops.indexOf(stop)
      if (!stop.photoIds) {
        choices.push(['Duplicate stop',attempt(async () => {
          const result = await edit(stop,{title:'Duplicate stop'})
          if (result) await update({...project,stops:[...stops,{...result,id:newId(),source:'manual'}]})
        })])
        for (const offset of [-1,1]) {
          const near = stops.findLastIndex((s,i) => offset < 0 && i<index && s.day===stop.day && !s.time)
          const j = offset < 0 ? near : stops.findIndex((s,i) => i>index && s.day===stop.day && !s.time)
          if (j<0 || stop.time) continue
          choices.push([offset<0?'Move earlier':'Move later',attempt(async () => {
            const moved = stops.slice()
            moved[index] = stops[j]
            moved[j] = stop
            await update({...project,stops:moved})
          })])
        }
      }
      choices.push(['Remove stop',attempt(async () => {
        if (stop.photoIds) {
          const ids = new Set(stop.photoIds)
          await update(regroup(project,project.photos.map(p => ids.has(p.id) ? {...p,excluded:true} : p)))
        } else await update({...project,stops:stops.filter(s => s!==stop)})
      })])
    } else choices.push(['Hide original visit',() => setIncluded([leaf.id],false)])
    actions(leaf.sub,leaf.dayLabel + (stop ? '' : ' · Editing replaces this visit with a manual stop. You can undo this.'),choices)
  }

  async function importPhotos(files) {
    if (!files.length) return
    const max = mobilePhotos ? 2000 : 10000
    if (files.length > max) {
      track('reliability',{reason:'photo_limit'})
      throw new Error('Choose up to ' + max + ' photos at once. Add the rest in batches.')
    }
    if ((files.length >= max / 2 || files.some(f => f.size > (mobilePhotos ? 50 : 100) * 1024 ** 2)) &&
        !confirm('This is a large selection. Smaller batches use less memory. Continue with all ' + files.length + ' photos?')) return
    const job = scan = new AbortController()
    statusBox('Reading photo details','Reading dates and GPS on this device…',true)
    try {
      await new Promise(resolve => setTimeout(resolve,30))
      const records = await scanPhotos(files,{signal:job.signal,onProgress:(n,total) => {
        el('message').textContent = n + ' of ' + total + ' photos checked on this device'
        el('progress').value = n/total
      }})
      if (job.signal.aborted) return
      const project = current().project || emptyProject()
      el('message').textContent = 'Checking for identical photos…'
      const fresh = await uniquePhotos(project.photos,records,job.signal)
      if (job.signal.aborted) return
      const duplicates = records.length - fresh.length
      const missing = records.filter(r => !Number.isFinite(r.lat)).length
      const unreadable = records.filter(r => r.unreadable).length
      const percent = n => Math.ceil(n * 100 / records.length)
      track('photo_scan',{photos:records.length,missing:percent(missing),unsupported:percent(unreadable)})
      if (!fresh.length) return statusBox('Already added','All selected photos are already in this journey.')
      const next = regroup(project,[...project.photos,...fresh])
      el('status').close()
      await update(next)
      const summary = el('importInfo')
      summary.hidden = false
      const undated = records.filter(r => !r.day).length
      summary.textContent = [fresh.length+' added',duplicates && duplicates+' duplicates skipped',
        missing && missing+' without GPS',undated && undated+' without dates',
        unreadable && unreadable+' unreadable'].filter(Boolean).join(' · ')
      count('photos')
      if (!photoStops(fresh).length) showPhotos()
    } finally { scan = null }
  }
  function showPhotos() {
    const {project} = current()
    reviewPhotos(project.photos,{
      edit:initial => edit(initial,{photo:true}),
      onChange:photos => attempt(() => update(regroup(current().project,photos)))()
    })
  }
  el('photoSummary').onclick = showPhotos
  async function google(input) {
    const project = current().project || emptyProject()
    await update({...project,google:mergeTimeline(project.google,input)})
    if (current().project?.google && !input.track) count('google')
  }
  function choose() {
    const adding = !!current().project
    el('createTitle').textContent = adding ? 'Add to your journey' : 'Create your timeline'
    el('createNote').textContent = adding ? 'New stops join your existing timeline.' : 'Start with one source. You can add more later.'
    el('openProject').hidden = adding
    el('create').showModal()
  }
  for (const button of document.querySelectorAll('.import')) button.onclick = () => {
    button.closest('dialog')?.close()
    choose()
  }
  for (const button of document.querySelectorAll('[data-method]')) button.onclick = attempt(async () => {
    button.closest('dialog')?.close()
    if (button.dataset.method === 'manual') return addStop()
    if (button.dataset.method === 'photos') {
      el('pickerStatus').textContent = 'Dates and locations stay on this device. You can fix missing details after import.'
      return el('photoPicker').showModal()
    }
    el('file').click()
  })
  el('openProject').onclick = () => { el('create').close(); el('projectInput').click() }
  async function openFiles(files) {
    const file = files[0]
    if (!file) return
    if (files.length > 1 && files.some(f => /\.(roamframe|json|zip|gpx|kml|csv)$/i.test(f.name))) {
      throw new Error('Choose one project or Timeline export at a time. Add photos separately with + Add.')
    }
    if (/\.roamframe$/i.test(file.name)) {
      if (current().project) throw new Error('Go Home to open another saved project.')
      if (file.size > 150 * 1024**2) throw new Error('Choose a project under 150 MB.')
      const {project,excluded,preferences} = unpackJourney(await file.text())
      await update(project,new Set(excluded),preferences)
    } else if (/\.(gpx|kml|csv)$/i.test(file.name)) {
      if (file.size > 10 * 1024 ** 2) throw new Error('Choose a track under 10 MB.')
      const format = file.name.split('.').pop().toLowerCase()
      track('import_start',{file_type:format,bytes:file.size})
      try {
        const rows = trackRows(await file.text(),format)
        let day
        if (rows.some(row => !row[2])) {
          day = prompt('Some points have no time. Enter the trip date (YYYY-MM-DD) to keep them in file order.')
          if (day === null) return
          if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error('Enter a date like 2026-01-01.')
        }
        const input = trackData(rows,day)
        await google(input)
        el('importInfo').hidden = false
        el('importInfo').textContent = input.points.length+' track points · '+input.skipped+' skipped'
        track('import_end',{outcome:'success',stage:'parse',points:input.points.length})
      } catch(error) {
        track('reliability',{reason:'track_error'})
        track('import_end',{outcome:'error',stage:'parse'})
        throw error
      }
    } else if (/\.(json|zip)$/i.test(file.name)) {
      readTimeline(file)
    } else await importPhotos(files)
  }
  for (const id of ['file','photoInput','photoFiles','projectInput']) {
    const input = el(id)
    const photo = id.startsWith('photo')
    let polling, handled
    const stopPolling = () => clearInterval(polling)
    const empty = () => {
      stopPolling()
      if (photo) el('pickerStatus').textContent = 'No photos received. Choose again or try Browse files.'
    }
    const receive = attempt(async () => {
      const files = Array.from(input.files || [])
      if (!files.length) return empty()
      if (handled === input.files) return
      handled = input.files
      stopPolling()
      if (photo) el('photoPicker').close()
      await openFiles(files)
    })
    input.onclick = () => {
      input.value = ''
      handled = null
      if (!photo) return
      el('pickerStatus').textContent = 'Waiting for photos from your device… If the picker closed without importing, try Browse files.'
      // WebKit may populate files before notifying the page. Never read twice.
      stopPolling()
      const start = Date.now()
      polling = setInterval(()=>{
        if (input.files?.length) receive()
        else if (Date.now()-start > 60000) empty()
      },500)
    }
    if (photo) {
      el('photoPicker').addEventListener('close',stopPolling)
      input.oninput = receive
    }
    input.oncancel = empty
    input.onchange = receive
  }
  el('projectMenu').onclick = () => {
    const state = current()
    actions('Save your journey','The project includes dates, locations and hidden stops. Keep it private. Photos, incomplete entries and audio stay out of the file.',[
      ['Download project',() => {
        const blob = new Blob([packJourney(state.project,state.excluded,state.prefs)],{type:'application/json'})
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = 'Journey.roamframe'
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href),5000)
      }]
    ])
  }
  function syncTools() {
    const {project,points,excluded} = current()
    saveDraft()
    el('journeyTools').hidden = el('projectMenu').hidden = !project
    el('addSource').textContent = project ? '+ Add' : 'Create your own'
    el('undoEdit').disabled = !undo.length
    el('redoEdit').disabled = !redo.length
    el('projectMenu').disabled = !points.length
    stopsByKey = new Map()
    const filter = el('sourceFilter')
    const previous = filter.value
    filter.replaceChildren(new Option('All sources','all'))
    if (!project) return
    const sources = new Set()
    if (project.google) sources.add('google')
    for (const s of project.stops) {
      sources.add(s.source)
      stopsByKey.set(leafKey(s),s)
    }
    for (const key of sources) filter.add(new Option(({google:'Timeline & tracks',manual:'Manual stops',photo:'Photos'})[key],key))
    filter.hidden = sources.size<2
    if (sources.has(previous) && !filter.hidden) filter.value = previous
    const {photos} = project
    const mapped = photos.filter(p => !p.excluded && p.day && Number.isFinite(p.lat) && Number.isFinite(p.lon)).length
    const active = photos.filter(p => !p.excluded).length
    const missing = active - mapped
    el('photoSummary').hidden = !photos.length
    el('photoSummary').textContent = photos.length + (photos.length === 1 ? ' photo · ' : ' photos · ') + mapped + ' mapped · ' + missing + ' incomplete' + (active < photos.length ? ' · ' + (photos.length - active) + ' excluded' : '') + ' · Review →'
    const duplicates = overlappingStops(points)
    const keys = project.stops.filter(s => duplicates.has(s.id) && !excluded.has(leafKey(s))).map(leafKey)
    el('overlap').hidden = !keys.length
    el('overlap').textContent = 'Review possible duplicates (' + keys.length + ')'
    el('overlap').onclick = () => actions('Nearby stops','These stops overlap another source within 300 m on the same day. You can restore hidden stops at any time.',[
      ['Hide overlaps',() => setIncluded(keys,false)],['Keep both',() => { el('overlap').hidden = true }]
    ])
  }
  function renderStopList(container,leaves,match) {
    const fragment = document.createDocumentFragment()
    const {excluded} = current()
    for (const leaf of leaves) {
      if (!match(leaf)) continue
      const stop = stopsByKey.get(leaf.id)
      if (!stop) continue
      const row = document.createElement('div')
      row.className = 'stopRow'
      if (!stop.photoIds && !Number.isFinite(stop.time)) {
        row.draggable = true
        row.title = 'Drag to reorder stops on the same day'
        row.ondragstart = event => {
          event.stopPropagation()
          event.dataTransfer.setData('application/x-roamframe-stop',leaf.id)
        }
        row.ondragover = event => { event.preventDefault(); event.stopPropagation() }
        row.ondrop = event => {
          event.preventDefault()
          event.stopPropagation()
          el('drop').hidden = true
          const moved = stopsByKey.get(event.dataTransfer.getData('application/x-roamframe-stop'))
          if (!moved || moved === stop) return
          if (moved.day !== stop.day) return fail('Edit the date to move a stop to a different day.')
          const project = current().project
          const stops = project.stops.filter(s=>s!==moved)
          stops.splice(project.stops.indexOf(stop),0,moved)
          attempt(()=>update({...project,stops}))()
        }
      }
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.checked = !excluded.has(leaf.id)
      box.setAttribute('aria-label','Include '+leaf.sub+' '+leaf.dayLabel)
      box.onchange = () => setIncluded([leaf.id],box.checked)
      const button = document.createElement('button')
      const label = document.createElement('span')
      const title = document.createElement('strong')
      title.textContent = leaf.sub
      const note = document.createElement('small')
      note.textContent = [leaf.dayLabel,travelModes[stop.mode],stop.photoIds ? stop.photoIds.length + (stop.photoIds.length === 1 ? ' photo' : ' photos') : ''].filter(Boolean).join(' · ')
      label.append(title,note)
      button.append(label)
      button.onclick = () => openStop(leaf)
      row.append(box,button)
      fragment.append(row)
    }
    if (!fragment.childNodes.length) container.textContent = 'No matching stops.'
    else container.append(fragment)
  }
  return {google,syncTools,openStop,renderStopList,remember,drop:files => attempt(() => openFiles(files))(),cancel:()=>scan?.abort(),
    clear:() => { saveDraft(true); draftChoice.checked = false
      draftInfo.textContent = 'Includes locations and hidden stops. No photos or music.'
      undo = []; redo = []; stopsByKey.clear(); el('importInfo').hidden = true; el('photoInput').value = el('photoFiles').value = '' }}
}
