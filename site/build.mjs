// Z Trust marketing site · one template, one content file per language → dist/index.html (English) and dist/<code>/index.html.
// Run: node site/build.mjs   (uses lucide-react + react-dom from ../app/node_modules for the icons)
// Package names, taglines, prices, limits and highlight bullets are read from the public `plans` table while building
// and written into the pages; FALLBACK below is used only when the table cannot be reached.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(path.join(here, '../app/package.json'))
const React = require('react'); const { renderToStaticMarkup } = require('react-dom/server'); const L = require('lucide-react')
const icon = (name, size = 22) => {
  if (!L[name]) throw new Error(`Unknown icon: ${name}`)
  return renderToStaticMarkup(React.createElement(L[name], { size, 'aria-hidden': true, focusable: false }))
}

const APP = (process.env.APP_URL || 'https://ztrust-alj.pages.dev').replace(/\/+$/, '')
const SITE = (process.env.SITE_URL || 'https://ztrust-site.pages.dev').replace(/\/+$/, '')
const SB = process.env.SUPABASE_URL || 'https://xmjoqkuelerctfjqmsqo.supabase.co'
const KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_KGQveOKEMmALcDY8yxE1CA_sR7Cy2JX'   // publishable key: public by design

// code = folder and ?lang= value the app reads · tag = html lang · shots = which screenshots to show · num = digit grouping · price = where the $ goes
const LANGS = [
  { code: 'en', name: 'English', tag: 'en', dir: 'ltr', og: 'en_US', shots: 'en', num: 'en', price: '${n}' },
  { code: 'ar', name: 'العربية', tag: 'ar', dir: 'rtl', og: 'ar_AR', shots: 'ar', num: 'en', price: '${n}' },
  { code: 'es', name: 'Español', tag: 'es', dir: 'ltr', og: 'es_ES', shots: 'en', num: 'es', price: 'US$ {n}' },
  { code: 'fr', name: 'Français', tag: 'fr', dir: 'ltr', og: 'fr_FR', shots: 'en', num: 'fr', price: '{n} $US' },
  { code: 'zh', name: '中文', tag: 'zh-Hans', dir: 'ltr', og: 'zh_CN', shots: 'en', num: 'zh-CN', price: '${n}' },
  { code: 'pt', name: 'Português', tag: 'pt-BR', dir: 'ltr', og: 'pt_BR', shots: 'en', num: 'pt-BR', price: 'US$ {n}' },
  { code: 'ru', name: 'Русский', tag: 'ru', dir: 'ltr', og: 'ru_RU', shots: 'en', num: 'ru', price: '{n} $' },
  { code: 'ur', name: 'اردو', tag: 'ur', dir: 'rtl', og: 'ur_PK', shots: 'ar', num: 'en', price: '${n}' },
  { code: 'tr', name: 'Türkçe', tag: 'tr', dir: 'ltr', og: 'tr_TR', shots: 'en', num: 'tr', price: '${n}' },
  { code: 'id', name: 'Bahasa Indonesia', tag: 'id', dir: 'ltr', og: 'id_ID', shots: 'en', num: 'id', price: 'US${n}' },
  { code: 'de', name: 'Deutsch', tag: 'de', dir: 'ltr', og: 'de_DE', shots: 'en', num: 'de', price: '{n} $' },
]
const T = {}
const LEGAL = (await import('./content/legal.mjs')).default; const { UPDATED } = await import('./content/legal.mjs')
// Who runs the service, under which law, and how to reach them. The legal pages are published only when all of it is filled in.
const OP = JSON.parse(fs.readFileSync(path.join(here, '../app/src/lib/legal.json'), 'utf8'))
const LEGAL_READY = Boolean(OP.operator && OP.email && OP.country?.en && OP.country?.ar)
const legalLang = (c) => (c === 'ar' ? 'ar' : 'en')
for (const l of LANGS) T[l.code] = (await import(`./content/${l.code}.mjs`)).default

