import { createBuilder } from './builder.js'
import { parseTimeline, buildRoute, trimEnds } from './route.js'
import { createMetrics } from './metrics.js'
import { createHero } from './hero.js'
import { soundtrack } from './record.js'
import { frameRange, prepareRoute, planFrames, decodeGazetteer, journeyPlaces } from './engine-plan.js'
import {
  buildJourneyHierarchy,
  filmStops,
  filterCuratedPoints,
  filterCuratedActivities,
  computeTravelAnalytics
} from './engine-analytics.js'
import {
  MONTH_PALETTE,
  drawAnalyticsMap,
  generateAnalyticsPngBlob,
  generateAnalyticsPdfBlob
} from './engine-report.js'
import { unpackDemoTiles, createTileAtlas, clearTileCache } from './engine-tiles.js'
import { createStyledAtlas, routeConnections } from './map-styles.js'
import { createFilmRenderer } from './engine-draw.js'
import { exportClientMovie, selectH264Config } from './engine-mp4.js'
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
alps.src = 'assets/alps.jpg?v=2016'
const demoData = fetch('demo.json').then(r => r.json())
const ready = Promise.all([alps.decode(), demoData, ...['Space', 'Sans', 'Lora', 'Mono'].map(f => document.fonts.load('16px ' + f))])
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches

let hero, flightActive = !reduceMotion, travel = 0.64
let isDemo = false
const projectSource = () => isDemo ? 'demo' : currentAnalytics?.source || 'import'
const hosted = Boolean(document.querySelector('meta[name="roamframe-cloudflare"]'))
const metrics = createMetrics({
  location, navigator, hosted, page: document,
  storage: (() => { try { return window.localStorage } catch {} })(),
  preview(event, properties) {
    const log = $('metricsLog')
    log.textContent = [...log.textContent.split(' · ').filter(Boolean), event + (properties.style ? ' / ' + properties.style : '')].slice(-16).join(' · ')
  }
})
const track = metrics.track
if (metrics.available) {
  $('metricsChoice').hidden = $('metricsLink').hidden = false
  if (metrics.dryRun) {
    $('metricsOptIn').nextSibling.textContent = 'Preview stats until reload'
    $('metricsInfo').textContent = 'Local test only. The last 16 event names appear here. No usage events are sent.'
    $('metricsLog').hidden = false
  }
  const choice = $('metricsOptIn')
  function updateStats(value, restore = false) {
    $('metricsLog').textContent = ''
    choice.checked = value === true
    $('askStats').hidden = metrics.dryRun || value !== undefined
    $('metricsLink').hidden = !$('askStats').hidden
    metrics.consent(choice.checked, restore)
    $('metricsLink').firstElementChild.textContent = 'Usage stats · ' + (choice.checked ? 'On' : 'Off')
    if (choice.checked) requestAnimationFrame(recordVisibleStyle)
  }
  choice.onchange = () => updateStats(choice.checked)
  $('allowStats').onclick = () => updateStats(true)
  $('skipStats').onclick = () => updateStats(false)
  updateStats(metrics.readChoice()?.allowed, true)
  window.addEventListener('storage', event => {
    if (event.key === 'roamframe.stats.v2' || event.key === null) updateStats(metrics.readChoice()?.allowed, true)
  })
}
let importStarted
let data, playing = false, position = 0, lastFrame, playStart, source, worker, aborter, downloadURL, posterURL
let audioContext, audioBuffer, tracks = [], decoding = 0
let gazetteerPromise, demoTilesPromise, atlas, renderer, engineRoute, engineFrames
let mapStyle = 'satellite', satelliteAtlas, filmPlan, previewVersion = 0
const mapMode = () => mapStyle === 'satellite' ? (isDemo ? 'cached' : 'satellite') : 'styled'
const styleName = () => mapStyle[0].toUpperCase() + mapStyle.slice(1)
let frameCount = 0, fps = 30, previewReady = false, titleTimer, redrawQueued = false
let savedSession = null
let shelfUrls = []

// Step 1 Curation & Analytics state
let activeStep = 'curate' // 'curate' | 'studio'
let treeMode = 'month'    // 'month' | 'place'
let windowSamples = []
let currentHierarchy = null
let currentAnalytics = null
let excludedLeaves = new Set()
let expandedNodes = new Set()
let studioDirty = true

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
      const res = await fetch('assets/demo-tiles.pack?v=2016')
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


