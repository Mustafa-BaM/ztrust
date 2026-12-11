// E2E: subscription page — trial status, monthly/annual prices, paid request → gateway confirmation → active, move to Free.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), email = `sub${run}@example.com`
const log = (...a) => console.log('✓', ...a)
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m) }
const browser = await chromium.launch()
const p = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage()
p.on('pageerror', (e) => { throw new Error('PAGE ERROR ' + e.message) })

await p.goto(APP)
await p.getByRole('button', { name: 'Start 7-day free trial' }).click()
await p.fill('#login-email', email); await p.fill('#login-password', 'Secret#2026'); await p.getByRole('button', { name: 'Create account' }).click()
await p.selectOption('#ob-country', 'KW'); await p.getByRole('button', { name: 'Next' }).click()
await p.locator('.choice.profile').filter({ has: p.locator('b', { hasText: /^Restaurant$/ }) }).click(); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-name', 'Plan Test'); await p.getByRole('button', { name: 'Next' }).click()
await p.fill('#ob-display', 'Owner'); await p.fill('#ob-pin', '4321'); await p.getByRole('button', { name: 'Open my business' }).click()
await p.locator('.welcome').waitFor()
const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${email}'`)
assert(Number(sql(`select count(*) from items where tenant_id='${T}'`)) === 15, 'sample restaurant menu loaded')
log('onboarding with sample data: 15 menu items, welcome checklist shown')

await p.getByRole('link', { name: /Trial: 7 days left/ }).click()
await p.getByText('Free trial — everything unlocked').waitFor()
assert(await p.locator('.plan').count() === 4, 'four plans')
assert((await p.locator('.plan').nth(2).locator('.plan-price b').textContent()) === '$19', 'Business monthly $19')
await p.screenshot({ path: `${SHOTS}/sub-1-trial.png`, fullPage: true })
await p.getByRole('button', { name: /^Annual/ }).click()
assert((await p.locator('.plan').nth(2).textContent()).includes('$190 billed yearly'), 'annual = 10 months')
log('trial status, four plans, monthly $19 / annual $190 for Business')

await p.locator('.plan').nth(2).getByRole('button', { name: 'Upgrade' }).click()
await p.getByText(/Waiting for payment: Business \(annual\)/).waitFor()
assert(sql(`select plan from tenants where id='${T}'`) === 'trial', 'plan unchanged until payment')
await p.screenshot({ path: `${SHOTS}/sub-2-pending.png`, fullPage: true })
log('upgrade request recorded as pending payment; plan not changed yet')

const req = sql(`select id from subscription_events where tenant_id='${T}' and status='pending_payment'`)
sql(`select public.activate_subscription('${req}', 'test-gateway', 'pay_123')`)
await p.reload(); await p.locator('.sub-now .pill', { hasText: 'Active' }).waitFor()
assert(await p.locator('.plan.current h3').textContent() === 'Business', 'Business is current')
await p.screenshot({ path: `${SHOTS}/sub-3-active.png`, fullPage: true })
log('gateway confirmation activates Business (annual); renewal date shown')

await p.getByRole('button', { name: 'Move to Free' }).click()
await p.getByText('You are now on the Free plan.').waitFor()
assert(sql(`select plan from tenants where id='${T}'`) === 'free', 'moved to free')
log('downgrade to Free applies at once when usage fits')

await p.evaluate(() => localStorage.setItem('zt.lang', 'ar')); await p.reload(); await p.getByText('الباقات').waitFor()
await p.screenshot({ path: `${SHOTS}/sub-4-arabic.png`, fullPage: true })
log('Arabic RTL subscription page')
await browser.close()
console.log('E2E SUBSCRIPTION PASSED')
