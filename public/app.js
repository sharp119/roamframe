import { parseTimeline, buildRoute, trimEnds } from './route.js'
import { createHero } from './hero.js'
import { soundtrack } from './record.js'
import { prepareRoute, planFrames, decodeGazetteer, journeyPlaces } from './engine-plan.js'
import { unpackDemoTiles, createTileAtlas, clearTileCache } from './engine-tiles.js'
import { createFilmRenderer } from './engine-draw.js'
import { exportClientMovie } from './engine-mp4.js'
import {
  loadSavedRenders,
  saveRenderedFilm,
  deleteSavedRender,
  clearAllSavedRenders,
  formatBytes,
  formatRemainingTtl
} from './renders.js'

const $ = id => document.getElementById(id)
const all = selector => document.querySelectorAll(selector)
const show = id => { document.querySelector('dialog[open]')?.close(); $(id).showModal() }
const offline = location.protocol === 'file:'
const REPO_URL = 'https://github.com/sharp119/roamframe'
const alps = new Image()
alps.src = 'assets/alps.jpg'
const demoData = fetch('demo.json').then(r => r.json())
const ready = Promise.all([alps.decode(), demoData, ...['Space', 'Sans', 'Lora', 'Mono'].map(f => document.fonts.load('16px ' + f))])
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

let hero, flightActive = !reduceMotion, travel = 0.64
let isDemo = false
let data, playing = false, position = 0, lastFrame, playStart, source, worker, aborter, downloadURL, posterURL
let audioContext, audioBuffer, tracks = [], decoding = 0
let gazetteerPromise, demoTilesPromise, atlas, renderer, engineRoute, engineFrames
let frameCount = 0, fps = 30, previewReady = false, titleTimer, redrawQueued = false
let savedSession = null
let shelfUrls = []

const setIcon = (id, active, name) => {
  $(id).querySelector('use').setAttribute('href', active ? '#pause' : '#play')
  $(id).setAttribute('aria-label', (active ? 'Pause ' : 'Play ') + name)
}

function publicShareUrl() {
  if (location.protocol === 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname)) {
    return location.origin + location.pathname
  }
  return REPO_URL
}

async function loadGazetteer() {
  if (!gazetteerPromise) {
    gazetteerPromise = (async () => {
      const res = await fetch('assets/places.pack')
      if (!res.ok) throw new Error('Could not load offline city index.')
      const raw = await res.arrayBuffer()
      const head = new Uint8Array(raw, 0, 2)
      if (head[0] === 0x1f && head[1] === 0x8b) {
        const ds = new DecompressionStream('gzip')
        const stream = new Blob([raw]).stream().pipeThrough(ds)
        return decodeGazetteer(await new Response(stream).arrayBuffer())
      }
      return decodeGazetteer(raw)
    })().catch(err => { gazetteerPromise = null; throw err })
  }
  return gazetteerPromise
}

async function loadDemoTiles() {
  if (!demoTilesPromise) {
    demoTilesPromise = (async () => {
      const res = await fetch('assets/demo-tiles.pack')
      if (!res.ok) throw new Error('Could not load demo satellite pack.')
      return unpackDemoTiles(await res.arrayBuffer())
    })().catch(err => { demoTilesPromise = null; throw err })
  }
  return demoTilesPromise
}

ready.then(([, demo]) => {
  hero = createHero($('earth'), alps, buildRoute(parseTimeline(demo).points))
  hero(travel)
}).catch(() => errorBox('Could not load the landing map. Reload the page and try again.'))

function revokeShelfUrls() {
  for (const u of shelfUrls) URL.revokeObjectURL(u)
  shelfUrls = []
}

function updateSocialLinks() {
  const text = $('shareText').value.trim()
  const url = publicShareUrl()
  const encText = encodeURIComponent(text)
  const encUrl = encodeURIComponent(url)
  const fullMsg = encodeURIComponent(text.includes(url) ? text : `${text}\n${url}`)
  $('shareX').href = `https://x.com/intent/tweet?text=${encText}&url=${encUrl}`
  $('shareWa').href = `https://wa.me/?text=${fullMsg}`
  $('shareLi').href = `https://www.linkedin.com/sharing/share-offsite/?url=${encUrl}`
  $('shareRd').href = `https://www.reddit.com/submit?url=${encUrl}&title=${encText}`
  $('shareTg').href = `https://t.me/share/url?url=${encUrl}&text=${encText}`
}

$('shareText').oninput = updateSocialLinks
$('shareLi').onclick = () => { navigator.clipboard?.writeText($('shareText').value).catch(() => {}) }

