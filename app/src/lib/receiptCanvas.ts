/**
 * A receipt as a black-and-white picture of the printer's own width.
 * It is drawn here, from the same lines the screen shows, so every language and font prints as it reads on this device;
 * the hub only passes the picture on to the printer.
 */
import { dither } from './logo'

const DOTS = { 58: 384, 80: 576 } as const
/**
 * A picture with tones (the logo) at the size it is printed, as black dots only. A printer has no grey: without this an orange
 * or a yellow is simply dropped, and a logo already made of dots for another size comes out as blotches.
 */
function toned(img: HTMLImageElement, w: number, h: number) {
  const c = document.createElement('canvas'); c.width = w; c.height = h
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h)
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'
  // made smaller in halves, so every dot of the original counts and thin lines do not vanish
  let src: CanvasImageSource = img, sw = img.naturalWidth, sh = img.naturalHeight
  while (sw > w * 2 && sh > h * 2) {
    const half = document.createElement('canvas'); half.width = Math.ceil(sw / 2); half.height = Math.ceil(sh / 2)
    const hg = half.getContext('2d')!; hg.fillStyle = '#fff'; hg.fillRect(0, 0, half.width, half.height)
    hg.imageSmoothingEnabled = true; hg.imageSmoothingQuality = 'high'; hg.drawImage(src, 0, 0, half.width, half.height)
    src = half; sw = half.width; sh = half.height
  }
  g.drawImage(src, 0, 0, w, h)
  try { const d = g.getImageData(0, 0, w, h); dither(d.data, w, h); g.putImageData(d, 0, 0) } catch { /* drawn as it is */ }
  return c
}

/** one metre of paper: anything longer goes to the system print dialog */
export const MAX_ROWS = 8000
/** printer dots per CSS pixel (203 dpi against 96) */
const SCALE = 203 / 96
const PAD = 12

type Align = 'start' | 'center' | 'end'
interface Face { size: number; bold: boolean }
type Op =
  | ({ k: 'text'; text: string; align: Align } & Face)
  | ({ k: 'row'; a: string; b: string } & Face)
  | ({ k: 'line'; a: string; b: string; c: string } & Face)
  | { k: 'rule' }
  | { k: 'img'; img: HTMLImageElement; w: number; h: number; crisp: boolean }

const face = (el: Element, base: number): Face => {
  const cs = getComputedStyle(el)
  const px = parseFloat(cs.fontSize)
  return { size: Math.round((Number.isFinite(px) && px > 0 ? px : base) * SCALE), bold: (parseInt(cs.fontWeight, 10) || 400) >= 600 }
}
const tidy = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()

/** A copy of the picture that the canvas may read back; a picture another site does not share is left out. */
function readable(src: string): Promise<HTMLImageElement | null> {
  return new Promise((done) => {
    const img = new Image()
    if (!src.startsWith('data:')) img.crossOrigin = 'anonymous'
    // no internet or a slow link: the receipt prints without the picture instead of waiting for it
    const late = setTimeout(() => done(null), 2500)
    img.onload = () => { clearTimeout(late); done(img.naturalWidth ? img : null) }
    img.onerror = () => { clearTimeout(late); done(null) }
    img.src = src
  })
}

