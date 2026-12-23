import { CalendarClock, Check, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useConfirm } from '../components/Confirm'
import { Empty, Modal } from '../components/ui'
import { loc, useName, useT } from '../lib/i18n'
import { PRIORITIES, PRIORITY_LABEL, priorityRank, type Priority } from '../lib/priority'
import { useSession } from '../lib/session'
import { friendly, supabase } from '../lib/supabase'
import { partsIn, shopTz, today, zoned } from '../lib/tz'

interface Task { id: string; title: string; note: string | null; due_at: string | null; priority: Priority; status: 'open' | 'in_progress' | 'done'
  assignee: string | null; branch_id: string | null; created_by: string; done_at: string | null }
interface Person { user_id: string; display_name: string }
type View = 'mine' | 'all' | 'done'
const BLANK = { id: '', title: '', note: '', date: '', time: '', priority: 'normal' as Priority, assignee: '', everyBranch: false }

/** The team's to-do list: follow-ups with a priority, a due time and an owner. Most pressing first. */
export default function Tasks() {
  const { t, lang } = useT()
  const s = useSession()
  const name = useName()
  const confirm = useConfirm()
  const tn = s.tenant!
  const me = s.session?.user.id ?? ''
  const tz = shopTz(s.branch?.timezone)
  const [rows, setRows] = useState<Task[]>([])
  const [people, setPeople] = useState<Person[]>([])
  const [view, setView] = useState<View>('mine')
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [err, setErr] = useState<string | null>(null)
  const [form, setForm] = useState<typeof BLANK | null>(null)
  const [formErr, setFormErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const manage = s.role === 'owner' || s.can('staff.manage')
  const [params, setParams] = useSearchParams()
  useEffect(() => { if (params.get('new')) { setForm({ ...BLANK, assignee: me }); setParams({}, { replace: true }) } }, [params, setParams, me])

  const load = useCallback(async () => {
    const q = supabase.from('tasks').select('*').eq('tenant_id', tn.id)
    const [r, p] = await Promise.all([
      view === 'done' ? q.eq('status', 'done').order('done_at', { ascending: false }).limit(200) : q.neq('status', 'done').order('created_at').limit(1000),
      supabase.from('memberships').select('user_id, display_name').eq('tenant_id', tn.id).eq('is_active', true).order('display_name'),
    ])
    if (r.error) { setState('failed'); setErr(t(friendly(r.error.message))); return }
    setRows((r.data ?? []) as Task[]); setPeople((p.data ?? []) as Person[]); setState('ready'); setErr(null)
  }, [tn.id, view, t])
  useEffect(() => { setState('loading'); void load() }, [load])

  const who = (id: string | null) => people.find((p) => p.user_id === id)?.display_name ?? ''
  const now = Date.now()
  const shown = useMemo(() => {
    const list = rows.filter((r) => (r.branch_id == null || r.branch_id === s.branch?.id) && (view !== 'mine' || r.assignee === me || (r.assignee == null && r.created_by === me)))
    if (view === 'done') return list
    // late first, then by priority, then by due time (no due time last)
    const late = (r: Task) => (r.due_at && new Date(r.due_at).getTime() < now ? 0 : 1)
    return [...list].sort((a, b) => late(a) - late(b) || priorityRank(a.priority) - priorityRank(b.priority)
      || (a.due_at ? new Date(a.due_at).getTime() : Infinity) - (b.due_at ? new Date(b.due_at).getTime() : Infinity))
  }, [rows, view, me, s.branch?.id, now])
  const mineOpen = rows.filter((r) => r.status !== 'done' && (r.assignee === me || (r.assignee == null && r.created_by === me))).length

  function edit(r: Task) {
    const p = r.due_at ? partsIn(new Date(r.due_at), tz) : null
    setFormErr(null)
    setForm({ id: r.id, title: r.title, note: r.note ?? '', date: p?.date ?? '', time: p && p.hhmm !== '23:59' ? p.hhmm : '', priority: r.priority, assignee: r.assignee ?? '', everyBranch: r.branch_id == null })
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (!form || busy) return
    const title = form.title.trim()
    if (!title) { setFormErr(t('Write what needs doing')); return }
    if (form.time && !form.date) { setFormErr(t('Choose a day for this time')); return }
    const row = { title, note: form.note.trim() || null, priority: form.priority, assignee: form.assignee || null,
      due_at: form.date ? zoned(form.date, form.time || '23:59', tz).toISOString() : null, branch_id: form.everyBranch ? null : s.branch?.id ?? null }
    setBusy(true); setFormErr(null)
    const { error } = form.id
      ? await supabase.from('tasks').update(row).eq('id', form.id)
      : await supabase.from('tasks').insert({ ...row, tenant_id: tn.id })
    setBusy(false)
    if (error) { setFormErr(t(friendly(error.message))); return }
    setForm(null); await load()
  }
  async function setStatus(r: Task, status: Task['status']) {
    setErr(null)
    const { error } = await supabase.from('tasks').update({ status }).eq('id', r.id)
    if (error) { setErr(t(friendly(error.message))); return }
    await load()
  }
  async function remove(r: Task) {
    if (!(await confirm({ title: t('Delete this task?'), body: r.title, confirmLabel: t('Delete'), danger: true }))) return
    const { error } = await supabase.from('tasks').delete().eq('id', r.id)
    if (error) { setErr(t(friendly(error.message))); return }
    setForm(null); await load()
  }

  const due = (r: Task) => {
    if (!r.due_at) return null
    const d = new Date(r.due_at), p = partsIn(d, tz)
    const day = p.date === today() ? t('Today') : d.toLocaleDateString(loc(lang), { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' })
    return `${day}${p.hhmm === '23:59' ? '' : ` · ${p.hhmm}`}`
  }

  return (
    <div className="page">
      <h1>{t('Tasks')}</h1>
      <div className="row between wrap">
        <div className="seg" role="group" aria-label={t('Which tasks')}>
          <button id="task-mine" className={view === 'mine' ? 'on' : ''} onClick={() => setView('mine')}>{t('Mine')}{view !== 'done' && mineOpen > 0 && <em className="badge">{mineOpen}</em>}</button>
          <button id="task-all" className={view === 'all' ? 'on' : ''} onClick={() => setView('all')}>{t('Everyone')}</button>
          <button id="task-done" className={view === 'done' ? 'on' : ''} onClick={() => setView('done')}>{t('Done')}</button>
        </div>
        <button id="task-new" className="primary" onClick={() => { setFormErr(null); setForm({ ...BLANK, assignee: me }) }}><Plus size={16} aria-hidden="true" /> {t('New task')}</button>
      </div>
      {err && <p className="error" role="alert">{err} {state === 'failed' && <button className="link" onClick={() => void load()}>{t('Try again')}</button>}</p>}
      {state === 'loading' && <p className="muted">{t('Loading…')}</p>}
      {state === 'ready' && shown.length === 0 && (view === 'done'
        ? <Empty title={t('Nothing finished yet')} />
        : <Empty title={view === 'mine' ? t('Nothing waiting for you') : t('No open tasks')} hint={t('Add follow-ups here: call a customer back, chase a supplier, check a delivery. Urgent ones rise to the top.')} />)}
      {shown.length > 0 && (
        <ul className="task-list">
          {shown.map((r) => {
            const late = r.status !== 'done' && r.due_at != null && new Date(r.due_at).getTime() < now
            return (
              <li key={r.id} className={`task pr-${r.priority} ${r.status === 'done' ? 'done' : ''} ${late ? 'late' : ''}`} data-task={r.title}>
                {r.status === 'done'
                  ? <button className="task-check on" aria-label={t('Reopen')} title={t('Reopen')} onClick={() => void setStatus(r, 'open')}><RotateCcw size={16} aria-hidden="true" /></button>
                  : <button className="task-check" aria-label={t('Mark as done')} title={t('Mark as done')} onClick={() => void setStatus(r, 'done')}><Check size={18} aria-hidden="true" /></button>}
                <div className="task-main">
                  <b>{r.title}</b>
                  {r.note && <p className="muted small">{r.note}</p>}
                  <div className="task-meta">
                    {r.priority !== 'normal' && <span className={`pill pr-${r.priority}`}>{t(PRIORITY_LABEL[r.priority])}</span>}
                    {r.status === 'in_progress' && <span className="pill">{t('In progress')}</span>}
                    {due(r) && <span className={late ? 'bad' : 'muted'}><CalendarClock size={13} aria-hidden="true" /> {due(r)}{late && ` · ${t('Late')}`}</span>}
                    {r.assignee && r.assignee !== me && <span className="muted">{who(r.assignee)}</span>}
                    {r.assignee == null && <span className="muted">{t('Anyone')}</span>}
                    {r.branch_id == null && s.branches.length > 1 && <span className="muted">{t('All branches')}</span>}
                  </div>
                </div>
                {r.status === 'open' && <button className="ghost small" onClick={() => void setStatus(r, 'in_progress')}>{t('Start')}</button>}
                <button className="icon-btn ghost" aria-label={t('Edit')} title={t('Edit')} onClick={() => edit(r)}><Pencil size={15} aria-hidden="true" /></button>
              </li>)
          })}
        </ul>)}

      {form && (
        <Modal title={form.id ? t('Edit task') : t('New task')} onClose={() => setForm(null)}>
          <form className="stack" onSubmit={save}>
            <label className="field"><span>{t('What needs doing?')}</span>
              <input id="task-title" autoFocus maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
            <div className="grid2">
              <label className="field"><span>{t('Priority')}</span>
                <select id="task-priority" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as Priority })}>
                  {PRIORITIES.map((p) => <option key={p} value={p}>{t(PRIORITY_LABEL[p])}</option>)}</select></label>
              <label className="field"><span>{t('For')}</span>
                <select id="task-assignee" value={form.assignee} onChange={(e) => setForm({ ...form, assignee: e.target.value })}>
                  <option value="">{t('Anyone')}</option>
                  {people.map((p) => <option key={p.user_id} value={p.user_id}>{p.display_name}{p.user_id === me ? ` (${t('me')})` : ''}</option>)}</select></label>
              <label className="field"><span>{t('Due day')}</span><input id="task-date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
              <label className="field"><span>{t('Due time')}</span><input id="task-time" type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} /></label>
            </div>
            <label className="field"><span>{t('Note')}</span><textarea id="task-note" rows={3} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
            {s.branches.length > 1 && (
              <label className="check"><input id="task-everywhere" type="checkbox" checked={form.everyBranch} onChange={(e) => setForm({ ...form, everyBranch: e.target.checked })} />
                {t('Show in every branch')} <span className="muted small">({t('otherwise only in {branch}', { branch: name(s.branch) })})</span></label>)}
            {formErr && <p className="error" role="alert">{formErr}</p>}
            <div className="row between">
              {form.id && (manage || rows.find((r) => r.id === form.id)?.created_by === me)
                ? <button type="button" id="task-delete" className="danger ghost" onClick={() => { const r = rows.find((x) => x.id === form.id); if (r) void remove(r) }}><Trash2 size={15} aria-hidden="true" /> {t('Delete')}</button> : <span />}
              <div className="row"><button type="button" className="ghost" onClick={() => setForm(null)}>{t('Cancel')}</button><button id="task-save" className="primary" disabled={busy}>{t('Save')}</button></div>
            </div>
          </form>
        </Modal>)}
      {confirm.element}
    </div>
  )
}
