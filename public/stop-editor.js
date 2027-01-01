import { createStyledAtlas } from './map-styles.js'
import { R, WORLD } from './engine-plan.js'
import { validJourneyDate } from './journey.js'

const TO_DEGREES = 180 / Math.PI
const SEARCH_LIMIT = 6
const MODES = [
  ['', 'Unspecified'], ['walk', 'Walking'], ['bike', 'Cycling'],
  ['road', 'Car or bus'], ['rail', 'Train'], ['flight', 'Flight'], ['boat', 'Boat']
]
const cityIndexes = new WeakMap()
let editorNumber = 0

export function validStopDay(day, monthOnly = false) {
  return validJourneyDate(day) && day.length === (monthOnly ? 7 : 10)
}

function searchableName(name) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function cityIndex(gazetteer) {
  if (!gazetteer) return []
  if (cityIndexes.has(gazetteer)) return cityIndexes.get(gazetteer)
  const cities = []
  for (let i = 0; i < gazetteer.total; i++) {
    const name = gazetteer.nameAt(i)
    const lon = gazetteer.xs[i] / R * TO_DEGREES
    const lat = Math.atan(Math.sinh(-gazetteer.ys[i] / R)) * TO_DEGREES
    cities.push({ name, lon, lat, rank: gazetteer.ranks[i], key: searchableName(name) })
  }
  cities.sort((a, b) => a.rank - b.rank)
  cityIndexes.set(gazetteer, cities)
  return cities
}

export function searchStopCities(gazetteer, query) {
  const key = searchableName(query)
  if (key.length < 2) return []
  const tiers = [[], [], [], []]
  for (const city of cityIndex(gazetteer)) {
    const position = city.key.indexOf(key)
    if (position < 0) continue
    const tier = city.key === key ? 0 : position === 0 ? 1 : city.key[position - 1] === ' ' ? 2 : 3
    const group = tiers[tier]
    if (group.length === SEARCH_LIMIT) continue
    const duplicate = group.some(other => other.key === city.key &&
      Math.abs(other.lat - city.lat) < 0.12 && Math.abs(other.lon - city.lon) < 0.12)
    if (!duplicate) group.push(city)
  }
  return tiers.flat().slice(0, SEARCH_LIMIT)
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value))
}

function wrapLongitude(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180
}

function coordsLabel(place) {
  const lat = `${Math.abs(place.lat).toFixed(2)}° ${place.lat < 0 ? 'S' : 'N'}`
  const lon = `${Math.abs(place.lon).toFixed(2)}° ${place.lon < 0 ? 'W' : 'E'}`
  return `${lat} · ${lon}`
}

function placeFrom(initial) {
  if (!Number.isFinite(initial.lat) || !Number.isFinite(initial.lon) ||
    Math.abs(initial.lat) > 90 || Math.abs(initial.lon) > 180) return null
  return { lat: initial.lat, lon: initial.lon, name: typeof initial.name === 'string' ? initial.name : '' }
}

function makeElement(tag, className, content = '') {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (content) node.textContent = content
  return node
}

function editorButton(className, label) {
  const button = makeElement('button', className, label)
  button.type = 'button'
  return button
}

