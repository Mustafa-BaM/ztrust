/**
 * Whether a new password is in the public lists of leaked passwords (haveibeenpwned.com).
 * Only the first 5 of the 40 characters of the password's fingerprint leave the device; the answer holds hundreds of
 * endings and the match is made here, so neither the password nor its fingerprint is ever sent.
 * When the service cannot be reached in time the answer is "no": nobody is kept out because another site is down.
 */
export async function isLeaked(password: string): Promise<boolean> {
  try {
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(password))
    const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase()
    const r = await fetch(`https://api.pwnedpasswords.com/range/${hex.slice(0, 5)}`, { signal: AbortSignal.timeout(3000), referrerPolicy: 'no-referrer', credentials: 'omit' })
    if (!r.ok) return false
    return (await r.text()).split('\n').some((l) => { const [end, n] = l.trim().split(':'); return end === hex.slice(5) && Number(n) > 0 })
  } catch { return false }
}
export const LEAKED = 'This password is in public lists of leaked passwords, so others may try it. Choose another one.'
