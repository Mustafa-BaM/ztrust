// E2E: adding staff with a link. The owner makes a link, a new person opens it, makes an account and joins with the role chosen;
// the link works once; a link made for an address is only for that address; a cancelled link is dead.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), PASS = 'Secret#2026'
const owner = `inv${run}@example.com`, noura = `noura${run}@example.com`, omar = `omar${run}@example.com`, sara = `sara${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }

const browser = await chromium.launch()
const errors = []
const person = async () => {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } }); const page = await ctx.newPage()
  page.on('pageerror', (e) => { errors.push(e.message); console.log('PAGE ERROR', e.message) })
  return page
}
const signUp = async (page, mail) => { await page.fill('#login-email', mail); await page.fill('#login-password', PASS); await page.getByRole('button', { name: 'Create account' }).last().click() }

// ---------- the owner opens a business
const p = await person()
await p.context().grantPermissions(['clipboard-read', 'clipboard-write'])
await p.goto(APP)
await p.getByRole('button', { name: 'Start 14-day free trial' }).click()
await signUp(p, owner)
await p.selectOption('#ob-country', 'KW'); await p.getByRole('button', { name: 'Next' }).click()
await p.getByRole('button', { name: /^Grocery/ }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Invite Mart'); await p.fill('#ob-name-ar', 'سوق الدعوات'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Huda'); await p.fill('#ob-pin', '9999'); await p.uncheck('#ob-sample').then(() => p.getByRole('button', { name: 'Open my business' }).click())
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${owner}'`)

// ---------- a link for a cashier, no address
await p.goto(APP + '/settings?tab=staff'); await p.locator('#inv-make').waitFor()
assert(await p.locator('#inv-role option').count() >= 8, 'every role but the owner can be given')
assert(!(await p.locator('#inv-role').innerHTML()).includes('value="owner"'), 'the owner role is not on offer')
await p.fill('#inv-name', 'Noura'); await p.selectOption('#inv-role', 'cashier'); await p.click('#inv-make')
await p.locator('#inv-made').waitFor()
const link1 = await p.inputValue('#inv-link')
assert(/\/join\/[0-9a-f]{48}$/.test(link1), 'a link was made: ' + link1)
await p.click('#inv-copy'); await p.getByRole('button', { name: 'Copied' }).waitFor()
assert(await p.evaluate(() => navigator.clipboard.readText()) === link1, 'Copy puts the link on the clipboard')
assert(decodeURIComponent(await p.getAttribute('#inv-wa', 'href')).includes(link1), 'the WhatsApp button carries the link')
await p.locator('#inv-open tbody tr').first().waitFor()
assert(await p.locator('#inv-open tbody tr').count() === 1 && (await p.locator('#inv-open tbody tr').innerText()).includes('Noura'), 'the invitation waits in the list')
assert(!sql(`select token_hash from staff_invites where tenant_id='${T}'`).includes(link1.split('/').pop()), 'the database keeps a fingerprint, not the link')
await p.screenshot({ path: `${SHOTS}/invite-made.png` })
log('the owner made a link for a cashier; it can be copied or sent by WhatsApp, and waits in the list')

// ---------- the new person opens it, makes an account and joins
const n = await person()
await n.goto(link1)
await n.locator('#join-note').waitFor()
const note = await n.locator('#join-note').innerText()
assert(note.includes('Invite Mart') && note.includes('Cashier'), 'the link says who invites and as what: ' + note)
assert(await n.locator('#login-email').isVisible() && await n.locator('.tabs button.on').innerText() === 'Create account', 'and asks for an account, with "Create account" first')
await n.screenshot({ path: `${SHOTS}/invite-join-signin.png` })
await signUp(n, noura)
await n.locator('#join-accept').waitFor()
assert((await n.locator('#join-card').innerText()).includes(noura), 'the page says which account is joining')
// coming back by the front door (as after a confirmation e-mail) returns to the invitation, not to "open a business"
await n.goto(APP + '/'); await n.locator('#join-accept').waitFor()
assert(n.url().includes('/join/'), 'the invitation is remembered: ' + n.url())
await n.click('#join-accept')
await n.locator('.side nav').waitFor({ timeout: 20000 })
assert(sql(`select m.role || '/' || m.display_name || '/' || m.is_active from memberships m join auth.users u on u.id=m.user_id where u.email='${noura}' and m.tenant_id='${T}'`) === 'cashier/Noura/true', 'Noura is a cashier of the business')
assert(await n.evaluate(() => localStorage.getItem('zt.join')) === null, 'the invitation is forgotten once used')
const nav = (await n.locator('.side nav a').allInnerTexts()).join(', ')
await n.goto(APP + '/settings?tab=staff'); await n.waitForTimeout(800)
assert(await n.locator('#inv-make').count() === 0, 'a cashier makes no invitations')
log(`a new person opened the link, made an account and joined as a cashier (menu: ${nav})`)

// ---------- the link works once
const o = await person()
await o.goto(link1)
await o.locator('#join-closed').waitFor()
assert((await o.locator('#join-closed').innerText()).includes('already used'), 'a used link says so')
await p.reload(); await p.locator('#inv-make').waitFor(); await p.waitForTimeout(600)
assert(await p.locator('#inv-open').count() === 0, 'nothing waits any more')
assert(await p.locator(`tr:has-text("Noura")`).count() >= 1, 'and Noura is in the staff list')
log('the link works once; the owner sees the new member in the list')

