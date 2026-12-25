#!/usr/bin/env node
// Z Trust Branch Hub
// Run on one always-on device in the branch. POS and kitchen screens connect over the shop Wi-Fi;
// kitchen tickets flow and print even when the internet is down, and sync to the cloud when it returns.
//
// Config (env, or data/hub.config.json as downloaded from Settings → Kitchen stations → Branch hub):
//   SUPABASE_URL, SUPABASE_ANON_KEY  – the cloud project
//   HUB_TOKEN                        – this branch's token
//   PORT (8787), DATA_DIR (./data), APP_DIR (built web app to serve on the LAN; defaults to app/dist in this repository)
//   TLS_CERT, TLS_KEY                – optional certificate files (PEM): serve https/wss instead of http/ws
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { INIT, drawerKick, rasterJob, renderChit, sendRaw, toEscPos } from './escpos.mjs'

const VERSION = '0.3.0'
const DATA = path.resolve(process.env.DATA_DIR || './data')
fs.mkdirSync(DATA, { recursive: true })
const fileCfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'hub.config.json'), 'utf8')) } catch { return {} } })()
const builtApp = fileURLToPath(new URL('../../app/dist', import.meta.url))
const CFG = {
  url: process.env.SUPABASE_URL || fileCfg.SUPABASE_URL,
  key: process.env.SUPABASE_ANON_KEY || fileCfg.SUPABASE_ANON_KEY,
  token: process.env.HUB_TOKEN || fileCfg.HUB_TOKEN,
  port: Number(process.env.PORT || fileCfg.PORT || 8787),
  appDir: process.env.APP_DIR || fileCfg.APP_DIR || (fs.existsSync(path.join(builtApp, 'index.html')) ? builtApp : ''),
  cert: process.env.TLS_CERT || fileCfg.TLS_CERT || '',
  tlsKey: process.env.TLS_KEY || fileCfg.TLS_KEY || '',
}
if (!CFG.url || !CFG.key || !CFG.token) {
  console.error('Missing SUPABASE_URL, SUPABASE_ANON_KEY or HUB_TOKEN (env or data/hub.config.json).'); process.exit(1)
}

