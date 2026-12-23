import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ar } from './ar'

/** The languages the app ships in. English is the source text; Arabic is bundled; the rest load on demand. */
export const LANGS = [
  { code: 'en', name: 'English' }, { code: 'ar', name: 'العربية' }, { code: 'es', name: 'Español' }, { code: 'fr', name: 'Français' },
  { code: 'zh', name: '中文' }, { code: 'pt', name: 'Português' }, { code: 'ru', name: 'Русский' }, { code: 'ur', name: 'اردو' },
  { code: 'tr', name: 'Türkçe' }, { code: 'id', name: 'Bahasa Indonesia' }, { code: 'de', name: 'Deutsch' },
] as const
export type Lang = (typeof LANGS)[number]['code']
type Dict = Record<string, string>
type Ctx = { lang: Lang; dir: 'ltr' | 'rtl'; setLang: (l: Lang) => void; t: (s: string, vars?: Record<string, string | number>) => string }

const LOADERS: Record<Exclude<Lang, 'en' | 'ar'>, () => Promise<{ default: Dict }>> = {
  es: () => import('../locales/es.json'), fr: () => import('../locales/fr.json'), zh: () => import('../locales/zh.json'),
  pt: () => import('../locales/pt.json'), ru: () => import('../locales/ru.json'), ur: () => import('../locales/ur.json'),
  tr: () => import('../locales/tr.json'), id: () => import('../locales/id.json'), de: () => import('../locales/de.json'),
}
const KNOWN = new Set<string>(LANGS.map((x) => x.code))
/** Chosen language: a ?lang= link (from the website) wins once, then the saved choice, then the device's language when we have it. */
const read = (): Lang => {
  try {
    const q = new URLSearchParams(window.location.search).get('lang')
    if (q && KNOWN.has(q)) { localStorage.setItem('zt.lang', q); return q as Lang }
    const v = localStorage.getItem('zt.lang')
    if (v && KNOWN.has(v)) return v as Lang
    const dev = (navigator.language || 'en').slice(0, 2).toLowerCase()
    return KNOWN.has(dev) ? (dev as Lang) : 'en'
  } catch { return 'en' }
}
export const isRtl = (lang: string) => lang === 'ar' || lang === 'ur'
/** Locale tag for Intl: the UI language, always with Latin digits so amounts read the same on every screen and receipt. */
export const loc = (lang: string): string => (lang === 'ar' ? 'ar-u-nu-latn' : lang === 'ur' ? 'ur-u-nu-latn' : lang === 'zh' ? 'zh-CN' : lang)
/** Locale for dates and times outside React (kept for older call sites). */
export const dateLocale = (): string | undefined => { const l = read(); return l === 'en' ? undefined : loc(l) }

let cur: { lang: Lang; dict: Dict } = { lang: 'en', dict: {} }
/** Development only: strings asked for that the loaded dictionary does not have, read by the translation check. */
const miss = (s: string, d: Dict) => { if (import.meta.env.DEV && s && !(s in d) && Object.keys(d).length) { const w = window as unknown as { __ztMiss?: Set<string> }; (w.__ztMiss ??= new Set()).add(s) } }
/** Translate outside a component (label maps, helpers). Follows the language on screen. */
export const tx = (s: string): string => { if (cur.lang === 'en') return s; miss(s, cur.dict); return cur.dict[s] ?? s }
/** Reference data that ships in English and Arabic (accounts, modules, roles, plans): Arabic uses its own column, other languages the dictionary. */
export const rn = (en: string | null | undefined, arName?: string | null): string => (cur.lang === 'ar' ? arName || en || '' : tx(en ?? ''))
export const countryName = (code: string, lang: string): string => {
  try { return (code === 'XX' ? null : new Intl.DisplayNames([loc(lang)], { type: 'region' }).of(code)) ?? code } catch { return code }
}
/** Currency code with its localised name, e.g. "KWD · Kuwaiti Dinar". */
export const currencyName = (code: string, lang: string): string => {
  try { const n = new Intl.DisplayNames([loc(lang)], { type: 'currency' }).of(code); return n && n !== code ? `${code} · ${n}` : code } catch { return code }
}

const LangCtx = createContext<Ctx | null>(null)

/** English text is the key; each language has a dictionary and falls back to English when a string is missing. */
export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(read)
  const [dict, setDict] = useState<Dict>(() => (read() === 'ar' ? ar : {}))
  const [loaded, setLoaded] = useState<Lang>(() => (read() === 'ar' ? 'ar' : 'en'))
  const dir = isRtl(lang) ? 'rtl' : 'ltr'
  useEffect(() => {
    let live = true
    if (lang === 'en') { setDict({}); setLoaded('en') }
    else if (lang === 'ar') { setDict(ar); setLoaded('ar') }
    else void LOADERS[lang]().then((m) => { if (live) { setDict(m.default); setLoaded(lang) } }).catch(() => { if (live) { setDict({}); setLoaded(lang) } })
    return () => { live = false }
  }, [lang])
  useEffect(() => {
    document.documentElement.lang = lang
    document.documentElement.dir = dir
  }, [lang, dir])
  const setLang = useCallback((l: Lang) => { setLangState(l); try { localStorage.setItem('zt.lang', l) } catch { /* private mode */ } }, [])
  cur = { lang: loaded, dict }
  const t = useCallback((s: string, vars?: Record<string, string | number>) => {
    miss(s, dict)
    let out = dict[s] ?? s
    if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v))
    return out
  }, [dict])
  const value = useMemo(() => ({ lang, dir: dir as 'ltr' | 'rtl', setLang, t }), [lang, dir, setLang, t])
  return <LangCtx.Provider value={value}>{children}</LangCtx.Provider>
}

export function useT() {
  const c = useContext(LangCtx)
  if (!c) throw new Error('LangProvider missing')
  return c
}

/** Picks the Arabic or default name of a record the business typed itself. */
export function useName() {
  const { lang } = useT()
  return (r: { name: string; name_ar?: string | null } | null | undefined) => (r ? (lang === 'ar' && r.name_ar ? r.name_ar : r.name) : '')
}
