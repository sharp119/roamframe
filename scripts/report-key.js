// The key stays on this machine. Only its digest goes in the deployment config.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'

const environment = process.argv[2]
if (!['local', 'preview', 'production'].includes(environment)) {
  throw new Error('Run node scripts/report-key.js local, preview or production')
}
const key = randomBytes(32).toString('hex')
const file = '.local/' + environment + '-insights.key'
mkdirSync('.local', { recursive: true, mode: 0o700 })
writeFileSync(file, key, { mode: 0o600, flag: 'wx' })
console.error('Keep ' + file + ' private. Add the following binding to the ignored wrangler.toml.')
console.log(environment === 'local' ? '[vars]' : '[env.' + environment + '.vars]')
console.log('REPORT_KEY_HASH = "' + createHash('sha256').update(key).digest('hex') + '"')