// ---------------------------------------------------------------- persistent state
const statePath = path.join(DATA, 'state.json')
const state = (() => { try { return JSON.parse(fs.readFileSync(statePath, 'utf8')) } catch { return {} } })()
state.pairingCode ??= String(crypto.randomInt(100000, 999999))
state.tickets ??= {}
state.config ??= null
// every change is on disk before anyone is told about it, so a power cut loses nothing
function save() {
  const tmp = statePath + '.tmp', fd = fs.openSync(tmp, 'w')
  try { fs.writeSync(fd, JSON.stringify(state)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, statePath)
}
save()

let cloudOnline = false
const printers = {} // station_id → { ok, error, at }
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

// ---------------------------------------------------------------- cloud calls (plain REST, no SDK)
async function rpc(fn, args) {
  const r = await fetch(`${CFG.url}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: CFG.key, Authorization: `Bearer ${CFG.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(8000),
  })
  if (!r.ok) throw Object.assign(new Error(`${fn}: ${r.status} ${await r.text()}`), { status: r.status })
  return r.json()
}
async function refreshConfig() {
  const before = JSON.stringify(publicPrinters())
  try { state.config = await rpc('hub_config', { p_token: CFG.token, p_version: VERSION }); cloudOnline = true; save() }
  catch (e) { cloudOnline = false; if (!state.config) log('cloud unreachable and no cached config yet:', e.message) }
  // tills learn about a printer added or removed in Settings without reconnecting
  if (before !== JSON.stringify(publicPrinters())) broadcast({ type: 'printers', receipt_printers: publicPrinters() })
}
// every change bumps rev, so a ticket changed while it was being sent stays dirty and is sent again
function touch(t) { t.updated_at = new Date().toISOString(); t.rev = (t.rev ?? 0) + 1; t.dirty = true }
const strip = ({ dirty: _d, rev: _r, sync_error: _e, ...t }) => t
async function sendBatch(batch) {
  const revs = batch.map((t) => t.rev)
  try { await rpc('hub_sync', { p_token: CFG.token, p_tickets: batch.map(strip) }) }
  catch (e) {
    // the cloud refuses the data itself: find the bad ticket and set it aside instead of blocking all the others
    if (e.status !== 400) throw e
    if (batch.length > 1) { for (const t of batch) await sendBatch([t]); return }
    batch[0].sync_error = e.message.slice(0, 300); log(`cloud refused ticket ${batch[0].order_ref}:`, batch[0].sync_error)
  }
  batch.forEach((t, i) => { if (t.rev === revs[i]) t.dirty = false })
}
let syncing = false
async function syncTickets() {
  if (syncing) return
  syncing = true
  try {
    // small batches: a day without internet must not become one huge request that always times out
    for (let batch; (batch = Object.values(state.tickets).filter((t) => t.dirty).slice(0, 50)).length;) {
      await sendBatch(batch)
      cloudOnline = true; save(); log(`synced ${batch.length} ticket(s) to the cloud`)
    }
  } catch (e) { cloudOnline = false; save(); log('sync deferred:', e.message.slice(0, 120)) }
  finally { syncing = false }
}
function prune() {
  const cutoff = Date.now() - 24 * 3600_000
  for (const [id, t] of Object.entries(state.tickets)) if (!t.dirty && ['served', 'cancelled'].includes(t.status) && Date.parse(t.updated_at) < cutoff) delete state.tickets[id]
  for (const [id, j] of jobs) if (Date.now() - j.at > 10 * 60_000) jobs.delete(id)
}

// ---------------------------------------------------------------- printing
const stationOf = (id) => state.config?.stations?.find((s) => s.id === id)
async function printTicket(t, attempt = 1) {
  const st = stationOf(t.station_id)
  if (!st || !st.printer_ip || st.mode === 'kds') return
  try {
    const canvas = renderChit(t, st, st.printer_width)
    fs.writeFileSync(path.join(DATA, 'last-chit.png'), canvas.toBuffer('image/png'))
    await sendRaw(st.printer_ip, st.printer_port || 9100, toEscPos(canvas))
    printers[st.id] = { ok: true, at: new Date().toISOString() }
    log(`printed ${t.order_ref} on ${st.name} (${st.printer_ip})`)
  } catch (e) {
    printers[st.id] = { ok: false, error: e.message, at: new Date().toISOString() }
    log(`print failed on ${st.name}: ${e.message}${attempt < 20 ? ' – retrying' : ''}`)
    if (attempt < 20) setTimeout(() => void printTicket(t, attempt + 1), Math.min(30_000, 2000 * attempt))
  }
}

// ---------------------------------------------------------------- receipts and the cash drawer
// A till sends the receipt as a picture it drew itself (so every language prints as on screen) and names a printer by id.
// The hub prints only on the branch's own printers from Settings: it never takes an address or printer commands from a till.
// The drawer opens only when a till asks for exactly that, never as part of a picture.
const DOTS = { 58: 384, 80: 576 }
const MAX_ROWS = 8000 // one metre of paper; longer documents go to the system print dialog
const receiptPrinters = () => (Array.isArray(state.config?.receipt_printers) ? state.config.receipt_printers : [])
const publicPrinters = () => receiptPrinters().map((p) => ({ id: p.id, name: p.name, width: p.width, has_drawer: Boolean(p.has_drawer) }))
const onShopNetwork = (ip) => net.isIPv4(ip) && /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
const receiptStatus = {} // printer id → { ok, error, at }
const jobs = new Map() // job id → { at, done }: a job asked twice is printed once, and the drawer opens once
const lines = new Map() // printer id → the job in front, so two tills never interleave on one printer
function printJob(m, from) {
  const id = typeof m.job === 'string' && m.job.length >= 8 && m.job.length <= 64 ? m.job : null
  if (!id) return Promise.resolve({ ok: false, error: 'bad_job' })
  const seen = jobs.get(id)
  if (seen) return seen.done
  const work = async () => {
    const p = receiptPrinters().find((x) => x.id === m.printer)
    if (!p) return { ok: false, error: 'unknown_printer' }
    if (!onShopNetwork(p.ip)) return { ok: false, error: 'printer_address' }
    let bytes, kick = 0
    if (m.type === 'drawer.open') {
      if (!p.has_drawer) return { ok: false, error: 'no_drawer' }
      kick = p.drawer_pin === 5 ? 5 : 2
      bytes = Buffer.concat([INIT, drawerKick(kick)])
    } else {
      const W = DOTS[p.width], H = m.height
      if (!W || m.width !== W || !Number.isInteger(H) || H < 1 || H > MAX_ROWS || typeof m.data !== 'string') return { ok: false, error: 'bad_image' }
      const bits = Buffer.from(m.data, 'base64')
      if (bits.length !== Math.ceil(W / 8) * H) return { ok: false, error: 'bad_image' }
      bytes = rasterJob(bits, W, H)
    }
    // one try only: a second try could open the drawer twice or print the receipt twice. The till falls back to its own print dialog.
    const turn = (lines.get(p.id) ?? Promise.resolve()).then(() => sendRaw(p.ip, p.port || 9100, bytes))
    lines.set(p.id, turn.catch(() => {}))
    try {
      await turn
      receiptStatus[p.id] = { ok: true, at: new Date().toISOString() }
      log(`${kick ? 'drawer opened' : 'receipt printed'} on ${p.name} (${p.ip}), asked by ${from}`)
      return { ok: true }
    } catch (e) {
      receiptStatus[p.id] = { ok: false, error: e.message, at: new Date().toISOString() }
      log(`${m.type} failed on ${p.name}: ${e.message}`)
      return { ok: false, error: 'printer_unreachable' }
    }
  }
  const done = work().catch((e) => { log(`${m.type} failed: ${e.message}`); return { ok: false, error: 'failed' } })
  jobs.set(id, { at: Date.now(), done })
  return done
}

// ---------------------------------------------------------------- ticket rules (same as the database)
const MOVES = new Set(['new>preparing', 'new>ready', 'preparing>ready', 'ready>served', 'ready>preparing', 'served>ready', 'new>cancelled', 'preparing>cancelled'])
function setStatus(t, to) {
  if (!MOVES.has(`${t.status}>${to}`)) return false
  const now = new Date().toISOString()
  t.status = to
  if (to === 'preparing') { t.started_at ??= now; t.ready_at = null }
  if (to === 'ready') { t.ready_at = now; t.served_at = null }
  if (to === 'served') t.served_at = now
  return true
}
const isUuid = (x) => typeof x === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x)
const isDate = (x) => typeof x === 'string' && !Number.isNaN(Date.parse(x))
function upsertTicket(t) {
  if (!isUuid(t?.id) || !isUuid(t.station_id) || !Array.isArray(t.items) || !t.items.every((i) => i && typeof i === 'object')) return null
  const now = new Date().toISOString()
  const existing = state.tickets[t.id]
  // a repeat is a till that did not hear our answer: answer again, change nothing but a better order number
  if (existing) {
    if (t.order_ref && !String(t.order_ref).startsWith('OFF-') && existing.order_ref !== String(t.order_ref)) { existing.order_ref = String(t.order_ref); touch(existing) }
    return existing
  }
  const clean = {
    id: t.id, station_id: t.station_id, sale_client_id: isUuid(t.sale_client_id) ? t.sale_client_id : null, order_ref: String(t.order_ref ?? '—'), order_type: ['takeaway', 'dine_in', 'delivery', 'pickup'].includes(t.order_type) ? t.order_type : 'takeaway',
    table_no: t.table_no ?? null, customer_name: t.customer_name ?? null, note: t.note ?? null, status: 'new',
    created_at: isDate(t.created_at) ? t.created_at : now, started_at: null, ready_at: null, served_at: null, updated_at: now, rev: 1, dirty: true,
    items: t.items.map((i) => ({ id: isUuid(i.id) ? i.id : crypto.randomUUID(), name: String(i.name ?? ''), name_ar: i.name_ar ?? null, qty: Number(i.qty) || 1, note: i.note ?? null, done: false })),
  }
  state.tickets[clean.id] = clean
  return clean
}

