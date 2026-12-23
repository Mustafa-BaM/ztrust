// Z Trust marketing site · one content file → dist/index.html (English) and dist/ar/index.html (Arabic).
// Run: node site/build.mjs   (uses lucide-react + react-dom from ../app/node_modules for the icons)
// Prices are read live from the public `plans` table; the numbers below are only the no-network fallback.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(path.join(here, '../app/package.json'))
const React = require('react'); const { renderToStaticMarkup } = require('react-dom/server'); const L = require('lucide-react')
const icon = (name, size = 22) => renderToStaticMarkup(React.createElement(L[name], { size, 'aria-hidden': true }))

const APP = process.env.APP_URL || 'https://ztrust-alj.pages.dev'
const SB = process.env.SUPABASE_URL || 'https://xmjoqkuelerctfjqmsqo.supabase.co'
const KEY = process.env.SUPABASE_ANON_KEY || 'sb_publishable_KGQveOKEMmALcDY8yxE1CA_sR7Cy2JX'   // publishable key: public by design

const TYPES = [
  ['UtensilsCrossed', 'food', 'Restaurant', 'مطعم'], ['Coffee', 'food', 'Café', 'مقهى'], ['Zap', 'food', 'Fast food & cloud kitchen', 'وجبات سريعة ومطبخ سحابي'],
  ['CakeSlice', 'food', 'Bakery & sweets', 'مخبز وحلويات'], ['ShoppingBasket', 'retail', 'Grocery & supermarket', 'بقالة وسوبرماركت'],
  ['ShoppingCart', 'retail', 'Central market & co-op', 'سوق مركزي وجمعية'], ['Shirt', 'retail', 'Fashion & shoes', 'أزياء وأحذية'],
  ['Gift', 'retail', 'Stationery & gifts', 'قرطاسية وهدايا'], ['Sparkles', 'retail', 'Perfume & cosmetics', 'عطور ومستحضرات تجميل'],
  ['Flower2', 'retail', 'Florist', 'محل ورد'], ['Scissors', 'services', 'Salon & barber', 'صالون وحلاق'], ['Waves', 'services', 'Spa', 'سبا'],
  ['WashingMachine', 'services', 'Laundry', 'مغسلة'], ['Car', 'services', 'Car wash', 'غسيل سيارات'], ['Dumbbell', 'services', 'Gym', 'نادي رياضي'],
]
const FEATURES = [
  ['WifiOff', 'Keeps selling offline', 'Sales are saved on the device and sync when the connection returns.', 'يبيع بدون إنترنت', 'تُحفظ المبيعات على الجهاز وتُرفع تلقائياً عند عودة الاتصال.'],
  ['Languages', 'Arabic and English', 'Full right-to-left Arabic interface, and receipts in both languages.', 'عربي وإنجليزي', 'واجهة عربية كاملة من اليمين لليسار، وإيصالات باللغتين.'],
  ['BookOpenCheck', 'Accounting built in', 'Every sale posts to a double-entry ledger: P&L, balance sheet, VAT.', 'محاسبة مدمجة', 'كل عملية بيع تُرحَّل لدفتر القيد المزدوج: أرباح وخسائر، ميزانية، ضريبة.'],
  ['ShieldCheck', 'Approvals and audit trail', 'Discounts, refunds and voids need a PIN; every action is logged.', 'موافقات وسجل تدقيق', 'الخصومات والمرتجعات والإلغاء تحتاج رقماً سرياً، وكل إجراء مسجَّل.'],
  ['ChefHat', 'Kitchen, tables and delivery', 'Kitchen screens, coursing, floor plan and delivery zones for food businesses.', 'مطبخ وطاولات وتوصيل', 'شاشات مطبخ، تقديم على مراحل، مخطط الصالة ومناطق التوصيل.'],
  ['CalendarDays', 'Appointments and booking', 'Staff calendar, commissions, memberships and an online booking link.', 'مواعيد وحجز', 'تقويم الموظفين، العمولات، العضويات ورابط حجز أونلاين.'],
  ['Boxes', 'Stock and purchasing', 'Barcodes, expiry, stock counts, purchase orders and supplier invoices.', 'مخزون ومشتريات', 'باركود، صلاحية، جرد، أوامر شراء وفواتير موردين.'],
  ['IdCard', 'HR and payroll', 'Employees, leave, advances and a monthly payroll that posts itself.', 'موارد بشرية ورواتب', 'موظفون، إجازات، سلف ومسير رواتب شهري يُرحَّل تلقائياً.'],
]
const FAQ = [
  ['How does the free trial work?', 'Create an account with your e-mail and you get 7 days with everything unlocked. No card is needed to start.', 'كيف تعمل التجربة المجانية؟', 'أنشئ حساباً ببريدك الإلكتروني واحصل على 7 أيام بكل المزايا. لا تحتاج بطاقة للبدء.'],
  ['What happens after the trial?', 'Choose a plan from inside the app. The Free plan costs nothing; paid plans add more branches and users.', 'ماذا بعد انتهاء التجربة؟', 'اختر باقة من داخل البرنامج. الباقة المجانية بلا تكلفة، والباقات المدفوعة تضيف فروعاً ومستخدمين أكثر.'],
  ['Do the plans differ in features?', 'No. Every plan includes all the modules for your business type. Plans differ only in the number of branches and users.', 'هل تختلف الباقات في المزايا؟', 'لا. كل باقة تشمل جميع الوحدات الخاصة بنوع نشاطك. الفرق فقط في عدد الفروع والمستخدمين.'],
  ['Can I change my business type later?', 'Yes. The owner can switch the business type in Settings and Z Trust turns on the tools for the new type.', 'هل أستطيع تغيير نوع النشاط لاحقاً؟', 'نعم. يستطيع المالك تغيير نوع النشاط من الإعدادات، ويفعّل زد ترست أدوات النوع الجديد.'],
  ['Which devices does it run on?', 'Any modern browser on a computer, tablet or phone. It can be installed like an app.', 'على أي أجهزة يعمل؟', 'أي متصفح حديث على كمبيوتر أو تابلت أو جوال، ويمكن تثبيته كتطبيق.'],
]
const FALLBACK = [
  { code: 'free', name_en: 'Free', name_ar: 'المجانية', tagline_en: 'Start selling today', tagline_ar: 'ابدأ البيع اليوم', monthly_cents: 0, annual_cents: 0, is_popular: false, highlights: [{ en: '1 branch, 2 users', ar: 'فرع واحد ومستخدمان' }] },
  { code: 'starter', name_en: 'Starter', name_ar: 'البداية', tagline_en: 'For a single shop', tagline_ar: 'لمحل واحد', monthly_cents: 900, annual_cents: 9000, is_popular: false, highlights: [{ en: '1 branch, 5 users', ar: 'فرع واحد و5 مستخدمين' }] },
  { code: 'business', name_en: 'Business', name_ar: 'الأعمال', tagline_en: 'For growing teams', tagline_ar: 'للفرق المتنامية', monthly_cents: 1900, annual_cents: 19000, is_popular: true, highlights: [{ en: '3 branches, 15 users', ar: '3 فروع و15 مستخدماً' }] },
  { code: 'pro', name_en: 'Pro', name_ar: 'الاحترافية', tagline_en: 'For chains and wholesalers', tagline_ar: 'للسلاسل وتجار الجملة', monthly_cents: 2900, annual_cents: 29000, is_popular: false, highlights: [{ en: 'Unlimited branches and users', ar: 'فروع ومستخدمون بلا حدود' }] },
]
const T = {
  en: { title: 'Z Trust — POS and ERP for every kind of business', desc: 'One system for restaurants, shops, salons and laundries: point of sale, stock, accounting and payroll. Arabic and English. Works offline. Free to start.',
    nav: ['Business types', 'Features', 'Pricing', 'FAQ'], signin: 'Sign in', cta: 'Start 7-day free trial', other: 'العربية',
    h1: 'One system for every kind of business.', sub: 'Point of sale, stock, accounting and payroll that shape themselves around the way you work — in Arabic and English.',
    note: 'No card needed · 7 days with everything unlocked', see: 'See pricing',
    typesH: 'Pick your business. Z Trust does the rest.', typesP: 'Choose your type when you sign up: the right screens switch on, the rest stay out of your way, and a sample catalog is ready so you can try a sale in minutes.',
    fam: { food: 'Food & drinks', retail: 'Retail', services: 'Services' },
    showH: 'Built for the counter, the kitchen and the back office', show: [['A till your team learns in minutes', 'Touch grid for restaurants and salons, barcode-first for shops.'], ['A first-day checklist for your type', 'Every new business opens on a short guide tailored to it.']],
    featH: 'Everything in one place', priceH: 'Simple prices. Start free.', priceP: 'Prices in US dollars, per business. Every plan includes all the modules for your business type.',
    monthly: 'Monthly', annual: 'Annual', save: '2 months free', per: '/ month', free: 'Free forever', yearly: 'billed yearly', billedM: 'Billed monthly, cancel any time', popular: 'Most popular', choose: 'Start free trial',
    faqH: 'Questions', endH: 'Open your business on Z Trust today', foot: 'Every sale. Every shift. Trusted.' },
  ar: { title: 'زد ترست — نقاط بيع ونظام ERP لكل أنواع الأنشطة', desc: 'نظام واحد للمطاعم والمحلات والصالونات والمغاسل: نقاط بيع، مخزون، محاسبة ورواتب. عربي وإنجليزي. يعمل بدون إنترنت. ابدأ مجاناً.',
    nav: ['أنواع الأنشطة', 'المزايا', 'الأسعار', 'الأسئلة'], signin: 'تسجيل الدخول', cta: 'ابدأ تجربة مجانية 7 أيام', other: 'English',
    h1: 'نظام واحد لكل أنواع الأنشطة.', sub: 'نقاط بيع ومخزون ومحاسبة ورواتب تتشكّل حسب طريقة عملك — بالعربية والإنجليزية.',
    note: 'بدون بطاقة · 7 أيام بكل المزايا', see: 'شاهد الأسعار',
    typesH: 'اختر نشاطك، وزد ترست يتكفّل بالباقي.', typesP: 'اختر نوع نشاطك عند التسجيل: تُفعَّل الشاشات المناسبة ويختفي ما لا تحتاجه، مع كتالوج تجريبي جاهز لتجرّب البيع خلال دقائق.',
    fam: { food: 'أطعمة ومشروبات', retail: 'تجزئة', services: 'خدمات' },
    showH: 'مصمَّم للكاشير والمطبخ والإدارة', show: [['شاشة بيع يتعلمها فريقك في دقائق', 'شبكة لمس للمطاعم والصالونات، وباركود أولاً للمحلات.'], ['قائمة مهام لليوم الأول حسب نشاطك', 'كل نشاط جديد يبدأ بدليل قصير مخصَّص له.']],
    featH: 'كل شيء في مكان واحد', priceH: 'أسعار بسيطة. ابدأ مجاناً.', priceP: 'الأسعار بالدولار الأمريكي لكل نشاط. كل باقة تشمل جميع الوحدات الخاصة بنوع نشاطك.',
    monthly: 'شهري', annual: 'سنوي', save: 'شهران مجاناً', per: '/ شهر', free: 'مجانية دائماً', yearly: 'تُدفع سنوياً', billedM: 'تُدفع شهرياً، ويمكن الإلغاء في أي وقت', popular: 'الأكثر طلباً', choose: 'ابدأ التجربة المجانية',
    faqH: 'أسئلة شائعة', endH: 'افتح نشاطك على زد ترست اليوم', foot: 'كل بيعة. كل وردية. موثوقة.' },
}
const LOGO = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 120 120" role="img" aria-label="Z Trust"><rect width="120" height="120" rx="28" fill="#2346D8"/><path d="M32 32H88L32 88H88" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/><path d="M34 60H86" stroke="#F2B53A" stroke-width="9" stroke-linecap="round"/></svg>`
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