$('copyCaption').onclick = async () => {
  const label = $('copyCaption').querySelector('span')
  const url = publicShareUrl()
  const raw = $('shareText').value.trim()
  const payload = raw.includes(url) ? raw : `${raw}\n${url}`
  try {
    await navigator.clipboard.writeText(payload)
    label.textContent = 'Copied ✓'
  } catch {
    $('shareText').select()
    label.textContent = 'Selected'
  }
  setTimeout(() => { label.textContent = 'Copy caption' }, 1800)
}

function openShareCardDialog({
  videoBlob,
  posterBlob = null,
  filename,
  title,
  year = '',
  kmText = '',
  daysText = '',
  spec = '',
  kind = 'Full film',
  subtitle = ''
}) {
  $('busyBox').hidden = true
  $('shareCard').hidden = false
  $('closeModal').hidden = false

  if (downloadURL) URL.revokeObjectURL(downloadURL)
  if (posterURL) { URL.revokeObjectURL(posterURL); posterURL = null }
  downloadURL = URL.createObjectURL(videoBlob)

  $('cardTitle').textContent = `${(title || 'Travels').toUpperCase()}${year ? ' · ' + year : ''}`
  $('cardSpec').textContent = `${spec} · 1080p`
  $('cardMetrics').textContent = [kmText, daysText, formatBytes(videoBlob.size)].filter(Boolean).join('  ·  ')
  $('cardBadge').textContent = kind === '5s HD preview' ? '5-Second HD Clip Ready' : '1080p Film Ready'
  $('shareHeading').textContent = `${title || 'Your'} travel film`
  $('shareSub').textContent = subtitle || 'Saved privately in Recent renders (24h). Download your MP4 or share across platforms.'

  $('movie').src = downloadURL
  $('movie').play().catch(() => {})

  const dl = $('download')
  dl.href = downloadURL
  dl.download = filename
  dl.querySelector('span').textContent = `Download MP4 (${formatBytes(videoBlob.size)})`

  const posterBtn = $('posterBtn')
  if (posterBlob) {
    posterURL = URL.createObjectURL(posterBlob)
    posterBtn.hidden = false
    posterBtn.onclick = () => {
      const a = document.createElement('a')
      a.href = posterURL
      a.download = filename.replace(/\.(mp4|webm)$/i, '_Poster.png')
      a.click()
    }
  } else {
    posterBtn.hidden = true
    posterBtn.onclick = null
  }

  const tripStats = kmText && daysText ? ` — ${kmText} across ${daysText} in motion` : ''
  const yearLabel = year ? `${year} ` : ''
  $('shareText').value = `My ${yearLabel}travel film${tripStats} 🧭✨ Rendered 100% privately in-browser with #Roamframe #YearInMotion`
  updateSocialLinks()

  const files = [new File([videoBlob], filename, { type: videoBlob.type })]
  if (navigator.canShare?.({ files })) {
    $('share').hidden = false
    $('share').onclick = () => navigator.share({
      files,
      title: `${title || 'My'} travel film`,
      text: $('shareText').value
    }).catch(() => {})
  } else {
    $('share').hidden = true
    $('share').onclick = null
  }

  if (!$('status').open) show('status')
}