// Every language must have exactly the keys and list lengths of the English file.
const shape = (v) => Array.isArray(v) ? `[${v.map(shape).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => (k === 'db' ? k : `${k}:${shape(v[k])}`)).join(',')}}` : 's'
// brochure per language: [link text, file in site/files]. A language without one shows no link.
const BROCHURE = { ar: ['الكتيّب التعريفي (PDF، 7 MB)', 'z-trust-brochure-ar.pdf'] }
for (const l of LANGS) if (shape(T[l.code]) !== shape(T.en)) throw new Error(`site/content/${l.code}.mjs does not have the same keys and list lengths as en.mjs`)

// Business types (icon, family) and feature icons, in the order of `types`, `world` and `feats` in the content files.
const TYPES = [
  ['UtensilsCrossed', 'food'], ['Coffee', 'food'], ['Zap', 'food'], ['CakeSlice', 'food'], ['ShoppingBasket', 'retail'], ['ShoppingCart', 'retail'], ['Shirt', 'retail'],
  ['Gift', 'retail'], ['Sparkles', 'retail'], ['Flower2', 'retail'], ['Scissors', 'services'], ['Waves', 'services'], ['WashingMachine', 'services'], ['Car', 'services'], ['Dumbbell', 'services'],
]
const WORLD = ['Coins', 'Languages', 'WifiOff']
const FEATS = ['ChefHat', 'ScanBarcode', 'CalendarDays', 'Boxes', 'BookOpenCheck', 'IdCard', 'ChartColumn', 'ShieldCheck', 'ListChecks', 'CircleHelp', 'Store', 'Printer']
// Compare table: the lowest package (0 Free, 1 Starter, 2 Business, 3 Pro) that includes each row of `cmp.rows`.
const CMP_FROM = [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3]
const RANK = { free: 0, starter: 1, business: 2, pro: 3 }
if (T.en.types.length !== TYPES.length || T.en.world.length !== WORLD.length || T.en.feats.length !== FEATS.length || T.en.cmp.rows.length !== CMP_FROM.length) throw new Error('Content lists and icon lists are out of step')

