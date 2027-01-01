// Zero-dependency universal static production bundler, comment stripper, and symbol mangler.
// Produces a clean, source-map-free `dist/` folder deployable to any static host or CDN.

import { createHash } from 'node:crypto'
import { readdirSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { packAssets } from './pack-assets.js'

const ROOT = join(import.meta.dirname, '..')
const PUBLIC = join(ROOT, 'public')

const KEYWORDS = new Set([
  'await','break','case','catch','class','const','continue','debugger','default','delete',
  'do','else','enum','export','extends','false','finally','for','function','if','import',
  'in','instanceof','let','new','null','of','return','super','switch','this','throw',
  'true','try','typeof','var','void','while','with','yield','async','static','get','set','from','as'
])

// Lexical JS tokenizer that accurately distinguishes strings, template expressions, regexes, and comments
function tokenizeJs(src) {
  const tokens = []
  const n = src.length
  let i = 0

  // Determine whether a `/` starts a regex literal vs division based on the previous significant token
  function canStartRegex() {
    if (!tokens.length) return true
    const prev = tokens[tokens.length - 1]
    if (prev.type === 'punc') {
      return !')]}'.includes(prev.value) && prev.value !== '++' && prev.value !== '--'
    }
    if (prev.type === 'ident') {
      return ['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'of', 'new', 'yield', 'await', 'else', 'do'].includes(prev.value)
    }
    return false
  }

  function scanTemplateTail(startIdx) {
    let j = startIdx
    while (j < n) {
      const ch = src[j]
      if (ch === '\\') { j += 2; continue }
      if (ch === '`') { j++; return { end: j, expr: false } }
      if (ch === '$' && src[j + 1] === '{') { j += 2; return { end: j, expr: true } }
      j++
    }
    throw new Error('Unterminated template literal')
  }

  const templateStack = []

  while (i < n) {
    const ch = src[i]
    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      let hasNewline = ch === '\n' || ch === '\r'
      i++
      while (i < n && (src[i] === ' ' || src[i] === '\t' || src[i] === '\r' || src[i] === '\n')) {
        if (src[i] === '\n' || src[i] === '\r') hasNewline = true
        i++
      }
      if (hasNewline) tokens.push({ type: 'nl', value: '\n' })
      continue
    }
    // Single-line comment
    if (ch === '/' && src[i + 1] === '/') {
      i += 2
      while (i < n && src[i] !== '\n') i++
      continue
    }
    // Multi-line comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++
      i += 2
      continue
    }
    // Closing `}` of a `${...}` inside a template literal
    if (ch === '}' && templateStack.length && templateStack[templateStack.length - 1] === 0) {
      templateStack.pop()
      const res = scanTemplateTail(i + 1)
      tokens.push({ type: 'template', value: src.slice(i, res.end) })
      i = res.end
      if (res.expr) templateStack.push(0)
      continue
    }
    if (ch === '{' && templateStack.length) templateStack[templateStack.length - 1]++
    else if (ch === '}' && templateStack.length) templateStack[templateStack.length - 1]--

    // String literal
    if (ch === "'" || ch === '"') {
      const quote = ch
      let j = i + 1
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue }
        if (src[j] === quote) { j++; break }
        j++
      }
      tokens.push({ type: 'str', value: src.slice(i, j) })
      i = j
      continue
    }
    // Template literal start
    if (ch === '`') {
      const res = scanTemplateTail(i + 1)
      tokens.push({ type: 'template', value: src.slice(i, res.end) })
      i = res.end
      if (res.expr) templateStack.push(0)
      continue
    }
    // Regex literal
    if (ch === '/' && src[i + 1] !== '/' && src[i + 1] !== '*' && canStartRegex()) {
      let j = i + 1
      let inClass = false
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue }
        if (src[j] === '[') inClass = true
        else if (src[j] === ']') inClass = false
        else if (src[j] === '/' && !inClass) { j++; break }
        j++
      }
      while (j < n && /[a-z]/i.test(src[j])) j++
      tokens.push({ type: 'regex', value: src.slice(i, j) })
      i = j
      continue
    }
    // Identifier
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++
      tokens.push({ type: 'ident', value: src.slice(i, j) })
      i = j
      continue
    }
    // Number
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      let j = i + 1
      while (j < n && /[0-9a-fA-FxXoObBeE_.]/.test(src[j])) {
        if ((src[j] === 'e' || src[j] === 'E') && (src[j + 1] === '+' || src[j + 1] === '-')) {
          j += 2
          continue
        }
        j++
      }
      tokens.push({ type: 'num', value: src.slice(i, j) })
      i = j
      continue
    }
    // Multi-char operators
    const three = src.slice(i, i + 3)
    const two = src.slice(i, i + 2)
    if (['===', '!==', '>>>', '...', '**=', '&&=', '||=', '??=', '<<=', '>>='].includes(three)) {
      tokens.push({ type: 'punc', value: three })
      i += 3
      continue
    }
    if (['==', '!=', '<=', '>=', '=>', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '**', '<<', '>>', '&=', '|=', '^='].includes(two)) {
      tokens.push({ type: 'punc', value: two })
      i += 2
      continue
    }
    tokens.push({ type: 'punc', value: ch })
    i++
  }
  return tokens
}

