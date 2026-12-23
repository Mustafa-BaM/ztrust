/** Branch-time helpers: the calendar and the booking page show the shop's local time, whatever the device is set to. */
export function partsIn(date: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, h: Number(p.hour), m: Number(p.minute), hhmm: `${p.hour}:${p.minute}` }
}
/** "2026-11-19" + "09:30" in the shop's zone → the real instant */
export function zoned(date: string, time: string, tz: string): Date {
  const guess = new Date(`${date}T${time}:00Z`)
  const seen = partsIn(guess, tz)
  const diff = (new Date(`${seen.date}T${seen.hhmm}:00Z`).getTime() - guess.getTime())
  return new Date(guess.getTime() - diff)
}
export const todayIn = (tz: string) => partsIn(new Date(), tz).date
export const timeIn = (iso: string, tz: string) => partsIn(new Date(iso), tz).hhmm

/** The shop's calendar day: "today" on every screen follows the branch, not the device or UTC. */
let shopZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export const setShopTz = (tz: string | null | undefined) => { if (tz) { try { new Intl.DateTimeFormat('en', { timeZone: tz }); shopZone = tz } catch { /* keep the last good zone */ } } }
export const shopTz = (tz?: string | null) => tz || shopZone
export const today = () => todayIn(shopZone)
export const daysAgo = (n: number) => { const d = new Date(`${today()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10) }
export const monthStart = () => `${today().slice(0, 8)}01`