async function renderSavedShelf() {
  const items = await loadSavedRenders()
  revokeShelfUrls()
  const list = $('renderList')
  list.replaceChildren()
  $('renders').hidden = items.length === 0
  if (!items.length) return

  const now = Date.now()
  for (const item of items) {
    const card = document.createElement('article')
    card.className = 'renderCard'

    const thumbBtn = document.createElement('button')
    thumbBtn.type = 'button'
    thumbBtn.className = 'renderThumb'
    thumbBtn.setAttribute('aria-label', `Open Share Card for ${item.title} (${item.kind})`)
    if (item.thumbBlob) {
      const tUrl = URL.createObjectURL(item.thumbBlob)
      shelfUrls.push(tUrl)
      const img = document.createElement('img')
      img.src = tUrl
      img.alt = ''
      thumbBtn.append(img)
    }
    const badge = document.createElement('span')
    badge.className = 'renderBadge'
    badge.textContent = item.kind
    const playBadge = document.createElement('span')
    playBadge.className = 'renderPlay'
    playBadge.innerHTML = '<svg viewBox="0 0 24 24"><use href="#play"/></svg>'
    thumbBtn.append(badge, playBadge)

    const openSaved = () => openShareCardDialog({
      videoBlob: item.videoBlob,
      posterBlob: item.posterBlob,
      filename: item.filename,
      title: item.title,
      year: item.year,
      kmText: item.kmText,
      daysText: item.daysText,
      spec: item.spec,
      kind: item.kind,
      subtitle: `Saved locally (${formatRemainingTtl(item.expiresAt)}) · Download or share anytime.`
    })
    thumbBtn.onclick = openSaved

    const body = document.createElement('div')
    body.className = 'renderBody'

    const titleRow = document.createElement('div')
    titleRow.className = 'renderTitle'
    const strong = document.createElement('strong')
    strong.textContent = item.title
    const ttl = document.createElement('span')
    ttl.className = 'renderMeta'
    ttl.textContent = formatRemainingTtl(item.expiresAt, now)
    titleRow.append(strong, ttl)

    const meta = document.createElement('div')
    meta.className = 'renderMeta'
    meta.textContent = [item.spec, item.kmText, formatBytes(item.sizeBytes)].filter(Boolean).join('  ·  ')

    const actions = document.createElement('div')
    actions.className = 'renderActions'

    const shareCardBtn = document.createElement('button')
    shareCardBtn.type = 'button'
    shareCardBtn.className = 'outline'
    shareCardBtn.innerHTML = '<svg viewBox="0 0 24 24"><use href="#shareIcon"/></svg><span>Share Card</span>'
    shareCardBtn.onclick = openSaved

    const vUrl = URL.createObjectURL(item.videoBlob)
    shelfUrls.push(vUrl)
    const saveLink = document.createElement('a')
    saveLink.className = 'primary'
    saveLink.href = vUrl
    saveLink.download = item.filename
    saveLink.innerHTML = '<svg viewBox="0 0 24 24"><use href="#downloadIcon"/></svg><span>Save MP4</span>'

    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'renderDelete'
    delBtn.setAttribute('aria-label', `Remove ${item.title}`)
    delBtn.textContent = '×'
    delBtn.onclick = async () => {
      await deleteSavedRender(item.id)
      await renderSavedShelf()
    }

    actions.append(shareCardBtn, saveLink, delBtn)
    body.append(titleRow, meta, actions)
    card.append(thumbBtn, body)
    list.append(card)
  }
}

$('clearRenders').onclick = async () => {
  await clearAllSavedRenders()
  await renderSavedShelf()
}
renderSavedShelf()
setInterval(renderSavedShelf, 5 * 60 * 1000)

async function captureRenderAssets(filmRenderer, thumbFrameIdx) {
  let thumbBlob = null, posterBlob = null
  try {
    const full = document.createElement('canvas')
    filmRenderer.renderFrame(full, thumbFrameIdx)
    const thumb = document.createElement('canvas')
    thumb.width = 480
    thumb.height = 270
    const tctx = thumb.getContext('2d')
    tctx.fillStyle = '#040c12'
    tctx.fillRect(0, 0, 480, 270)
    const scale = Math.max(480 / full.width, 270 / full.height)
    const dw = full.width * scale, dh = full.height * scale
    tctx.drawImage(full, (480 - dw) * 0.5, (270 - dh) * 0.5, dw, dh)
    thumbBlob = await new Promise(resolve => thumb.toBlob(resolve, 'image/jpeg', 0.85))

    // Render final full-route pullback frame as a crisp 1080p PNG Share Poster
    filmRenderer.renderFrame(full, filmRenderer.totalFrames - 1)
    posterBlob = await new Promise(resolve => full.toBlob(resolve, 'image/png'))
  } catch {
    // Non-fatal if canvas export restricted
  }
  return { thumbBlob, posterBlob }
}

function flight(active) {
  flightActive = active
  setIcon('flight', active, 'journey')
}
flight(flightActive)
$('flight').onclick = () => flight(!flightActive)
$('scrub').oninput = () => {
  flight(false)
  travel = +$('scrub').value / 1000
  hero?.(travel)
}
window.onresize = () => hero?.(travel)
for (const b of all('[data-open]')) b.onclick = () => show(b.dataset.open)
for (const b of all('.close')) b.onclick = () => b.closest('dialog').close()

function device(id) {
  for (const button of all('#devices button')) {
    button.setAttribute('aria-pressed', button.value === id)
    $(button.value).hidden = button.value !== id
  }
}
device(/Android/i.test(navigator.userAgent) ? 'android' : /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'ios' : 'desktop')
for (const b of all('#devices button')) b.onclick = () => device(b.value)

function status(title, message, busy = false) {
  $('shareCard').hidden = true
  $('busyBox').hidden = false
  $('closeModal').hidden = busy
  $('heading').textContent = title
  $('message').textContent = message
  $('cancel').textContent = busy ? 'Cancel' : 'Close'
  $('progress').hidden = !busy
  $('progress').removeAttribute('value')
  if (!$('status').open) show('status')
}
function errorBox(message) { status('Something went wrong', message, false) }

