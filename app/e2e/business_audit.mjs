// Audit: sign up once per launch business type with sample data, then check the sidebar matches the profile's
// default modules, the catalog loaded, and capture welcome / POS / products screens. Writes audit.json in SHOTS.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const APP = process.env.APP_URL || 'http://localhost:5173'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const SHOTS = process.env.SHOTS || './shots/audit'
fs.mkdirSync(SHOTS, { recursive: true })
const run = Date.now(), PASS = 'Secret#2026'
const sql = (q) => execFileSync('psql', [DB, '-Atc', q]).toString().trim()
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null
const profiles = JSON.parse(sql(`select json_agg(json_build_object('key',key,'name',name_en,'family',family,'pos_mode',pos_mode,'modules',modules) order by sort) from business_profiles where launch`))
  .filter((p) => !ONLY || ONLY.includes(p.key))
const built = new Set(sql(`select string_agg(key, ',') from feature_modules where built`).split(','))
// module → the screen it adds to the sidebar
const SCREEN = { quotations: '/quotes', appointments: '/calendar', reservations: '/reservations', job_cards: '/orders', preorders: '/orders',
  own_delivery: '/deliveries', kitchen: '/kds', purchasing: '/purchasing', promotions: '/promotions', attendance: '/attendance' }
const COUNTRY = { food: 'KW', retail: 'SA', services: 'AE', wholesale: 'KW' }

const browser = await chromium.launch()
const out = []
for (const pr of profiles) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } })
  const p = await ctx.newPage()
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('console', (m) => { if (m.type() === 'error' && !/websocket|realtime|favicon/i.test(m.text())) errors.push(m.text()) })
  const email = `audit-${pr.key}-${run}@example.com`
  const shot = async (n) => { const f = `${pr.key}-${n}.jpg`; await p.screenshot({ path: `${SHOTS}/${f}`, type: 'jpeg', quality: 72 }); return f }
  const r = { key: pr.key, name: pr.name, family: pr.family, pos_mode: pr.pos_mode, shots: [], issues: [] }
  try {
    await p.goto(APP)
    await p.getByRole('button', { name: 'Start 14-day free trial' }).click()
    await p.fill('#login-email', email); await p.fill('#login-password', PASS); await p.getByRole('button', { name: 'Create account' }).click()
    await p.selectOption('#ob-country', COUNTRY[pr.family] ?? 'KW'); await p.getByRole('button', { name: 'Next' }).click()
    await p.locator('.choice.profile').filter({ has: p.locator('b', { hasText: new RegExp(`^${pr.name}$`) }) }).click()
    if (pr.key === profiles[0].key) r.shots.push(await shot('0-business-type'))
    await p.getByRole('button', { name: 'Next' }).click()
    await p.fill('#ob-name', `${pr.name} Demo`); await p.fill('#ob-name-ar', 'تجريبي'); await p.getByRole('button', { name: 'Next' }).click()
    await p.fill('#ob-display', 'Owner'); await p.fill('#ob-pin', '4321')
    await p.getByRole('button', { name: 'Open my business' }).click()
    await p.locator('.welcome').waitFor({ timeout: 20000 }); await p.waitForTimeout(800)
    r.shots.push(await shot('1-welcome'))
    const T = sql(`select tenant_id from memberships m join auth.users u on u.id=m.user_id where u.email='${email}'`)
    r.items = Number(sql(`select count(*) from items where tenant_id='${T}'`))
    r.tables = Number(sql(`select count(*) from dining_tables where tenant_id='${T}'`))
    r.currency = sql(`select currency from tenants where id='${T}'`)
    if (r.items < 8) r.issues.push(`only ${r.items} sample items`)
    // sidebar vs profile defaults
    const nav = await p.locator('aside nav a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))
    r.nav = nav
    const want = new Set(Object.entries(pr.modules).filter(([k, v]) => v === 2 && built.has(k) && SCREEN[k]).map(([k]) => SCREEN[k]))
    const optional = new Set(Object.entries(pr.modules).filter(([k, v]) => v === 1 && SCREEN[k]).map(([k]) => SCREEN[k]))
    for (const w of want) if (!nav.includes(w)) r.issues.push(`missing screen ${w}`)
    for (const [k, s] of Object.entries(SCREEN)) if (nav.includes(s) && !want.has(s) && !optional.has(s) && !Object.entries(SCREEN).some(([k2, s2]) => s2 === s && pr.modules[k2] === 2)) r.issues.push(`unexpected screen ${s} (${k})`)
    // open a shift so the till shows the catalog
    await p.goto(`${APP}/shift`); await p.fill('#shift-float', '20'); await p.getByRole('button', { name: 'Open shift' }).click()
    await p.getByText('Current shift').waitFor()
    await p.goto(`${APP}/pos`); await p.waitForTimeout(1200)
    r.shots.push(await shot('2-pos'))
    const tiles = await p.locator('.tile').count()
    r.pos_tiles = tiles
    if (pr.pos_mode !== 'calendar' && tiles === 0 && pr.pos_mode !== 'scan') r.issues.push('POS shows no product tiles')
    await p.goto(`${APP}/products`); await p.waitForTimeout(1000)
    r.shots.push(await shot('3-products'))
    if (want.has('/calendar')) { await p.goto(`${APP}/calendar`); await p.waitForTimeout(1000); r.shots.push(await shot('4-calendar')) }
    else if (want.has('/kds')) { await p.goto(`${APP}/kds`); await p.waitForTimeout(1000); r.shots.push(await shot('4-kitchen')) }
    else if (want.has('/orders')) { await p.goto(`${APP}/orders`); await p.waitForTimeout(1000); r.shots.push(await shot('4-orders')) }
    else { await p.goto(`${APP}/inventory`); await p.waitForTimeout(1000); r.shots.push(await shot('4-inventory')) }
  } catch (e) { r.issues.push('FLOW: ' + e.message.split('\n')[0]); r.shots.push(await shot('x-failure').catch(() => null)) }
  r.errors = [...new Set(errors)]
  if (r.errors.length) r.issues.push(`${r.errors.length} console/page error(s)`)
  console.log(r.issues.length ? '✗' : '✓', pr.key, `items=${r.items} tiles=${r.pos_tiles} nav=${r.nav?.length}`, r.issues.join('; '))
  out.push(r)
  await ctx.close()
}
// Arabic look of the sign-in page
{ const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, locale: 'ar' }); const p = await ctx.newPage()
  await p.goto(APP); await p.evaluate(() => localStorage.setItem('zt.lang', 'ar')); await p.reload(); await p.waitForTimeout(600)
  await p.screenshot({ path: `${SHOTS}/login-ar.jpg`, type: 'jpeg', quality: 80 }); await ctx.close() }
{ const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 } }); const p = await ctx.newPage()
  await p.goto(APP); await p.waitForTimeout(600); await p.screenshot({ path: `${SHOTS}/login-en.jpg`, type: 'jpeg', quality: 80 }); await ctx.close() }
fs.writeFileSync(`${SHOTS}/audit.json`, JSON.stringify(out, null, 2))
await browser.close()
const bad = out.filter((r) => r.issues.length)
console.log(bad.length ? `AUDIT: ${bad.length} of ${out.length} business types need attention` : `AUDIT PASSED: ${out.length} business types`)