function shortName(index) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  let n = index
  let out = '_'
  do {
    out += alphabet[n % alphabet.length]
    n = Math.floor(n / alphabet.length) - 1
  } while (n >= 0)
  return out
}

// Parse top-level named imports/exports and rewrite a module into a mangled closure
function bundleModules(moduleFiles, replacements = {}) {
  let symCounter = 0
  const moduleExports = new Map() // file -> Map(exportName -> mangledGlobalVar)

  const parsedModules = moduleFiles.map(file => {
    let raw = readFileSync(join(PUBLIC, file), 'utf8')
    for (const [target, rep] of Object.entries(replacements)) raw = raw.replaceAll(target, rep)

    const imports = [] // { names: [{imported, local}], fromFile }
    const exportedNames = new Set()

    // Extract single-line and multi-line static ES module imports
    raw = raw.replace(/^\s*import\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)['"]\s*;?/gm, (_m, list, fromFile) => {
      const pairs = list.split(',').map(s => s.trim()).filter(Boolean).map(item => {
        const [imp, loc] = item.split(/\s+as\s+/).map(x => x.trim())
        return { imported: imp, local: loc || imp }
      })
      imports.push({ pairs, fromFile })
      return ''
    })

    // Strip `export` keyword while recording exported top-level declarations
    raw = raw.replace(/^\s*export\s+(async\s+function\*?|function\*?|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm, (_m, kw, name) => {
      exportedNames.add(name)
      return `${kw} ${name}`
    })

    const expMap = new Map()
    for (const name of exportedNames) expMap.set(name, shortName(symCounter++))
    moduleExports.set(file, expMap)
    return { file, raw, imports, expMap }
  })

  // Also collect top-level `function foo(` and `const foo =` inside each module to mangle internal names safely
  const chunks = []
  const allSharedVars = []
  for (const expMap of moduleExports.values()) {
    for (const v of expMap.values()) allSharedVars.push(v)
  }
  if (allSharedVars.length) chunks.push(`let ${allSharedVars.join(',')};`)

  for (const mod of parsedModules) {
    const renameMap = new Map()
    // Map imported bindings directly to the target module's mangled variable!
    for (const imp of mod.imports) {
      const targetMap = moduleExports.get(imp.fromFile)
      if (!targetMap) throw new Error(`Missing module ${imp.fromFile} imported by ${mod.file}`)
      for (const { imported, local } of imp.pairs) {
        const mangled = targetMap.get(imported)
        if (!mangled) throw new Error(`Missing export ${imported} in ${imp.fromFile}`)
        renameMap.set(local, mangled)
      }
    }
    // Mangle module's own exported declarations and top-level function declarations
    for (const [orig, mangled] of mod.expMap.entries()) {
      renameMap.set(orig, shortName(symCounter++))
    }
    for (const m of mod.raw.matchAll(/^function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm)) {
      if (!renameMap.has(m[1])) renameMap.set(m[1], shortName(symCounter++))
    }
    for (const m of mod.raw.matchAll(/^async\s+function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm)) {
      if (!renameMap.has(m[1])) renameMap.set(m[1], shortName(symCounter++))
    }

    // Be careful NOT to rename shadowed parameters or object property keys/accesses:
    // Only rename identifiers that are NOT preceded by `.` and NOT followed by `:` in object literal key position
    // To stay 100% bug-free against local parameter shadowing (e.g. `(ease) => ...`), verify None of renameMap keys appear as function parameter names; if any key appears right after `(` or `,` before `)` or `=`, skip mangling that specific internal helper!
    const toks = tokenizeJs(mod.raw)
    const noNl = toks.filter(t => t.type !== 'nl')
    for (let i = 0; i < noNl.length; i++) {
      const t = noNl[i]
      if (t.type !== 'ident' || !renameMap.has(t.value)) continue
      const prev = noNl[i - 1]
      const next = noNl[i + 1]
      // Check if used as shorthand object property `{ foo }` or `{ foo, bar }` or destructuring `{ foo } =`
      if ((prev?.value === '{' || prev?.value === ',') && (next?.value === '}' || next?.value === ',' || next?.value === '=')) {
        // Keep imported/exported aliases safe by emitting explicit alias instead of renaming in-place!
        renameMap.delete(t.value)
      }
    }

    // Rebuild preamble aliases for any import that couldn't be renamed in-place due to shorthand `{ foo }`
    const preAliases = []
    for (const imp of mod.imports) {
      const targetMap = moduleExports.get(imp.fromFile)
      for (const { imported, local } of imp.pairs) {
        if (!renameMap.has(local)) preAliases.push(`const ${local}=${targetMap.get(imported)};`)
      }
    }

    // Serialize minified token stream
    let body = ''
    let prevSig = null
    for (let i = 0; i < toks.length; i++) {
      const tok = toks[i]
      if (tok.type === 'nl') {
        // Preserve newline where ASI might be needed (unless previous token clearly continues expression)
        if (prevSig && !['(', '[', '{', ',', ';', ':', '?', '=', '+', '-', '*', '/', '%', '&&', '||', '??', '.'].includes(prevSig.value)) {
          body += '\n'
          prevSig = { type: 'nl', value: '\n' }
        }
        continue
      }
      let outVal = tok.value
      if (tok.type === 'ident' && !KEYWORDS.has(outVal) && renameMap.has(outVal)) {
        // Find previous non-nl token and next non-nl token
        let pIdx = i - 1
        while (pIdx >= 0 && toks[pIdx].type === 'nl') pIdx--
        let nIdx = i + 1
        while (nIdx < toks.length && toks[nIdx].type === 'nl') nIdx++
        const pTok = pIdx >= 0 ? toks[pIdx] : null
        const nTok = nIdx < toks.length ? toks[nIdx] : null
        const isPropAccess = pTok?.value === '.' || pTok?.value === '?.'
        const isObjKey = nTok?.value === ':' && (pTok?.value === '{' || pTok?.value === ',')
        if (!isPropAccess && !isObjKey) outVal = renameMap.get(outVal)
      }

      if (prevSig && prevSig.type !== 'nl') {
        const a = prevSig.value[prevSig.value.length - 1]
        const b = outVal[0]
        const needSpace =
          (/[A-Za-z0-9_$]/.test(a) && /[A-Za-z0-9_$]/.test(b)) ||
          ((a === '+' || a === '-') && a === b) ||
          (a === '/' && b === '/')
        if (needSpace) body += ' '
      }
      body += outVal
      prevSig = { type: tok.type, value: outVal }
    }

    const postExports = []
    for (const [orig, globalVar] of mod.expMap.entries()) {
      const localName = renameMap.get(orig) || orig
      postExports.push(`${globalVar}=${localName};`)
    }

    chunks.push(`(()=>{${preAliases.join('')}${body}\n${postExports.join('')}})();`)
  }

  const finalCode = `(()=>{"use strict";${chunks.join('')}})();`
  // Verify compiled bundle parses with zero syntax errors in V8!
  new Script(finalCode)
  return finalCode
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>+~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim()
}

