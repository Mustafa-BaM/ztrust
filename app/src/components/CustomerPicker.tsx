import { useMemo, useState } from 'react'
import { useT } from '../lib/i18n'
import { friendly, supabase } from '../lib/supabase'
import type { Customer } from '../lib/types'
import { Modal } from './ui'

/** what was typed in the search box is saved as the phone only when it reads like one */
const looksLikePhone = (v: string) => /^\+?[\d\s()-]{5,}$/.test(v)

export function CustomerPicker({ tenantId, customers, online, onPick, onClose, onCreated }: {
  tenantId: string; customers: Customer[]; online: boolean
  onPick: (c: Customer | null) => void; onClose: () => void; onCreated: (c: Customer) => void
}) {
  const { t } = useT()
  const [q, setQ] = useState('')
  const [name, setName] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    // archived customers are not offered; new business with one brings them back on its own
    const live = customers.filter((c) => c.is_active !== false)
    return (s ? live.filter((c) => c.name.toLowerCase().includes(s) || (c.phone ?? '').includes(s)) : live).slice(0, 30)
  }, [q, customers])
  const phone = looksLikePhone(q.trim()) ? q.trim() : null

  async function create() {
    if (busy || name.trim().length < 2) return
    setErr(null); setBusy(true)
    const { data, error } = await supabase.from('customers').insert({ tenant_id: tenantId, name: name.trim(), phone }).select().single()
    if (error && phone && /duplicate key value.*customers.*phone/.test(error.message)) {
      // the number belongs to an archived customer the cashier cannot see: use that customer, the sale brings them back.
      // The list here is told too, so the customer is offered again for the rest of the session.
      const { data: old } = await supabase.from('customers').select('*').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle()
      const hidden = old && ((old as Customer).is_active === false || customers.find((c) => c.id === (old as Customer).id)?.is_active === false)
      if (hidden) { const back = { ...(old as Customer), is_active: true }; setBusy(false); onCreated(back); onPick(back); return }
    }
    setBusy(false)
    // the name and phone stay as typed so the cashier can correct them
    if (error) { setErr(t(friendly(error.message))); return }
    onCreated(data as Customer); onPick(data as Customer)
  }

  return (
    <Modal title={t('Customer')} onClose={onClose}>
      <div className="stack">
        <input id="cust-search" autoFocus placeholder={t('Search by name or phone')} value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="pick-list">
          <li><button onClick={() => onPick(null)}>{t('Walk-in customer')}</button></li>
          {list.map((c) => <li key={c.id}><button onClick={() => onPick(c)}><b>{c.name}</b><span>{c.phone}</span></button></li>)}
        </ul>
        {q.trim() && list.length === 0 && <p className="muted small">{t('No customer matches this search.')}</p>}
        {online && (
          <div className="row">
            <input id="cust-new-name" placeholder={t('New customer name')} value={name} onChange={(e) => setName(e.target.value)}
                   onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void create() } }} />
            <button type="button" className="primary" disabled={name.trim().length < 2 || busy} onClick={() => void create()}>{t('Add')}</button>
          </div>
        )}
        {online && <p className="muted small">{phone ? t('The new customer is saved with the phone {phone}.', { phone }) : t('Type the phone number in the search box first to save it with the new customer.')}</p>}
        {!online && <p className="muted small">{t('New customers can be added when the internet is back.')}</p>}
        {err && <p className="error" role="alert">{err}</p>}
      </div>
    </Modal>
  )
}