// ---------------------------------------------------------------- HTTP: API + the web app for LAN devices
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' }
function serve(req, res) {
  const url = new URL(req.url, 'http://hub')
  res.setHeader('Access-Control-Allow-Origin', '*')
  if (url.pathname === '/api/hub') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    return res.end(JSON.stringify({
      ok: true, version: VERSION, name: state.config?.hub?.name ?? 'Branch hub', branch_id: state.config?.hub?.branch_id ?? null,
      tenant_id: state.config?.hub?.tenant_id ?? null, cloud_online: cloudOnline, clients: wss.clients.size,
      pending_sync: Object.values(state.tickets).filter((t) => t.dirty).length,
      printers: (state.config?.stations ?? []).filter((s) => s.printer_ip).map((s) => ({ station: s.name, ip: s.printer_ip, ...printers[s.id] })),
      receipt_printers: receiptPrinters().map((p) => ({ name: p.name, ip: p.ip, drawer: Boolean(p.has_drawer), ...receiptStatus[p.id] })),
    }))
  }
  if (url.pathname === '/api/last-chit.png') {
    const f = path.join(DATA, 'last-chit.png')
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end() }
    res.writeHead(200, { 'Content-Type': 'image/png' }); return fs.createReadStream(f).pipe(res)
  }
  if (!CFG.appDir) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('Z Trust hub is running, but the web app is not built. Run: cd app && npm run build') }
  const root = path.resolve(CFG.appDir)
  let file = path.resolve(root, '.' + decodeURIComponent(url.pathname))
  if (!(file === root || file.startsWith(root + path.sep)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html')
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': file.endsWith('index.html') || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=31536000' })
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res)
}
// one malformed request must never take the kitchen down
const handler = (req, res) => { try { serve(req, res) } catch { if (!res.headersSent) res.writeHead(400); res.end() } }
const tls = Boolean(CFG.cert && CFG.tlsKey)
const server = tls ? https.createServer({ cert: fs.readFileSync(CFG.cert), key: fs.readFileSync(CFG.tlsKey) }, handler) : http.createServer(handler)

