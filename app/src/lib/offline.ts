import { createStore, del, entries, get, set } from 'idb-keyval'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { isCloudUp, isNetworkError, onCloudChange, reportCloud } from './net'
import { parseError, savedSession, secondStepPending, supabase } from './supabase'
import type { Category, Customer, Item, ModifierGroup, ModifierOption, Promotion } from './types'

// IndexedDB stores: the catalog snapshot used by the POS, and the outbox of sales made offline.
const catalogStore = createStore('zt-catalog', 'kv')
const outboxStore = createStore('zt-outbox', 'sales')

export interface CatalogStation { id: string; name: string; is_default: boolean; sort: number }
export interface Catalog {
  items: Item[]; categories: Category[]; customers: Customer[]; stations?: number; stationList?: CatalogStation[]; channels?: { id: string; display_name: string; platform: string }[]
  modGroups?: ModifierGroup[]; modOptions?: ModifierOption[]; itemGroups?: { item_id: string; group_id: string; sort: number }[]
  promos?: Promotion[]; staff?: { user_id: string; display_name: string; bookable: boolean; color: string | null; is_driver?: boolean }[]
  savedAt: string
}

export async function saveCatalog(tenantId: string, c: Omit<Catalog, 'savedAt'>) {
  await set(tenantId, { ...c, savedAt: new Date().toISOString() }, catalogStore)
}
export const loadCatalog = (tenantId: string) => get<Catalog>(tenantId, catalogStore)

export interface OutboxEntry {
  client_id: string
  payload: Record<string, unknown>
  created_at: string
  attempts: number
  error?: string
  needs_approval?: boolean
  /** who made the sale; only this person's sign-in sends it, so it is booked under the right name */
  user_id?: string
  user_name?: string
  total?: number
}

let listeners: Array<() => void> = []
let outboxCount = 0
const emit = () => listeners.forEach((l) => l())

async function refreshCount() {
  outboxCount = (await entries(outboxStore)).length
  emit()
}

export async function enqueueSale(payload: Record<string, unknown>, by: { user_id: string; user_name?: string; total: number }) {
  const e: OutboxEntry = { client_id: String(payload.client_id), payload: { ...payload, approver_pin: null, offline: true }, created_at: new Date().toISOString(), attempts: 0, ...by }
  await set(e.client_id, e, outboxStore)
  await refreshCount()
}

export async function listOutbox(): Promise<OutboxEntry[]> {
  return (await entries<string, OutboxEntry>(outboxStore)).map(([, v]) => v).sort((a, b) => a.created_at.localeCompare(b.created_at))
}
const mine = (e: OutboxEntry, user?: string) => !e.user_id || e.user_id === user
/** Sales on this device that still wait for this person's sign-in to be sent. */
export async function pendingFor(user: string, shift?: string | null) {
  return (await listOutbox()).filter((e) => mine(e, user) && (!shift || e.payload.shift_id === shift)).length
}

export interface FlushResult { sent: number; failed: number }
const stepWaiting = (user: string) => { try { return localStorage.getItem('zt.step2') === user } catch { return false } }
let flushing: Promise<FlushResult> | null = null
/** Sends this person's queued sales in order. The server's client_id idempotency makes retries safe. */
export function flushOutbox(): Promise<FlushResult> {
  flushing ??= flush().finally(() => { flushing = null })
  return flushing
}
async function flush(): Promise<FlushResult> {
  const done = { sent: 0, failed: 0 }
  const user = savedSession()?.user.id
  if (!isCloudUp() || !user) return done
  // the second step of sign-in is waiting: the sales stay queued, untouched, until the code is entered
  if (stepWaiting(user)) return done
  const queue = (await listOutbox()).filter((e) => mine(e, user))
  if (!queue.length) return done
  // without a valid token every sale would be refused as "not signed in"
  if (!(await supabase.auth.getSession()).data.session) return done
  try {
    for (const e of queue) {
      const { error, status } = await supabase.rpc('complete_sale', { p: { ...e.payload, offline: true } }).abortSignal(AbortSignal.timeout(20_000))
      if (!error) { await del(e.client_id, outboxStore); done.sent++; continue }
      if (isNetworkError(error, status)) { reportCloud(false); return done }
      if (status === 401) return done
      // refused because two-step sign-in was switched on elsewhere: not the sale's fault, so it is not marked as refused
      if (error.code === '42501' && await secondStepPending()) { window.dispatchEvent(new Event('zt:second-step')); return done }
      done.failed++
      const pe = parseError(error)
      // a stored PIN (older versions kept one) is tried once and never kept
      await set(e.client_id, { ...e, payload: { ...e.payload, approver_pin: null }, attempts: e.attempts + 1, needs_approval: pe.kind !== 'message',
        error: pe.kind === 'message' ? pe.message : `${pe.kind}: ${pe.perm}` }, outboxStore)
    }
    return done
  } finally { await refreshCount() }
}

/** A manager sends one waiting sale: with a PIN when it needs approval, or on behalf of the colleague who made it. */
export async function sendEntry(e: OutboxEntry, pin?: string, note?: string) {
  const payload = { ...e.payload, offline: true, approver_pin: pin ?? null, ...(note ? { note: [e.payload.note, note].filter(Boolean).join(' · ') } : {}) }
  const { error } = await supabase.rpc('complete_sale', { p: payload }).abortSignal(AbortSignal.timeout(20_000))
  if (error) throw error
  await dropOutboxEntry(e.client_id)
  return true
}

export async function dropOutboxEntry(clientId: string) { await del(clientId, outboxStore); await refreshCount() }

/** Sends as soon as the cloud is back, and retries every 30 seconds. */
export function startOutbox() {
  onCloudChange(() => { if (isCloudUp()) void flushOutbox() })
  supabase.auth.onAuthStateChange((e) => { if (e === 'SIGNED_IN' || e === 'TOKEN_REFRESHED' || e === 'MFA_CHALLENGE_VERIFIED') setTimeout(() => void flushOutbox(), 0) })
  window.setInterval(() => void flushOutbox(), 30_000)
  void flushOutbox()
}

/** Sales waiting on this device; follows every change, also when one is only marked as refused. */
export function useOutbox(): OutboxEntry[] {
  const [list, setList] = useState<OutboxEntry[]>([])
  useEffect(() => {
    let live = true
    const read = () => void listOutbox().then((l) => { if (live) setList(l) })
    read(); listeners.push(read)
    return () => { live = false; listeners = listeners.filter((l) => l !== read) }
  }, [])
  return list
}

export function useOutboxCount() {
  useEffect(() => { void refreshCount() }, [])
  return useSyncExternalStore((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb) } }, () => outboxCount)
}