function cancel() {
  worker?.terminate(); worker = null
  aborter?.abort()
  $('status').close()
}
$('cancel').onclick = cancel
$('closeModal').onclick = () => $('status').close()
$('status').oncancel = e => {
  if (aborter) cancel()
  else { e.preventDefault(); $('status').close() }
}
$('status').onclose = () => {
  $('movie').pause(); $('movie').removeAttribute('src'); $('movie').load()
  if (downloadURL) { URL.revokeObjectURL(downloadURL); downloadURL = null }
  if (posterURL) { URL.revokeObjectURL(posterURL); posterURL = null }
  $('share').onclick = null; $('posterBtn').onclick = null; $('download').removeAttribute('href')
}

function resetAudio() {
  decoding++; audioBuffer = null; tracks = []
  $('mix').hidden = $('library').hidden = true
  $('search').value = ''; $('track').replaceChildren(); $('audioStatus').textContent = ''
  $('sound').textContent = 'Off'
  audioContext?.close(); audioContext = null
}

function snapshotCurrentSession() {
  if (!data) return
  savedSession = {
    data,
    isDemo,
    atlas,
    period: $('period').value,
    month: $('month').value,
    from: $('from').value,
    to: $('to').value,
    format: $('format').value,
    duration: $('duration').value,
    title: $('title').value,
    trim: $('trim').checked,
    position
  }
  const btn = $('resume')
  btn.textContent = `Resume “${savedSession.title || 'Travels'}” →`
  btn.hidden = false
}

function leaveEditorToHome(pushHistory = true) {
  snapshotCurrentSession()
  pause(false); resetAudio(); previewReady = false
  clearTimeout(titleTimer)
  data = renderer = engineRoute = engineFrames = null
  $('preview').hidden = true
  $('editor').hidden = true; $('landing').hidden = $('strip').hidden = false
  for (const id of ['period', 'month', 'stats', 'rangeHint', 'detail', 'empty', 'cacheStatus']) $(id).replaceChildren()
  if (pushHistory && location.hash === '#editor') {
    history.replaceState(null, '', location.pathname + location.search)
  }
  hero?.(travel)
  window.scrollTo(0, 0)
}

$('home').onclick = $('back').onclick = () => leaveEditorToHome(true)

$('resume').onclick = async () => {
  if (!savedSession) return
  await loadProject(savedSession.data, savedSession.isDemo, savedSession)
}

window.addEventListener('popstate', () => {
  const openDialog = document.querySelector('dialog[open]')
  if (openDialog && !aborter) {
    openDialog.close()
    if (!$('editor').hidden) history.pushState({ editor: true }, '', '#editor')
    return
  }
  if (!$('editor').hidden) {
    leaveEditorToHome(false)
  } else if (location.hash === '#editor' && savedSession) {
    loadProject(savedSession.data, savedSession.isDemo, savedSession)
  }
})

$('clearCache').onclick = async () => {
  try {
    await clearTileCache()
    atlas = null
    $('cacheStatus').textContent = 'Cached satellite tiles cleared from this browser.'
  } catch {
    $('cacheStatus').textContent = 'Could not clear browser cache.'
  }
}

for (const b of all('.import')) b.onclick = () => { b.closest('dialog')?.close(); $('file').click() }
$('file').onchange = () => {
  const file = $('file').files[0]; $('file').value = ''
  if (file) openFile(file)
}
for (const b of all('.demo')) b.onclick = async () => {
  b.closest('dialog')?.close()
  try {
    status('Opening demo trip', 'Loading offline Alps satellite mosaic and city index…', true)
    const [demo, demoTiles] = await Promise.all([demoData, loadDemoTiles(), loadGazetteer()])
    atlas = createTileAtlas({ demoTiles })
    await loadProject(parseTimeline(demo), true)
    $('status').close()
  } catch (e) {
    errorBox(e.message || 'Could not load the demo.')
  }
}

window.ondragover = e => {
  e.preventDefault()
  if (!document.querySelector('dialog[open]') && e.dataTransfer.types.includes('Files')) $('drop').hidden = false
}
window.ondragleave = e => { if (!e.relatedTarget) $('drop').hidden = true }
window.ondrop = e => {
  e.preventDefault(); $('drop').hidden = true
  if (e.dataTransfer.files.length && !document.querySelector('dialog[open]')) openFile(e.dataTransfer.files[0])
}

