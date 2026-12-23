// E2E: sign-up with e-mail confirmation, an address that already has an account, wrong password, reset link, expired link.
// Needs a local stack with [auth.email] enable_confirmations = true and the mail catcher (MAIL_URL, default http://127.0.0.1:54324).
import { createRequire } from 'node:module'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://127.0.0.1:5173', MAIL = process.env.MAIL_URL || 'http://127.0.0.1:54324', SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const email = `auth${Date.now()}@example.com`, log = (...a) => console.log('✓', ...a), assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const inbox = async () => (await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent('to:' + email)}`)).json()).messages ?? []
/** the link in the newest message once there are n of them */
async function link(n) {
  for (let i = 0; i < 40; i++) { const m = await inbox(); if (m.length >= n) { const d = await (await fetch(`${MAIL}/api/v1/message/${m[0].ID}`)).json(); return d.HTML.match(/href="([^"]*verify[^"]*)"/)[1].replace(/&amp;/g, '&') } await new Promise((r) => setTimeout(r, 250)) }
  throw new Error(`message ${n} did not arrive`)
}
const b = await chromium.launch(), fresh = async () => { const p = await (await b.newContext({ viewport: { width: 1366, height: 900 } })).newPage(); p.setDefaultTimeout(12000); p.on('pageerror', (e) => { throw e }); return p }
const fill = async (p, pw) => { await p.fill('#login-email', email); if (pw) await p.fill('#login-password', pw) }

let p = await fresh(); await p.goto(`${APP}/?signup`); await fill(p, 'First#2026'); await p.getByRole('button', { name: 'Create account' }).click()
await p.getByText('Check your e-mail to confirm your account').waitFor(); const confirm = await link(1); log('new address: the confirmation e-mail arrives')
await p.getByRole('button', { name: 'Sign in' }).first().click(); await fill(p, 'First#2026'); await p.locator('form button.primary').click()
await p.getByText('Confirm your e-mail first').waitFor(); await new Promise((r) => setTimeout(r, 1200)); await p.click('#login-resend'); await p.getByText('Sent again.').waitFor(); await link(2)
log('signing in before confirming: said plainly, and the e-mail can be sent again')
const again = await link(2); await p.goto(again); await p.locator('#ob-country').waitFor(); log('the link opens the app signed in, at the first setup step')
void confirm

p = await fresh(); await p.goto(`${APP}/?signup`); await fill(p, 'Other#2026'); const before = (await inbox()).length; await p.getByRole('button', { name: 'Create account' }).click()
await p.getByText('This e-mail already has an account').waitFor(); assert((await inbox()).length === before, 'no e-mail is sent for an existing account'); await p.screenshot({ path: `${SHOTS}/auth-1-exists.png` })
// the live server answers "ok" with an empty list of identities: same message
await p.route('**/auth/v1/signup**', (r) => r.fulfill({ json: { id: crypto.randomUUID(), aud: 'authenticated', email, identities: [], app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } }))
await p.goto(`${APP}/?signup`); await fill(p, 'Other#2026'); await p.getByRole('button', { name: 'Create account' }).click(); await p.getByText('This e-mail already has an account').waitFor()
log('an address that already has an account: said plainly instead of "check your e-mail"')
await fill(p, 'Wrong#2026'); await p.locator('form button.primary').click(); await p.getByText('Wrong e-mail or password.').waitFor()
await p.click('#login-reset'); await p.getByRole('button', { name: 'Send the link' }).click(); await p.getByText('If this e-mail has an account').waitFor()
const reset = await link(before + 1); await p.goto(reset); await p.fill('#new-password', 'Second#2026'); await p.screenshot({ path: `${SHOTS}/auth-2-new-password.png` })
await p.getByRole('button', { name: 'Save and continue' }).click(); await p.locator('#ob-country').waitFor(); log('wrong password → reset link → new password → inside the app')

p = await fresh(); await p.goto(APP); await fill(p, 'First#2026'); await p.locator('form button.primary').click(); await p.getByText('Wrong e-mail or password.').waitFor()
await p.fill('#login-password', 'Second#2026'); await p.locator('form button.primary').click(); await p.locator('#ob-country').waitFor(); log('the old password is refused, the new one works')
p = await fresh(); await p.goto(reset); await p.getByText('This link has expired or was already used').waitFor(); log('a used link explains itself and offers a new one')
p = await fresh(); await p.addInitScript(() => localStorage.setItem('zt.lang', 'ar')); await p.goto(APP); await p.click('#login-forgot'); await p.getByRole('button', { name: 'إرسال الرابط' }).waitFor(); await p.screenshot({ path: `${SHOTS}/auth-3-arabic.png` }); log('Arabic')
await b.close(); console.log('E2E AUTH PASSED')
