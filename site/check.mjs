// Checks the built pages in site/dist. Run after the build: node site/check.mjs
// Fails (exit 1) on: wrong lang/dir, missing hreflang or canonical, more than one h1, app links without ?lang=, images without size,
// text left in English on another language's page, exclamation marks, a local address in the output, or words we do not use.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist')
const LANGS = { en: ['en', 'ltr'], ar: ['ar', 'rtl'], es: ['es', 'ltr'], fr: ['fr', 'ltr'], zh: ['zh-Hans', 'ltr'], pt: ['pt-BR', 'ltr'], ru: ['ru', 'ltr'], ur: ['ur', 'rtl'], tr: ['tr', 'ltr'], id: ['id', 'ltr'], de: ['de', 'ltr'] }
const NAMES = ['English', 'العربية', 'Español', 'Français', '中文', 'Português', 'Русский', 'اردو', 'Türkçe', 'Bahasa Indonesia', 'Deutsch']
// Text that is rightly the same as on the English page: brand, package names, borrowed words, symbols.
const SAME = new Set([...NAMES, 'Z Trust', 'Starter', 'Business', 'Pro', 'Restaurant', 'Café', 'Spa', 'Services', 'Laundry', 'Monitor', '11', 'website', 'summary_large_image'])
const BANNED = /seamless|effortless|unlock|elevate|revolutioni[sz]e|game.?chang|cutting.?edge|nahtlos|mühelos|revolutionär|sin esfuerzo|revolucion|sans effort|révolutionn|sem esforço|бесшовн|революцион|zahmetsiz|devrim|无缝|颠覆|革命性|tanpa hambatan|revolusioner|بسلاسة|ثوري|بغیر کسی رکاوٹ|انقلابی/i
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const read = (code) => fs.readFileSync(path.join(dist, code === 'en' ? '' : code, 'index.html'), 'utf8')
/** Everything a visitor or a search engine reads: text between tags, plus alt texts, labels and the description / Open Graph texts. */
function texts(html) {
  const out = []
  const body = html.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<svg[\s\S]*?<\/svg>/g, ' ')
  for (const m of body.matchAll(/\s(?:alt|aria-label|content)="([^"]*)"/g)) out.push(decode(m[1]))
  for (const m of body.matchAll(/>([^<>]+)</g)) out.push(decode(m[1]))
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => /\p{L}/u.test(s) && !/^(https?:|width=|#|[a-z]{2}_[A-Z]{2}$)/.test(s))
}
const sentences = (list) => list.flatMap((s) => s.split(/(?<=[.?!。？！۔؟])\s*|\s·\s/)).map((s) => s.replace(/^©\s*\d{4}\s*|[*:]$/g, '').trim()).filter((s) => /\p{L}{2}/u.test(s))

let bad = 0
const fail = (code, msg) => { bad++; console.log(`FAIL ${code}: ${msg}`) }
const en = read('en'), enSet = new Set(sentences(texts(en)))
const count = (s, re) => (s.match(re) || []).length
for (const [code, [tag, dir]] of Object.entries(LANGS)) {
  const h = read(code)
  if (!h.includes(`<html lang="${tag}" dir="${dir}">`)) fail(code, `expected <html lang="${tag}" dir="${dir}">`)
  if (count(h, /<link rel="alternate" hreflang="(?!x-default)[^"]+"/g) !== 11 || count(h, /hreflang="x-default"/g) !== 1) fail(code, 'needs 11 hreflang links and one x-default')
  if (!new RegExp(`<link rel="canonical" href="https?://[^"]+/${code === 'en' ? '' : code + '/'}">`).test(h)) fail(code, 'canonical link is missing or wrong')
  if (count(h, /<h1[\s>]/g) !== 1) fail(code, 'needs exactly one h1')
  if (count(h, /<details class="lang">[\s\S]*?<\/details>/g) !== 1 || NAMES.some((n) => !h.includes(`>${n}</a>`))) fail(code, 'language switcher does not list all 11 languages')
  const appLinks = [...h.matchAll(/<a\b[^>]*href="(https?:\/\/[^"]+)"/g)].map((m) => decode(m[1]))
  if (appLinks.length < 6 || appLinks.some((u) => !new RegExp(`[?&]lang=${code}$`).test(u))) fail(code, `app links must end with lang=${code} (${appLinks.length} found)`)
  for (const m of h.matchAll(/<img\b[^>]*>/g)) {
    if (!/width="\d+"/.test(m[0]) || !/height="\d+"/.test(m[0]) || !/alt="[^"]+"/.test(m[0])) fail(code, `image without width, height or alt: ${m[0].slice(0, 80)}`)
    const src = m[0].match(/src="([^"]+)"/)[1]
    if (!fs.existsSync(path.join(dist, code === 'en' ? '' : code, src))) fail(code, `image not found: ${src}`)
    if (!src.endsWith(`-${dir === 'rtl' ? 'ar' : 'en'}.jpg`)) fail(code, `wrong screenshot set: ${src}`)
  }
  if (count(h, /loading="lazy"/g) !== 2) fail(code, 'the two screenshots below the fold must be lazy')
  for (const m of h.matchAll(/href="([^":]+\.pdf)"/g)) if (!fs.existsSync(path.join(dist, code === 'en' ? '' : code, m[1]))) fail(code, `file not found: ${m[1]}`)
  if (/127\.0\.0\.1|localhost|eyJhbGci/.test(h)) fail(code, 'a local address or key is in the page')
  if (/<script[^>]+src=/.test(h)) fail(code, 'external script found')
  const list = texts(h), all = sentences(list)
  for (const s of list) { if (/[!！¡]/.test(s)) fail(code, `exclamation mark: ${s}`); if (BANNED.test(s)) fail(code, `word we do not use: ${s}`); if (/\{[a-z]+\}|undefined|\[object/.test(s)) fail(code, `unfilled text: ${s}`) }
  if (code !== 'en') for (const s of new Set(all)) if (enSet.has(s) && !SAME.has(s)) fail(code, `same as English: "${s}"`)
  console.log(`${code.padEnd(2)}  lang=${tag.padEnd(7)} dir=${dir}  ${String(all.length).padStart(3)} text pieces  ${(Buffer.byteLength(h) / 1024).toFixed(0)} kB`)
}
const sm = fs.readFileSync(path.join(dist, 'sitemap.xml'), 'utf8'), robots = fs.readFileSync(path.join(dist, 'robots.txt'), 'utf8')
if (count(sm, /<loc>/g) !== 11) { bad++; console.log('FAIL sitemap.xml must list 11 pages') }
if (!/^Sitemap: https?:\/\/\S+\/sitemap\.xml$/m.test(robots)) { bad++; console.log('FAIL robots.txt must point to the sitemap') }
console.log(`sitemap: ${count(sm, /<loc>/g)} pages · css ${(fs.statSync(path.join(dist, 'site.css')).size / 1024).toFixed(1)} kB`)
console.log(bad ? `${bad} problem(s)` : 'all checks passed')
process.exit(bad ? 1 : 0)