function openFile(file) {
  pause(false)
  if (!/\.(json|zip)$/i.test(file.name)) return errorBox('Choose a .json or .zip Timeline export.')
  if (!file.size || file.size > 150 * 1024 ** 2) return errorBox('Use a nonempty JSON or ZIP file up to 150 MB.')
  status('Reading your Timeline', 'Checking dates and locations privately in your browser…', true)
  try {
    worker = new Worker('worker.js', { type: 'module' })
    worker.onerror = () => { worker?.terminate(); worker = null; errorBox('The file could not be processed. Try a smaller export or another browser.') }
    worker.onmessage = async e => {
      worker?.terminate(); worker = null
      if (e.data.error) return errorBox(e.data.error)
      try {
        await loadGazetteer()
        $('status').close()
        await loadProject(e.data, false)
      } catch (err) {
        errorBox(err.message || 'Could not open this journey.')
      }
    }
    worker.postMessage(file)
  } catch {
    errorBox('This browser cannot read the file locally. Try a modern Chrome, Safari, Edge or Firefox browser.')
  }
}

async function loadProject(input, demo, restore = null) {
  await ready
  document.querySelector('dialog[open]')?.close()
  if (!demo && !restore) {
    const ok = await new Promise(resolve => {
      const dialog = $('permission')
      dialog.returnValue = ''
      $('proceed').onclick = () => dialog.close('yes')
      dialog.onclose = () => resolve(dialog.returnValue === 'yes')
      show('permission')
    })
    if (!ok) return
    atlas = createTileAtlas()
  } else if (restore?.atlas) {
    atlas = restore.atlas
  }
  pause(false); resetAudio(); data = input; isDemo = demo
  const india = !demo && data.points.filter(p => p.lat > 6 && p.lat < 38 && p.lon > 68 && p.lon < 98).length > data.points.length * 0.9
  const months = [...new Set(data.points.map(p => p.day.slice(0, 7)))].sort().reverse()
  const years = [...new Set(months.map(m => m.slice(0, 4)))]
  $('month').replaceChildren(...months.map(m => new Option(m, m)))
  $('period').replaceChildren(...years.map(y => new Option(y, y)), new Option('Specific month', 'month'), new Option('Custom dates', 'custom'), new Option('All history', 'all'))
  const days = data.points.reduce(([a, b], p) => [p.day < a ? p.day : a, p.day > b ? p.day : b], ['9999-12-31', ''])
  $('rangeHint').textContent = days.join(' – ')

  if (restore) {
    $('period').value = restore.period
    $('month').value = restore.month
    $('from').value = restore.from
    $('to').value = restore.to
    $('format').value = restore.format
    $('duration').value = restore.duration
    $('title').value = restore.title
    $('trim').checked = restore.trim
  } else {
    $('format').value = 'wide'
    $('duration').value = demo ? '30' : '180'
    $('trim').checked = false
    $('from').value = days[0]; $('to').value = days[1]
    $('title').value = demo ? 'Alps' : india ? 'India' : 'Travels'
  }

  $('editor').hidden = false; $('strip').hidden = $('landing').hidden = true
  $('source').textContent = demo ? 'Demo trip' : 'Your Timeline'
  if (location.hash !== '#editor') history.pushState({ editor: true }, '', '#editor')
  await refreshRoute(restore?.position ?? null)
  window.scrollTo(0, 0)
}

function scheduleRedraw() {
  if (redrawQueued || playing || !renderer) return
  redrawQueued = true
  requestAnimationFrame(() => {
    redrawQueued = false
    if (renderer && !playing) renderer.renderFrame($('preview'), position, scheduleRedraw)
  })
}

function renderStatsBento(kmVal, estimated, daysCount, pointsCount) {
  const box = $('stats')
  box.replaceChildren()
  const items = [
    ['Distance', (estimated ? '≈ ' : '') + kmVal.toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' km'],
    ['Recorded days', daysCount.toLocaleString() + (daysCount === 1 ? ' day' : ' days')],
    ['GPS points', pointsCount.toLocaleString()]
  ]
  for (const [label, val] of items) {
    const tile = document.createElement('div')
    tile.className = 'statTile'
    const s = document.createElement('span')
    s.textContent = label
    const b = document.createElement('strong')
    b.textContent = val
    tile.append(s, b)
    box.append(tile)
  }
}

