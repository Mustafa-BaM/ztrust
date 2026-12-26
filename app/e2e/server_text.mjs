// Check: every refusal the database can send has a wording, and each wording exists in every language.
// Needs the local database with all migrations. A new `raise exception` without a wording fails here.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const DB = process.env.DB_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
const src = path.join(import.meta.dirname, '../src')
const esbuild = createRequire(createRequire(import.meta.url).resolve('vite'))('esbuild')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-words-'))
const load = async (name) => {
  const outfile = path.join(dir, name.replace(/\W/g, '_') + '.mjs')
  await esbuild.build({ entryPoints: [path.join(src, name)], bundle: true, format: 'esm', outfile, logLevel: 'error', define: { 'import.meta.env': '{}' }, banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }, nodePaths: [path.join(src, '../node_modules')], platform: 'node' })
  return import(pathToFileURL(outfile).href)
}
const { serverText, fillServer, setServerMoney, SERVER_WORDS } = await load('lib/serverText.ts')
const { ar } = await load('lib/ar.ts')
const dicts = { ar }
for (const f of fs.readdirSync(path.join(src, 'locales'))) dicts[f.replace('.json', '')] = JSON.parse(fs.readFileSync(path.join(src, 'locales', f), 'utf8'))
const fail = []

// ---------- each wording, in each language, with the same places for values
const places = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join()
for (const [lang, d] of Object.entries(dicts)) for (const w of SERVER_WORDS) {
  if (!d[w]) fail.push(`${lang}: no text for "${w}"`)
  else if (places(d[w]) !== places(w)) fail.push(`${lang}: values differ in "${w}"`)
}

// ---------- what the functions of the database can answer
const raised = JSON.parse(execFileSync('psql', [DB, '-Atc', `select json_agg(distinct replace(m[1], '''''', '''')) from pg_proc p,
  regexp_matches(p.prosrc, 'raise exception\\s+''((?:[^'']|'''')+)''', 'gi') m where p.pronamespace = 'public'::regnamespace`]).toString())
// said by lib/supabase.ts (friendly, parseError)
const helper = [/^(APPROVAL_(REQUIRED|DENIED)|PERIOD_CLOSED):/, /^SHIFT_REQUIRED$/, /^Your (plan|package) allows/, /over the limits of its package/, /^This plan allows .* (products|user\(s\)); you have/,
  /is not part of your current package/, /^the service charge (must be|is switched off)|^one service charge per invoice/, /^tips are switched off/, /^open a shift to take a cash tip/, /^this person also belongs to another business/, /^this order is closed/]
// answers for other systems (the read API, the delivery hook, the branch hub), never on a screen of the app
const machine = ['external_ref required', 'integrations are switched off for this business', 'invalid API key', 'invalid channel token', 'invalid hub token', 'journal_entries is append-only', 'this key has no % permission', 'unknown resource %']
for (const text of raised) {
  const sample = text.replace(/%/g, '7')
  if (!(text in ar) && !serverText(sample) && !helper.some((re) => re.test(sample)) && !machine.includes(text)) fail.push(`the database says "${text}" and no screen has words for it`)
}

// ---------- amounts come as money, not in minor units
setServerMoney({ currency: 'KWD', currency_decimals: 3 })
const hit = serverText('payments (7050) must equal the total (7000)')
const said = hit && fillServer(ar[hit.said], hit.vars, 'ar', (s) => s)
if (!said?.includes('7.050') || !said.includes('7.000')) fail.push(`amounts are not written as money: ${said}`)

fs.rmSync(dir, { recursive: true, force: true })
if (fail.length) { console.error(fail.join('\n')); process.exit(1) }
console.log(`✓ ${raised.length} texts of the database have words; ${SERVER_WORDS.length} wordings in ${Object.keys(dicts).length} languages`)
console.log('SERVER TEXT PASSED')
