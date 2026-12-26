import { fmt } from './money'
import type { Tenant } from './types'

/**
 * What the database answers when it refuses something, in words for the person at the screen.
 * Left: the text as the database sends it ({a}, {b}: a name or a count; {m}, {n}: an amount in minor units).
 * Right: the wording shown, which is also the key in the dictionaries; the same text when nothing stands there.
 */
const GONE = 'This could not be found. It may have been removed: reload the page and try again.'
const OWNER = 'Only the owner can do this.'
const DONE = 'This was already handled. Reload the page.'
const STEP = 'This step is not possible now. Reload the page and try again.'
const EMPTY = 'Add at least one item first.'
const BELOW = 'Amounts cannot be below zero.'
const BROKEN = 'This could not be saved, and nothing was changed. Reload the page and try again.'
const ACCOUNT = 'System accounts keep their code and type.'
const SERIAL = 'Scan one serial number for each unit of {a}.'
const NO_SERIAL = 'A serial number of {a} is not in stock.'

const MESSAGES: [string, string?][] = [
  ...['batch', 'booking page', 'channel', 'document', 'employee', 'entry', 'expense', 'item', 'journal', 'line', 'payroll', 'purchase order', 'request', 'sale', 'shift', 'ticket']
    .map((x): [string, string] => [`${x} not found`, GONE]),
  ...['account', 'cost centre', 'customer', 'delivery zone', 'destination', 'document', 'item', 'link', 'payment source', 'plan', 'price list', 'request', 'staff member', 'status', 'supplier', 'table', 'action', 'billing cycle', 'number of branches']
    .map((x): [string, string] => [`unknown ${x}`, GONE]),
  ['not found', GONE], ['unknown item {a}', GONE], ['unknown module {a}', GONE], ['unknown business type {a}', GONE], ['unknown country {a}', GONE], ['unknown currency {a}', GONE],
  ['line not on this order', GONE],
  ...['change the business type', 'change the plan', 'clear sample data', 'create API keys', 'download all the data', 'load sample data', 'switch modules']
    .map((x): [string, string] => [`only the owner can ${x}`, OWNER]),
  ['journal already {a}', DONE], ['request is {a}', DONE], ['this order was already handled', DONE],
  ['only a quotation becomes an order', STEP], ['only an order gets a delivery note', STEP], ['cannot move a {a} ticket to {b}', STEP], ['choose another order', STEP],
  ['empty sale', EMPTY], ['order has no items', EMPTY], ['add something to your order', EMPTY],
  ['negative price or discount', BELOW], ['the tip cannot be negative', BELOW], ['negative amount', BELOW],
  ['negative journal amount', BROKEN], ['missing system account {a}', BROKEN], ['unbalanced journal: debit {a} credit {b}', BROKEN], ['journal entry {a} is sealed', BROKEN],
  ['{a} is append-only', BROKEN], ['these fields cannot be changed here', BROKEN], ['role key and type cannot change', BROKEN], ['package and deposit amounts are applied automatically', BROKEN],
  ['kind is ar or ap', BROKEN], ['the exchange credit must be {a} (returned {b}, new sale {c})', BROKEN],
  ['system accounts keep their code and type', ACCOUNT], ['custom accounts cannot become system accounts', ACCOUNT],
  ['scan one serial number per unit of {a}', SERIAL], ['enter one serial number per unit of {a}', SERIAL],
  ['a serial number of {a} is not in stock', NO_SERIAL], ['serial number not in stock for {a}', NO_SERIAL],
  ['a serial number of {a} is already registered', 'A serial number of {a} is already registered.'],
  ['this role has more rights now: ask for a new link made for your e-mail', 'This role has more rights now. Ask for a new link made for your e-mail.'],
  ['not a member', 'You do not have access to this business.'], ['not a member of this business', 'You do not have access to this business.'],
  ['The {a} module is switched off for this business', 'This module is switched off. The owner can switch it on in Settings.'],
  ['This plan allows {a} branch(es); you have {b}', 'You have more branches than this package allows. Choose a larger package.'],
  ['CASH_LIMIT: cash above {m} is not accepted on one invoice; use card or K-Net for the rest', 'Cash above {m} is not accepted on one invoice. Take the rest by card.'],
  ['payments ({m}) must equal the total ({n})', 'The payments ({m}) must equal the total ({n}).'],
  ['debits ({m}) must equal credits ({n})', 'Debits ({m}) must equal credits ({n}).'],
  ['amount must be between 0 and the balance owed ({m})', 'Enter an amount up to the balance owed: {m}.'],
  ['gift card {a} has only {m}', 'Gift card {a} has only {m} left.'],
  ['gift card {a} is not valid', 'Gift card {a} is not valid.'],
  ['gift card code {a} is already used', 'Gift card code {a} is already used.'],
  ['the minimum order for {a} is {m}', 'The smallest order for {a} is {m}.'],
  ['{a} is coming soon'], ['{a} is not available for this business type'],
  ['PIN must be 4 to 6 digits', 'The PIN is 4 to 6 digits.'],
  ['Please wait for staff to confirm your earlier orders'], ['This time was just taken. Please choose another.'],
  ['You are {a} m from the branch; clock in at the branch', 'You are {a} m from the branch. Clock in at the branch.'],
  ['a tip is taken in cash or by card', 'A tip is taken in cash or by card.'],
  ['add a recipe to {a} first', 'Add a recipe to {a} first.'],
  ['amount exceeds the open balance', 'The amount is more than what is still open.'],
  ['an account cannot be under itself', 'An account cannot be under itself.'], ['the parent account must be of the same type', 'The account above must be of the same type.'],
  ['an add-on does not belong to {a}', 'An add-on does not belong to {a}. Remove the product and add it again.'],
  ['cannot refund more than sold for {a}', 'You cannot refund more of {a} than was sold.'],
  ['cash on delivery needs a delivery address', 'Cash on delivery needs a delivery address.'],
  ['check the amounts', 'Check the amounts.'],
  ['choose {a} for {b}', 'Choose {a} for {b}.'],
  ['choose a customer for {a} payments', 'Choose a customer for this kind of payment.'],
  ['choose a size or colour for {a}', 'Choose the size or colour of {a}.'],
  ['choose at least one event', 'Choose at least one event.'], ['choose at least one permission', 'Choose at least one permission.'],
  ['choose cash in or cash out', 'Choose cash in or cash out.'], ['choose someone on the team', 'Choose someone on the team.'],
  ['choose the customer who buys the package', 'Choose the customer who buys the package.'], ['choose the customer whose card is used', 'Choose the customer whose card is used.'],
  ['enter a name', 'Enter a name.'], ['enter the gift card amount', 'Enter the amount of the gift card.'], ['enter your name and phone number', 'Enter your name and phone number.'],
  ['finish signing in first', 'Finish signing in first.'],
  ['ingredients are not sold directly: {a}', '{a} is an ingredient and is not sold directly.'],
  ['payment amounts must be positive', 'Enter a payment above zero.'],
  ['not enough points', 'The customer does not have enough points.'], ['not enough punches on the {a} card', 'Not enough punches on the {a} card yet.'],
  ['not enough sessions left in the package', 'Not enough sessions are left in the package.'],
  ['nothing left to refund', 'Nothing is left to refund on this invoice.'],
  ['only {a} of {b} in stock', 'Only {a} of {b} in stock.'],
  ['only invoices can be refunded', 'Only an invoice can be refunded.'],
  ['only stocked items can be produced; switch on "Track stock"', 'Only products with “Track stock” switched on can be produced.'],
  ['ordering is not available', 'Ordering is not available now.'],
  ['pay salaries from the bank or the safe', 'Pay salaries from the bank or the safe.'], ['pay the advance from the bank, the safe or petty cash', 'Pay the advance from the bank, the safe or petty cash.'],
  ['posted sales cannot be edited; issue a credit note', 'A completed sale cannot be edited. Refund it instead.'],
  ['redeem at least {a} points', 'Redeem at least {a} points.'],
  ['sample data is already loaded', 'The sample data is already loaded.'],
  ['scan the code on your table', 'Scan the code on your table again.'], ['this table code is not valid', 'Scan the code on your table again.'],
  ['set the value of a point in Settings first', 'Set the value of a point in Settings first.'],
  ['set up what the package {a} includes first', 'Set up what the package {a} includes first.'],
  ['switch it off yourself from Settings, or use a recovery code', 'Switch it off yourself from Settings, or use a recovery code.'], ['switch on two-step sign-in first', 'Switch on two-step sign-in first.'],
  ['the package does not cover {a}', 'The package does not cover {a}.'], ['the package has expired or is used up', 'The package has expired or is used up.'], ['this package belongs to another customer', 'This package belongs to another customer.'],
  ['the sale is not fully paid; refund to the customer account', 'This sale is not fully paid. Refund it to the customer’s account.'],
  ['the tax rate must be between 0 and 100', 'The tax rate must be between 0 and 100.'],
  ['the two orders are in different branches', 'The two orders are in different branches.'],
  ['this item is not the reward of that card', 'This product is not the reward of that card.'],
  ['this sale has no customer; refund in cash or card', 'This sale has no customer. Refund it in cash or by card.'],
  ['too many bookings from this number today; please call the shop', 'Too many bookings from this number today. Please call the shop.'],
  ['use sessions at checkout', 'Use the sessions when the customer pays, on the selling screen.'],
  ['you are already on this plan', 'You are already on this package.'],
  ['you can write off at most {a}', 'You can write off at most {a}.'],
]
/** Every wording above, for the check that each language has them all. */
export const SERVER_WORDS = [...new Set(MESSAGES.map(([raw, said]) => said ?? raw))]
/** The texts of the database handled here, in its own notation (% for a value). */
export const SERVER_RAW = MESSAGES.map(([raw]) => raw.replace(/\{\w\}/g, '%'))

