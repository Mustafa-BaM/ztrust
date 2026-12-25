/** Barcodes drawn as bars for printing on labels: EAN-13 / UPC-A / EAN-8 when the number is one, Code 128 for anything else. */

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111']
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100']
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']

/** The last digit of an EAN / UPC number, counted from the digits before it. */
export function eanCheckDigit(body: string): number {
  let sum = 0
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1)
  return (10 - (sum % 10)) % 10
}
const eanValid = (code: string) => /^\d+$/.test(code) && eanCheckDigit(code.slice(0, -1)) === Number(code.slice(-1))

function ean13(code: string): string {
  const p = PARITY[Number(code[0])]
  let out = '101'
  for (let i = 0; i < 6; i++) out += (p[i] === 'L' ? L : G)[Number(code[i + 1])]
  out += '01010'
  for (let i = 7; i < 13; i++) out += R[Number(code[i])]
  return out + '101'
}
function ean8(code: string): string {
  let out = '101'
  for (let i = 0; i < 4; i++) out += L[Number(code[i])]
  out += '01010'
  for (let i = 4; i < 8; i++) out += R[Number(code[i])]
  return out + '101'
}

// Code 128: bar and space widths of each of the 107 symbols (the last one is Stop)
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 '
  + '221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 '
  + '231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 '
  + '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 '
  + '111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 '
  + '114131 311141 411131 211412 211214 211232 2331112').split(' ')
const widthsToBits = (w: string) => [...w].map((n, i) => (i % 2 === 0 ? '1' : '0').repeat(Number(n))).join('')

/** Code 128: digits in pairs (set C) when the whole text is an even run of digits, otherwise letters, digits and signs (set B). */
function code128(text: string): string | null {
  let vals: number[]
  if (/^(\d\d)+$/.test(text) && text.length >= 4) vals = [105, ...(text.match(/\d\d/g) ?? []).map(Number)]
  else if (/^[\x20-\x7e]+$/.test(text)) vals = [104, ...[...text].map((c) => c.charCodeAt(0) - 32)]
  else return null                                   // letters outside plain ASCII cannot be put in this barcode
  const check = vals.reduce((a, v, i) => a + v * Math.max(i, 1), 0) % 103
  return [...vals, check, 106].map((v) => widthsToBits(C128[v])).join('')
}

export interface Bars {
  /** one character per module: 1 = bar, 0 = space; without the quiet zones */
  bits: string
  kind: 'EAN-13' | 'EAN-8' | 'Code 128'
  /** what is printed under the bars */
  text: string
  /** empty modules to keep free on each side */
  quiet: number
}

/** The bars for a product code, or null when it cannot be printed as a barcode (empty, too long, or with letters no scanner set carries). */
export function barsFor(raw: string | null | undefined): Bars | null {
  const code = (raw ?? '').trim()
  if (!code || code.length > 30) return null
  if (/^\d{13}$/.test(code) && eanValid(code)) return { bits: ean13(code), kind: 'EAN-13', text: code, quiet: 11 }
  if (/^\d{12}$/.test(code) && eanValid(code)) return { bits: ean13('0' + code), kind: 'EAN-13', text: code, quiet: 11 }   // UPC-A
  if (/^\d{8}$/.test(code) && eanValid(code)) return { bits: ean8(code), kind: 'EAN-8', text: code, quiet: 7 }
  const bits = code128(code)
  return bits ? { bits, kind: 'Code 128', text: code, quiet: 10 } : null
}

/** A new in-store number (EAN-13 starting with 29, or 28: a range kept for use inside a shop), different from every number in `taken`. */
export function newStoreBarcode(taken: Set<string>, scalePrefix = '20'): string {
  const pre = scalePrefix.startsWith('29') ? '28' : '29'       // never the range the scale labels of this shop use
  for (;;) {
    const r = crypto.getRandomValues(new Uint32Array(2))
    const body = pre + String(r[0] % 100000).padStart(5, '0') + String(r[1] % 100000).padStart(5, '0')
    const code = body + eanCheckDigit(body)
    if (!taken.has(code)) return code
  }
}

/** Runs of bars as [start, width] in modules, for drawing. */
export function barRuns(bits: string): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i < bits.length;) {
    if (bits[i] === '0') { i++; continue }
    let j = i
    while (bits[j] === '1') j++
    out.push([i, j - i]); i = j
  }
  return out
}