// Used only when the plans table cannot be reached. Same text as the table, so the translations in content/*.mjs still match.
const FALLBACK = [
  { code: 'free', name_en: 'Free', name_ar: 'المجانية', tagline_en: 'Selling only', tagline_ar: 'للبيع فقط', monthly_cents: 0, annual_cents: 0, included_branches: 1, max_branches: 1, max_users: 1, max_items: 30, is_popular: false, highlights: [
    { en: '1 branch, 1 user, up to 30 products', ar: 'فرع واحد ومستخدم واحد وحتى 30 صنفاً' },
    { en: 'Selling, receipts and shift closing', ar: 'البيع والإيصالات وإغلاق الوردية' },
    { en: 'Selling carries on without internet', ar: 'البيع يستمر بدون إنترنت' },
    { en: 'Receipts carry the Z Trust name', ar: 'الإيصالات تحمل اسم Z Trust' },
    { en: 'All 11 languages', ar: 'جميع اللغات الإحدى عشرة' }] },
  { code: 'starter', name_en: 'Starter', name_ar: 'البداية', tagline_en: 'For a single shop', tagline_ar: 'لمحل واحد', monthly_cents: 1500, annual_cents: 15000, included_branches: 1, max_branches: 1, max_users: 3, max_items: 3000, is_popular: false, highlights: [
    { en: '1 branch, 3 users, up to 3,000 products', ar: 'فرع واحد و3 مستخدمين وحتى 3,000 صنف' },
    { en: 'Everything in Free', ar: 'كل ما في المجانية' },
    { en: 'Dashboard and manager reports', ar: 'لوحة المتابعة وتقارير المدير' },
    { en: 'Kitchen screen, tables, appointments and job cards', ar: 'شاشة المطبخ والطاولات والمواعيد وبطاقات العمل' },
    { en: 'Stock, purchasing, recipes and expiry dates', ar: 'المخزون والمشتريات والوصفات وتواريخ الصلاحية' },
    { en: 'Promotions, loyalty, gift cards and packages', ar: 'العروض والولاء وبطاقات الهدايا والباقات' },
    { en: 'Your own name only on receipts', ar: 'اسم نشاطك وحده على الإيصالات' }] },
  { code: 'business', name_en: 'Business', name_ar: 'الأعمال', tagline_en: 'Sales, books and payroll together', tagline_ar: 'المبيعات والمحاسبة والرواتب معاً', monthly_cents: 2900, annual_cents: 29000, included_branches: 3, max_branches: 3, max_users: 5, max_items: 10000, is_popular: true, highlights: [
    { en: '3 branches, 5 users, up to 10,000 products', ar: '3 فروع و5 مستخدمين وحتى 10,000 صنف' },
    { en: 'Everything in Starter', ar: 'كل ما في باقة البداية' },
    { en: 'Full accounting: journal, statements, tax return', ar: 'محاسبة كاملة: القيود والقوائم المالية والإقرار الضريبي' },
    { en: 'Payroll and attendance', ar: 'الرواتب والحضور' },
    { en: 'Cost and margin reports', ar: 'تقارير التكلفة وهامش الربح' },
    { en: 'Delivery apps and your own drivers', ar: 'تطبيقات التوصيل وسائقوك' },
    { en: 'Stock transfers between branches', ar: 'تحويل المخزون بين الفروع' }] },
  { code: 'pro', name_en: 'Pro', name_ar: 'الاحترافية', tagline_en: 'For chains and wholesalers', tagline_ar: 'للسلاسل وتجار الجملة', monthly_cents: 6900, annual_cents: 69000, included_branches: 5, max_branches: 5, max_users: 15, max_items: 100000, is_popular: false, highlights: [
    { en: '5 branches, 15 users, up to 100,000 products', ar: '5 فروع و15 مستخدماً وحتى 100,000 صنف' },
    { en: 'Everything in Business', ar: 'كل ما في باقة الأعمال' },
    { en: 'Branches side by side: sales, profit and targets', ar: 'مقارنة الفروع جنباً إلى جنب: المبيعات والربح والهدف' },
    { en: 'Central kitchen and production', ar: 'المطبخ المركزي والإنتاج' },
    { en: 'QR ordering at the table', ar: 'الطلب من الطاولة عبر رمز QR' },
    { en: 'Price lists for wholesale customers', ar: 'قوائم أسعار لعملاء الجملة' },
    { en: 'Custom roles with their own permissions', ar: 'أدوار مخصصة بصلاحياتها' },
    { en: 'API and webhooks for your other systems', ar: 'ربط برمجي API و Webhooks مع أنظمتك الأخرى' }] },
]
async function loadPlans() {
  if (process.env.PLANS === 'fallback') { console.log('plans: built-in list (PLANS=fallback)'); return FALLBACK }
  try {
    const r = await fetch(`${SB}/rest/v1/plans?select=*&order=sort`, { headers: { apikey: KEY }, signal: AbortSignal.timeout(10000) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const d = (await r.json()).filter((p) => p.is_public !== false)
    if (!d.length) throw new Error('no public plans')
    // the texts on these pages describe the packages of migration 0041: never print them beside older ones
    if (d.some((p) => p.extra_branch_monthly_cents)) { console.error('STOP the plans table still has the older packages: run supabase/deploy/part10.sql first, or build with PLANS=fallback'); process.exit(1) }
    console.log(`plans: ${d.length} read from ${new URL(SB).host}`)
    return d
  } catch (e) {
    console.warn(`WARNING plans table not reachable (${e.message}); the pages use the built-in fallback prices`)
    return FALLBACK
  }
}
const PLANS = await loadPlans()
const rank = (p, i) => RANK[p.code] ?? i

const LOGO = (s, hidden) => `<svg width="${s}" height="${s}" viewBox="0 0 120 120" ${hidden ? 'aria-hidden="true"' : 'role="img" aria-label="Z Trust"'}><rect width="120" height="120" rx="28" fill="#2346D8"/><path d="M32 32H88L32 88H88" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><path d="M34 60H86" stroke="#F2B53A" stroke-width="9" stroke-linecap="round"/></svg>`
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
// French: no line break before : ; ? and thin space inside numbers
const typo = (code, s) => (code === 'fr' ? s.replace(/ ([:;?])/g, '\u00a0$1').replace(/(\d) (\d{3})\b/g, '$1\u202f$2') : s)
const missing = new Set()
const FONTS = {
  latin: 'family=Archivo:wdth,wght@112,700;112,800&family=IBM+Plex+Sans:wght@400;500;600',
  ru: 'family=IBM+Plex+Sans:wght@400;500;600;700',
  ar: 'family=Archivo:wdth,wght@112,800&family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Noto+Kufi+Arabic:wght@700;800',
}
const url = (code) => `${SITE}/${code === 'en' ? '' : code + '/'}`

function page(lang) {
  const c = lang.code, t = T[c], root = c === 'en' ? '' : '../'
  /** Text from the plans table: English as is, Arabic from its own column, other languages from the content file (English when a string is new). */
  const pt = (en, ar) => {
    if (c === 'en') return en
    if (c === 'ar') return ar || en
    if (t.db[en] == null) { missing.add(`${c}: ${en}`); return en }
    return t.db[en]
  }
  const names = Object.fromEntries(['free', 'starter', 'business', 'pro'].map((k) => { const p = PLANS.find((x) => x.code === k) ?? FALLBACK.find((x) => x.code === k); return [k, pt(p.name_en, p.name_ar)] }))
  const x = (s) => esc(typo(c, s.replace(/\{(free|starter|business|pro)\}/g, (_, k) => names[k])))
  const num = (n) => new Intl.NumberFormat(lang.num, { maximumFractionDigits: 0 }).format(n)
  const usd = (cents) => `<bdi>${esc(lang.price.replace('{n}', new Intl.NumberFormat(lang.num, cents % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 }).format(cents / 100)))}</bdi>`
  const href = (to) => (to === 'en' ? root || './' : `${root}${to}/`)
  const signin = `${APP}/?lang=${c}`, signup = `${APP}/?signup&amp;lang=${c}`
  const brochure = BROCHURE[c]
  const shot = (n) => `${root}assets/${n}-${lang.shots}.jpg`
  const fams = ['food', 'retail', 'services']
  const langLinks = LANGS.map((l) => `<li><a href="${href(l.code)}" lang="${l.tag}" hreflang="${l.code}"${l.code === c ? ' aria-current="page"' : ''}>${l.name}</a></li>`).join('')
  const yes = `<span class="yes">${icon('Check', 18)}<span class="vh">${x(t.cmp.yes)}</span></span>`, no = `<span class="no">${icon('Minus', 18)}<span class="vh">${x(t.cmp.no)}</span></span>`
  const limit = (v) => (v == null ? x(t.cmp.unlimited) : num(v))
  const cell = { branches: (p) => limit(p.max_branches), users: (p) => limit(p.max_users), products: (p) => limit(p.max_items) }
  const ld = { '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'Z Trust', applicationCategory: 'BusinessApplication', operatingSystem: 'Web', url: url(c), inLanguage: lang.tag,
    description: typo(c, t.desc), image: `${SITE}/assets/pos-restaurant-${lang.shots}.jpg`,
    offers: PLANS.map((p) => ({ '@type': 'Offer', name: pt(p.name_en, p.name_ar), price: (p.monthly_cents / 100).toFixed(2), priceCurrency: 'USD' })) }

  const plan = (p) => {
    const paid = p.monthly_cents > 0, saved = p.monthly_cents * 12 - p.annual_cents
    const amt = (s, cents) => x(s).replace('{amount}', () => usd(cents))
    return `<article class="plan${p.is_popular ? ' popular' : ''}">${p.is_popular ? `<span class="flag">${x(t.popular)}</span>` : ''}
    <h3>${x(pt(p.name_en, p.name_ar))}</h3><p class="tag">${x(pt(p.tagline_en, p.tagline_ar))}</p>
    ${paid ? `<p class="price pm"><b>${usd(p.monthly_cents)}</b><span>${x(t.perMonth)}</span></p><p class="note pm">${x(t.billedM)}</p>
    <p class="price pa">${saved > 0 ? `<s><span class="vh">${x(t.monthly)} </span>${usd(p.monthly_cents)}</s>` : ''}<b>${usd(Math.round(p.annual_cents / 12))}</b><span>${x(t.perMonth)}</span></p><p class="note pa">${amt(t.billedY, p.annual_cents)}${saved > 0 ? `<strong>${amt(t.saveY, saved)}</strong>` : ''}</p>`
    : `<p class="price"><b>${usd(0)}</b></p><p class="note">${x(t.free)}</p>`}
    <ul>${(p.highlights || []).map((h) => `<li>${x(pt(h.en, h.ar))}</li>`).join('')}</ul>
    <a class="btn ${p.is_popular ? 'primary' : 'ghost'}" href="${signup}">${x(t.choose)}</a></article>`
  }

  return `<!doctype html>
<html lang="${lang.tag}" dir="${lang.dir}">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${x(t.title)}</title><meta name="description" content="${x(t.desc)}">
<link rel="canonical" href="${url(c)}">
${LANGS.map((l) => `<link rel="alternate" hreflang="${l.code}" href="${url(l.code)}">`).join('')}<link rel="alternate" hreflang="x-default" href="${url('en')}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Z Trust"><meta property="og:url" content="${url(c)}"><meta property="og:title" content="${x(t.title)}"><meta property="og:description" content="${x(t.desc)}">
<meta property="og:image" content="${SITE}/assets/pos-restaurant-${lang.shots}.jpg"><meta property="og:image:width" content="2560"><meta property="og:image:height" content="1600"><meta property="og:image:alt" content="${x(t.heroAlt)}">
<meta property="og:locale" content="${lang.og}">${LANGS.filter((l) => l !== lang).map((l) => `<meta property="og:locale:alternate" content="${l.og}">`).join('')}
<meta name="twitter:card" content="summary_large_image"><meta name="theme-color" content="#2346D8">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(LOGO(64))}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?${FONTS[lang.dir === 'rtl' ? 'ar' : c === 'ru' ? 'ru' : 'latin']}&amp;display=swap" rel="stylesheet">
<link rel="stylesheet" href="${root}site.css">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
</head>
<body>
<a class="skip" href="#main">${x(t.skip)}</a>
<header class="top"><div class="wrap">
  <a class="brand" href="${href(c)}">${LOGO(36, true)}<b>Z Trust</b>${c === 'ar' ? '<span>زد ترست</span>' : ''}</a>
  <nav aria-label="${x(t.navLabel)}">${['types', 'features', 'pricing', 'faq'].map((id, i) => `<a href="#${id}">${x(t.nav[i])}</a>`).join('')}</nav>
  <div class="top-act">
    <details class="lang"><summary>${icon('Globe', 18)}<span class="vh">${x(t.langLabel)}:</span> <span class="cur">${lang.name}</span>${icon('ChevronDown', 16)}</summary><ul>${langLinks}</ul></details>
    <a class="signin" href="${signin}">${x(t.signin)}</a>
    <a class="btn primary" href="${signup}"><span class="full">${x(t.cta)}</span><span class="short">${x(t.ctaShort)}</span></a>
  </div>
</div></header>
<main id="main">
<section class="hero"><div class="wrap hero-grid">
  <div><h1>${x(t.h1)}</h1><p class="lead">${x(t.sub)}</p>
    <p class="hero-cta"><a class="btn amber big" href="${signup}">${x(t.cta)}</a><a class="btn line big" href="#pricing">${x(t.see)}</a></p><p class="hero-note">${x(t.note)}</p>
    <ul class="chips">${t.chips.map((s) => `<li>${icon('Check', 16)}${x(s)}</li>`).join('')}</ul></div>
  <figure class="shot"><img src="${shot('pos-restaurant')}" width="1280" height="800" alt="${x(t.heroAlt)}" fetchpriority="high"></figure>
</div></section>
<section id="types" class="sec"><div class="wrap"><h2>${x(t.typesH)}</h2><p class="sec-p">${x(t.typesP)}</p>
  <div class="fams">
  ${fams.map((f) => `<div class="fam-${f}"><h3 class="fam">${x(t.fam[f])}</h3><ul class="types">${TYPES.map((y, i) => (y[1] === f ? `<li><span>${icon(y[0])}</span>${x(t.types[i])}</li>` : '')).join('')}</ul></div>`).join('\n  ')}
  </div>
</div></section>
<section class="sec alt"><div class="wrap"><h2>${x(t.showH)}</h2><div class="shows">
  ${t.show.map((s, i) => `<figure><img loading="lazy" decoding="async" src="${shot(i ? 'welcome' : 'pos-salon')}" width="1280" height="800" alt="${x(s[2])}"><figcaption><b>${x(s[0])}</b>${x(s[1])}</figcaption></figure>`).join('\n  ')}
</div>${t.shotNote ? `<p class="fine">${x(t.shotNote)}</p>` : ''}</div></section>
<section class="sec"><div class="wrap"><h2>${x(t.worldH)}</h2><ul class="feats world">
  ${t.world.map((f, i) => `<li><span>${icon(WORLD[i], 24)}</span><h3>${x(f[0])}</h3><p>${x(f[1])}</p></li>`).join('\n  ')}
</ul></div></section>
<section id="features" class="sec alt"><div class="wrap"><h2>${x(t.featH)}</h2><p class="sec-p">${x(t.featP)}</p><ul class="feats">
  ${t.feats.map((f, i) => `<li><span>${icon(FEATS[i], 24)}</span><h3>${x(f[0])}</h3><p>${x(f[1])}</p></li>`).join('\n  ')}
</ul></div></section>
<section id="pricing" class="sec"><div class="wrap"><h2>${x(t.priceH)}</h2><p class="sec-p">${x(t.priceP)}</p>
  <div class="pricing"><span class="vh" id="cyl">${x(t.cycleLabel)}</span>
  <input class="cy" type="radio" name="cycle" id="cy-a" aria-describedby="cyl tip" checked><input class="cy" type="radio" name="cycle" id="cy-m" aria-describedby="cyl">
  <div class="cyc"><div class="cycle"><label for="cy-a">${x(t.annual)} <em>${x(t.save)}</em></label><label for="cy-m">${x(t.monthly)}</label></div><p class="tip" id="tip">${icon('BadgePercent', 18)}${x(t.tipY)}</p><p class="tax">${x(t.taxIncl)}</p></div>
  <div class="plans">
  ${PLANS.map(plan).join('\n  ')}
  </div></div>
  <div class="quote"><div><h3>${x(t.quote.h)}</h3><p>${x(t.quote.p)}</p></div><a class="btn ghost" href="${APP}/quote?lang=${c}">${x(t.quote.btn)}</a></div>
  <p class="fine">${x(t.priceNote)}</p>
  <h3 class="cmp-h" id="cmp-h">${x(t.cmpH)}</h3>
  <div class="cmp" role="region" aria-labelledby="cmp-h" tabindex="0"><table>
    <thead><tr><th scope="col">${x(t.cmp.what)}</th>${PLANS.map((p) => `<th scope="col"${p.is_popular ? ' class="pop"' : ''}>${x(pt(p.name_en, p.name_ar))}</th>`).join('')}</tr></thead>
    <tbody>
    ${['branches', 'users', 'products'].map((k) => `<tr><th scope="row">${x(t.cmp[k])}</th>${PLANS.map((p) => `<td>${cell[k](p)}</td>`).join('')}</tr>`).join('\n    ')}
    ${t.cmp.rows.map((r, i) => `<tr><th scope="row">${x(r)}</th>${PLANS.map((p, j) => `<td>${rank(p, j) >= CMP_FROM[i] ? yes : no}</td>`).join('')}</tr>`).join('\n    ')}
    </tbody></table></div>
  <p class="fine">${x(t.cmp.foot)}</p>
</div></section>
<section id="faq" class="sec alt"><div class="wrap narrow"><h2>${x(t.faqH)}</h2>
  ${t.faq.map((q) => `<details><summary>${x(q[0])}</summary><p>${x(q[1])}</p></details>`).join('\n  ')}
</div></section>
<section class="end"><div class="wrap"><h2>${x(t.endH)}</h2><a class="btn amber big" href="${signup}">${x(t.cta)}</a>${brochure ? `<a class="btn line big" href="${root}files/${brochure[1]}" type="application/pdf">${x(brochure[0])}</a>` : ''}<p class="hero-note">${x(t.note)}</p></div></section>
</main>
<footer><div class="wrap">
  <div class="foot-row"><span class="brand">${LOGO(28, true)}<b>Z Trust</b>${c === 'ar' ? '<span>زد ترست</span>' : ''}</span><span>${x(t.foot)}</span>${brochure ? `<a href="${root}files/${brochure[1]}" type="application/pdf">${x(brochure[0])}</a>` : ''}<a href="${signin}">${x(t.signin)}</a></div>
  ${LEGAL_READY ? `<p class="foot-legal"><a href="${root}${legalLang(c)}/privacy/">${x(t.legal[0])}</a><a href="${root}${legalLang(c)}/terms/">${x(t.legal[1])}</a></p>` : ''}
  <nav class="foot-langs" aria-label="${x(t.langLabel)}"><ul>${langLinks}</ul></nav>
  <p>© ${new Date().getFullYear()} Z Trust</p>
</div></footer>
<script>(function(){var d=document.querySelector('details.lang');if(!d)return;document.addEventListener('click',function(e){if(d.open&&!d.contains(e.target))d.open=false});document.addEventListener('keydown',function(e){if(e.key==='Escape'&&d.open){d.open=false;d.querySelector('summary').focus()}})})();</script>
</body></html>
`
}

// Privacy policy and terms: English and Arabic. The other languages link to the English pages.
function legalPage(code, kind) {
  const lang = LANGS.find((l) => l.code === code), L10 = LEGAL[code], doc = L10[kind], other = kind === 'privacy' ? 'terms' : 'privacy'
  const fill = (s) => esc(s.replace(/\{operator\}/g, OP.operator).replace(/\{email\}/g, OP.email).replace(/\{country\}/g, OP.country[code]))
    .replace(esc(OP.email), `<a href="mailto:${esc(OP.email)}" dir="ltr">${esc(OP.email)}</a>`)
  const self = `${SITE}/${code}/${kind}/`, home = code === 'en' ? '../../' : '../'
  const date = new Intl.DateTimeFormat(code === 'ar' ? 'ar-u-nu-latn' : 'en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(UPDATED + 'T00:00:00Z'))
  return `<!doctype html>
<html lang="${lang.tag}" dir="${lang.dir}">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(doc.title)} · Z Trust</title>
<link rel="canonical" href="${self}"><link rel="alternate" hreflang="en" href="${SITE}/en/${kind}/"><link rel="alternate" hreflang="ar" href="${SITE}/ar/${kind}/">
<meta name="theme-color" content="#2346D8">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(LOGO(64))}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?${FONTS[lang.dir === 'rtl' ? 'ar' : 'latin']}&amp;display=swap" rel="stylesheet">
<link rel="stylesheet" href="../../site.css">
</head>
<body>
<header class="top"><div class="wrap">
  <a class="brand" href="${home}">${LOGO(36, true)}<b>Z Trust</b>${code === 'ar' ? '<span>زد ترست</span>' : ''}</a>
  <div class="top-act"><a class="other-lang" href="../../${code === 'ar' ? 'en' : 'ar'}/${kind}/" lang="${code === 'ar' ? 'en' : 'ar'}">${code === 'ar' ? 'English' : 'العربية'}</a></div>
</div></header>
<main id="main" class="legal"><div class="wrap narrow">
  <h1>${esc(doc.title)}</h1>
  <p class="fine">${esc(L10.labels.updated)}: <time datetime="${UPDATED}">${date}</time></p>
  <p class="legal-intro">${fill(doc.intro)}</p>
  ${doc.sections.map(([h, ps], i) => `<section><h2>${i + 1}. ${esc(h)}</h2>${ps.map((p) => `<p>${fill(p)}</p>`).join('')}</section>`).join('\n  ')}
  <p class="legal-nav"><a href="../${other}/">${esc(L10.labels[other])}</a><a href="${home}">${esc(L10.labels.back)}</a></p>
</div></main>
<footer><div class="wrap"><p>© ${new Date().getFullYear()} Z Trust</p></div></footer>
</body></html>
`
}

const out = path.join(here, 'dist')
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true })
for (const l of LANGS) {
  const dir = l.code === 'en' ? out : path.join(out, l.code)
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'index.html'), page(l))
}
fs.copyFileSync(path.join(here, 'site.css'), path.join(out, 'site.css'))
if (LEGAL_READY) for (const code of ['en', 'ar']) for (const kind of ['privacy', 'terms']) {
  const dir = path.join(out, code, kind); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'index.html'), legalPage(code, kind))
}
// the English home page is at the root; /en/ only holds the legal pages
fs.writeFileSync(path.join(out, '_redirects'), '/en / 302\n/en/ / 302\n')
fs.cpSync(path.join(here, 'assets'), path.join(out, 'assets'), { recursive: true })
fs.cpSync(path.join(here, 'files'), path.join(out, 'files'), { recursive: true })   // brochures: linked only from the language they are written in
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${LANGS.map((l) => `<url><loc>${url(l.code)}</loc>${LANGS.map((a) => `<xhtml:link rel="alternate" hreflang="${a.code}" href="${url(a.code)}"/>`).join('')}<xhtml:link rel="alternate" hreflang="x-default" href="${url('en')}"/></url>`).join('\n')}
</urlset>
`)
fs.writeFileSync(path.join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`)
// Security headers for every page. The only inline script (the language menu) is allowed by its hash; nothing else may run.
const inline = /<script>(\(function\(\)\{var d=document\.querySelector[\s\S]*?)<\/script>/.exec(page(LANGS[0]))[1]
const CSP = ["default-src 'none'", `script-src 'sha256-${crypto.createHash('sha256').update(inline).digest('base64')}'`, "style-src 'self' https://fonts.googleapis.com", 'font-src https://fonts.gstatic.com',
  "img-src 'self' data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; ')
fs.writeFileSync(path.join(out, '_headers'), `/*
  Content-Security-Policy: ${CSP}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains
  Cross-Origin-Opener-Policy: same-origin

/files/*
  ! Content-Security-Policy
  Cache-Control: public, max-age=3600

/assets/*
  Cache-Control: public, max-age=604800
`)
if (missing.size) console.warn(`WARNING ${missing.size} plan text(s) have no translation and show in English. Add them to "db" in site/content/<lang>.mjs:\n  ${[...missing].join('\n  ')}`)
console.log(`site built → ${out} (${LANGS.length} languages, ${SITE})`)