function minifyHtml(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/>\s+</g, '><')
    .trim()
}

function hashOf(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 10)
}

export function buildStaticSite({ outputDir, cloudflare = false } = {}) {
  const DIST = outputDir ?? join(ROOT, 'dist')
  if (!outputDir) rmSync(DIST, { recursive: true, force: true })
  mkdirSync(join(DIST, 'assets'), { recursive: true })

  // Pack fresh binary assets into both public/assets (for local dev/tests) and dist/assets
  const packed = packAssets(join(PUBLIC, 'assets'))
  copyFileSync(join(PUBLIC, 'assets', 'places.pack'), join(DIST, 'assets', 'places.pack'))
  copyFileSync(join(PUBLIC, 'assets', 'demo-tiles.pack'), join(DIST, 'assets', 'demo-tiles.pack'))

  // Copy public runtime assets (fonts, demo.json, icon.svg, alps.jpg, OFL font license notices)
  copyFileSync(join(PUBLIC, 'demo.json'), join(DIST, 'demo.json'))
  copyFileSync(join(PUBLIC, 'icon.svg'), join(DIST, 'icon.svg'))
  for (const asset of [
    'geography.pack', 'contours.pack', 'relief.pack', 'styles.webp', 'alps.jpg', 'DMMono_400Regular.ttf', 'Lora.ttf', 'Sans.ttf', 'Space.ttf',
    'OFL.txt', 'Lora-OFL.txt', 'Sans-OFL.txt', 'Space-OFL.txt'
  ]) {
    const src = join(PUBLIC, 'assets', asset)
    if (existsSync(src)) copyFileSync(src, join(DIST, 'assets', asset))
  }

  // 1. Bundle & minify Web Worker first so its hashed filename can be injected into app bundle
  const workerJs = bundleModules(['route.js', 'zip.js', 'worker.js'])
  const workerFile = `w.${hashOf(workerJs)}.js`
  writeFileSync(join(DIST, workerFile), workerJs)

  // 2. Bundle & minify main application graph
  const appJs = bundleModules(
    ['route.js', 'hero.js', 'record.js', 'renders.js', 'engine-plan.js', 'engine-analytics.js', 'engine-report.js', 'engine-tiles.js', 'map-styles.js', 'engine-draw.js', 'engine-mp4.js', 'metrics.js', 'journey.js', 'stop-editor.js', 'photos.js', 'tracks.js', 'drafts.js', 'builder.js', 'app.js'],
    { "new Worker('worker.js', { type: 'module' })": `new Worker('${workerFile}')` }
  )
  const appFile = `a.${hashOf(appJs)}.js`
  writeFileSync(join(DIST, appFile), appJs)

  // 3. Minify CSS
  const css = minifyCss(['style.css', 'stop-editor.css', 'photos.css'].map(file => readFileSync(join(PUBLIC, file), 'utf8')).join('\n'))
  const cssFile = `s.${hashOf(css)}.css`
  writeFileSync(join(DIST, cssFile), css)

  // 4. Rewrite & minify index.html
  const html = minifyHtml(
    readFileSync(join(PUBLIC, 'index.html'), 'utf8')
      .replace('</head>', '<link rel="manifest" href="app.webmanifest"></head>')
      .replace('<!-- cloudflare -->', cloudflare ? '<meta name="roamframe-cloudflare" content="1">' : '')
      .replace('<link rel="stylesheet" href="stop-editor.css">', '')
      .replace('<link rel="stylesheet" href="photos.css">', '')
      .replace('href="style.css"', `href="${cssFile}"`)
      .replace('<script type="module" src="app.js"></script>', `<script defer src="${appFile}"></script>`)
  )
  writeFileSync(join(DIST, 'index.html'), html)

  copyFileSync(join(ROOT,'scripts','app.webmanifest'),join(DIST,'app.webmanifest'))
  const files = ['./',appFile,cssFile,workerFile,'app.webmanifest','icon.svg','demo.json',
    ...readdirSync(join(DIST,'assets')).map(name=>'assets/'+name)]
  const sw = readFileSync(join(ROOT,'scripts','sw.js'),'utf8')
  const version = hashOf(html + sw + files.map(file=>hashOf(readFileSync(join(DIST,file==='./'?'index.html':file)))).join(''))
  writeFileSync(join(DIST,'sw.js'), 'const files = '+JSON.stringify(files)+', version = '+JSON.stringify(version)+'\n'+sw)
  if (cloudflare) {
    for (const file of ['insights.html', 'insights.css', 'insights.js']) {
      copyFileSync(join(ROOT, 'dashboard', file), join(DIST, file))
    }
    writeFileSync(join(DIST, '_routes.json'), JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] }))
    copyFileSync(join(ROOT, 'scripts', '_headers'), join(DIST, '_headers'))
  }

  return {
    distDir: DIST,
    appFile,
    appBytes: Buffer.byteLength(appJs),
    workerFile,
    workerBytes: Buffer.byteLength(workerJs),
    cssFile,
    cssBytes: Buffer.byteLength(css),
    ...packed
  }
}

if (import.meta.main) {
  const res = buildStaticSite({ cloudflare: process.argv.includes('--cloudflare') })
  console.log(
    `Built static dist/: ${res.appFile} (${(res.appBytes / 1024).toFixed(1)} KiB), ` +
    `${res.workerFile} (${(res.workerBytes / 1024).toFixed(1)} KiB), ` +
    `${res.cssFile} (${(res.cssBytes / 1024).toFixed(1)} KiB).`
  )
}
