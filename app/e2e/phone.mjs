// E2E on a phone (390 × 844): set up a restaurant, open a shift, sell from the products with the ticket over them, More menu, reports picker, language, sign out.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173', DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const mail = `phone${Date.now()}@example.com`, log = (...a) => console.log('✓', ...a), assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const b = await chromium.launch(), p = await (await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })).newPage()
p.setDefaultTimeout(15000); const errors = []; p.on('pageerror', (e) => errors.push(e.message))
const wide = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth)

await p.goto(APP); await p.getByRole('button', { name: 'Start 14-day free trial' }).tap()
await p.fill('#login-email', mail); await p.fill('#login-password', 'Secret#2026'); await p.getByRole('button', { name: 'Create account' }).tap()
await p.selectOption('#ob-country', 'KW'); await p.getByRole('button', { name: 'Next' }).tap()
await p.locator('.choice.profile').filter({ has: p.locator('b', { hasText: /^Restaurant$/ }) }).tap(); await p.getByRole('button', { name: 'Next' }).tap()
await p.fill('#ob-name', 'Phone Grill'); await p.getByRole('button', { name: 'Next' }).tap()
await p.fill('#ob-display', 'Owner'); await p.fill('#ob-pin', '4321'); await p.getByRole('button', { name: 'Open my business' }).tap(); await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${mail}'`)
assert(await p.locator('.side nav > *').count() === 5, 'four screens and More at the bottom'); log('business set up on the phone; four screens and More at the bottom')

await p.goto(`${APP}/shift`); await p.fill('#shift-float', '20'); await p.getByRole('button', { name: 'Open shift' }).tap(); await p.getByText('Current shift').waitFor()
await p.locator('.side nav a[href="/pos"]').tap(); await p.locator('.tile').first().waitFor()
const seen = await p.locator('.tile').evaluateAll((ts) => ts.filter((t) => { const r = t.getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e && t.contains(e) }).length)
assert(seen >= 4, `at least 4 products can be tapped at once, got ${seen}`)
await p.locator('.tile').nth(0).tap(); await p.locator('.tile').nth(1).tap(); await p.locator('.tile').nth(1).tap()
assert((await p.locator('.ct-n').innerText()) === '3', 'the bar counts what was tapped'); await p.screenshot({ path: `${SHOTS}/phone-pos.png` })
log(`${seen} products in reach; three taps, three items on the bar`)
await p.locator('#pos-cart-toggle').tap(); await p.locator('.cart-lines li').first().waitFor(); await p.screenshot({ path: `${SHOTS}/phone-ticket.png` })
const pay = await p.locator('.pay-btn').boundingBox(); assert(pay && pay.y + pay.height <= 844, 'Pay is on the screen')
await p.locator('#pos-cart-toggle').tap(); await p.locator('.tile').first().waitFor({ state: 'visible' }); await p.locator('#pos-cart-toggle').tap()
await p.getByRole('button', { name: 'Exact cash' }).tap()
for (let i = 0; i < 40 && sql(`select count(*) from sales where tenant_id='${T}'`) !== '1'; i++) await p.waitForTimeout(250)
assert(sql(`select count(*) from sales where tenant_id='${T}' and paid_total = total and total > 0`) === '1', 'one paid sale in the books')
await p.keyboard.press('Escape'); await p.locator('.tile').first().waitFor({ state: 'visible' }); log('ticket opens and closes; sold for cash; back on the products')

await p.locator('#nav-more').tap(); const menu = p.getByRole('dialog'); await menu.waitFor(); await p.screenshot({ path: `${SHOTS}/phone-more.png` })
await menu.getByRole('link', { name: 'Reports' }).tap(); await p.locator('#rep-pick').waitFor(); assert(!(await menu.isVisible()), 'the menu closes behind the screen it opened')
await p.selectOption('#rep-pick', 'tb'); assert((await p.locator('#rep-title').innerText()) === 'Trial balance', 'the picker opens the report'); assert(await wide() <= 2, 'no sideways scroll'); log('More opens any screen; the report is chosen from one list')
await p.locator('#nav-more').tap(); await menu.locator('#lang-btn').tap(); await p.locator('.lang-grid button[lang="ar"]').tap(); assert(await p.evaluate(() => document.documentElement.dir) === 'rtl', 'Arabic, right to left')
await p.locator('#phone-signout').tap(); await p.fill('#login-email', mail); log('language changed and signed out from the phone')
// an upright tablet uses the same bar: every width up to a wide screen shows a menu that can be tapped
await p.fill('#login-password', 'Secret#2026'); await p.locator('form button.primary, form button[type=submit]').first().tap(); await p.locator('.side nav').waitFor()
for (const w of [390, 768, 820, 861, 1024]) {
  await p.setViewportSize({ width: w, height: 1100 }); await p.waitForTimeout(300)
  const hit = await p.locator('.side nav > a, .side nav > button, .side .nav-group a').evaluateAll((xs) => xs.slice(0, 4).filter((x) => { const r = x.getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e && x.contains(e) }).length)
  assert(hit === 4, `the menu can be tapped at ${w}px, got ${hit}`)
}
log('menu in reach at 390, 768, 820, 861 and 1024 px')
assert(!errors.length, errors.join('\n')); await b.close(); console.log('E2E PHONE PASSED')