function page(lang) {
  const t = T[lang], ar = lang === 'ar', a = ar ? '../assets' : 'assets', signup = `${APP}/?signup`
  const fams = ['food', 'retail', 'services']
  return `<!doctype html>
<html lang="${lang}" dir="${ar ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t.title}</title><meta name="description" content="${t.desc}">
<link rel="alternate" hreflang="en" href="/"><link rel="alternate" hreflang="ar" href="/ar/"><link rel="alternate" hreflang="x-default" href="/">
<meta property="og:title" content="${t.title}"><meta property="og:description" content="${t.desc}"><meta property="og:type" content="website"><meta property="og:image" content="/assets/pos-restaurant-${lang}.jpg">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(LOGO(64))}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@112,700;112,800&family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Sans+Arabic:wght@400;500;600&family=Noto+Kufi+Arabic:wght@700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="${ar ? '../' : ''}site.css">
</head>
<body>
<header class="top"><div class="wrap">
  <a class="brand" href="${ar ? '/ar/' : '/'}">${LOGO(36)}<b>Z Trust</b><span>زد ترست</span></a>
  <nav>${['types', 'features', 'pricing', 'faq'].map((id, i) => `<a href="#${id}">${t.nav[i]}</a>`).join('')}</nav>
  <div class="top-act"><a class="lang" href="${ar ? '/' : '/ar/'}" hreflang="${ar ? 'en' : 'ar'}">${t.other}</a><a class="btn ghost" href="${APP}">${t.signin}</a><a class="btn primary" href="${signup}">${t.cta}</a></div>
</div></header>
<main>
<section class="hero"><div class="wrap hero-grid">
  <div><h1>${t.h1}</h1><p class="lead">${t.sub}</p>
    <p class="hero-cta"><a class="btn amber big" href="${signup}">${t.cta}</a><a class="btn line big" href="#pricing">${t.see}</a></p><p class="hero-note">${t.note}</p></div>
  <figure class="shot"><img src="${a}/pos-restaurant-${lang}.jpg" width="1280" height="800" alt="${t.show[0][0]}"></figure>
</div></section>
<section id="types" class="sec"><div class="wrap"><h2>${t.typesH}</h2><p class="sec-p">${t.typesP}</p>
  ${fams.map((f) => `<h3 class="fam fam-${f}">${t.fam[f]}</h3><ul class="types">${TYPES.filter((x) => x[1] === f).map((x) => `<li class="fam-${f}"><span>${icon(x[0])}</span>${ar ? x[3] : x[2]}</li>`).join('')}</ul>`).join('')}
</div></section>
<section class="sec alt"><div class="wrap"><h2>${t.showH}</h2><div class="shows">
  <figure><img loading="lazy" src="${a}/pos-salon-${lang}.jpg" width="1280" height="800" alt="${t.show[0][0]}"><figcaption><b>${t.show[0][0]}</b>${t.show[0][1]}</figcaption></figure>
  <figure><img loading="lazy" src="${a}/welcome-${lang}.jpg" width="1280" height="800" alt="${t.show[1][0]}"><figcaption><b>${t.show[1][0]}</b>${t.show[1][1]}</figcaption></figure>
</div></div></section>
<section id="features" class="sec"><div class="wrap"><h2>${t.featH}</h2><ul class="feats">
  ${FEATURES.map((f) => `<li><span>${icon(f[0], 24)}</span><b>${ar ? f[3] : f[1]}</b><p>${ar ? f[4] : f[2]}</p></li>`).join('')}
</ul></div></section>
<section id="pricing" class="sec alt"><div class="wrap"><h2>${t.priceH}</h2><p class="sec-p">${t.priceP}</p>
  <div class="cycle" role="group"><button type="button" data-c="monthly" class="on">${t.monthly}</button><button type="button" data-c="annual">${t.annual} <em>${t.save}</em></button></div>
  <div id="plans" class="plans"></div>
</div></section>
<section id="faq" class="sec"><div class="wrap narrow"><h2>${t.faqH}</h2>
  ${FAQ.map((q) => `<details><summary>${ar ? q[2] : q[0]}</summary><p>${ar ? q[3] : q[1]}</p></details>`).join('')}
</div></section>
<section class="end"><div class="wrap"><h2>${t.endH}</h2><a class="btn amber big" href="${signup}">${t.cta}</a><p class="hero-note">${t.note}</p></div></section>
</main>
<footer><div class="wrap"><span class="brand">${LOGO(28)}<b>Z Trust</b><span>زد ترست</span></span><span>${t.foot}</span><span>© ${new Date().getFullYear()} Z Trust</span></div></footer>
<script>
(function () {
  var L = ${JSON.stringify(lang)}, S = ${JSON.stringify({ per: t.per, free: t.free, yearly: t.yearly, billedM: t.billedM, popular: t.popular, choose: t.choose })};
  var plans = ${JSON.stringify(FALLBACK)}, cycle = 'monthly', box = document.getElementById('plans');
  function usd(c) { return c % 100 === 0 ? '$' + c / 100 : '$' + (c / 100).toFixed(2) }
  function txt(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML }
  function draw() {
    box.innerHTML = plans.map(function (p) {
      var price = cycle === 'annual' ? Math.round(p.annual_cents / 12) : p.monthly_cents;
      var note = p.monthly_cents === 0 ? S.free : cycle === 'annual' ? usd(p.annual_cents) + ' ' + S.yearly : S.billedM;
      return '<article class="plan' + (p.is_popular ? ' popular' : '') + '">' + (p.is_popular ? '<span class="flag">' + S.popular + '</span>' : '') +
        '<h3>' + txt(L === 'ar' ? p.name_ar : p.name_en) + '</h3><p class="tag">' + txt(L === 'ar' ? p.tagline_ar : p.tagline_en) + '</p>' +
        '<p class="price"><b>' + usd(price) + '</b><span>' + S.per + '</span></p><p class="note">' + note + '</p><ul>' +
        (p.highlights || []).map(function (h) { return '<li>' + txt(L === 'ar' ? h.ar : h.en) + '</li>' }).join('') +
        '</ul><a class="btn ' + (p.is_popular ? 'primary' : 'ghost') + '" href="${signup}">' + S.choose + '</a></article>' }).join('');
  }
  document.querySelectorAll('.cycle button').forEach(function (b) { b.addEventListener('click', function () {
    cycle = b.dataset.c; document.querySelectorAll('.cycle button').forEach(function (x) { x.classList.toggle('on', x === b) }); draw() }) });
  draw();
  fetch(${JSON.stringify(SB)} + '/rest/v1/plans?select=*&order=sort', { headers: { apikey: ${JSON.stringify(KEY)} } })
    .then(function (r) { return r.ok ? r.json() : null }).then(function (d) { if (d && d.length) { plans = d; draw() } }).catch(function () {});
})();
</script>
</body></html>`
}
const out = path.join(here, 'dist')
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(path.join(out, 'ar'), { recursive: true })
fs.writeFileSync(path.join(out, 'index.html'), page('en')); fs.writeFileSync(path.join(out, 'ar/index.html'), page('ar'))
fs.copyFileSync(path.join(here, 'site.css'), path.join(out, 'site.css'))
fs.cpSync(path.join(here, 'assets'), path.join(out, 'assets'), { recursive: true })
fs.writeFileSync(path.join(out, 'robots.txt'), 'User-agent: *\nAllow: /\n')
fs.writeFileSync(path.join(out, '_headers'), '/assets/*\n  Cache-Control: public, max-age=604800\n')
console.log('site built →', out)