// ---------------------------------------------------------------- WebSocket: POS → hub → kitchen screens
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 * 1024 })
const broadcast = (msg) => { const s = JSON.stringify(msg); for (const c of wss.clients) if (c.paired && c.readyState === 1) c.send(s) }
const publicTicket = (t) => ({ ...strip(t), synced: !t.dirty })
const active = () => Object.values(state.tickets).filter((t) => !['served', 'cancelled'].includes(t.status) || Date.now() - Date.parse(t.updated_at) < 10 * 60_000)
  .map(publicTicket)

// 5 wrong pairing codes from one device: it waits 5 minutes, so the 6 digits cannot be guessed
const guesses = new Map() // ip → { n, until }
const blocked = (ip) => (guesses.get(ip)?.until ?? 0) > Date.now()
function wrongCode(ip) {
  const g = guesses.get(ip) ?? { n: 0, until: 0 }
  if (++g.n >= 5) { g.n = 0; g.until = Date.now() + 5 * 60_000; log(`pairing blocked for 5 minutes: ${ip}`) }
  guesses.set(ip, g)
}

wss.on('connection', (ws, req) => {
  ws.paired = false
  const ip = req.socket.remoteAddress
  ws.on('error', () => ws.terminate())
  ws.on('message', (raw) => { try { onMessage(raw) } catch (e) { log(`ignored a bad message from ${ip}: ${e.message}`) } })
  function onMessage(raw) {
    const m = JSON.parse(raw)
    if (m.type === 'hello') {
      if (blocked(ip)) { ws.send(JSON.stringify({ type: 'error', error: 'pairing_blocked' })); return ws.close() }
      if (String(m.code) !== state.pairingCode) { if (m.code) wrongCode(ip); ws.send(JSON.stringify({ type: 'error', error: 'pairing_code' })); return ws.close() }
      guesses.delete(ip); ws.paired = true; ws.role = m.role
      ws.send(JSON.stringify({ type: 'welcome', version: VERSION, hub: state.config?.hub ?? null, cloud_online: cloudOnline, stations: state.config?.stations ?? [], receipt_printers: publicPrinters() }))
      ws.send(JSON.stringify({ type: 'snapshot', tickets: active() }))
      log(`${m.role ?? 'device'} connected from ${ip}`); return
    }
    if (!ws.paired) return
    if (m.type === 'ticket.new') {
      for (const t of m.tickets ?? [m.ticket]) {
        const isNew = !state.tickets[t?.id]
        const saved = upsertTicket(t)
        if (!saved) { ws.send(JSON.stringify({ type: 'error', error: 'bad_ticket', id: t?.id })); continue }
        if (isNew) save()
        broadcast({ type: 'ticket', ticket: publicTicket(saved) })
        if (isNew) void printTicket(saved)
      }
      save(); void syncTickets()
    } else if (m.type === 'ticket.status') {
      const t = state.tickets[m.id]
      if (t && setStatus(t, m.status)) { touch(t); save(); broadcast({ type: 'ticket', ticket: publicTicket(t) }); void syncTickets() }
      else ws.send(JSON.stringify({ type: 'error', error: 'bad_transition', id: m.id }))
    } else if (m.type === 'item.toggle') {
      const t = state.tickets[m.id]; const it = t?.items.find((i) => i.id === m.item)
      if (it) { it.done = !it.done; touch(t); save(); broadcast({ type: 'ticket', ticket: publicTicket(t) }) }
    } else if (m.type === 'ticket.print') {
      const t = state.tickets[m.id]; if (t) void printTicket(t)
    } else if (m.type === 'receipt.print' || m.type === 'drawer.open') {
      void printJob(m, ip).then((r) => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'print.result', job: m.job ?? null, ...r })) })
    }
  }
})
setInterval(() => broadcast({ type: 'status', cloud_online: cloudOnline, pending_sync: Object.values(state.tickets).filter((t) => t.dirty).length }), 5000)

// ---------------------------------------------------------------- start
await refreshConfig()
setInterval(() => void refreshConfig(), 60_000)
setInterval(() => { void syncTickets(); prune() }, Number(process.env.SYNC_EVERY_MS || 10_000))
server.listen(CFG.port, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address)
  log(`Z Trust hub ${VERSION} · ${state.config?.hub?.name ?? 'not yet configured'} · cloud ${cloudOnline ? 'online' : 'offline'}`)
  log(`Open on tablets and POS: ${[...ips, 'localhost'].map((i) => `${tls ? 'https' : 'http'}://${i}:${CFG.port}`).join('  ')}`)
  log(`PAIRING CODE: ${state.pairingCode}`)
})