// ---------- a link made for an address is only for that address
// only roles that sell, serve or cook are handed out on a bare link
await p.fill('#inv-name', 'Sara'); await p.selectOption('#inv-role', 'manager'); await p.click('#inv-make')
await p.getByText("this role needs the person's e-mail", { exact: false }).waitFor()
assert(await p.locator('#inv-made').count() === 0 && sql(`select count(*) from staff_invites where tenant_id='${T}' and role='manager'`) === '0', 'no manager link without an address')
await p.fill('#inv-email', sara.toUpperCase()); await p.click('#inv-make')
await p.locator('#inv-made').waitFor()
const link2 = await p.inputValue('#inv-link')
await o.goto(link2); await o.locator('#join-note').waitFor()
const hint = await o.locator('#join-note').innerText()
assert(hint.includes('@example.com') && !hint.includes(sara), 'the address is hinted, not shown: ' + hint)
await signUp(o, omar)
await o.locator('#join-accept').waitFor(); await o.click('#join-accept')
await o.locator('#join-error').waitFor()
assert((await o.locator('#join-error').innerText()).toLowerCase().includes('another e-mail'), 'another address is refused: ' + await o.locator('#join-error').innerText())
assert(sql(`select count(*) from memberships m join auth.users u on u.id=m.user_id where u.email='${omar}'`) === '0', 'and joined nothing')
await o.click('#join-other'); await o.locator('#login-email').waitFor()
await signUp(o, sara)
await o.locator('#join-accept').waitFor(); await o.click('#join-accept')
await o.locator('.side nav').waitFor({ timeout: 20000 })
assert(sql(`select m.role from memberships m join auth.users u on u.id=m.user_id where u.email='${sara}' and m.tenant_id='${T}'`) === 'manager', 'Sara is a manager')
log('a link made for an address refuses another account and lets the right one in')

// ---------- a cancelled link is dead
await p.reload(); await p.locator('#inv-make').waitFor()
await p.fill('#inv-name', 'Wrong person'); await p.selectOption('#inv-role', 'waiter'); await p.click('#inv-make')
await p.locator('#inv-made').waitFor()
const link3 = await p.inputValue('#inv-link')
// someone who does not want it: the device forgets the invitation and the person goes on to open a business of their own
const d = await person()
await d.goto(link3); await d.locator('#join-note').waitFor(); await signUp(d, `decline-${Date.now()}@example.com`)
await d.locator('#join-later').waitFor(); await d.click('#join-later')
await d.locator('#ob-country').waitFor()
assert(await d.evaluate(() => localStorage.getItem('zt.join')) === null, 'the invitation is forgotten on that device')
await d.reload(); await d.locator('#ob-country').waitFor()
assert(sql(`select count(*) from staff_invites where tenant_id='${T}' and display_name='Wrong person' and accepted_at is null`) === '1', 'and it is still open for the owner to cancel')
await p.locator('#inv-open button[id^="inv-cancel-"]').click()
await p.getByRole('dialog').getByRole('button', { name: 'Cancel invitation' }).click()
await p.locator('#inv-open').waitFor({ state: 'detached' })
assert(await p.locator('#inv-made').count() === 0, 'the cancelled link is no longer shown')
const x = await person()
await x.goto(link3); await x.locator('#join-closed').waitFor()
assert((await x.locator('#join-closed').innerText()).includes('cancelled'), 'a cancelled link says so')
await x.goto(APP + '/join/' + '0'.repeat(48)); await x.locator('#join-closed').waitFor()
assert((await x.locator('#join-closed').innerText()).includes('not valid'), 'a made-up link says nothing about any business')
assert(sql(`select string_agg(action || ':' || n, ',' order by action) from (select action, count(*) n from audit_log where tenant_id='${T}' and action in ('staff.invite','staff.invite_cancel','staff.join') group by 1) a`) === 'staff.invite:3,staff.invite_cancel:1,staff.join:2', 'invitations, joins and cancellations are in the audit log')
log('a cancelled link and a made-up link open nothing; all of it is in the audit log')

// ---------- in Arabic
await p.evaluate(() => localStorage.setItem('zt.lang', 'ar')); await p.reload(); await p.locator('#inv-make').waitFor()
await p.fill('#inv-name', 'خالد'); await p.click('#inv-make'); await p.locator('#inv-made').waitFor()
await p.locator('#inv-made').scrollIntoViewIfNeeded()
await p.screenshot({ path: `${SHOTS}/invite-ar.png` })
const link4 = await p.inputValue('#inv-link')
await x.evaluate(() => localStorage.setItem('zt.lang', 'ar')); await x.goto(link4); await x.locator('#join-note').waitFor()
assert((await x.locator('#join-note').innerText()).includes('سوق الدعوات'), 'the Arabic page names the business in Arabic')
await x.screenshot({ path: `${SHOTS}/invite-join-ar.png` })
assert(errors.length === 0, 'no page errors: ' + errors.join(' | '))
log('the same in Arabic')

await browser.close()
console.log('STAFF INVITE E2E PASSED')