function localMap(canvas, gazetteer, applyPin) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  let backdrop, disposed = false
  const northing = value => Math.asinh(Math.tan(clamp(value,-85.05,85.05)/TO_DEGREES))*TO_DEGREES
  const latitude = value => Math.atan(Math.sinh(value/TO_DEGREES))*TO_DEGREES
  createStyledAtlas('midnight').then(atlas => { backdrop = atlas; redraw() }).catch(() => {}) // dots still work offline
  let pin = null
  let lon = 0
  let lat = 12
  let span = 360
  let width = 0
  let height = 0
  let frame = 0
  let drag = null

  function setupSize() {
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (!width || !height) return 0
    const density = Math.min(devicePixelRatio || 1, 2)
    const pixelWidth = Math.round(width * density)
    const pixelHeight = Math.round(height * density)
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth
      canvas.height = pixelHeight
    }
    ctx.setTransform(density, 0, 0, density, 0, 0)
    return width / span
  }

  function drawGrid(scale) {
    const step = span >= 120 ? 30 : span >= 30 ? 10 : span >= 8 ? 2 : span >= 2 ? 0.5 : 0.1
    const xStart = Math.ceil((lon - span / 2) / step) * step
    const yStart = Math.ceil((lat - height / (2 * scale)) / step) * step
    ctx.beginPath()
    for (let gridLon = xStart; gridLon <= lon + span / 2; gridLon += step) {
      const x = width / 2 + (gridLon - lon) * scale
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
    }
    for (let gridLat = Math.max(-90, yStart); gridLat <= Math.min(90, lat + height / (2 * scale)); gridLat += step) {
      const y = height / 2 - (gridLat - lat) * scale
      ctx.moveTo(0, y)
      ctx.lineTo(width, y)
    }
    ctx.strokeStyle = '#25443f'
    ctx.lineWidth = 0.7
    ctx.stroke()
  }

  function drawCities(scale) {
    const labels = []
    const labelRank = span > 90 ? 1 : span > 24 ? 2 : span > 6 ? 3 : 4
    const dotStyles = ['#a5e3d5', '#71b0a1', '#4b8b7c', '#3b776a', '#357166']
    const cities = cityIndex(gazetteer)
    ctx.font = '11px system-ui, sans-serif'
    ctx.textBaseline = 'middle'
    // Smaller towns form the background at world scale.
    for (let i = cities.length - 1; i >= 0; i--) {
      const city = cities[i]
      const x = width / 2 + wrapLongitude(city.lon - lon) * scale
      const y = height / 2 - (northing(city.lat) - lat) * scale
      if (x < 0 || x > width || y < 0 || y > height) continue
      const radius = city.rank < labelRank ? 1.45 : span > 60 ? 0.5 : 0.85
      ctx.fillStyle = dotStyles[city.rank] || dotStyles[4]
      ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
      if (city.rank <= labelRank && x >= 10 && y >= 16 && y <= height - 16) labels.push({ city, x, y })
    }
    const placed = []
    for (let i = labels.length - 1; i >= 0 && placed.length < 16; i--) {
      const { city, x, y } = labels[i]
      const right = x + ctx.measureText(city.name).width + 9
      if (right > width - 6 || placed.some(label =>
        Math.abs(label.y - y) < 17 && x < label.right + 6 && right > label.x - 6)) continue
      placed.push({ x, y, right })
      ctx.strokeStyle = '#101c1b'
      ctx.lineWidth = 3
      ctx.fillStyle = '#c2d9d3'
      ctx.strokeText(city.name, x + 5, y)
      ctx.fillText(city.name, x + 5, y)
    }
  }

  function draw() {
    frame = 0
    const scale = setupSize()
    if (!scale) return
    ctx.fillStyle = '#101c1b'
    ctx.fillRect(0, 0, width, height)
    if (backdrop) backdrop.draw(ctx,lon*WORLD/360,-lat*WORLD/360,span*WORLD/360,width,height,false,'styled',redraw,true)
    else drawGrid(scale)
    drawCities(scale)
    ctx.beginPath()
    ctx.moveTo(width / 2 - 5, height / 2)
    ctx.lineTo(width / 2 + 5, height / 2)
    ctx.moveTo(width / 2, height / 2 - 5)
    ctx.lineTo(width / 2, height / 2 + 5)
    ctx.lineWidth = 1
    ctx.strokeStyle = '#bbded099'
    ctx.stroke()
    if (!pin) return
    const x = width / 2 + wrapLongitude(pin.lon - lon) * scale
    const y = height / 2 - (northing(pin.lat) - lat) * scale
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x - 5.5, y - 7)
    ctx.arc(x, y - 12, 7.5, Math.PI * 0.77, Math.PI * 0.23)
    ctx.closePath()
    ctx.fillStyle = '#a6f4df'
    ctx.fill()
    ctx.strokeStyle = '#101c1b'
    ctx.lineWidth = 1.5
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(x, y - 12, 2.2, 0, Math.PI * 2)
    ctx.fillStyle = '#173c34'
    ctx.fill()
  }

  function redraw() {
    if (!disposed && !frame) frame = requestAnimationFrame(draw)
  }

  function move(dx, dy) {
    lon = wrapLongitude(lon + dx)
    lat = clamp(lat + dy, -180, 180)
    redraw()
  }

  function zoom(multiplier, x = width / 2, y = height / 2) {
    const previous = span
    span = clamp(previous * multiplier, 0.25, 360)
    const delta = (previous - span) / Math.max(1, width)
    move((x - width / 2) * delta, (height / 2 - y) * delta)
  }

  function placePin(x, y) {
    const scale = span / Math.max(1, width)
    applyPin({
      lat: Number(clamp(latitude(lat + (height / 2 - y) * scale), -85.05, 85.05).toFixed(6)),
      lon: Number(wrapLongitude(lon + (x - width / 2) * scale).toFixed(6)),
      name: ''
    })
  }

  const observer = new ResizeObserver(redraw)
  observer.observe(canvas)
  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return
    drag = { x: event.clientX, y: event.clientY, id: event.pointerId, lon, lat, moved: false }
    canvas.setPointerCapture(event.pointerId)
  })
  canvas.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (Math.hypot(dx, dy) >= 5) drag.moved = true
    if (!drag.moved) return
    const scale = span / Math.max(1, width)
    lon = wrapLongitude(drag.lon - dx * scale)
    lat = clamp(drag.lat + dy * scale, -180, 180)
    redraw()
  })
  canvas.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return
    if (!drag.moved) {
      const rect = canvas.getBoundingClientRect()
      placePin(event.clientX - rect.left, event.clientY - rect.top)
    }
    drag = null
  })
  canvas.addEventListener('lostpointercapture', event => {
    if (drag?.id === event.pointerId) drag = null
  })
  canvas.addEventListener('wheel', event => {
    if (document.activeElement !== canvas || !event.deltaY) return
    event.preventDefault()
    const rect = canvas.getBoundingClientRect()
    zoom(event.deltaY < 0 ? 0.77 : 1.3, event.clientX - rect.left, event.clientY - rect.top)
  }, { passive: false })
  canvas.addEventListener('keydown', event => {
    const amount = span / 8
    switch (event.key) {
      case 'ArrowLeft': move(-amount, 0); break
      case 'ArrowRight': move(amount, 0); break
      case 'ArrowUp': move(0, amount); break
      case 'ArrowDown': move(0, -amount); break
      case '+':
      case '=': zoom(0.5); break
      case '-': zoom(2); break
      case 'Enter':
      case ' ': placePin(width / 2, height / 2); break
      default: return
    }
    event.preventDefault()
  })

  return {
    zoom,
    centerOn(place) {
      if (place) {
        lat = northing(place.lat)
        lon = place.lon
        span = Math.min(span, 12)
      }
      redraw()
    },
    mark(place) {
      pin = place
      redraw()
    },
    dispose() {
      disposed = true
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }
}

