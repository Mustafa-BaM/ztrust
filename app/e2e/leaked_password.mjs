// A new password that is in the public lists of leaked passwords is refused at sign-up; a clean one passes; the service being down stops nobody;
// and only 5 characters of the fingerprint leave the device. The outside service is played by the test.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const sha = (p) => createHash('sha1').update(p).digest('hex').toUpperCase()
const BAD = 'password123', asked = []
const b = await chromium.launch()
async function signUp(password, mode) {
  const p = await (await b.newContext()).newPage()
  await p.route('https://api.pwnedpasswords.com/**', (r) => {
    asked.push(r.request().url())
    if (mode === 'down') return r.abort()
    return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: `0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n${sha(BAD).slice(5)}:2266677\r\n${sha('padding').slice(5)}:0` })
  })
  let sent = false
  p.on('request', (r) => { if (r.url().includes('/auth/v1/signup')) sent = true })
  await p.goto(APP)
  await p.getByRole('button', { name: 'Start 14-day free trial' }).first().click()
  await p.fill('#login-email', `leak${Date.now()}${Math.floor(Math.random() * 1e6)}@test.ztrust`)
  await p.fill('#login-password', password)
  await p.locator('form button.primary').click()
  const said = await Promise.race([p.getByText('public lists of leaked passwords').waitFor().then(() => 'refused'), p.locator('#ob-country').waitFor().then(() => 'in')])
  await p.context().close()
  return { said, sent }
}
let r = await signUp(BAD); assert(r.said === 'refused' && !r.sent, 'a leaked password is refused before an account is made')
console.log('✓ a leaked password is refused, and no account is made')
r = await signUp('Secret#2026'); assert(r.said === 'in', 'a clean password passes'); console.log('✓ a clean password passes')
r = await signUp(BAD, 'down'); assert(r.said === 'in', 'the service being down stops nobody'); console.log('✓ when the list cannot be reached, sign-up goes on')
assert(asked.length === 3 && asked.every((u) => /\/range\/[0-9A-F]{5}$/.test(u)), 'only 5 characters are sent: ' + asked); console.log('✓ only 5 characters of the fingerprint are sent')
await b.close()
console.log('LEAKED PASSWORD PASSED')
