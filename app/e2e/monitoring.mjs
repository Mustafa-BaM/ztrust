// E2E: a fault in the browser reaches the operator's list once, without anything that names a person; connection faults are not reported.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const log = (...a) => console.log('✓', ...a)
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const tag = 'fault' + Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 8) + 'x'

const browser = await chromium.launch()
const p = await (await browser.newContext()).newPage()
await p.goto(APP + '/?lang=ar'); await p.locator('#login-email').waitFor()
const calls = []; p.on('request', (r) => { if (r.url().includes('log_client_error')) calls.push(r.postData()) })
// a real fault, three times, carrying an e-mail address, a phone number and a session token
for (let i = 0; i < 3; i++) await p.evaluate((t) => setTimeout(() => { throw new Error(`${t} for sami@example.com on +965 5000 1234 with eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop`) }, 0), tag)
// faults of the connection and a rejected promise
await p.evaluate(() => { void Promise.reject(new TypeError('Failed to fetch')); void Promise.reject(new Error('ResizeObserver loop limit exceeded')) })
await p.evaluate((t) => { void Promise.reject(new Error(t + ' promise')) }, tag)
await p.waitForTimeout(1500)
const rows = sql(`select kind || '|' || hits || '|' || route || '|' || lang || '|' || coalesce(tenant_id::text,'-') || '|' || message from client_errors where message like '%${tag}%' order by id`).split('\n')
assert(rows.length === 2, 'two different faults kept: ' + rows.join(' // '))
assert(rows[0].startsWith('error|1|/|ar|-|'), 'kind, screen and language are kept: ' + rows[0])
assert(/<email>/.test(rows[0]) && /<number>/.test(rows[0]) && /<token>/.test(rows[0]) && !/sami@|5000|eyJ/.test(rows[0]), 'the e-mail, the phone and the token are blanked: ' + rows[0])
assert(rows[1].startsWith('promise|1|'), 'a rejected promise is kept as its own kind')
assert(calls.length === 2, 'the same fault is sent once per visit, connection faults never: ' + calls.length)
assert(sql(`select count(*) from client_errors where message ~* 'failed to fetch|ResizeObserver'`) === '0', 'connection and browser noise is not kept')
assert(sql(`select app_version ~ '^(\\d{4}-\\d{2}-\\d{2}|[0-9a-f]{7})$' from client_errors where message like '%${tag}%' limit 1`) === 't', 'the build is recorded')
log('a fault reaches the list once, scrubbed; a rejected promise too; connection noise does not')
// offline: nothing is sent
const before = calls.length
await p.context().setOffline(true)
await p.evaluate((t) => setTimeout(() => { throw new Error(t + ' offline') }, 0), tag); await p.waitForTimeout(600)
assert(calls.length === before, 'nothing is sent while offline')
await p.context().setOffline(false)
sql(`delete from client_errors where message like '%${tag}%'`)
log('offline: nothing is sent')
// a screen that breaks while drawing: the person gets a plain message and a way back, and the fault is reported
const q = await (await browser.newContext()).newPage()
await q.route('**/src/pages/Login.tsx*', (r) => r.fulfill({ contentType: 'text/javascript', body: `export default function Login() { throw new Error('${tag} while drawing') }` }))
await q.goto(APP); await q.getByText('This screen stopped working').waitFor()
assert(await q.locator('#root').innerText() !== '', 'not a blank page')
await q.waitForTimeout(1200)
assert(sql(`select kind from client_errors where message like '%${tag} while drawing%'`) === 'render', 'the broken screen is reported as a render fault')
await q.unroute('**/src/pages/Login.tsx*')
await q.click('#crash-reload'); await q.locator('#login-email').waitFor()
sql(`delete from client_errors where message like '%${tag}%'`)
log('a screen that breaks shows a message with a way back, is reported, and loading again recovers')
await browser.close()
console.log('ALL MONITORING E2E PASSED')
