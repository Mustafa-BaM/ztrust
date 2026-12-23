// Provider-agnostic checkout. The app only knows a pending request (id, plan, cycle, branches, amount in USD cents).
// When a payment gateway is connected, set VITE_BILLING_CHECKOUT_URL to its hosted checkout / payment-link URL with
// placeholders, e.g. https://pay.example.com/checkout?ref={request_id}&plan={plan}&cycle={cycle}&branches={branches}&amount={amount}
// The gateway's webhook then confirms the request server-side (activate_subscription). No card data touches this app.
export interface PlanRequest { request_id: string; plan: string; cycle: string; amount_cents: number; branches?: number }
const TEMPLATE = (import.meta.env.VITE_BILLING_CHECKOUT_URL as string | undefined) ?? ''
export const checkoutReady = TEMPLATE.length > 0
export function checkoutUrl(r: PlanRequest, email?: string | null): string | null {
  if (!checkoutReady) return null
  return TEMPLATE.replace('{request_id}', encodeURIComponent(r.request_id)).replace('{plan}', encodeURIComponent(r.plan))
    .replace('{cycle}', encodeURIComponent(r.cycle)).replace('{branches}', String(r.branches ?? 1)).replace('{amount}', (r.amount_cents / 100).toFixed(2))
    .replace('{email}', encodeURIComponent(email ?? ''))
}
export const usd = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`