async function collect(root: HTMLElement, inner: number): Promise<Op[]> {
  const base = parseFloat(getComputedStyle(root).fontSize) || 12
  const ops: Op[] = []
  const text = (el: Element, raw: string | null) => {
    const cs = getComputedStyle(el)
    const align: Align = cs.textAlign === 'center' ? 'center' : cs.textAlign === 'end' ? 'end' : 'start'
    const parts = cs.whiteSpace.startsWith('pre') ? (raw ?? '').split('\n') : [raw ?? '']
    for (const p of parts) { const v = tidy(p); if (v) ops.push({ k: 'text', text: v, align, ...face(el, base) }) }
  }
  const walk = async (el: Element) => {
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) { if (tidy(node.textContent)) text(el, node.textContent); continue }
      if (!(node instanceof HTMLElement)) continue
      if (node.tagName === 'HR') { ops.push({ k: 'rule' }); continue }
      if (node instanceof HTMLImageElement) {
        const logo = node.classList.contains('r-logo')
        // the logo in its colours, when this device can read it: its tones are turned into dots at the size it is printed
        const [full, shown] = await Promise.all([logo && node.dataset.full ? readable(node.dataset.full) : null, node.src ? readable(node.src) : null])
        const img = full ?? shown
        if (!img) continue
        if (logo) {
          const [share, tall] = node.classList.contains('r-logo-s') ? [0.22, 18] : node.classList.contains('r-logo-l') ? [0.48, 36] : [0.34, 26]
          const k = Math.min((inner * share) / img.naturalWidth, (tall * 8) / img.naturalHeight)
          ops.push({ k: 'img', img, w: Math.max(1, Math.round(img.naturalWidth * k)), h: Math.max(1, Math.round(img.naturalHeight * k)), crisp: false })
        } else {
          // codes are enlarged by whole steps only, so every square stays sharp
          const want = (Number(node.getAttribute('width')) || img.naturalWidth) * SCALE
          const k = Math.max(1, Math.min(Math.round(want / img.naturalWidth), Math.floor(inner / img.naturalWidth)))
          ops.push({ k: 'img', img, w: img.naturalWidth * k, h: img.naturalHeight * k, crisp: true })
        }
        continue
      }
      if (node.tagName === 'DL') {
        // a list of names and values (shift reports): each name with its value on one line
        const kids = Array.from(node.children)
        for (let i = 0; i < kids.length; i++) {
          if (kids[i].tagName !== 'DT') continue
          const dd = kids[i + 1]?.tagName === 'DD' ? kids[i + 1] : null
          ops.push({ k: 'row', a: tidy(kids[i].textContent), b: tidy(dd?.textContent), ...face(kids[i], base) })
        }
        continue
      }
      const spans = Array.from(node.children).filter((c) => c.tagName === 'SPAN')
      if (node.classList.contains('r-row') && spans.length === 2) { ops.push({ k: 'row', a: tidy(spans[0].textContent), b: tidy(spans[1].textContent), ...face(node, base) }); continue }
      if (node.classList.contains('r-line') && spans.length === 3) { ops.push({ k: 'line', a: tidy(spans[0].textContent), b: tidy(spans[1].textContent), c: tidy(spans[2].textContent), ...face(node, base) }); continue }
      if (node.querySelector(':scope > div, :scope > p, :scope > dl, :scope > img, :scope > hr, :scope > .r-big, :scope > .r-row, :scope > .r-line')) await walk(node)
      else text(node, node.textContent)
    }
  }
  await walk(root)
  return ops
}