async function refreshRoute(initialFrame = null) {
  pause(false); previewReady = false
  clearTimeout(titleTimer)
  const period = $('period').value
  $('custom').hidden = period !== 'custom'; $('monthBox').hidden = period !== 'month'
  renderer = engineRoute = engineFrames = null
  $('preview').hidden = true
  $('loading').hidden = false; $('retry').hidden = true
  $('stats').replaceChildren()
  $('detail').textContent = $('resolution').textContent = ''
  try {
    const from = $('from').value, to = $('to').value
    if (period === 'custom' && (!from || !to || from > to)) throw new Error('Choose a valid start and end date.')
    let samples = data.points.filter(({ day }) => period === 'all' || (period === 'custom' ? day >= from && day <= to : day.startsWith(period === 'month' ? $('month').value : period)))
    const observed = samples.filter(p => !p.estimated)
    if (observed.length >= 2) samples = observed
    if ($('trim').checked) {
      samples = trimEnds(samples)
      if (samples.length < 2) throw new Error('Too little movement remains after hiding the ends. Extend the dates or turn off trimming.')
    }
    buildRoute(samples)
    const opt = settings()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,11}$/.test(opt.title)) throw new Error('Enter a short title with 1–12 Latin letters or digits.')

    $('empty').textContent = 'Planning camera and offline city labels…'
    const gaz = await loadGazetteer()
    const portrait = opt.format === 'tall'
    fps = portrait ? 60 : 30
    engineRoute = prepareRoute(samples, $('trim').checked ? [] : data.activities, period)
    const places = journeyPlaces(engineRoute, gaz)
    engineFrames = planFrames(engineRoute, portrait, opt.duration, fps)
    atlas ??= createTileAtlas(isDemo ? { demoTiles: await loadDemoTiles() } : {})
    renderer = createFilmRenderer({
      route: engineRoute,
      frames: engineFrames,
      places,
      portrait,
      fps,
      title: opt.title,
      mode: isDemo ? 'cached' : 'satellite',
      atlas
    })

    frameCount = renderer.totalFrames
    $('seek').max = frameCount - 1
    position = initialFrame !== null ? Math.min(frameCount - 1, Math.max(0, initialFrame)) : Math.round((frameCount - 1) * 0.36)
    $('preview').className = opt.format
    $('spec').textContent = (portrait ? '1080 × 1920' : '1920 × 1080') + '  ·  ' + fps + ' fps  ·  H.264 MP4'
    renderStatsBento(engineRoute.totalKm, engineRoute.estimated, engineRoute.days, samples.length)
    $('detail').textContent = 'Opening on a highlight. Drag the timeline or press play in instant Full HD.'
    sync()

    renderer.renderFrame($('preview'), position, scheduleRedraw)
    $('loading').hidden = true
    $('preview').hidden = false
    $('resolution').textContent = '1080p · Live HD'
    previewReady = true
    snapshotCurrentSession()
  } catch (e) {
    renderer = null
    $('spec').textContent = ''
    $('empty').textContent = e.message
    $('retry').hidden = false
  }
  checkCodec()
}

function settings() {
  return {
    duration: Number($('duration').value),
    format: $('format').value,
    title: $('title').value.trim(),
    offset: Math.min(Math.max(0, Number($('offset').value)), Math.max(0, (audioBuffer?.duration || 0) - 0.01)),
    fade: $('fade').checked,
    volume: Number($('volume').value) / 100
  }
}

function sync() {
  const seek = $('seek')
  seek.value = position
  const pct = frameCount > 1 ? (position / (frameCount - 1)) * 100 : 0
  seek.style.setProperty('--played', pct.toFixed(2) + '%')
  $('elapsed').textContent = (position / fps).toFixed(1) + ' / ' + frameCount / fps + ' s'
}

function pause(redraw = true) {
  source?.stop(); source = null; playing = false
  setIcon('playback', false, 'preview')
  if (redraw && previewReady && renderer) renderer.renderFrame($('preview'), position, scheduleRedraw)
}

function play() {
  if (!previewReady || !renderer) return
  if (position >= frameCount - 1) position = 0
  if (audioBuffer) {
    audioContext.resume()
    source = soundtrack(audioContext, audioBuffer, settings(), position / fps, audioContext.destination)
  }
  $('detail').textContent = 'Playing live 1080p preview on this device.'
  playing = true
  lastFrame = performance.now()
  playStart = lastFrame - (position * 1000) / fps
  setIcon('playback', true, 'preview')
}

