import { useSyncExternalStore } from 'react'
import type { KitchenTicket, Station } from './types'

/**
 * Connection to the Branch Hub on the shop network. When connected, kitchen tickets travel
 * POS → hub → kitchen screens/printers over Wi-Fi, with or without internet.
 */
export type HubTicket = Omit<KitchenTicket, 'kitchen_ticket_items'> & { items: KitchenTicket['kitchen_ticket_items']; sale_client_id: string | null; synced?: boolean }
interface HubState { status: 'off' | 'connecting' | 'connected' | 'error'; error?: 'pairing_code' | 'pairing_blocked' | 'insecure'; cloudOnline?: boolean; pending?: number; unsent: number; tickets: Record<string, HubTicket>; url: string | null; stations?: Station[] }

const KEY_URL = 'zt.hub.url', KEY_CODE = 'zt.hub.code', KEY_QUEUE = 'zt.hub.queue'
const ls = { get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } }, set: (k: string, v: string | null) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* ignore */ } } }

let state: HubState = { status: 'off', tickets: {}, url: null, unsent: 0 }
let listeners: Array<() => void> = []
let ws: WebSocket | null = null
let retry = 0
let timer: number | undefined
let lastHeard = 0
const set = (patch: Partial<HubState>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()) }

export function hubSettings() { return { url: ls.get(KEY_URL), code: ls.get(KEY_CODE) } }

// Tickets stay on this device until the hub confirms it has them, so a Wi-Fi drop never loses an order.
interface Queued { at: number; ticket: Record<string, unknown> & { id: string } }
const readQueue = (): Queued[] => { try { return (JSON.parse(ls.get(KEY_QUEUE) ?? '[]') as Queued[]).filter((x) => Date.now() - x.at < 12 * 3600_000) } catch { return [] } }
const writeQueue = (q: Queued[]) => { ls.set(KEY_QUEUE, q.length ? JSON.stringify(q) : null); if (q.length !== state.unsent) set({ unsent: q.length }) }
const confirmed = (ids: string[]) => { const q = readQueue(); if (q.some((x) => ids.includes(x.ticket.id))) writeQueue(q.filter((x) => !ids.includes(x.ticket.id))) }
const sendQueue = () => { const q = readQueue(); if (q.length) hubSend({ type: 'ticket.new', tickets: q.map((x) => x.ticket) }) }
export function sendTickets(tickets: Queued['ticket'][]) {
  writeQueue([...readQueue(), ...tickets.map((ticket) => ({ at: Date.now(), ticket }))])
  sendQueue()
}

/** If this page is served by a hub, its own origin is the hub. */
export async function detectHub(): Promise<string | null> {
  try {
    const r = await fetch('/api/hub', { cache: 'no-store', signal: AbortSignal.timeout(1500) })
    if (r.ok && (await r.json()).ok) return window.location.origin
  } catch { /* not served by a hub */ }
  return null
}

export function configureHub(url: string | null, code: string | null) {
  ls.set(KEY_URL, url ? url.replace(/\/$/, '') : null); ls.set(KEY_CODE, code)
  disconnect(); if (url && code) connect()
}

export function connect() {
  const { url, code } = hubSettings()
  if (!url || !code) { set({ status: 'off', url: null }); return }
  clearTimeout(timer)
  set({ status: 'connecting', url })
  let sock: WebSocket
  try { sock = new WebSocket(url.replace(/^http/, 'ws') + '/ws') }
  catch {
    // Safari and older browsers do not let an https page talk to a plain http device on the shop network
    set({ status: 'error', error: 'insecure', url }); return
  }
  ws = sock
  sock.onopen = () => sock.send(JSON.stringify({ type: 'hello', code, role: location.pathname.startsWith('/kds') ? 'kds' : 'pos' }))
  lastHeard = Date.now()
  sock.onmessage = (e) => {
    if (ws !== sock) return
    lastHeard = Date.now()
    const m = JSON.parse(e.data)
    if (m.type === 'welcome') { retry = 0; set({ status: 'connected', error: undefined, cloudOnline: m.cloud_online, stations: m.stations }); sendQueue() }
    else if (m.type === 'snapshot') set({ tickets: Object.fromEntries((m.tickets as HubTicket[]).map((t) => [t.id, t])) })
    else if (m.type === 'ticket') { confirmed([m.ticket.id]); set({ tickets: { ...state.tickets, [m.ticket.id]: m.ticket } }) }
    else if (m.type === 'status') set({ cloudOnline: m.cloud_online, pending: m.pending_sync })
    else if (m.type === 'error' && m.error === 'bad_ticket') confirmed([m.id])
    else if (m.type === 'error' && (m.error === 'pairing_code' || m.error === 'pairing_blocked')) set({ status: 'error', error: m.error })
  }
  sock.onclose = () => dropped(sock)
  sock.onerror = () => { /* onclose handles retry */ }
}

function dropped(sock: WebSocket) {
  if (ws !== sock) return
  ws = null
  if (state.status === 'error') return
  set({ status: 'connecting' })
  timer = window.setTimeout(connect, Math.min(10_000, 1000 * 2 ** retry++))
}
// the hub speaks every 5 seconds; a socket that went silent is dead even if the browser has not noticed yet
window.setInterval(() => { const s = ws; if (s && Date.now() - lastHeard > 15_000) { s.close(); dropped(s) } }, 5_000)

export function disconnect() { clearTimeout(timer); const s = ws; ws = null; s?.close(); set({ status: 'off', tickets: {} }) }

export function hubSend(msg: Record<string, unknown>): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN || state.status !== 'connected') return false
  ws.send(JSON.stringify(msg)); return true
}

export function useHub() {
  return useSyncExternalStore((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb) } }, () => state)
}
export const hubConnected = () => state.status === 'connected'
/** This device is paired with a hub, whether or not it can be reached right now. */
export const hubPaired = () => Boolean(hubSettings().url && hubSettings().code)

/** Start automatically: saved settings first, otherwise the hub that served this page (needs the pairing code once). */
export async function startHub() {
  set({ unsent: readQueue().length })
  if (hubSettings().url && hubSettings().code) { connect(); return }
  const here = await detectHub()
  if (here) { ls.set(KEY_URL, here); set({ status: hubSettings().code ? 'connecting' : 'error', error: hubSettings().code ? undefined : 'pairing_code', url: here }); if (hubSettings().code) connect() }
}
