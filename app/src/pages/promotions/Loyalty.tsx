import { Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useConfirm } from '../../components/Confirm'
import { QuickAdd } from '../../components/QuickAdd'
import { Empty } from '../../components/ui'
import { useName, useT } from '../../lib/i18n'
import { num, toMinor } from '../../lib/money'
import { useSession } from '../../lib/session'
import { supabase } from '../../lib/supabase'
import type { Category, Item } from '../../lib/types'
import { dbText, toNum } from '../products/util'

interface Tier { id: string; name: string; name_ar: string | null; min_spend: number; earn_multiplier: number }
interface Card { id: string; name: string; name_ar: string | null; item_ids: string[] | null; category_ids: string[] | null; punches_needed: number; reward_item_id: string; is_active: boolean }
const NEW_TIER = { name: '', name_ar: '', min: '', mult: '1.5' }
const NEW_CARD = { name: '', name_ar: '', scope: '', needed: '10', reward: '' }
type TierForm = typeof NEW_TIER
type CardForm = typeof NEW_CARD

/** Loyalty tiers (silver, gold…: points multiplier by spend in the last 12 months) and punch cards ("buy 9, the 10th is free"). */
export function LoyaltySetup({ items, cats, onItemAdded }: { items: Item[]; cats: Category[]; onItemAdded?: (i: Item) => void }) {
  const { t } = useT()
  const nameOf = useName()
  const s = useSession()
  const tn = s.tenant!
  const d = tn.currency_decimals
  const confirm = useConfirm()
  const [tiers, setTiers] = useState<Tier[]>([])
  const [cards, setCards] = useState<Card[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [nt, setNt] = useState(NEW_TIER)
  const [nc, setNc] = useState(NEW_CARD)
  const [et, setEt] = useState<(TierForm & { id: string }) | null>(null)
  const [ec, setEc] = useState<(CardForm & { id: string }) | null>(null)
  const [tierErr, setTierErr] = useState<string | null>(null)
  const [cardErr, setCardErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [added, setAdded] = useState<Item[]>([])
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([supabase.from('loyalty_tiers').select('*').eq('tenant_id', tn.id).order('min_spend'), supabase.from('punch_programs').select('*').eq('tenant_id', tn.id).order('name')])
    const bad = a.error ?? b.error
    if (bad) return setLoadErr(dbText(bad))
    setTiers((a.data ?? []) as Tier[]); setCards((b.data ?? []) as Card[]); setLoadErr(null); setLoaded(true)
  }, [tn.id])
  useEffect(() => { void load() }, [load])

  const all = [...items, ...added.filter((a) => !items.some((i) => i.id === a.id))]
  const sellable = all.filter((i) => i.is_active && !i.is_template && ['standard', 'recipe', 'service'].includes(i.item_type ?? 'standard'))
  const itemName = (id: string) => nameOf(all.find((i) => i.id === id)) || t('Removed item')
  const scopeName = (c: Card) => [...(c.item_ids ?? []).map(itemName), ...(c.category_ids ?? []).map((id) => nameOf(cats.find((x) => x.id === id)) || t('Removed category'))].join(', ')
  // the picker holds one item or one category; a card that covers anything else keeps what it covers unless another is chosen
  const scopeOf = (c: Card) => {
    const i = c.item_ids ?? [], k = c.category_ids ?? []
    if (i.length === 1 && !k.length && sellable.some((x) => x.id === i[0])) return `i:${i[0]}`
    if (k.length === 1 && !i.length && cats.some((x) => x.id === k[0])) return `c:${k[0]}`
    return 'keep'
  }
  const newItem = (x: Item) => { setAdded((cur) => [...cur, x]); onItemAdded?.(x) }

  /** The row to store, or the reason the form cannot be saved (an English key for t()). */
  const readTier = (v: TierForm) => {
    const name = v.name.trim(), min = toMinor(v.min.trim() || '0', d), mult = toNum(v.mult)
    if (!name) return 'Fill in the required fields'
    if (!(min >= 0)) return 'Enter a valid amount'
    if (!(mult > 0 && mult <= 100)) return 'The points multiplier must be above 0, for example 1.5'
    return { name, name_ar: v.name_ar.trim() || null, min_spend: min, earn_multiplier: mult }
  }
  const readCard = (v: CardForm) => {
    const name = v.name.trim(), n = toNum(v.needed), [k, id] = v.scope.split(':')
    if (!name || !v.scope || !v.reward) return 'Fill in the required fields'
    if (!(Number.isInteger(n) && n >= 2 && n <= 100)) return 'Punches needed must be a whole number from 2 to 100'
    return { name, name_ar: v.name_ar.trim() || null, punches_needed: n, reward_item_id: v.reward, ...(k === 'keep' ? {} : { item_ids: k === 'i' ? [id] : null, category_ids: k === 'c' ? [id] : null }) }
  }
  const byPlace = (a: Tier, b: Tier) => a.min_spend - b.min_spend

  async function saveTier(e: React.FormEvent, v: TierForm, id?: string) {
    e.preventDefault()
    if (busy) return
    const row = readTier(v)
    if (typeof row === 'string') return setTierErr(row)
    setBusy(true); setTierErr(null)
    const r = id ? await supabase.from('loyalty_tiers').update(row).eq('id', id).select().single() : await supabase.from('loyalty_tiers').insert({ tenant_id: tn.id, ...row }).select().single()
    setBusy(false)
    if (r.error) return setTierErr(dbText(r.error))
    setTiers((cur) => [...cur.filter((x) => x.id !== r.data.id), r.data as Tier].sort(byPlace))
    if (id) setEt(null); else setNt(NEW_TIER)
  }
  async function removeTier(x: Tier) {
    if (busy) return
    if (!(await confirm({ title: t('Remove the tier “{name}”?', { name: nameOf(x) }), danger: true, confirmLabel: t('Remove'),
      body: t('Customers keep their points. From now on they earn at the rate of the tiers that remain.') }))) return
    setBusy(true); setTierErr(null)
    const r = await supabase.from('loyalty_tiers').delete().eq('id', x.id).select('id')
    setBusy(false)
    if (r.error || !r.data?.length) return setTierErr(r.error ? dbText(r.error) : 'Not allowed')
    setTiers((cur) => cur.filter((y) => y.id !== x.id))
  }
  async function saveCard(e: React.FormEvent, v: CardForm, id?: string) {
    e.preventDefault()
    if (busy) return
    const row = readCard(v)
    if (typeof row === 'string') return setCardErr(row)
    setBusy(true); setCardErr(null)
    const r = id ? await supabase.from('punch_programs').update(row).eq('id', id).select().single() : await supabase.from('punch_programs').insert({ tenant_id: tn.id, ...row }).select().single()
    setBusy(false)
    if (r.error) return setCardErr(dbText(r.error))
    setCards((cur) => (id ? cur.map((x) => (x.id === id ? (r.data as Card) : x)) : [...cur, r.data as Card]))
    if (id) setEc(null); else setNc(NEW_CARD)
  }
  async function toggleCard(c: Card, on: boolean) {
    if (busy) return
    setBusy(true); setCardErr(null)
    const r = await supabase.from('punch_programs').update({ is_active: on }).eq('id', c.id).select('id')
    setBusy(false)
    if (r.error || !r.data?.length) return setCardErr(r.error ? dbText(r.error) : 'Not allowed')
    setCards((cur) => cur.map((x) => (x.id === c.id ? { ...x, is_active: on } : x)))
  }

  const scopeOptions = <>
    <optgroup label={t('Categories')}>{cats.map((c) => <option key={c.id} value={`c:${c.id}`}>{nameOf(c)}</option>)}</optgroup>
    <optgroup label={t('Items')}>{sellable.map((i) => <option key={i.id} value={`i:${i.id}`}>{nameOf(i)}</option>)}</optgroup></>
  return (
    <div className="grid2">
      {loadErr && <p className="error span2">{t(loadErr)} <button className="ghost small" onClick={() => void load()}>{t('Try again')}</button></p>}
      <section className="panel">
        <header><h2>{t('Loyalty tiers')}</h2></header>
        <p className="muted small">{t('Customers move up by what they spent in the last 12 months; a higher tier earns more points per purchase.')}</p>
        {tiers.length === 0 ? loaded && <Empty title={t('No tiers yet')} /> : <ul className="mod-list">{tiers.map((x) => (et?.id === x.id ? (
          <li key={x.id}><form className="row wrap" onSubmit={(e) => void saveTier(e, et, x.id)}>
            <input id="tier-edit-name" aria-label={t('Name')} autoFocus value={et.name} onChange={(e) => setEt({ ...et, name: e.target.value })} />
            <input id="tier-edit-name-ar" aria-label={t('Name (Arabic)')} dir="rtl" value={et.name_ar} onChange={(e) => setEt({ ...et, name_ar: e.target.value })} />
            <input id="tier-edit-min" className="qty-in" aria-label={t('Spend from')} title={t('Spend from')} inputMode="decimal" value={et.min} onChange={(e) => setEt({ ...et, min: e.target.value })} />
            <input id="tier-edit-mult" className="qty-in" aria-label={t('Points multiplier')} title={t('Points multiplier')} inputMode="decimal" value={et.mult} onChange={(e) => setEt({ ...et, mult: e.target.value })} />
            <button className="primary small" disabled={busy}>{t('Save')}</button><button type="button" className="ghost small" onClick={() => { setEt(null); setTierErr(null) }}>{t('Cancel')}</button>
          </form></li>
        ) : (
          <li key={x.id}><div><b>{nameOf(x)}</b><p className="muted small">{t('from {v}', { v: num(x.min_spend, d) })} · {t('points ×{m}', { m: Number(x.earn_multiplier) })}</p></div>
            <div className="row"><button className="ghost small" onClick={() => { setTierErr(null); setEt({ id: x.id, name: x.name, name_ar: x.name_ar ?? '', min: num(x.min_spend, d), mult: String(Number(x.earn_multiplier)) }) }}>{t('Edit')}</button>
              <button className="ghost small danger" aria-label={t('Remove')} title={t('Remove')} disabled={busy} onClick={() => void removeTier(x)}><Trash2 size={14} aria-hidden="true" /></button></div></li>)))}</ul>}
        <form className="row wrap" onSubmit={(e) => void saveTier(e, nt)}>
          <input id="tier-name" aria-label={t('Name')} placeholder={t('e.g. Gold')} value={nt.name} onChange={(e) => setNt({ ...nt, name: e.target.value })} />
          <input id="tier-name-ar" aria-label={t('Name (Arabic)')} dir="rtl" placeholder="ذهبي" value={nt.name_ar} onChange={(e) => setNt({ ...nt, name_ar: e.target.value })} />
          <input id="tier-min" className="qty-in" aria-label={t('Spend from')} placeholder={t('Spend from')} inputMode="decimal" value={nt.min} onChange={(e) => setNt({ ...nt, min: e.target.value })} />
          <input id="tier-mult" className="qty-in" aria-label={t('Points multiplier')} title={t('Points multiplier')} inputMode="decimal" value={nt.mult} onChange={(e) => setNt({ ...nt, mult: e.target.value })} />
          <button className="primary" disabled={busy || !nt.name.trim()}><Plus size={14} />{t('Add tier')}</button></form>
        {tierErr && <p className="error">{t(tierErr)}</p>}
      </section>
      <section className="panel">
        <header><h2>{t('Punch cards')}</h2></header>
        <p className="muted small">{t('Each unit bought adds a punch; when the card is full the reward is free at the till.')}</p>
        {cards.length === 0 ? loaded && <Empty title={t('No punch cards yet')} /> : <ul className="mod-list">{cards.map((c) => (ec?.id === c.id ? (
          <li key={c.id}><form className="stack" onSubmit={(e) => void saveCard(e, ec, c.id)}>
            <div className="row wrap"><input id="pc-edit-name" aria-label={t('Name')} autoFocus value={ec.name} onChange={(e) => setEc({ ...ec, name: e.target.value })} />
              <input id="pc-edit-name-ar" aria-label={t('Name (Arabic)')} dir="rtl" value={ec.name_ar} onChange={(e) => setEc({ ...ec, name_ar: e.target.value })} />
              <input id="pc-edit-needed" className="qty-in" aria-label={t('Punches needed')} title={t('Punches needed')} inputMode="numeric" value={ec.needed} onChange={(e) => setEc({ ...ec, needed: e.target.value })} /></div>
            <div className="row wrap"><select id="pc-edit-scope" aria-label={t('What earns a punch')} value={ec.scope} onChange={(e) => setEc({ ...ec, scope: e.target.value })}>
              {scopeOf(c) === 'keep' && <option value="keep">{scopeName(c) || t('What earns a punch')}</option>}{scopeOptions}</select>
              <div className="with-add"><select id="pc-edit-reward" aria-label={t('Free reward')} value={ec.reward} onChange={(e) => setEc({ ...ec, reward: e.target.value })}>
                {!sellable.some((i) => i.id === c.reward_item_id) && <option value={c.reward_item_id}>{itemName(c.reward_item_id)}</option>}{sellable.map((i) => <option key={i.id} value={i.id}>{nameOf(i)}</option>)}</select>
                <QuickAdd<Item> kind="item" onCreated={(x) => { newItem(x); setEc((cur) => (cur ? { ...cur, reward: x.id } : cur)) }} /></div></div>
            <div className="row"><button className="primary small" disabled={busy}>{t('Save')}</button><button type="button" className="ghost small" onClick={() => { setEc(null); setCardErr(null) }}>{t('Cancel')}</button></div>
          </form></li>
        ) : (
          <li key={c.id}><div><b>{nameOf(c)}</b>
            <p className="muted small">{t('{n} punches', { n: c.punches_needed })} · {scopeName(c)} → {itemName(c.reward_item_id)}</p></div>
            <div className="row"><button className="ghost small" onClick={() => { setCardErr(null); setEc({ id: c.id, name: c.name, name_ar: c.name_ar ?? '', needed: String(c.punches_needed), scope: scopeOf(c), reward: c.reward_item_id }) }}>{t('Edit')}</button>
              <label className="check"><input type="checkbox" checked={c.is_active} disabled={busy} onChange={(e) => void toggleCard(c, e.target.checked)} />{t('Active')}</label></div></li>)))}</ul>}
        <form className="stack" onSubmit={(e) => void saveCard(e, nc)}>
          <div className="row wrap"><input id="pc-name" aria-label={t('Name')} placeholder={t('e.g. Coffee card')} value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} />
            <input id="pc-name-ar" aria-label={t('Name (Arabic)')} dir="rtl" placeholder="بطاقة القهوة" value={nc.name_ar} onChange={(e) => setNc({ ...nc, name_ar: e.target.value })} />
            <input id="pc-needed" className="qty-in" aria-label={t('Punches needed')} title={t('Punches needed')} inputMode="numeric" value={nc.needed} onChange={(e) => setNc({ ...nc, needed: e.target.value })} /></div>
          <div className="row wrap"><select id="pc-scope" aria-label={t('What earns a punch')} value={nc.scope} onChange={(e) => setNc({ ...nc, scope: e.target.value })}><option value="">{t('What earns a punch')}</option>{scopeOptions}</select>
            <div className="with-add"><select id="pc-reward" aria-label={t('Free reward')} value={nc.reward} onChange={(e) => setNc({ ...nc, reward: e.target.value })}><option value="">{t('Free reward')}</option>{sellable.map((i) => <option key={i.id} value={i.id}>{nameOf(i)}</option>)}</select>
              <QuickAdd<Item> kind="item" onCreated={(x) => { newItem(x); setNc((cur) => ({ ...cur, reward: x.id })) }} /></div>
            <button className="primary" disabled={busy || !nc.name.trim() || !nc.scope || !nc.reward}><Plus size={14} />{t('Add punch card')}</button></div>
        </form>
        {cardErr && <p className="error">{t(cardErr)}</p>}
      </section>
      {confirm.element}
    </div>
  )
}