$('retry').onclick = () => refreshRoute()
$('restart').onclick = () => { pause(false); position = 0; sync(); play() }
$('playback').onclick = () => (playing ? pause() : play())
$('seek').oninput = () => {
  pause(false)
  position = Number($('seek').value)
  sync()
  if (renderer) renderer.renderFrame($('preview'), position, scheduleRedraw)
}
for (const id of ['period', 'month', 'from', 'to', 'trim', 'duration']) $(id).onchange = () => refreshRoute()
$('format').onchange = () => {
  if (!isDemo) $('duration').value = $('format').value === 'tall' ? '90' : '180'
  refreshRoute()
}
$('title').oninput = () => {
  pause(false); previewReady = false; checkCodec()
  clearTimeout(titleTimer); titleTimer = setTimeout(() => refreshRoute(), 300)
}
for (const id of ['volume', 'fade', 'offset']) $(id).oninput = () => pause()
document.onvisibilitychange = () => { if (document.hidden && playing) pause() }

function animate(now) {
  requestAnimationFrame(animate)
  const elapsed = Math.max(0, now - (lastFrame || 0))
  if (playing && renderer) {
    lastFrame = now
    const nextPos = Math.min(frameCount - 1, Math.floor(((now - playStart) * fps) / 1000))
    if (nextPos !== position) {
      position = nextPos
      sync()
      renderer.renderFrame($('preview'), position, scheduleRedraw)
    }
    if (position === frameCount - 1) pause()
  } else if (hero && flightActive && !$('landing').hidden && !document.querySelector('dialog[open]')) {
    if (elapsed < 32) return
    lastFrame = now
    travel = (travel + Math.min(elapsed, 100) / 40000) % 1
    hero(travel)
  }
}
requestAnimationFrame(animate)

function checkCodec() {
  const hasCodec = typeof VideoEncoder !== 'undefined' || typeof MediaRecorder !== 'undefined'
  $('playback').disabled = $('restart').disabled = $('seek').disabled = !previewReady
  $('export').disabled = $('clip').disabled = !renderer || !previewReady || !hasCodec || (!!$('track').value && !audioBuffer)
  $('codec').textContent = typeof VideoEncoder !== 'undefined'
    ? 'Hardware WebCodecs H.264 · 100% on-device'
    : hasCodec
      ? 'Rendered privately in your browser'
      : 'Use Chrome, Safari, Edge or Firefox to export MP4'
}

function trackList(selected) {
  const search = $('search').value.toLowerCase()
  $('track').replaceChildren(new Option('No music', ''))
  for (const [i, file] of tracks.entries()) {
    if (file.name.toLowerCase().includes(search) || selected === String(i)) $('track').add(new Option(file.name, String(i)))
  }
  $('track').value = selected
}
$('search').oninput = () => trackList($('track').value)
$('audioFiles').onchange = () => {
  const files = Array.from($('audioFiles').files)
  $('audioFiles').value = ''
  if (!files.length) return
  if (files.length + tracks.length > 30 || files.some(f => !f.size || f.size > 30 * 1024 ** 2)) {
    return errorBox('Choose up to 30 tracks, each under 30 MB and not empty.')
  }
  const first = tracks.length
  tracks.push(...files)
  $('library').hidden = false; $('search').value = ''
  trackList(String(first))
  chooseTrack()
}
$('track').onchange = chooseTrack
$('remove').onclick = () => {
  tracks.splice(Number($('track').value), 1)
  trackList(''); chooseTrack()
  $('library').hidden = !tracks.length
}

async function chooseTrack() {
  const request = ++decoding
  pause(); audioBuffer = null
  $('offset').value = 0; $('mix').hidden = true; $('sound').textContent = 'Off'
  const id = $('track').value
  checkCodec()
  if (!id) { $('audioStatus').textContent = ''; return }
  $('audioStatus').textContent = 'Reading audio…'
  try {
    audioContext ??= new AudioContext()
    const buffer = await audioContext.decodeAudioData(await tracks[id].arrayBuffer())
    if (request !== decoding) return
    if (buffer.duration > 900) throw new Error()
    audioBuffer = buffer
    $('offset').max = Math.floor((buffer.duration - 0.01) * 10) / 10
    $('mix').hidden = false; $('sound').textContent = 'On'
    $('audioStatus').textContent = Math.round(buffer.duration) + ' s · Press play to hear your mix.'
  } catch {
    if (request !== decoding) return
    $('track').value = ''
    $('audioStatus').textContent = 'Could not open that track. Try an MP3 or WAV under 15 minutes.'
  }
  checkCodec()
}

$('clip').onclick = () => exportFilm(true)
$('export').onclick = () => exportFilm(false)