/** Draws the receipt shown inside `root` (the element with class "receipt") for paper of the given width. */
export async function receiptBitmap(root: HTMLElement, widthMm: 58 | 80): Promise<{ width: number; height: number; data: string } | null> {
  const W = DOTS[widthMm] ?? DOTS[80], inner = W - PAD * 2
  const cs = getComputedStyle(root)
  const rtl = cs.direction === 'rtl', family = cs.fontFamily || 'sans-serif'
  const ops = await collect(root, inner)
  if (!ops.length) return null
  const font = (f: Face) => `${f.bold ? 700 : 400} ${f.size}px ${family}`
  // the faces must be in memory before the first letter is drawn, or the browser draws a fallback
  const sample = (root.textContent ?? '').slice(0, 4000)
  try {
    const sizes = new Set(ops.flatMap((o) => ('size' in o ? [font(o)] : [])))
    await Promise.race([Promise.all([...sizes].map((f) => document.fonts.load(f, sample))), new Promise((r) => setTimeout(r, 3000))])
  } catch { /* draw with what is there */ }

  const startX = rtl ? W - PAD : PAD, endX = rtl ? PAD : W - PAD
  const wrap = (g: CanvasRenderingContext2D, s: string, max: number) => {
    const out: string[] = []; let cur = ''
    const push = (w: string) => {
      // a word wider than the paper is cut by letters
      while (g.measureText(w).width > max && w.length > 1) { let n = w.length - 1; while (n > 1 && g.measureText(w.slice(0, n)).width > max) n--; out.push(w.slice(0, n)); w = w.slice(n) }
      cur = w
    }
    for (const w of s.split(' ')) {
      const t = cur ? `${cur} ${w}` : w
      if (g.measureText(t).width <= max) cur = t
      else { if (cur) out.push(cur); push(w) }
    }
    if (cur) out.push(cur)
    return out
  }
  const draw = (g: CanvasRenderingContext2D, paint: boolean) => {
    let y = PAD
    g.direction = rtl ? 'rtl' : 'ltr'; g.textBaseline = 'alphabetic'
    const put = (s: string, x: number, align: CanvasTextAlign, f: Face) => { if (paint) { g.textAlign = align; g.fillText(s, x, y + f.size) } }
    const lh = (f: Face) => Math.round(f.size * 1.35)
    for (const o of ops) {
      if (o.k === 'rule') {
        y += 8
        if (paint) { g.setLineDash([8, 6]); g.lineWidth = 2; g.beginPath(); g.moveTo(PAD, y); g.lineTo(W - PAD, y); g.stroke(); g.setLineDash([]) }
        y += 10; continue
      }
      if (o.k === 'img') {
        if (paint && o.crisp) { g.imageSmoothingEnabled = false; g.drawImage(o.img, Math.round((W - o.w) / 2), y + 4, o.w, o.h) }
        else if (paint) g.drawImage(toned(o.img, o.w, o.h), Math.round((W - o.w) / 2), y + 4)
        y += o.h + 12; continue
      }
      g.font = font(o)
      if (o.k === 'text') {
        const x = o.align === 'center' ? W / 2 : o.align === 'end' ? endX : startX
        for (const l of wrap(g, o.text, inner)) { put(l, x, o.align, o); y += lh(o) }
        continue
      }
      // the amount keeps the end of the line; the words before it wrap in what is left
      const tail = o.k === 'row' ? [o.b] : [o.c, o.b]
      const gap = Math.round(o.size * 0.6)
      let used = 0
      const widths = tail.map((s) => (s ? g.measureText(s).width : 0))
      widths.forEach((w) => { if (w) used += w + gap })
      // two long halves (an invoice number and its date) each take a line of their own instead of breaking a word
      const alone = o.k === 'row' && used > inner * 0.4 && g.measureText(o.a).width + used > inner
      if (alone) used = 0
      const lines = o.a ? wrap(g, o.a, Math.max(inner - used, inner * 0.3)) : ['']
      lines.forEach((l, i) => {
        if (l) put(l, startX, 'start', o)
        if (i === 0 && !alone) {
          let x = endX
          tail.forEach((s, j) => { if (s) { put(s, x, 'end', o); x += (rtl ? 1 : -1) * (widths[j] + gap) } })
        }
        y += lh(o)
      })
      if (alone) for (const l of wrap(g, tail[0], inner)) { put(l, endX, 'end', o); y += lh(o) }
    }
    return y + PAD
  }
  const probe = document.createElement('canvas'); probe.width = W; probe.height = 8
  const H = Math.ceil(draw(probe.getContext('2d')!, false))
  if (H > MAX_ROWS) return null
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#000'; g.strokeStyle = '#000'
  draw(g, true)
  let px: Uint8ClampedArray
  try { px = g.getImageData(0, 0, W, H).data } catch { return null }
  const per = Math.ceil(W / 8), bits = new Uint8Array(per * H)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4
    if (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2] < 128) bits[y * per + (x >> 3)] |= 0x80 >> (x & 7)
  }
  let bin = ''
  for (let i = 0; i < bits.length; i += 0x8000) bin += String.fromCharCode(...bits.subarray(i, i + 0x8000))
  return { width: W, height: H, data: btoa(bin) }
}
