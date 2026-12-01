// Saves a seller's public answers on the web server once its old process has stopped, so the links saved on chain keep
// working after the seller moves:
//   node --import tsx ops/switch/save-deliveries.ts SELLER_FOLDER OUTPUT_FOLDER
// SELLER_FOLDER holds .agent-data/erc8183-job-<id>.json. Each answer goes through the same filter the seller uses, so a
// stored error never becomes public. Answers go to OUTPUT_FOLDER/200/erc8183/job/<id>/response,
// or to 409/ for a stored error: the same path as in the public link, so the web server can find each file by its path.
// It opens no key, changes nothing in SELLER_FOLDER, and stops if OUTPUT_FOLDER already exists.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { publicDeliverableResponse } from '../../packages/agent-engines/src/public-deliverable.ts'

const [from, to] = process.argv.slice(2).map((p) => resolve(p))
if (process.argv.length !== 4 || !from || !to) { console.error('usage: save-deliveries.ts SELLER_FOLDER OUTPUT_FOLDER'); process.exit(1) }
const source = join(from, '.agent-data')
const ids = readdirSync(source).flatMap((f) => f.match(/^erc8183-job-([0-9]{1,20})\.json$/)?.[1] ?? [])
if (!ids.length) { console.error('FAIL: there are no saved answers in that folder'); process.exit(1) }
const draft = `${to}.new`
if (existsSync(to) || existsSync(draft)) { console.error('FAIL: the output folder already exists; nothing was changed'); process.exit(1) }
mkdirSync(draft)
const count = { 200: 0, 409: 0 }
const folders = [draft]
const folder = (path: string) => { mkdirSync(path); folders.push(path); return path }
const jobs = new Map([200, 409].map((status) => [status, folder(join(folder(join(folder(join(draft, String(status))), 'erc8183')), 'job'))] as const))
for (const id of ids) {
  const view = publicDeliverableResponse(readFileSync(join(source, `erc8183-job-${id}.json`), 'utf8'))
  const file = join(folder(join(jobs.get(view.status)!, id)), 'response')
  writeFileSync(file, view.body, { flag: 'wx' })
  chmodSync(file, 0o644)
  count[view.status]++
}
for (const d of folders) chmodSync(d, 0o755)
renameSync(draft, to)
console.log(`PASS: saved ${ids.length} public answers (${count[200]} normal, ${count[409]} stored errors) in ${to}`)