$('copyCaption').onclick = async () => {
  const label = $('copyCaption').querySelector('span')
  const url = publicShareUrl()
  const raw = $('shareText').value.trim()
  const payload = raw.includes(url) ? raw : `${raw}\n${url}`
  try {
    await navigator.clipboard.writeText(payload)
    track('share_action', { action: 'copy', outcome: 'success' })
    label.textContent = 'Copied ✓'
  } catch {
    track('share_action', { action: 'copy', outcome: 'error' })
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
  subtitle = '',
  origin = 'shelf'
}) {
  $('busyBox').hidden = true
  $('shareCard').hidden = false
  $('closeModal').hidden = false

  if (downloadURL) URL.revokeObjectURL(downloadURL)
  if (posterURL) { URL.revokeObjectURL(posterURL); posterURL = null }
  downloadURL = URL.createObjectURL(videoBlob)

  const format = videoBlob.type.includes('webm') ? 'WebM' : 'MP4'
  $('cardTitle').textContent = `${(title || 'Travels').toUpperCase()}${year ? ' · ' + year : ''}`
  $('cardSpec').textContent = spec
  $('cardMetrics').textContent = [kmText, daysText, formatBytes(videoBlob.size)].filter(Boolean).join('  ·  ')
  $('cardBadge').textContent = kind === '5s HD preview' ? '5-second clip ready' : 'Film ready'
  $('shareHeading').textContent = title || 'Your film'
  $('shareSub').textContent = subtitle || 'Download a copy to keep.'

  if (origin === 'shelf') track('feature_use', { source: origin, feature: 'reopen' })
  $('movie').src = downloadURL
  $('movie').play().catch(() => {})

  const dl = $('download')
  dl.href = downloadURL
  dl.download = filename
  dl.onclick = () => track('save_click', { source: origin, kind: kind === '5s HD preview' ? 'clip' : 'full' })
  dl.querySelector('span').textContent = `Download ${format} (${formatBytes(videoBlob.size)})`

  const posterBtn = $('posterBtn')
  if (posterBlob) {
    posterURL = URL.createObjectURL(posterBlob)
    posterBtn.hidden = false
    posterBtn.onclick = () => {
      const a = document.createElement('a')
      track('save_click', { source: origin, kind: 'poster' })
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
  $('shareText').value = `My ${yearLabel}travel film${tripStats}. Made with Roamframe.`
  updateSocialLinks()

  const files = [new File([videoBlob], filename, { type: videoBlob.type })]
  if (navigator.canShare?.({ files })) {
    $('share').hidden = false
    $('share').onclick = () => navigator.share({
      files,
      title: `${title || 'My'} travel film`,
      text: $('shareText').value
    }).then(
      () => track('share_action', { action: 'native', outcome: 'success' }),
      error => track('share_action', { action: 'native', outcome: error.name === 'AbortError' ? 'cancel' : 'error' })
    )
  } else {
    $('share').hidden = true
    $('share').onclick = null
  }

  if (!$('status').open) show('status')
}

async function renderSavedShelf() {
  let items
  try {
    items = await loadSavedRenders()
  } catch {
    $('shelfStatus').textContent = 'Could not refresh saved videos. Download a copy before closing this tab.'
    $('renders').hidden = false
    return
  }
  $('shelfStatus').textContent = ''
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
      // Earlier versions used a full-trip poster for short clips.
      posterBlob: item.kind === '5s HD preview' && !item.clipPoster ? null : item.posterBlob,
      filename: item.filename,
      title: item.title,
      year: item.year,
      kmText: item.kmText,
      daysText: item.daysText,
      spec: item.spec,
      kind: item.kind,
      subtitle: item.persisted === false ? 'Only in this tab. Download before closing.' : `Saved in this browser · ${formatRemainingTtl(item.expiresAt)}`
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
    ttl.textContent = item.persisted === false ? 'This tab only' : formatRemainingTtl(item.expiresAt, now)
    titleRow.append(strong, ttl)

    const meta = document.createElement('div')
    meta.className = 'renderMeta'
    meta.textContent = [item.spec, item.kmText, formatBytes(item.sizeBytes), !item.mapStyle && item.imageryYear !== 2016 && 'Earlier imagery · check original licence'].filter(Boolean).join('  ·  ')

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
    saveLink.onclick = () => track('save_click', { source: 'shelf', kind: item.kind === '5s HD preview' ? 'clip' : 'full' })
    saveLink.innerHTML = '<svg viewBox="0 0 24 24"><use href="#downloadIcon"/></svg><span></span>'

    saveLink.querySelector('span').textContent = item.videoBlob.type.includes('webm') ? 'Save WebM' : 'Save MP4'
    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'renderDelete'
    delBtn.setAttribute('aria-label', `Remove ${item.title}`)
    delBtn.textContent = '×'
    delBtn.onclick = async () => {
      try { await deleteSavedRender(item.id) } catch { return errorBox('Could not delete this video. Please retry.') }
      await renderSavedShelf()
    }

    actions.append(shareCardBtn, saveLink, delBtn)
    body.append(titleRow, meta, actions)
    card.append(thumbBtn, body)
    list.append(card)
  }
}

$('clearRenders').onclick = async () => {
  try { await clearAllSavedRenders() } catch { return errorBox('Could not clear saved videos. Please retry.') }
  await renderSavedShelf()
}
renderSavedShelf()
setInterval(renderSavedShelf, 5 * 60 * 1000)

async function captureRenderAssets(filmRenderer, thumbFrameIdx, clip, prepare) {
  let thumbBlob = null, posterBlob = null
  try {
    const full = document.createElement('canvas')
    await prepare(thumbFrameIdx)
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

    filmRenderer.renderFrame(full, filmRenderer.totalFrames - 1)
    posterBlob = await new Promise(resolve => full.toBlob(resolve, 'image/png'))
  } catch {
    // Non-fatal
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
window.onresize = () => {
  hero?.(travel)
  if (currentAnalytics) drawOverview(currentAnalytics)
}
for (const b of all('[data-open]')) b.onclick = () => {
  if (b.dataset.open === 'guide') track('guide_open')
  show(b.dataset.open)
}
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
  $('safeRetry').hidden = true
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
  if (worker) finishImport('cancel', 'worker')
  builder.cancel()
  worker?.terminate(); worker = null
  aborter?.abort()
  $('status').close()
}
$('cancel').onclick = cancel
$('closeModal').onclick = () => $('status').close()
$('status').oncancel = e => {
  e.preventDefault()
  cancel()
}
$('status').onclose = () => {
  $('movie').oncanplay = null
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

// Step Switcher: Step 1 (Curate & Analyze) <-> Step 2 (Film Studio)
async function switchStep(step, initialFrame = null) {
  activeStep = step
  const isCurate = step === 'curate'
  if (isCurate) pause(false)

  $('stepCurate').hidden = !isCurate
  $('stepStudio').hidden = isCurate
  $('toStudio').hidden = !isCurate
  $('toCurate').hidden = isCurate
  $('addSource').hidden = !isCurate
  $('projectMenu').hidden = !isCurate || isDemo

  if (!isCurate && studioDirty && data) {
    await rebuildStudioFilm(initialFrame)
  }
}

function editJourney() {
  switchStep('curate')
  if (currentAnalytics) drawOverview(currentAnalytics)
  window.scrollTo(0, 0)
}
$('toCurate').onclick = $('openFullAnalytics').onclick = editJourney
$('toStudio').onclick = async () => {
  window.scrollTo(0, 0)
  await switchStep('studio')
  if (activeStep === 'studio' && !window.scrollY && $('mapStyles').getBoundingClientRect().bottom > innerHeight) {
    $('screen').scrollIntoView({ block: 'start' })
  }
}

// Grouping mode toggle in Step 1 (Month & Date vs. City & Sub-places)
$('groupMonth').onclick = () => {
  treeMode = 'month'
  $('groupMonth').setAttribute('aria-pressed', 'true')
  $('groupPlace').setAttribute('aria-pressed', 'false')
  renderTrees()
}
$('groupPlace').onclick = () => {
  treeMode = 'place'
  $('groupMonth').setAttribute('aria-pressed', 'false')
  $('groupPlace').setAttribute('aria-pressed', 'true')
  renderTrees()
}
$('placeSearch').oninput = () => renderTrees()

$('resetSelection').onclick = () => {
  builder.remember()
  for (const leaf of currentHierarchy?.leaves || []) excludedLeaves.delete(leaf.id)
  onSelectionChanged()
}

function checkStateForLeafIds(leafIds) {
  let included = 0
  for (const id of leafIds) if (!excludedLeaves.has(id)) included++
  if (included === 0) return { checked: false, indeterminate: false }
  if (included === leafIds.length) return { checked: true, indeterminate: false }
  return { checked: true, indeterminate: true }
}

function toggleLeafSet(leafIds, include) {
  if (!include) track('feature_use', { source: projectSource(), feature: 'exclude' })
  builder.remember()
  for (const id of leafIds) {
    if (include) excludedLeaves.delete(id)
    else excludedLeaves.add(id)
  }
  onSelectionChanged()
}

function buildTreeDom(container, query = '', compact = false) {
  container.replaceChildren()
  if (!currentHierarchy || !currentHierarchy.leaves.length) {
    const empty = document.createElement('div')
    empty.className = 'treeEmpty'
    empty.textContent = 'No dated locations in this range.'
    container.append(empty)
    return
  }

  const q = query.trim().toLowerCase()
  const matchLeaf = l => !q ||
    l.hub.toLowerCase().includes(q) ||
    l.sub.toLowerCase().includes(q) ||
    l.day.includes(q) ||
    l.dayLabel.toLowerCase().includes(q) ||
    l.monthLabel.toLowerCase().includes(q)

  if (!compact && treeMode === 'month' && currentHierarchy.leaves.every(l => l.estimated)) {
    builder.renderStopList(container,currentHierarchy.leaves,matchLeaf)
    return
  }
  let renderedGroups = 0

  if (treeMode === 'month') {
    for (const m of currentHierarchy.monthTree) {
      const matchingHubs = m.hubs
        .map(h => ({ ...h, visibleLeaves: h.leaves.filter(matchLeaf) }))
        .filter(h => h.visibleLeaves.length > 0)
      if (!matchingHubs.length) continue
      renderedGroups++

      const groupKey = `${compact ? 's:' : ''}m:${m.ym}`
      // Expand first 2 months by default or when searching
      const isOpen = !!q || expandedNodes.has(groupKey)
      const allIds = matchingHubs.flatMap(h => h.visibleLeaves.map(l => l.id))
      const st = checkStateForLeafIds(allIds)

      const wrap = document.createElement('div')
      wrap.className = 'vGroup'
      wrap.style.setProperty('--node-color', MONTH_PALETTE[m.monthIndex % 12])

      const card = document.createElement('div')
      card.className = 'vGroupCard' + (isOpen ? ' vExpanded' : '') + (!st.checked ? ' vExcluded' : '')

      const row = document.createElement('div')
      row.className = 'vRow'
      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = st.checked
      cb.indeterminate = st.indeterminate
      cb.setAttribute('aria-label', `Include ${m.label}`)
      cb.onchange = () => toggleLeafSet(allIds, cb.checked)

      const toggleBtn = document.createElement('button')
      toggleBtn.type = 'button'
      toggleBtn.className = 'vToggle'
      toggleBtn.setAttribute('aria-expanded', String(isOpen))
      const titleDiv = document.createElement('div')
      titleDiv.className = 'vTitle'
      const strong = document.createElement('strong')
      strong.textContent = m.label
      const small = document.createElement('small')
      small.textContent = `${m.hubs.length} ${m.hubs.length === 1 ? 'region' : 'regions'} · ${m.daysCount}d · ${Math.round(m.km).toLocaleString()} km`
      titleDiv.append(strong, small)
      const chev = document.createElement('span')
      chev.className = 'vChev'
      chev.textContent = '▸'
      toggleBtn.append(titleDiv, chev)

      const body = document.createElement('div')
      body.className = 'vChildren'
      body.hidden = !isOpen

      toggleBtn.onclick = () => {
        toggleBtn.setAttribute('aria-expanded', String(body.hidden))
        const openNow = !body.hidden
        body.hidden = openNow
        card.classList.toggle('vExpanded', !openNow)
        if (openNow) expandedNodes.delete(groupKey)
        else expandedNodes.add(groupKey)
      }

      for (const h of matchingHubs) {
        const hKey = `${groupKey}:h:${h.hub}`
        const hIds = h.visibleLeaves.map(l => l.id)
        const hSt = checkStateForLeafIds(hIds)
        const hOpen = !!q || expandedNodes.has(hKey) || matchingHubs.length === 1

        const subCard = document.createElement('div')
        subCard.className = 'vSubCard' + (hOpen ? ' vExpanded' : '') + (!hSt.checked ? ' vExcluded' : '')

        const hRow = document.createElement('div')
        hRow.className = 'vRow'
        const hCb = document.createElement('input')
        hCb.type = 'checkbox'
        hCb.checked = hSt.checked
        hCb.indeterminate = hSt.indeterminate
        hCb.setAttribute('aria-label', `Include ${h.hub} in ${m.label}`)
        hCb.onchange = () => toggleLeafSet(hIds, hCb.checked)

        const hBtn = document.createElement('button')
        hBtn.type = 'button'
        hBtn.className = 'vToggle'
        hBtn.setAttribute('aria-expanded', String(hOpen))
        const hTitle = document.createElement('div')
        hTitle.className = 'vTitle'
        const hStrong = document.createElement('strong')
        hStrong.textContent = h.hub
        const hSmall = document.createElement('small')
        hSmall.textContent = `${h.subCount} ${h.subCount === 1 ? 'area' : 'sub-places'} · ${h.visibleLeaves.length} ${h.visibleLeaves.length === 1 ? 'visit' : 'visits'}`
        hTitle.append(hStrong, hSmall)
        const hChev = document.createElement('span')
        hChev.className = 'vChev'
        hChev.textContent = '▸'
        hBtn.append(hTitle, hChev)

        const leavesBox = document.createElement('div')
        leavesBox.className = 'vLeaves'
        leavesBox.hidden = !hOpen

        hBtn.onclick = () => {
          hBtn.setAttribute('aria-expanded', String(leavesBox.hidden))
          const openNow = !leavesBox.hidden
          leavesBox.hidden = openNow
          subCard.classList.toggle('vExpanded', !openNow)
          if (openNow) expandedNodes.delete(hKey)
          else expandedNodes.add(hKey)
        }

        for (const leaf of h.visibleLeaves) {
          const lbl = document.createElement('label')
          const included = !excludedLeaves.has(leaf.id)
          lbl.className = 'vLeaf' + (!included ? ' vExcluded' : '')
          const lCb = document.createElement('input')
          lCb.type = 'checkbox'
          lCb.checked = included
          lCb.onchange = () => toggleLeafSet([leaf.id], lCb.checked)
          const nameSpan = document.createElement('span')
          nameSpan.className = 'vLeafName'
          nameSpan.textContent = leaf.sub
          const metaSpan = document.createElement('span')
          metaSpan.className = 'vLeafMeta'
          metaSpan.textContent = leaf.estimated ? leaf.dayLabel : `${leaf.dayLabel.slice(0, 6)} · ${leaf.startHM}`
          lbl.append(lCb, nameSpan, metaSpan)
          if (compact || isDemo) leavesBox.append(lbl)
          else {
            const wrapper = document.createElement('div')
            wrapper.className = 'leafEdit'
            const change = document.createElement('button')
            change.textContent = 'Edit'
            change.setAttribute('aria-label','Edit ' + leaf.sub + ' ' + leaf.dayLabel)
            change.onclick = () => builder.openStop(leaf)
            wrapper.append(lbl,change)
            leavesBox.append(wrapper)
          }
        }

        hRow.append(hCb, hBtn)
        subCard.append(hRow, leavesBox)
        body.append(subCard)
      }

      row.append(cb, toggleBtn)
      card.append(row, body)
      wrap.append(card)
      container.append(wrap)
    }
  } else {
    // Group by Major City / Hub -> Sub-places -> Visit Dates
    currentHierarchy.placeTree.forEach((h, idx) => {
      const matchingSubs = h.subs
        .map(s => ({ ...s, visibleLeaves: s.leaves.filter(matchLeaf) }))
        .filter(s => s.visibleLeaves.length > 0)
      if (!matchingSubs.length) return
      renderedGroups++

      const groupKey = `${compact ? 's:' : ''}p:${h.hub}`
      const isOpen = !!q || expandedNodes.has(groupKey)
      const allIds = matchingSubs.flatMap(s => s.visibleLeaves.map(l => l.id))
      const st = checkStateForLeafIds(allIds)

      const wrap = document.createElement('div')
      wrap.className = 'vGroup'
      wrap.style.setProperty('--node-color', MONTH_PALETTE[idx % 12])

      const card = document.createElement('div')
      card.className = 'vGroupCard' + (isOpen ? ' vExpanded' : '') + (!st.checked ? ' vExcluded' : '')

      const row = document.createElement('div')
      row.className = 'vRow'
      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.checked = st.checked
      cb.indeterminate = st.indeterminate
      cb.setAttribute('aria-label', `Include ${h.hub}`)
      cb.onchange = () => toggleLeafSet(allIds, cb.checked)

      const toggleBtn = document.createElement('button')
      toggleBtn.type = 'button'
      toggleBtn.className = 'vToggle'
      toggleBtn.setAttribute('aria-expanded', String(isOpen))
      const titleDiv = document.createElement('div')
      titleDiv.className = 'vTitle'
      const strong = document.createElement('strong')
      strong.textContent = h.hub
      const small = document.createElement('small')
      small.textContent = `${h.subs.length} ${h.subs.length === 1 ? 'area' : 'sub-places'} · ${h.daysCount}d · ${h.pointsCount.toLocaleString()} pts`
      titleDiv.append(strong, small)
      const chev = document.createElement('span')
      chev.className = 'vChev'
      chev.textContent = '▸'
      toggleBtn.append(titleDiv, chev)

      const body = document.createElement('div')
      body.className = 'vChildren'
      body.hidden = !isOpen

      toggleBtn.onclick = () => {
        toggleBtn.setAttribute('aria-expanded', String(body.hidden))
        const openNow = !body.hidden
        body.hidden = openNow
        card.classList.toggle('vExpanded', !openNow)
        if (openNow) expandedNodes.delete(groupKey)
        else expandedNodes.add(groupKey)
      }

      for (const s of matchingSubs) {
        const sKey = `${groupKey}:s:${s.sub}`
        const sIds = s.visibleLeaves.map(l => l.id)
        const sSt = checkStateForLeafIds(sIds)
        const sOpen = !!q || expandedNodes.has(sKey)

        const subCard = document.createElement('div')
        subCard.className = 'vSubCard' + (sOpen ? ' vExpanded' : '') + (!sSt.checked ? ' vExcluded' : '')

        const sRow = document.createElement('div')
        sRow.className = 'vRow'
        const sCb = document.createElement('input')
        sCb.type = 'checkbox'
        sCb.checked = sSt.checked
        sCb.indeterminate = sSt.indeterminate
        sCb.setAttribute('aria-label', `Include ${s.sub}`)
        sCb.onchange = () => toggleLeafSet(sIds, sCb.checked)

        const sBtn = document.createElement('button')
        sBtn.type = 'button'
        sBtn.className = 'vToggle'
        sBtn.setAttribute('aria-expanded', String(sOpen))
        const sTitle = document.createElement('div')
        sTitle.className = 'vTitle'
        const sStrong = document.createElement('strong')
        sStrong.textContent = s.sub
        const sSmall = document.createElement('small')
        sSmall.textContent = `${s.daysCount} ${s.daysCount === 1 ? 'day' : 'days'} · ${s.pointsCount.toLocaleString()} pts`
        sTitle.append(sStrong, sSmall)
        const sChev = document.createElement('span')
        sChev.className = 'vChev'
        sChev.textContent = '▸'
        sBtn.append(sTitle, sChev)

        const leavesBox = document.createElement('div')
        leavesBox.className = 'vLeaves'
        leavesBox.hidden = !sOpen

        sBtn.onclick = () => {
          sBtn.setAttribute('aria-expanded', String(leavesBox.hidden))
          const openNow = !leavesBox.hidden
          leavesBox.hidden = openNow
          subCard.classList.toggle('vExpanded', !openNow)
          if (openNow) expandedNodes.delete(sKey)
          else expandedNodes.add(sKey)
        }

        for (const leaf of s.visibleLeaves) {
          const lbl = document.createElement('label')
          const included = !excludedLeaves.has(leaf.id)
          lbl.className = 'vLeaf' + (!included ? ' vExcluded' : '')
          const lCb = document.createElement('input')
          lCb.type = 'checkbox'
          lCb.checked = included
          lCb.onchange = () => toggleLeafSet([leaf.id], lCb.checked)
          const nameSpan = document.createElement('span')
          nameSpan.className = 'vLeafName'
          nameSpan.textContent = leaf.dayLabel
          const metaSpan = document.createElement('span')
          metaSpan.className = 'vLeafMeta'
          metaSpan.textContent = leaf.estimated ? '' : `${leaf.startHM}–${leaf.endHM}`
          lbl.append(lCb, nameSpan, metaSpan)
          if (compact || isDemo) leavesBox.append(lbl)
          else {
            const wrapper = document.createElement('div')
            wrapper.className = 'leafEdit'
            const change = document.createElement('button')
            change.textContent = 'Edit'
            change.setAttribute('aria-label','Edit ' + leaf.sub + ' ' + leaf.dayLabel)
            change.onclick = () => builder.openStop(leaf)
            wrapper.append(lbl,change)
            leavesBox.append(wrapper)
          }
        }

        sRow.append(sCb, sBtn)
        subCard.append(sRow, leavesBox)
        body.append(subCard)
      }

      row.append(cb, toggleBtn)
      card.append(row, body)
      wrap.append(card)
      container.append(wrap)
    })
  }

  if (renderedGroups === 0) {
    const empty = document.createElement('div')
    empty.className = 'treeEmpty'
    empty.textContent = 'No places or dates match that filter.'
    container.append(empty)
  }
}

function renderTrees() {
  buildTreeDom($('verticalTree'), $('placeSearch').value, false)
  buildTreeDom($('studioTree'), '', true)
}

function drawOverview(analytics) {
  if ($('stepCurate').hidden) return
  const canvas = $('analyticsMap')
  drawAnalyticsMap(canvas, analytics, canvas.clientWidth, canvas.clientHeight, isDemo ? alps : null)
}

function renderDashboard(analytics) {
  const canFilm = analytics.keptPointsCount >= 2 && analytics.keptPoints.some(p =>
    p.lat !== analytics.keptPoints[0].lat || p.lon !== analytics.keptPoints[0].lon)
  $('dashSpan').textContent = !canFilm
    ? 'Add or select two different places to make a film.'
    : analytics.dateSpan + (analytics.hasEstimates ? ' · Estimated connections between stops' : '')
  $('modeLegend').textContent = analytics.hasEstimates ? 'Selected or unspecified' : 'Estimated from speed'
  $('heatmapChart').closest('.dashCard').hidden = !analytics.activeDays
  $('mapLegend').textContent = analytics.excludedLeavesCount ? 'Route by month · Hollow markers are excluded from reports' : 'Route by month'
  $('curateSummary').textContent = analytics.excludedLeavesCount
    ? `${analytics.keptLeavesCount} included · ${analytics.excludedLeavesCount} hidden`
    : analytics.totalLeavesCount === 1 ? '1 stop selected' : `All ${analytics.totalLeavesCount} stops selected`
  $('resetSelection').hidden = analytics.excludedLeavesCount === 0
  $('toStudio').disabled = !canFilm
  $('downloadPng').disabled = $('downloadPdf').disabled = !analytics.keptPointsCount
  $('drawerCount').textContent = analytics.excludedLeavesCount
    ? `${analytics.keptLeavesCount}/${analytics.totalLeavesCount} included`
    : `All ${analytics.totalLeavesCount} included`

  // 1. 2D Route Footprint Map
  drawOverview(analytics)

  // 2. 6 trip metrics
  const kpiBox = $('kpiGrid')
  kpiBox.replaceChildren()
  const kpis = [
    [analytics.hasEstimates ? 'Estimated distance' : 'Total distance', `${analytics.totalKm.toLocaleString('en-US', { maximumFractionDigits: 1 })} km`, `${(analytics.earthLaps * 100).toFixed(1)}% of Earth's equator`],
    ['Recorded days', `${analytics.activeDays} ${analytics.activeDays === 1 ? 'day' : 'days'}`, analytics.longestStreak > 1 ? `${analytics.longestStreak} days in a row` : `${analytics.keptPointsCount.toLocaleString()} ${analytics.hasEstimates ? 'locations' : 'GPS points'}`],
    ['Regions', analytics.hubCount.toLocaleString(), `${analytics.subPlaceCount} local areas`],
    ['Farthest stop', analytics.farthest ? analytics.farthest.sub : '—', analytics.farthest && analytics.homeBase ? `${Math.round(analytics.farthest.km).toLocaleString()} km from ${analytics.homeBase.hub}` : 'One region'],
    ['Peak month', analytics.peakMonth ? analytics.peakMonth.short + ' ' + analytics.peakMonth.ym.slice(0, 4) : '—', analytics.peakMonth ? `${Math.round(analytics.peakMonth.km).toLocaleString()} km · ${analytics.peakMonth.daysCount}d` : '—'],
    ['Biggest day', analytics.peakDay ? `${Math.round(analytics.peakDay.km).toLocaleString()} km` : '—', analytics.peakDay ? `${analytics.peakDay.dayLabel} (${analytics.peakDay.place})` : '—']
  ]
  if (analytics.hasEstimates) {
    const n = analytics.keptLeavesCount
    kpis[1] = ['Stops',String(n),analytics.activeDays ? analytics.activeDays + ' dated ' + (analytics.activeDays === 1 ? 'day' : 'days') : 'Month only']
    kpis[2][2] = analytics.subPlaceCount + (analytics.subPlaceCount === 1 ? ' local area' : ' local areas')
    if (analytics.hasMonthOnly && analytics.peakMonth) kpis[4][2] = Math.round(analytics.peakMonth.km).toLocaleString() + ' km'
  }
  for (const [lbl, val, sub] of kpis) {
    const card = document.createElement('div')
    card.className = 'kpiCard'
    const s = document.createElement('span'); s.textContent = lbl
    const b = document.createElement('strong'); b.textContent = val
    const sm = document.createElement('small'); sm.textContent = sub
    card.append(s, b, sm)
    kpiBox.append(card)
  }

  // 3. Monthly Distance Bar Chart
  const barWrap = $('monthlyChart')
  barWrap.replaceChildren()
  const months = analytics.monthly.slice(-16)
  $('monthlyLegend').textContent = analytics.monthly.length > 16 ? 'Last 16 months · km' : 'Kilometres'
  const maxKm = Math.max(1, ...months.map(m => m.km))
  for (const m of months) {
    const col = document.createElement('div')
    col.className = 'mBarCol'
    col.title = `${m.label}: ${m.km.toFixed(1)} km across ${m.daysCount} ${m.daysCount === 1 ? 'day' : 'days'}`
    const val = document.createElement('span')
    val.className = 'mBarVal'
    val.textContent = m.km >= 1 ? Math.round(m.km).toLocaleString() : ''
    const track = document.createElement('div')
    track.className = 'mBarTrack'
    const fill = document.createElement('div')
    fill.className = 'mBarFill'
    fill.style.height = `${Math.max(3, (m.km / maxKm) * 100)}%`
    fill.style.background = m.km > 0 ? MONTH_PALETTE[m.monthIndex % 12] : '#132836'
    track.append(fill)
    const lbl = document.createElement('span')
    lbl.className = 'mBarLbl'
    lbl.textContent = m.short
    col.append(val, track, lbl)
    barWrap.append(col)
  }

  // 4. 365-Day Calendar Heatmap SVG
  $('heatmapTitle').textContent = `Daily movement · ${analytics.anchorYear}`
  const heatColors = ['#0b1c26', '#113a3a', '#1b6b61', '#3cb89f', '#8ff3db']
  const svgNs = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(svgNs, 'svg')
  svg.setAttribute('viewBox', '0 0 760 112')
  svg.setAttribute('class', 'heatmapSvg')
  for (const cell of analytics.heatmapCells) {
    const rect = document.createElementNS(svgNs, 'rect')
    rect.setAttribute('x', String(6 + cell.week * 14))
    rect.setAttribute('y', String(6 + cell.dow * 14))
    rect.setAttribute('width', '11')
    rect.setAttribute('height', '11')
    rect.setAttribute('rx', '2.5')
    rect.setAttribute('fill', heatColors[cell.level])
    const t = document.createElementNS(svgNs, 'title')
    t.textContent = cell.active ? `${cell.ymd}: ${cell.km.toFixed(1)} km` : `${cell.ymd}: No recorded travel`
    rect.append(t)
    svg.append(rect)
  }
  $('heatmapChart').replaceChildren(svg)

  // 5. Top Regions & Sub-places
  $('regionLegend').textContent = analytics.hasEstimates ? 'By stop count' : 'By recorded days'
  const hubsBox = $('topHubsChart')
  hubsBox.replaceChildren()
  if (!analytics.topHubs.length) {
    const p = document.createElement('p'); p.className = 'note'; p.textContent = 'No places selected.'; hubsBox.append(p)
  } else {
    analytics.topHubs.slice(0, 6).forEach((h, idx) => {
      const row = document.createElement('div')
      row.className = 'hubRow'
      const top = document.createElement('div')
      top.className = 'hubRowTop'
      const st = document.createElement('strong'); st.textContent = h.hub
      const sp = document.createElement('span'); sp.textContent = analytics.hasEstimates ? h.stopsCount + (h.stopsCount === 1 ? ' stop' : ' stops') : `${h.daysCount}d · ${h.subCount} ${h.subCount === 1 ? 'area' : 'sub-places'}`
      top.append(st, sp)

      const subs = document.createElement('div')
      subs.className = 'hubSubs'
      subs.textContent = h.subPlaces.join(' · ')

      const meter = document.createElement('div')
      meter.className = 'hubMeter'
      const fill = document.createElement('div')
      fill.style.width = `${Math.max(4, (analytics.hasEstimates ? h.stopsCount / analytics.maxHubStops : h.daysCount / analytics.maxHubDays) * 100)}%`
      fill.style.background = MONTH_PALETTE[idx % 12]
      meter.append(fill)

      row.append(top, subs, meter)
      hubsBox.append(row)
    })
  }

  // 6. Transport Mode Split & 24h Local Rhythm
  const rhythmBox = $('rhythmChart')
  rhythmBox.replaceChildren()
  const modeBars = document.createElement('div')
  modeBars.className = 'modeBars'
  const mSum = Math.max(0.01, analytics.modes.localKm + analytics.modes.roadRailKm + analytics.modes.airKm + analytics.modes.unknownKm)
  for (const [label, val, col] of [
    [analytics.hasEstimates ? 'Local & walking' : 'Local & Urban (<28 km/h)', analytics.modes.localKm, '#8ff3db'],
    [analytics.hasEstimates ? 'Road, rail & boat' : 'Road & Rail (28–230 km/h)', analytics.modes.roadRailKm, '#5bd2ff'],
    ['Flights & High-Speed', analytics.modes.airKm, '#ff629f'],
    ...(analytics.modes.unknownKm ? [['Unspecified', analytics.modes.unknownKm, '#b9c5cc']] : [])
  ]) {
    const item = document.createElement('div')
    item.className = 'modeItem'
    const head = document.createElement('div')
    head.className = 'modeHead'
    const s1 = document.createElement('span'); s1.textContent = label
    const s2 = document.createElement('span'); s2.style.color = col
    s2.textContent = `${Math.round(val).toLocaleString()} km (${Math.round((val / mSum) * 100)}%)`
    head.append(s1, s2)
    const meter = document.createElement('div'); meter.className = 'hubMeter'
    const fill = document.createElement('div')
    fill.style.width = `${Math.max(2, (val / mSum) * 100)}%`
    fill.style.background = col
    meter.append(fill)
    item.append(head, meter)
    modeBars.append(item)
  }

  const hrWrap = document.createElement('div')
  const hrHist = document.createElement('div')
  hrHist.className = 'hourHist'
  const maxHr = Math.max(0.01, ...analytics.hourlyKm)
  for (let h = 0; h < 24; h++) {
    const bar = document.createElement('div')
    bar.className = 'hourCol'
    bar.style.height = `${Math.max(4, (analytics.hourlyKm[h] / maxHr) * 100)}%`
    bar.style.background = h >= 6 && h < 18 ? '#8ff3db' : '#5bd2ff'
    bar.title = `${String(h).padStart(2, '0')}:00 — ${analytics.hourlyKm[h].toFixed(1)} km`
    hrHist.append(bar)
  }
  const hrTicks = document.createElement('div')
  hrTicks.className = 'hourTicks'
  hrTicks.innerHTML = '<span>00h</span><span>06h</span><span>12h</span><span>18h</span><span>23h</span>'
  hrWrap.append(hrHist, hrTicks)
  rhythmBox.append(modeBars)
  if (analytics.hasHourlyData) rhythmBox.append(hrWrap)
}

function onSelectionChanged() {
  builder.syncTools()
  if (!currentHierarchy) return
  currentAnalytics = computeTravelAnalytics(windowSamples, currentHierarchy, excludedLeaves)
  renderTrees()
  renderDashboard(currentAnalytics)
  studioDirty = true
  if (activeStep === 'studio') rebuildStudioFilm()
}

// Download PDF & PNG Analytics Reports
$('downloadPng').onclick = async () => {
  if (!currentAnalytics) return
  track('save_click', { source: projectSource(), kind: 'png' })
  const btn = $('downloadPng')
  btn.disabled = true
  try {
    const title = $('title').value.trim() || 'Journey'
    const blob = await generateAnalyticsPngBlob(currentAnalytics, title)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${title.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Analytics_Dashboard.png`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  } catch (e) {
    errorBox(e.message || 'Could not generate PNG report.')
  } finally {
    btn.disabled = false
  }
}

$('downloadPdf').onclick = async () => {
  if (!currentAnalytics) return
  track('save_click', { source: projectSource(), kind: 'pdf' })
  const btn = $('downloadPdf')
  btn.disabled = true
  try {
    const title = $('title').value.trim() || 'Journey'
    const blob = await generateAnalyticsPdfBlob(currentAnalytics, title)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${title.replace(/[^a-zA-Z0-9_-]+/g, '_')}_Analytics_Report.pdf`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  } catch (e) {
    errorBox(e.message || 'Could not generate PDF report.')
  } finally {
    btn.disabled = false
  }
}

function snapshotCurrentSession() {
  if (!data) return
  savedSession = {
    data,
    isDemo,
    satelliteAtlas, mapStyle,
    sourceFilter: $('sourceFilter').value,
    activeStep,
    treeMode,
    excluded: [...excludedLeaves],
    period: $('period').value,
    month: $('month').value,
    from: $('from').value,
    to: $('to').value,
    format: $('format').value,
    duration: settings().duration,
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
  previewVersion++
  filmPlan = atlas = null
  builder.clear()
  pause(false); resetAudio(); previewReady = false
  clearTimeout(titleTimer)
  data = renderer = engineRoute = engineFrames = currentHierarchy = currentAnalytics = null
  windowSamples = []
  $('preview').hidden = true
  $('editor').hidden = true; $('landing').hidden = $('strip').hidden = false
  for (const id of ['period', 'month', 'stats', 'detail', 'empty', 'cacheStatus', 'verticalTree', 'studioTree', 'kpiGrid']) $(id).replaceChildren()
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
  if (openDialog) {
    if (openDialog === $('status')) cancel()
    else openDialog.close()
    if (!$('editor').hidden) history.pushState({ editor: true }, '', '#editor')
    return
  }
  if (!$('editor').hidden) {
    if (activeStep === 'studio') {
      editJourney()
      history.pushState({ editor: true }, '', '#editor')
      return
    }
    leaveEditorToHome(false)
  } else if (location.hash === '#editor' && savedSession) {
    loadProject(savedSession.data, savedSession.isDemo, savedSession)
  }
})

$('clearCache').onclick = async () => {
  try {
    await clearTileCache()
    $('cacheStatus').textContent = 'Disk cache cleared. The current preview stays in memory.'
  } catch {
    $('cacheStatus').textContent = 'Could not clear browser cache.'
  }
}

function countFeature(event) {
  track('feature_use', { source: event === 'google' ? 'import' : event, feature: event })
}

const builder = createBuilder({
  current: () => ({
    project:data?.project, points:data?.project ? data.points : [],
    excluded:new Set(data?.project ? excludedLeaves : []),
    prefs:{title:$('title').value,format:$('format').value,duration:settings().duration,trim:$('trim').checked}
  }),
  apply:async (input,excluded,prefs) => {
    const changing = !!data?.project
    // Keep the original latest-year selection and duration for a fresh Timeline.
    if (!changing && input.project.google && !prefs) return loadProject(input, false)
    const range = changing && input.project === data.project
    const restore = {
      ...(!changing ? {format:'wide',duration:'30',title:'Travels'} : settings()),
      trim:changing && $('trim').checked, ...prefs,
      period:range ? $('period').value : 'all', month:range ? $('month').value : '',
      from:range ? $('from').value : '', to:range ? $('to').value : '',
      excluded, treeMode:changing ? treeMode : 'month', editing:changing
    }
    await loadProject(input,false,restore)
  },
  loadPlaces:loadGazetteer, readTimeline:openFile, statusBox:status, fail:errorBox,
  count:countFeature, track, refresh:()=>refreshDateWindow(), setIncluded:toggleLeafSet
})

for (const b of all('.demo')) b.onclick = async () => {
  b.closest('dialog')?.close()
  try {
    track('demo_start', { source: 'demo' })
    status('Opening demo trip', 'Loading offline Alps satellite mosaic and city index…', true)
    const [demo, demoTiles] = await Promise.all([demoData, loadDemoTiles(), loadGazetteer()])
    satelliteAtlas = createTileAtlas({ demoTiles })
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
  if (e.dataTransfer.files.length && !document.querySelector('dialog[open]')) builder.drop([...e.dataTransfer.files])
}

function finishImport(outcome, stage, points) {
  if (importStarted === undefined) return
  track('import_end', { outcome, stage, points, ms: performance.now() - importStarted })
  importStarted = undefined
}

function openFile(file) {
  pause(false)
  importStarted = performance.now()
  const type = /\.(json|zip)$/i.exec(file.name)?.[1].toLowerCase() || 'other'
  track('import_start', { file_type: type, bytes: file.size })
  if (type === 'other' || !file.size || file.size > 150 * 1024 ** 2) {
    track('reliability',{reason:file.size ? 'size' : 'invalid'})
    finishImport('error', 'validation')
    return errorBox(type === 'other' ? 'Choose a .json or .zip Timeline export.' : 'Use a nonempty JSON or ZIP file up to 150 MB.')
  }
  let year = ''
  if (file.size > 20 * 1024 ** 2 || type === 'zip') {
    year = prompt('Import one year to save memory, or leave blank for all years.','')
    if (year === null) return finishImport('cancel','validation')
    year = year.trim()
    if (year && !/^(19|[2-9]\d)\d\d$/.test(year)) {
      finishImport('error','validation')
      return errorBox('Enter a year such as 2026.')
    }
  }
  status('Reading your Timeline', 'Grouping cities, sub-places and travel analytics privately in your browser…', true)
  try {
    worker = new Worker('worker.js', { type: 'module' })
    worker.onerror = () => { finishImport('error', 'worker'); worker?.terminate(); worker = null; errorBox('The file could not be processed. Try a smaller export or another browser.') }
    worker.onmessage = async e => {
      worker?.terminate(); worker = null
      finishImport(e.data.error ? 'error' : 'success', 'parse', e.data.points?.length)
      if (e.data.error) {
        track('reliability',{reason:/No usable/.test(e.data.error)?'no_points':/MB|500,000/.test(e.data.error)?'size':'invalid'})
        return errorBox(e.data.error)
      }
      try {
        await loadGazetteer()
        $('status').close()
        await builder.google(e.data)
        if (data?.project) {
          $('importInfo').hidden = false
          $('importInfo').textContent = [e.data.fileCount+' file(s)',e.data.points.length+' usable points',
            e.data.skipped+' skipped', e.data.removed+' GPS jumps removed',e.data.reduced+' stationary points merged'].join(' · ')
        }
      } catch (err) {
        errorBox(err.message || 'Could not open this journey.')
      }
    }
    worker.postMessage({file,year})
  } catch {
    finishImport('error', 'worker')
    errorBox('This browser cannot read the file locally. Try a modern Chrome, Safari, Edge or Firefox browser.')
  }
}

async function loadProject(input, demo, restore = null) {
  await ready
  if (!demo) await loadGazetteer()
  if (!restore?.editing) document.querySelector('dialog[open]')?.close()
  if (restore?.mapStyle) {
    // Only resume an in-memory session with its original map permission.
    satelliteAtlas = restore.satelliteAtlas
    mapStyle = restore.mapStyle
  } else if (demo) {
    mapStyle = 'satellite'
  } else if (!restore?.editing && input.project.google && !input.project.stops.length && !offline) {
    const choice = await askSatellite(true)
    if (!choice) return
    satelliteAtlas = choice === 'yes' ? createTileAtlas() : null
    mapStyle = satelliteAtlas ? 'satellite' : 'midnight'
  } else {
    // A new stop can reveal a new area. Never reuse tile consent after edits.
    satelliteAtlas = null
    if (!restore?.editing || mapStyle === 'satellite') mapStyle = 'midnight'
  }
  if (!restore?.editing) {
    resetAudio()
    expandedNodes = new Set()
    savedSession = null
    $('resume').hidden = true
  }
  previewVersion++
  atlas = filmPlan = renderer = null
  previewReady = false
  if (!restore?.editing) metrics.resetStyle()
  selectMapStyle(mapStyle)
  pause(false)
  clearTimeout(titleTimer)
  data = input
  isDemo = demo
  $('sourceFilter').value = 'all'
  const india = !demo && data.points.filter(p => p.lat > 6 && p.lat < 38 && p.lon > 68 && p.lon < 98).length > data.points.length * 0.9
  const months = [...new Set(data.points.map(p => p.day.slice(0, 7)))].sort().reverse()
  const years = [...new Set(months.map(m => m.slice(0, 4)))]
  $('month').replaceChildren(...months.map(m => new Option(m, m)))
  $('period').replaceChildren(...years.map(y => new Option(y, y)), new Option('Specific month', 'month'), new Option('Custom dates', 'custom'), new Option('All history', 'all'))
  const days = data.points.reduce(([a, b], p) => [p.day < a ? p.day : a, p.day > b ? p.day : b], ['9999-12-31', ''])

  if (restore) {
    $('period').value = restore.period
    if (restore.month) $('month').value = restore.month
    $('from').value = restore.from || (days[1] ? days[0] : '')
    $('to').value = restore.to || days[1]
    $('format').value = restore.format
    $('duration').value = restore.duration
    if (!$('duration').value) {
      $('duration').value = 'custom'
      $('seconds').value = Number.isInteger(+restore.duration) && restore.duration >= 5 && restore.duration <= 300 ? restore.duration : 30
    }
    $('title').value = restore.title
    $('trim').checked = restore.trim
    excludedLeaves = new Set(restore.excluded || [])
    treeMode = restore.treeMode || 'month'
  } else {
    $('format').value = 'wide'
    $('duration').value = demo ? '30' : '180'
    $('trim').checked = false
    $('from').value = days[0]; $('to').value = days[1]
    $('title').value = demo ? 'Alps' : india ? 'India' : 'Travels'
    excludedLeaves = new Set()
    expandedNodes = new Set()
    treeMode = 'month'
  }
  $('groupMonth').setAttribute('aria-pressed', String(treeMode === 'month'))
  $('groupPlace').setAttribute('aria-pressed', String(treeMode === 'place'))
  $('customLength').hidden = $('duration').value !== 'custom'
  $('routeOption').hidden = !data.project?.stops.some(s=>s.mode === 'road' || s.mode === 'rail')
  if (!restore) {
    $('quality').value = '1080'
    $('followRoads').checked = false
    $('language').value = 'en'
  }
  $('placeSearch').value = ''

  $('editor').hidden = false; $('strip').hidden = $('landing').hidden = true
  $('source').textContent = demo ? 'The Alps' : 'My journey'
  builder.syncTools()
  if (restore?.sourceFilter) $('sourceFilter').value = restore.sourceFilter
  if (location.hash !== '#editor') history.pushState({ editor: true }, '', '#editor')

  await refreshDateWindow(restore?.position ?? null, restore?.activeStep || 'curate')
  if (currentAnalytics?.source) track('studio_ready', { source: projectSource() })
  if (!restore?.editing) window.scrollTo(0, 0)
}

// A completed render only counts once the canvas is actually on screen.
function recordVisibleStyle() {
  if (document.hidden || !previewReady || activeStep !== 'studio' || $('editor').hidden ||
      $('preview').hidden || document.querySelector('dialog[open]')) return
  const bounds = $('preview').getBoundingClientRect()
  if (bounds.width && bounds.height && bounds.bottom > 0 && bounds.top < innerHeight &&
      bounds.left < innerWidth && bounds.right > 0) {
    track('style_view', { source: projectSource(), style: mapStyle })
  }
}
if (metrics.available) {
  if (typeof IntersectionObserver !== 'undefined') new IntersectionObserver(recordVisibleStyle).observe($('preview'))
  else window.addEventListener('scroll', recordVisibleStyle, { passive: true })
  document.addEventListener('visibilitychange', recordVisibleStyle)
  document.addEventListener('close', recordVisibleStyle, true)
}

function drawPreview() {
  if (aborter) return
  const sharp = renderer.renderFrame($('preview'), position, scheduleRedraw)
  $('resolution').textContent = sharp ? '1080p' : atlas.isLoading() ? 'Loading map detail…' : 'Reduced map detail'
}

function scheduleRedraw() {
  if (redrawQueued || playing || !renderer) return
  redrawQueued = true
  requestAnimationFrame(() => {
    redrawQueued = false
    if (renderer && previewReady && !playing) drawPreview()
  })
}

function renderFilmStats(kmVal, estimated, daysCount, pointsCount) {
  const box = $('stats')
  box.replaceChildren()
  const items = [
    ['Distance', (estimated ? '≈ ' : '') + kmVal.toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' km'],
    ['Recorded days', daysCount.toLocaleString() + (daysCount === 1 ? ' day' : ' days')],
    [currentAnalytics?.hasEstimates ? 'Locations' : 'GPS points', pointsCount.toLocaleString()]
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

// Recompute date-window samples, hierarchical vertical tree, and Travel Analytics Dashboard
async function refreshDateWindow(initialFrame = null, targetStep = activeStep) {
  pause(false)
  const period = $('period').value
  $('custom').hidden = period !== 'custom'
  $('monthBox').hidden = period !== 'month'

  try {
    const from = $('from').value, to = $('to').value
    if (period === 'custom' && (!from || !to || from > to)) throw new Error('Choose a valid start and end date.')
    const sourceKey = $('sourceFilter').value || 'all'
    let samples = data.points.filter(({day,source,monthOnly}) => {
      if (sourceKey !== 'all' && sourceKey !== (source || 'google')) return false
      if (period === 'custom' && monthOnly) return day.slice(0,7) >= from.slice(0,7) && day.slice(0,7) <= to.slice(0,7)
      return period === 'all' || (period === 'custom' ? day >= from && day <= to : day.startsWith(period === 'month' ? $('month').value : period))
    })
    const observed = samples.filter(p => !p.estimated)
    if (observed.length >= 2) samples = samples.filter(p => !p.estimated || p.stopId || p.track)
    if (!samples.length) throw new Error(data.project?.photos.length && !data.points.length
      ? 'Review your photos to fill in missing dates or locations.'
      : 'No stops here yet. Add a stop or change the filters.')

    windowSamples = samples
    const gaz = await loadGazetteer()
    currentHierarchy = buildJourneyHierarchy(windowSamples, gaz)

    // Auto-expand the first two groups on initial load so sub-places are immediately visible
    if (expandedNodes.size === 0) {
      for (const m of currentHierarchy.monthTree.slice(0, 2)) expandedNodes.add(`m:${m.ym}`)
      for (const p of currentHierarchy.placeTree.slice(0, 2)) expandedNodes.add(`p:${p.hub}`)
    }

    currentAnalytics = computeTravelAnalytics(windowSamples, currentHierarchy, excludedLeaves)
    studioDirty = true
    $('analyticsBody').hidden = false
    const analytics = currentAnalytics
    await switchStep(targetStep, initialFrame)
    if (analytics !== currentAnalytics) return
    renderTrees()
    renderDashboard(analytics)
  } catch (e) {
    previewVersion++
    filmPlan = null
    windowSamples = []
    currentHierarchy = null
    currentAnalytics = null
    renderer = null
    studioDirty = true
    previewReady = false
    checkCodec()
    $('analyticsBody').hidden = true
    $('stats').replaceChildren()
    $('spec').textContent = $('resolution').textContent = $('elapsed').textContent = $('detail').textContent = ''
    $('drawerCount').textContent = 'No stops'
    $('resetSelection').hidden = true
    $('toStudio').disabled = true
    $('downloadPdf').disabled = $('downloadPng').disabled = true
    $('curateSummary').textContent = $('dashSpan').textContent = e.message
    $('verticalTree').replaceChildren()
    $('studioTree').replaceChildren()
    if (targetStep === 'studio') {
      $('empty').textContent = e.message
      $('loading').hidden = false
      $('preview').hidden = true
      $('retry').hidden = false
    }
  }
}

function askSatellite(importing) {
  const dialog = $('permission')
  dialog.returnValue = ''
  $('useLocal').hidden = !importing
  $('satelliteTitle').textContent = importing ? 'Choose a starting map' : 'Use satellite imagery?'
  return new Promise(resolve => {
    $('proceed').onclick = () => dialog.close('yes')
    $('useLocal').onclick = () => dialog.close('local')
    dialog.onclose = () => resolve(dialog.returnValue)
    show('permission')
  })
}

function selectMapStyle(style) {
  mapStyle = style
  for (const input of all('#mapStyles input')) input.checked = input.value === style
}

$('mapStyles').onchange = async event => {
  const style = event.target.value
  if (style === mapStyle || aborter) return
  pause(false)
  if (style === 'satellite' && !satelliteAtlas) {
    if (await askSatellite(false) !== 'yes') {
      selectMapStyle(mapStyle)
      return
    }
    satelliteAtlas = createTileAtlas()
  }
  selectMapStyle(style)
  // Keep the result visible if the user scrolled down to reach the picker.
  const screen = $('screen').getBoundingClientRect()
  if (screen.top < -30 && $('mapStyles').getBoundingClientRect().bottom - screen.top < innerHeight) {
    $('screen').scrollIntoView({ block: 'start' })
  }
  if (!filmPlan || titleTimer) return rebuildStudioFilm(position)
  // Reuse the plan and playhead while comparing styles, even after a failed map load.
  await preparePreview(++previewVersion, performance.now())
}

// Build 1080p live film renderer in Step 2 strictly from the user's ticked/curated places & dates
async function rebuildStudioFilm(initialFrame = null) {
  const version = ++previewVersion
  const started = performance.now()
  filmPlan = null
  pause(false); previewReady = false
  checkCodec()
  clearTimeout(titleTimer); titleTimer = null
  renderer = engineRoute = engineFrames = null
  $('preview').hidden = true
  $('styleStatus').textContent = ''
  $('loading').hidden = false; $('retry').hidden = true
  $('stats').replaceChildren()
  $('detail').textContent = $('resolution').textContent = ''

  try {
    if (!currentHierarchy || !windowSamples.length) throw new Error('Choose a date range with at least two locations.')
    let samples = filterCuratedPoints(windowSamples, currentHierarchy.pointLeafIds, excludedLeaves)
    if ($('trim').checked) {
      samples = trimEnds(samples)
    }
    if (samples.length < 2) {
      throw new Error('Too few locations remain after unticking stops or hiding ends. Tick at least two stops to preview your film.')
    }
    buildRoute(samples)

    const opt = settings()
    if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]{0,11}$/u.test(opt.title)) {
      throw new Error('Use 1–12 letters or digits for your title.')
    }

    $('empty').textContent = 'Planning camera and offline city labels…'
    const gaz = await loadGazetteer()
    if (version !== previewVersion) return
    const portrait = opt.format === 'tall'
    if (!Number.isInteger(opt.duration) || opt.duration < 5 || opt.duration > 300) throw new Error('Choose 5 to 300 whole seconds.')
    fps = portrait && opt.quality === '1080' ? 60 : 30
    const acts = $('trim').checked ? [] : currentAnalytics.excludedLeavesCount
      ? filterCuratedActivities(data.activities, samples, excludedLeaves)
      : data.activities
    let filmSamples = samples
    $('routeStatus').textContent = ''
    if ($('followRoads').checked && !$('routeOption').hidden) {
      try {
        const routed = await routeConnections(samples)
        if (version !== previewVersion) return
        filmSamples = routed.points
        $('routeStatus').textContent = routed.matched+' of '+routed.legs+' legs follow approximate paths. Others connect directly. Film distance can differ from the dashboard.'
      } catch {
        if (version !== previewVersion) return
        $('routeStatus').textContent = 'Network map unavailable. Using direct connections.'
      }
    }
    engineRoute = prepareRoute(filmSamples, acts, $('period').value)
    // Background city labels can otherwise reintroduce a deliberately hidden stop.
    const hiddenNames = new Set()
    for (const leaf of currentAnalytics.excludedLeaves) {
      hiddenNames.add(leaf.hub)
      hiddenNames.add(leaf.sub)
    }
    for (const leaf of currentHierarchy.leaves) {
      if (excludedLeaves.has(leaf.id)) continue
      hiddenNames.delete(leaf.hub)
      hiddenNames.delete(leaf.sub)
    }
    const places = journeyPlaces(engineRoute, gaz).filter(place => !hiddenNames.has(place.name))
    engineFrames = planFrames(engineRoute, portrait, opt.duration, fps, { demo: isDemo })
    filmPlan = {
      route: engineRoute,
      frames: engineFrames,
      stops: filmStops(engineRoute, engineFrames, gaz, hiddenNames, fps),
      places, portrait, fps, title: opt.title, language:$('language').value
    }
    frameCount = engineFrames.t.length
    $('seek').max = frameCount - 1
    position = initialFrame !== null ? Math.min(frameCount - 1, Math.max(0, initialFrame)) : Math.round((frameCount - 1) * 0.36)
    $('preview').className = opt.format
    const w = Math.round(Number(opt.quality)*16/9)
    $('spec').textContent = (portrait ? opt.quality+' × '+w : w+' × '+opt.quality) + '  ·  ' + fps + ' fps'
    const mbps = opt.quality === '720' ? 4 : opt.quality === '2160' ? 32 : fps === 60 ? 12 : 9
    $('exportEstimate').textContent = 'About '+Math.ceil((mbps+(audioBuffer ? 0.2 : 0))*opt.duration/8)+' MB · '+(typeof VideoEncoder === 'undefined' ? 'Recording takes about '+opt.duration+' s.' : 'Time estimate after the first frames.')
    renderFilmStats(engineRoute.totalKm, engineRoute.estimated, engineRoute.days, samples.length)
    $('detail').textContent = currentAnalytics.excludedLeavesCount
      ? `${currentAnalytics.excludedLeavesCount} ${currentAnalytics.excludedLeavesCount === 1 ? 'stop' : 'stops'} excluded from this film.`
      : 'Drag the timeline to choose where your clip starts.'
    sync()

    await preparePreview(version, started)
  } catch (error) {
    if (version === previewVersion) previewError(error)
  }
}

function previewError(error) {
  renderer = null
  previewReady = false
  $('preview').hidden = true
  $('loading').hidden = false
  $('empty').textContent = error.message
  $('styleStatus').textContent = ''
  $('retry').hidden = false
  $('resolution').textContent = ''
  checkCodec()
}

async function preparePreview(version, started) {
  previewReady = false
  checkCodec()
  const mode = mapMode()
  const loading = 'Loading ' + styleName() + '…'
  $('empty').textContent = $('styleStatus').textContent = loading
  $('resolution').textContent = ''
  $('retry').hidden = true
  try {
    let next = satelliteAtlas
    if (mode === 'styled') next = filmPlan.style === mapStyle ? atlas : await createStyledAtlas(mapStyle)
    if (version !== previewVersion) return
    await next.prefetchWindow(engineFrames, filmPlan.portrait, mode, position, position + 1)
    if (version !== previewVersion) return
    atlas = next
    filmPlan.style = mapStyle
    renderer = createFilmRenderer({ ...filmPlan, mode, atlas })
    drawPreview()
    $('styleStatus').textContent = ''
    $('loading').hidden = true
    $('preview').hidden = false
    previewReady = true
    requestAnimationFrame(recordVisibleStyle)
    track('preview_ready', { style: mapStyle, source: projectSource(), format: $('format').value, ms: performance.now() - started })
    studioDirty = false
    snapshotCurrentSession()
    checkCodec()
  } catch (error) {
    if (version !== previewVersion) return
    if (mode === 'satellite') {
      track('reliability',{reason:'map_failed'})
      selectMapStyle('midnight')
      satelliteAtlas = null
      await preparePreview(version,started)
      if (version === previewVersion && previewReady) $('styleStatus').textContent = 'Satellite unavailable. Switched to Midnight.'
    } else previewError(error)
  }
}

function settings() {
  return {
    duration: Number($('duration').value === 'custom' ? $('seconds').value : $('duration').value),
    quality:$('quality').value,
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
  if (redraw && previewReady && renderer) drawPreview()
}

function play() {
  if (!previewReady || !renderer) return
  if (position >= frameCount - 1) position = 0
  if (audioBuffer) {
    audioContext.resume()
    source = soundtrack(audioContext, audioBuffer, settings(), position / fps, audioContext.destination)
  }
  $('detail').textContent = 'Playing preview on this device.'
  track('preview_play', { style: mapStyle, source: projectSource(), format: $('format').value })
  playing = true
  lastFrame = performance.now()
  playStart = lastFrame - (position * 1000) / fps
  setIcon('playback', true, 'preview')
}

$('retry').onclick = () => rebuildStudioFilm(position)
$('restart').onclick = () => { pause(false); position = 0; sync(); play() }
$('playback').onclick = () => (playing ? pause() : play())
$('seek').oninput = () => {
  pause(false)
  position = Number($('seek').value)
  sync()
  if (renderer) drawPreview()
}

for (const id of ['period', 'month', 'from', 'to']) $(id).onchange = () => refreshDateWindow(null, activeStep)
$('trim').addEventListener('change', () => {
  if ($('trim').checked) track('feature_use', { source: projectSource(), feature: 'trim' })
})
for (const id of ['trim','duration','quality','language','followRoads']) $(id).onchange = () => {
  $('customLength').hidden = $('duration').value !== 'custom'
  rebuildStudioFilm()
}
$('seconds').oninput = () => { previewReady = false; checkCodec() }
$('seconds').onchange = () => rebuildStudioFilm()
async function checkUltra() {
  const portrait = $('format').value === 'tall'
  const supported = await selectH264Config(portrait?2160:3840,portrait?3840:2160,30)
  if (portrait !== ($('format').value === 'tall')) return
  $('ultra').disabled = !supported
  $('ultra').textContent = supported ? '4K · 30 fps' : '4K unavailable'
  if (!supported && $('quality').value === '2160') {
    $('quality').value = '1080'
    if (data) rebuildStudioFilm()
  }
}
checkUltra()
$('format').onchange = () => {
  checkUltra()
  if (!isDemo && !data?.project?.stops.length && $('duration').value !== 'custom') $('duration').value = $('format').value === 'tall' ? '90' : '180'
  rebuildStudioFilm()
}
$('title').oninput = () => {
  previewVersion++
  pause(false); previewReady = false; checkCodec()
  clearTimeout(titleTimer); titleTimer = setTimeout(() => rebuildStudioFilm(), 300)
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
      drawPreview()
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

let warnedCodec = false
function checkCodec() {
  const hasCodec = (typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined') ||
    (typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function')
  $('playback').disabled = $('restart').disabled = $('seek').disabled = !previewReady
  if (!hasCodec && data && !warnedCodec) { warnedCodec = true; track('reliability',{reason:'unsupported'}) }
  $('export').disabled = $('clip').disabled = !renderer || !previewReady || !hasCodec || (!!$('track').value && !audioBuffer)
  $('codec').textContent = hasCodec
    ? 'On this device · MP4 or WebM, depending on browser support.'
    : 'Video export is unavailable in this browser.'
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
    track('feature_use', { source: projectSource(), feature: 'music' })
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

window.addEventListener('beforeunload',event => {
  if (aborter) { event.preventDefault(); event.returnValue = true }
})
window.addEventListener('pagehide',()=> {
  if (aborter) track('reliability',{reason:'abandoned'})
})
async function exportFilm(clip) {
  if (!previewReady || !renderer || aborter) return
  pause(false)
  const job = aborter = new AbortController()
  const opt = settings()
  const portrait = opt.format === 'tall'
  let activeRenderer = renderer
  const activeRoute = clip ? null : engineRoute
  const clipPos = position
  const started = performance.now()
  const attempt = {
    source: projectSource(), kind: clip ? 'clip' : 'full', style: mapStyle, format: opt.format,
    seconds: clip ? 5 : $('duration').value === 'custom' ? 'custom' : opt.duration, quality:opt.quality, fps, music: Boolean(audioBuffer)
  }
  track('export_start', attempt)
  let stage = 'maps', outcome = 'error', wake, stalled = false, timer, frameStart
  const watchdog = () => {
    clearTimeout(timer)
    timer = setTimeout(()=>{ stalled = true; job.abort() },90000)
  }
  try {
    status(clip ? 'Rendering 5-second HD clip' : 'Rendering your '+opt.quality+'p film', 'Preparing ' + styleName() + '…', true)
    navigator.wakeLock?.request('screen').then(lock=>{
      if (aborter === job) wake = lock
      else lock.release().catch(()=>{})
    }).catch(()=>{})
    watchdog()
    if (opt.quality !== '1080') activeRenderer = createFilmRenderer({...filmPlan,mode:mapMode(),atlas,resolution:Number(opt.quality)})
    const interrupted = new Promise((_,reject)=>job.signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}))
    const blob = await Promise.race([interrupted,exportClientMovie({
      renderer: activeRenderer,
      atlas,
      frames: engineFrames,
      portrait,
      mode: mapMode(),
      fps,
      clipFrame: clip ? clipPos : null,
      audioBuffer,
      options: opt,
      signal: job.signal,
      onFallback:()=>track('reliability',{reason:'recorder'}),
      onStatus: (_phase, text, progress) => {
        if (job.signal.aborted) return
        watchdog()
        stage = _phase
        if (stage === 'rendering') frameStart ??= performance.now()
        const remaining = (performance.now()-frameStart)*(1-progress)/progress/1000
        $('message').textContent = text + (stage==='rendering' && progress>0.02 && progress<1 ? ' · about '+Math.ceil(remaining)+'s left' : '')
        if (progress === null) $('progress').removeAttribute('value')
        else $('progress').value = progress
      }
    })])
    if (job.signal.aborted) return
    if (!blob.size) throw new Error('The recorder returned an empty file.')
    stage = 'finalizing'
    const ext = blob.type.includes('webm') ? 'webm' : 'mp4'
    const safeTitle = opt.title.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'Roamframe'
    const formatTag = styleName() + '_' + (portrait ? 'Vertical' : 'Wide')
    const name = clip ? `${safeTitle}_${formatTag}_5s.${ext}` : `${safeTitle}_${formatTag}.${ext}`
    const [first, end] = frameRange(activeRenderer.totalFrames, fps, clip ? clipPos : null)
    const thumbFrame = first + Math.floor((end - first) * (clip ? 0.5 : 0.65))
    const prepare = frame => atlas.prefetchWindow(engineFrames, portrait, mapMode(), frame, frame + 1, job.signal)
    const { thumbBlob, posterBlob } = await Promise.race([interrupted,captureRenderAssets(activeRenderer, thumbFrame, clip, prepare)])
    if (job.signal.aborted) return
    const durationLabel = clip ? '5s' : (opt.duration >= 60 && opt.duration % 60 === 0 ? `${opt.duration / 60}m` : `${opt.duration}s`)
    const specText = `${styleName()} · ${portrait ? '9:16' : '16:9'} · ${durationLabel} · ${opt.quality}p`
    const kmText = activeRoute ? `${activeRoute.totalKm.toLocaleString('en-US', { maximumFractionDigits: 1 })} km` : ''
    const daysText = activeRoute ? `${activeRoute.days} ${activeRoute.days === 1 ? 'day' : 'days'}` : ''
    const yearText = activeRoute ? (activeRoute.year !== activeRoute.lastYear ? `${activeRoute.year}–${activeRoute.lastYear}` : String(activeRoute.year)) : ''

    const entry = {
      title: opt.title, year: yearText, kmText, daysText, filename: name, mapStyle, imageryYear: mapStyle === 'satellite' ? 2016 : null,
      kind: clip ? '5s HD preview' : 'Full film',
      spec: specText, thumbBlob, posterBlob, videoBlob: blob
    }
    // Make the download available even if storage is blocked or a transaction stalls.
    openShareCardDialog({ ...entry, origin: attempt.source, subtitle: 'Saving in this browser…' })
    outcome = 'success'
    attempt.bytes = blob.size
    attempt.container = ext
    if (!clip && attempt.source !== 'demo') {
      const movie = $('movie')
      movie.oncanplay = () => {
        movie.oncanplay = null
        if (movie.videoWidth && movie.videoHeight && Math.abs(movie.duration - opt.duration) <= 1) {
          track('first_film_ready', { source: attempt.source, format: opt.format })
        }
      }
    }
    const cardUrl = downloadURL
    saveRenderedFilm(entry).catch(() => null).then(saved => {
      if (downloadURL === cardUrl) {
        $('shareSub').textContent = saved?.persisted
          ? 'Saved in this browser for up to 24 hours. Download a copy to keep.'
          : 'Only in this tab. Download before closing or reloading.'
      }
      renderSavedShelf()
    })
  } catch (error) {
    if (job.signal.aborted && !stalled) outcome = 'cancel'
    else {
      const mapFailed = stage === 'maps' && mapMode() === 'satellite'
      track('reliability',{reason:stalled?'timeout':mapFailed?'map_failed':'codec'})
      errorBox(stalled ? 'No progress for 90 seconds. Keep this tab open during export.' : error.message || 'Rendering failed. Try a shorter date range.')
      if (opt.quality !== '720' || mapFailed) {
        const retry = $('safeRetry')
        retry.hidden = false
        retry.textContent = mapFailed ? 'Retry with Midnight' : 'Retry at 720p · 30 fps'
        retry.onclick = async () => {
          $('status').close()
          if (mapFailed) { selectMapStyle('midnight'); satelliteAtlas = null }
          else { $('quality').value = '720'; track('reliability',{reason:'lower_quality'}) }
          await rebuildStudioFilm(Math.round(clipPos * (mapFailed ? 1 : 30/fps)))
          if (previewReady) exportFilm(clip)
        }
      }
    }
  } finally {
    clearTimeout(timer)
    wake?.release().catch(()=>{})
    track('export_end', { ...attempt, outcome, stage, ms: performance.now() - started })
    aborter = null
    if (renderer && previewReady) drawPreview()
  }
}

async function post(action, body = {}) {
  const response = await fetch('/api/' + action, { method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}
function checkLink() {
  if (!/^#remove=[a-f0-9]{64}$/.test(location.hash)) return
  $('confirm').hidden = false
  $('removalStatus').textContent = 'Remove this address from the mailing list.'
  show('removal')
}
if (!offline && (hosted || ['127.0.0.1', 'localhost'].includes(location.hostname))) {
  if (hosted) {
    $('visits').title = 'Page views across all visitors, including reloads'
    $('signupConsent').textContent = 'I agree to receive updates. Store my email in Cloudflare D1 until I unsubscribe.'
    $('hostedPrivacy').hidden = false
  }
  post('visit').then(({ visits }) => {
    const label = hosted ? ' page view' : ' visit'
    $('visits').lastElementChild.textContent = visits.toLocaleString() + label + (visits === 1 ? '' : 's')
    $('visits').hidden = $('signup').hidden = false
  }).catch(() => {})
  $('subscribe').onsubmit = async e => {
    e.preventDefault()
    const button = e.currentTarget.querySelector('button')
    button.disabled = true
    $('unsub').hidden = true
    try {
      const { token } = await post('subscribe', { email: $('email').value, consent: $('consent').checked, website: $('website').value })
      $('subStatus').textContent = token ? 'Saved. Keep the removal link below.' : 'If already subscribed, use your original removal link.'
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

// Install the static app only when requested. Never cache APIs or satellite requests here.
if (!offline && 'serviceWorker' in navigator && document.querySelector('link[rel=manifest]')) {
  const install = $('offlineApp')
  install.hidden = false
  install.onclick = async () => {
    install.disabled = true
    install.textContent = 'Saving offline maps…'
    try {
      const registration = await navigator.serviceWorker.register('./sw.js')
      const worker = registration.installing
      if (worker) await new Promise((resolve,reject)=>{
        worker.onstatechange = () => {
          if (worker.state === 'installed' || worker.state === 'activated') resolve()
          if (worker.state === 'redundant') reject(new Error())
        }
      })
      install.textContent = 'Offline ready · Add to Home Screen from your browser menu'
    } catch {
      install.disabled = false
      install.textContent = 'Could not save offline. Check storage and retry.'
    }
  }
}