async function exportFilm(clip) {
  if (!renderer || aborter) return
  pause(false)
  const job = aborter = new AbortController()
  const opt = settings()
  const portrait = opt.format === 'tall'
  const activeRenderer = renderer
  const activeRoute = engineRoute
  const clipPos = position
  try {
    status(clip ? 'Rendering 5-second HD clip' : 'Rendering your 1080p film', 'Preparing satellite maps…', true)
    const blob = await exportClientMovie({
      renderer: activeRenderer,
      atlas,
      frames: engineFrames,
      portrait,
      mode: isDemo ? 'cached' : 'satellite',
      fps,
      clipFrame: clip ? clipPos : null,
      audioBuffer,
      options: opt,
      signal: job.signal,
      onStatus: (_phase, text, progress) => {
        $('message').textContent = text
        if (progress === null) $('progress').removeAttribute('value')
        else $('progress').value = progress
      }
    })
    if (job.signal.aborted) return
    const ext = blob.type.includes('webm') ? 'webm' : 'mp4'
    const safeTitle = opt.title.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'Roamframe'
    const formatTag = portrait ? 'Vertical' : 'Wide'
    const name = clip ? `${safeTitle}_${formatTag}_5s.${ext}` : `${safeTitle}_${formatTag}.${ext}`
    const thumbFrame = clip ? Math.min(activeRenderer.totalFrames - 1, clipPos + Math.round(fps * 2.5)) : Math.round((activeRenderer.totalFrames - 1) * 0.65)
    const { thumbBlob, posterBlob } = await captureRenderAssets(activeRenderer, thumbFrame)
    const durationLabel = clip ? '5s' : (opt.duration >= 60 && opt.duration % 60 === 0 ? `${opt.duration / 60}m` : `${opt.duration}s`)
    const specText = `${portrait ? '9:16' : '16:9'} · ${durationLabel}`
    const kmText = activeRoute ? `${activeRoute.totalKm.toLocaleString('en-US', { maximumFractionDigits: 1 })} km` : ''
    const daysText = activeRoute ? `${activeRoute.days} ${activeRoute.days === 1 ? 'day' : 'days'}` : ''
    const yearText = activeRoute ? (activeRoute.year !== activeRoute.lastYear ? `${activeRoute.year}–${activeRoute.lastYear}` : String(activeRoute.year)) : ''

    await saveRenderedFilm({
      title: opt.title,
      year: yearText,
      kmText,
      daysText,
      filename: name,
      kind: clip ? '5s HD preview' : 'Full film',
      spec: specText,
      thumbBlob,
      posterBlob,
      videoBlob: blob
    })
    await renderSavedShelf()

    openShareCardDialog({
      videoBlob: blob,
      posterBlob,
      filename: name,
      title: opt.title,
      year: yearText,
      kmText,
      daysText,
      spec: specText,
      kind: clip ? '5s HD preview' : 'Full film',
      subtitle: 'Saved locally in Recent renders (24h). Download your MP4 or share across platforms.'
    })
  } catch (error) {
    if (error.name !== 'AbortError') errorBox(error.message || 'Rendering failed. Try a shorter date range.')
  } finally {
    aborter = null
  }
}

async function post(action, body = {}) {
  const response = await fetch('/api/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}
function checkLink() {
  if (!/^#remove=[a-f0-9]{64}$/.test(location.hash)) return
  $('confirm').hidden = false
  $('removalStatus').textContent = 'Remove this address from the local list.'
  show('removal')
}
if (!offline && ['127.0.0.1', 'localhost'].includes(location.hostname)) {
  post('visit').then(({ visits }) => {
    $('visits').lastElementChild.textContent = visits.toLocaleString() + (visits === 1 ? ' visit' : ' visits')
    $('visits').hidden = $('signup').hidden = false
  }).catch(() => {})
  $('subscribe').onsubmit = async e => {
    e.preventDefault()
    const button = e.currentTarget.querySelector('button')
    button.disabled = true
    try {
      const { token } = await post('subscribe', { email: $('email').value, consent: $('consent').checked, website: $('website').value })
      $('subStatus').textContent = token ? 'Saved locally. Keep the removal link below.' : 'If already subscribed, use your original removal link.'
      if (token) {
        $('unsub').hidden = false
        $('unsub').href = '#remove=' + token
      }
      $('subscribe').reset()
    } catch (error) { $('subStatus').textContent = error.message }
    finally { button.disabled = false }
  }
  window.addEventListener('hashchange', checkLink)
  checkLink()
  $('removal').onclose = () => history.replaceState(null, '', location.pathname)
  $('confirm').onclick = async () => {
    try {
      await post('unsubscribe', { token: location.hash.slice(8) })
      $('confirm').hidden = $('unsub').hidden = true
      $('removalStatus').textContent = 'Unsubscribed. This link can now be discarded.'
      $('subStatus').textContent = ''
    } catch (error) { $('removalStatus').textContent = error.message }
  }
}