const exact = new Map<string, string>()
const patterns: { re: RegExp; names: string[]; said: string }[] = []
for (const [raw, said = raw] of MESSAGES) {
  if (!raw.includes('{')) { exact.set(raw, said); continue }
  const names: string[] = []
  const re = raw.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w)\}/g, (_, n: string) => { names.push(n); return n === 'm' || n === 'n' ? '(-?\\d+)' : '(.+?)' })
  patterns.push({ re: new RegExp(`^${re}$`, 's'), names, said })
}

type Money = Pick<Tenant, 'currency' | 'currency_decimals'>
let money: Money | null = null
/** The currency of the business on screen: amounts in the messages are written in it. */
export const setServerMoney = (m: Money | null) => { money = m }

const seen = new Map<string, { said: string; vars: Record<string, string> } | null>()
/** The wording for a text of the database, with the values it carries; null for any other text. */
export function serverText(s: string): { said: string; vars: Record<string, string> } | null {
  const had = seen.get(s)
  if (had !== undefined) return had
  let hit: { said: string; vars: Record<string, string> } | null = null
  const plain = exact.get(s)
  if (plain) hit = { said: plain, vars: {} }
  // a sentence the app writes itself starts with a capital or carries {names}; only a few texts of the database do
  else if (s.length < 300 && !s.includes('{')) {
    for (const p of patterns) {
      const m = p.re.exec(s)
      if (m) { hit = { said: p.said, vars: Object.fromEntries(p.names.map((n, i) => [n, m[i + 1]])) }; break }
    }
    // refusals of the database engine itself
    if (!hit && /^(null value in column|new row for relation|invalid input (syntax|value) for|value too long for|numeric field overflow|(integer|bigint|smallint) out of range)/.test(s)) hit = { said: 'One of the values is not accepted. Check them and try again.', vars: {} }
    if (!hit && /^(permission denied for (table|function|view|schema)|new row violates row-level security)/.test(s)) hit = { said: 'Not allowed', vars: {} }
  }
  if (seen.size > 5000) seen.clear()
  seen.set(s, hit)
  return hit
}
/** Fills a wording: amounts in the currency of the business, names as they are (or as the dictionary has them). */
export function fillServer(text: string, vars: Record<string, string>, lang: string, word: (s: string) => string): string {
  return text.replace(/\{(\w)\}/g, (all, n: string) => {
    const v = vars[n]
    if (v === undefined) return all
    return n === 'm' || n === 'n' ? (money ? fmt(Number(v), money, lang) : v) : word(v)
  })
}