export async function editStop(initial = {}, { gazetteer, first = false, photo = false, title } = {}) {
  const uid = `stop-editor-${++editorNumber}`
  const opener = document.activeElement
  const bulkPhoto = photo && initial.photoCount > 1
  let place = placeFrom(initial)
  let placeChanged = false
  let pin = false
  let monthOnly = !photo && validStopDay(initial.day, true)
  const dialog = makeElement('dialog', 'stopEditor')
  dialog.setAttribute('aria-labelledby', `${uid}-title`)
  const photoTitle = bulkPhoto ? `Edit ${initial.photoCount} photos` : 'Edit photo details'
  const heading = makeElement('h2', '', title ?? (photo ? photoTitle : place ? 'Edit stop' : 'Add a stop'))
  heading.id = `${uid}-title`
  heading.tabIndex = -1
  heading.autofocus = true
  const close = editorButton('stopEditorClose', '×')
  close.setAttribute('aria-label', 'Close')
  const head = makeElement('div', 'stopEditorHead')
  head.append(heading, close)

  const form = makeElement('form')
  form.noValidate = true
  const fields = makeElement('div', 'stopEditorFields')
  if (bulkPhoto) fields.append(makeElement('p', 'stopEditorHint',
    'Changing the date or location applies that detail to all selected photos.'))
  const dateField = makeElement('div', 'stopEditorField')
  const dateHead = makeElement('div', 'stopEditorLabelRow')
  const dateLabel = makeElement('label')
  const precision = editorButton('stopEditorTextButton')
  precision.hidden = photo
  const date = makeElement('input')
  date.type = 'date'
  date.id = `${uid}-date`
  date.required = !bulkPhoto
  date.min = '1900-01-01'
  date.max = '9999-12-31'
  date.value = validStopDay(initial.day) ? initial.day : ''
  const month = makeElement('input')
  month.type = 'month'
  month.id = `${uid}-month`
  month.required = true
  month.min = '1900-01'
  month.max = '9999-12'
  month.placeholder = 'YYYY-MM'
  month.value = validStopDay(initial.day, true) ? initial.day : date.value.slice(0, 7)
  dateHead.append(dateLabel, precision)
  dateField.append(dateHead, date, month)
  fields.append(dateField)

  const where = makeElement('div', 'stopEditorField')
  const whereHead = makeElement('div', 'stopEditorLabelRow')
  const cityLabel = makeElement('label', '', 'Location')
  const city = makeElement('input')
  city.id = `${uid}-city`
  city.type = 'text'
  city.autocomplete = 'off'
  city.maxLength = 100
  city.placeholder = 'Search cities'
  cityLabel.htmlFor = city.id
  city.setAttribute('role', 'combobox')
  city.setAttribute('aria-autocomplete', 'list')
  city.setAttribute('aria-expanded', 'false')
  city.setAttribute('aria-required', String(!bulkPhoto && !place))
  const showMap = editorButton('stopEditorTextButton', 'Choose on map')
  showMap.setAttribute('aria-expanded', 'false')
  showMap.setAttribute('aria-controls', `${uid}-map`)
  whereHead.append(cityLabel, showMap)

  const options = makeElement('div', 'stopEditorOptions')
  options.id = `${uid}-options`
  options.hidden = true
  options.setAttribute('role', 'listbox')
  options.setAttribute('aria-label', 'Cities')
  city.setAttribute('aria-controls', options.id)
  const status = makeElement('p', 'stopEditorHint')
  status.setAttribute('role', 'status')
  status.hidden = true
  const selection = makeElement('div', 'stopEditorSelection')
  selection.setAttribute('aria-live', 'polite')
  const selectedName = makeElement('strong')
  const selectedCoords = makeElement('span')
  selection.append(selectedName, selectedCoords)
  const nameField = makeElement('div', 'stopEditorField stopEditorPinName')
  const nameLabel = makeElement('label', '', 'Name this pin (optional)')
  const pinName = makeElement('input')
  pinName.id = `${uid}-name`
  pinName.type = 'text'
  pinName.autocomplete = 'off'
  pinName.maxLength = 100
  pinName.placeholder = 'e.g. Trailhead'
  nameLabel.htmlFor = pinName.id
  nameField.append(nameLabel, pinName)

  const mapPanel = makeElement('div', 'stopEditorMapPanel')
  mapPanel.hidden = true
  mapPanel.id = `${uid}-map`
  const mapViewport = makeElement('div', 'stopEditorMapViewport')
  const canvas = makeElement('canvas', 'stopEditorMap')
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'application')
  canvas.setAttribute('aria-label', 'Offline city map')
  canvas.setAttribute('aria-describedby', `${uid}-map-help`)
  const zoomGroup = makeElement('div', 'stopEditorZoom')
  const zoomIn = editorButton('', '+')
  const zoomOut = editorButton('', '−')
  zoomIn.setAttribute('aria-label', 'Zoom in')
  zoomOut.setAttribute('aria-label', 'Zoom out')
  zoomGroup.append(zoomIn, zoomOut)
  mapViewport.append(canvas, zoomGroup)
  const mapHelp = makeElement('p', 'stopEditorHint',
    'Drag to move the map and tap to drop a pin. On a keyboard, use the arrow keys to move and Enter to drop.')
  mapHelp.id = `${uid}-map-help`
  mapPanel.append(mapViewport, mapHelp)
  where.append(whereHead, city, options, status, mapPanel, selection, nameField)
  fields.append(where)

  const mode = makeElement('select')
  mode.id = `${uid}-mode`
  if (!first && !photo) {
    const modeField = makeElement('div', 'stopEditorField')
    const modeLabel = makeElement('label', '', 'Travel from previous stop')
    modeLabel.htmlFor = mode.id
    for (const [value, label] of MODES) mode.add(new Option(label, value))
    if (MODES.some(([value]) => value === initial.mode)) mode.value = initial.mode
    modeField.append(modeLabel, mode)
    fields.append(modeField)
  }

  const error = makeElement('p', 'stopEditorError')
  error.setAttribute('role', 'alert')
  error.id = `${uid}-error`
  error.hidden = true
  fields.append(error)
  const cancel = editorButton('stopEditorCancel', 'Cancel')
  const photoSave = bulkPhoto ? 'Apply changes' : 'Save photo details'
  const save = editorButton('stopEditorSave', photo ? photoSave : 'Save stop')
  save.type = 'submit'
  const actions = makeElement('div', 'stopEditorActions')
  actions.append(cancel, save)
  form.append(fields, actions)
  dialog.append(head, form)

  let map = null
  let results = []
  let active = -1
  let invalidField = null
  let response = null

  function syncDate() {
    date.hidden = monthOnly
    date.disabled = monthOnly
    month.hidden = !monthOnly
    month.disabled = !monthOnly
    dateLabel.htmlFor = monthOnly ? month.id : date.id
    dateLabel.textContent = monthOnly ? 'Month' : 'Date'
    precision.textContent = monthOnly ? 'Use exact date' : 'Use month instead'
  }

  function clearError(field) {
    if (invalidField !== field) return
    invalidField?.removeAttribute('aria-invalid')
    invalidField?.removeAttribute('aria-describedby')
    invalidField = null
    error.hidden = true
  }

  function showError(field, message) {
    clearError(invalidField)
    invalidField = field
    error.textContent = message
    error.hidden = false
    field.setAttribute('aria-invalid', 'true')
    field.setAttribute('aria-describedby', error.id)
    field.focus()
  }

  function showSelection() {
    selection.hidden = !place
    nameField.hidden = !pin
    if (!place) return
    selectedName.textContent = pin ? 'Dropped pin' : place.name || 'Selected location'
    selectedCoords.textContent = coordsLabel(place)
    if (pin) pinName.value = place.name
    map?.mark(place)
  }

  function hideResults() {
    options.hidden = true
    status.hidden = true
    city.setAttribute('aria-expanded', 'false')
    city.removeAttribute('aria-activedescendant')
    active = -1
  }

  function choosePlace(item, dropped = false) {
    const name = dropped && pin ? place.name : item.name
    place = { lat: item.lat, lon: item.lon, name }
    placeChanged = true
    pin = dropped
    city.value = ''
    hideResults()
    clearError(city)
    showSelection()
    city.setAttribute('aria-required', 'false')
    if (!dropped) map?.centerOn(place)
  }

  function renderResults() {
    hideResults()
    const value = city.value.trim()
    if (!value) return
    results = searchStopCities(gazetteer, value)
    if (!results.length) {
      status.textContent = searchableName(value).length < 2
        ? 'Enter at least two characters.' : 'No matching cities. Try another spelling or choose on the map.'
      status.hidden = false
      return
    }
    options.replaceChildren()
    results.forEach((item, index) => {
      const option = makeElement('div', 'stopEditorOption')
      option.id = `${uid}-city-${index}`
      option.setAttribute('role', 'option')
      option.setAttribute('aria-selected', 'false')
      option.append(makeElement('strong', '', item.name), makeElement('span', '', coordsLabel(item)))
      option.addEventListener('mousedown', event => event.preventDefault())
      option.addEventListener('click', () => {
        choosePlace(item)
        city.focus()
      })
      options.append(option)
    })
    options.hidden = false
    city.setAttribute('aria-expanded', 'true')
  }

  syncDate()
  showSelection()
  close.addEventListener('click', () => dialog.close())
  cancel.addEventListener('click', () => dialog.close())
  precision.addEventListener('click', () => {
    if (monthOnly && date.value.slice(0, 7) !== month.value) date.value = ''
    if (!monthOnly && validStopDay(date.value)) month.value = date.value.slice(0, 7)
    clearError(monthOnly ? month : date)
    monthOnly = !monthOnly
    syncDate()
    const activeDate = monthOnly ? month : date
    activeDate.focus()
  })
  date.addEventListener('input', () => clearError(date))
  month.addEventListener('input', () => clearError(month))
  city.addEventListener('input', renderResults)
  city.addEventListener('focus', renderResults)
  city.addEventListener('blur', hideResults)
  city.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'Escape' && (!options.hidden || !status.hidden)) {
      event.preventDefault()
      hideResults()
      return
    }
    if (!city.value.trim()) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!options.hidden) choosePlace(results[active < 0 ? 0 : active])
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    if (options.hidden) renderResults()
    if (options.hidden) return
    event.preventDefault()
    options.children[active]?.setAttribute('aria-selected', 'false')
    active = event.key === 'ArrowDown' ? Math.min(results.length - 1, active + 1)
      : active < 0 ? results.length - 1 : Math.max(0, active - 1)
    const option = options.children[active]
    option.setAttribute('aria-selected', 'true')
    city.setAttribute('aria-activedescendant', option.id)
    option.scrollIntoView({ block: 'nearest' })
  })
  showMap.addEventListener('click', () => {
    hideResults()
    mapPanel.hidden = !mapPanel.hidden
    showMap.setAttribute('aria-expanded', String(!mapPanel.hidden))
    showMap.textContent = mapPanel.hidden ? 'Choose on map' : 'Hide map'
    if (mapPanel.hidden) return
    if (!map) {
      map = localMap(canvas, gazetteer, item => choosePlace(item, true))
      map?.mark(place)
      map?.centerOn(place)
    }
    if (map) canvas.focus()
  })
  zoomIn.addEventListener('click', () => map?.zoom(0.5))
  zoomOut.addEventListener('click', () => map?.zoom(2))
  pinName.addEventListener('input', () => { place.name = pinName.value })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const input = monthOnly ? month : date
    const day = input.value.trim()
    const preserveDay = bulkPhoto && (!day || day === initial.day)
    if (input.validity.badInput || (!preserveDay && !validStopDay(day, monthOnly))) {
      showError(input, monthOnly ? 'Enter a valid month from 1900 to 9999.' : 'Enter a valid date from 1900 to 9999.')
      return
    }
    if (!place && !bulkPhoto) {
      showError(city, 'Select a city or drop a pin on the map.')
      return
    }
    const selected = bulkPhoto && !placeChanged ? null : place
    response = {
      day: preserveDay ? '' : day,
      lat: selected?.lat ?? null,
      lon: selected?.lon ?? null,
      name: selected?.name.trim() || (pin ? 'Dropped pin' : ''),
      mode: first || photo ? '' : mode.value
    }
    dialog.close()
  })

  document.body.append(dialog)
  dialog.showModal()
  heading.focus()
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      map?.dispose()
      dialog.remove()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
      resolve(response)
    }, { once: true })
  })
}
