// Old photo repair helpers: find scratches and dust, and fix faded colours.
// The models (LaMa for filling, GFPGAN for faces, Real-ESRGAN for size) run in engine.ts.

/**
 * Mark scratches, cracks and dust: marks thinner than about 2r+1 px that are much brighter or
 * darker than their surroundings (morphological top-hat, so the edges of bigger shapes don't
 * respond). Only line-shaped marks and small round spots count, so stars on a
 * flag or the edge of a badge are left alone. On faces only long bright lines count, since
 * eyelids, lashes and nostrils look like marks too.
 * Returns 1 where a mark is, grown a little so the fill covers its soft edge.
 */
export function findScratches(
  gray: Uint8Array,
  W: number,
  H: number,
  r: number,
  faces: { x: number; y: number; w: number; h: number }[]
): Uint8Array {
  const n = W * H
  const k = r * 2 + 1
  // Opening (min then max) wipes out bright marks thinner than k; closing wipes out dark ones.
  const open = rank(rank(gray, W, H, k, Math.min), W, H, k, Math.max)
  const close = rank(rank(gray, W, H, k, Math.max), W, H, k, Math.min)
  const bright = new Uint8Array(n)
  const dark = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    bright[i] = gray[i] - open[i]
    dark[i] = close[i] - gray[i]
  }
  // Which face (index + 1) each pixel sits in, 0 for none.
  const faceAt = new Uint8Array(n)
  faces.slice(0, 250).forEach((f, k) => {
    const x0 = Math.max(0, Math.floor(f.x - f.w * 0.15))
    const x1 = Math.min(W, Math.ceil(f.x + f.w * 1.15))
    const y0 = Math.max(0, Math.floor(f.y - f.h * 0.25))
    const y1 = Math.min(H, Math.ceil(f.y + f.h * 1.1))
    for (let y = y0; y < y1; y++) faceAt.fill(k + 1, y * W + x0, y * W + x1)
  })
  // Grain level: median top-hat response, so a grainy scan doesn't light up everywhere.
  const absHist = new Float64Array(256)
  for (let i = 0; i < n; i++) absHist[Math.max(bright[i], dark[i])]++
  let mad = 0
  for (let acc = 0; mad < 255 && (acc += absHist[mad]) < n / 2; mad++);
  const floor = Math.max(26, mad * 4)
  // Raise the threshold until the marks cover a believable share of the picture.
  let mask = new Uint8Array(n)
  for (const t of [floor, floor * 1.3, floor * 1.7, floor * 2.2]) {
    const raw = new Int8Array(n)
    for (let i = 0; i < n; i++) {
      // White scratches (lost emulsion) are the common case; dark ones need more contrast.
      if (bright[i] > t) raw[i] = 1
      else if (dark[i] > t * 1.3 && !faceAt[i]) raw[i] = -1
    }
    mask = keepMarks(raw, W, H, r, faces, faceAt)
    let on = 0
    for (let i = 0; i < n; i++) on += mask[i]
    if (on < n * 0.03) break
  }
  return dilate(mask, W, H, r)
}

/** Square min or max filter of side `k`, as two 1-D passes. */
function rank(src: Uint8Array, W: number, H: number, k: number, pick: (a: number, b: number) => number): Uint8Array {
  const h = k >> 1
  const tmp = new Uint8Array(W * H)
  const out = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    const row = y * W
    for (let x = 0; x < W; x++) {
      let v = src[row + x]
      for (let d = -h; d <= h; d++) {
        const xx = x + d
        if (xx >= 0 && xx < W) v = pick(v, src[row + xx])
      }
      tmp[row + x] = v
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let v = tmp[y * W + x]
      for (let d = -h; d <= h; d++) {
        const yy = y + d
        if (yy >= 0 && yy < H) v = pick(v, tmp[yy * W + x])
      }
      out[y * W + x] = v
    }
  }
  return out
}

/**
 * Keep the connected marks shaped like scratches (long and thin) or dust (small spots),
 * and drop grain and picture detail.
 */
function keepMarks(
  m: Int8Array,
  W: number,
  H: number,
  r: number,
  faces: { w: number }[],
  faceAt: Uint8Array
): Uint8Array {
  const out = new Uint8Array(W * H)
  const seen = new Uint8Array(W * H)
  const stack: number[] = []
  const comp: number[] = []
  const minArea = Math.max(6, Math.round(r * r * 0.8))
  const maxWidth = 1.6 * r + 1
  const dustSize = 4 * r + 2
  const kept: { px: number[]; cx: number; cy: number; len: number }[] = []
  for (let s = 0; s < W * H; s++) {
    if (!m[s] || seen[s]) continue
    const sign = m[s]
    stack.length = 0
    comp.length = 0
    stack.push(s)
    seen[s] = 1
    let edge = 0
    let x0 = W
    let x1 = 0
    let y0 = H
    let y1 = 0
    let face = 0
    while (stack.length) {
      const i = stack.pop()!
      comp.push(i)
      const x = i % W
      const y = (i - x) / W
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      if (faceAt[i]) face = faceAt[i]
      let border = false
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue
          const j = yy * W + xx
          if (m[j] !== sign) {
            if (dx === 0 || dy === 0) border = true
            continue
          }
          if (!seen[j]) (seen[j] = 1), stack.push(j)
        }
      if (border) edge++
    }
    const area = comp.length
    if (area < minArea) continue
    const len = Math.max(x1 - x0, y1 - y0) + 1
    // A thin line has about twice its length on its border, so area / (border / 2) is its width.
    const width = area / Math.max(1, edge / 2)
    let keep: boolean
    if (face) keep = width <= maxWidth && len >= faces[face - 1].w * 0.35
    else keep = len <= dustSize || (width <= maxWidth && len >= 6 * r)
    if (keep) kept.push({ px: comp.slice(), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, len })
  }
  // Text, stars and patterns break up into many short marks close together; dust and short
  // scratches are scattered. Drop short marks with three or more others nearby.
  const reach = 8 * r
  const cell = new Map<number, number[]>()
  const key = (gx: number, gy: number) => gy * 65536 + gx
  kept.forEach((c, k) => {
    const id = key(Math.floor(c.cx / reach), Math.floor(c.cy / reach))
    const list = cell.get(id)
    if (list) list.push(k)
    else cell.set(id, [k])
  })
  for (const c of kept) {
    if (c.len < 15 * r) {
      let near = 0
      const gx = Math.floor(c.cx / reach)
      const gy = Math.floor(c.cy / reach)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++)
          for (const k of cell.get(key(gx + dx, gy + dy)) ?? []) {
            const o = kept[k]
            if (o !== c && Math.hypot(o.cx - c.cx, o.cy - c.cy) < reach) near++
          }
      if (near >= 3) continue
    }
    for (const i of c.px) out[i] = 1
  }
  return out
}

export function dilate(m: Uint8Array, W: number, H: number, r: number): Uint8Array {
  // Square dilation, done as two 1-D passes.
  const tmp = new Uint8Array(W * H)
  const out = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    let last = -1e9
    for (let x = 0; x < W; x++) {
      if (m[y * W + x]) last = x
      if (x - last <= r) tmp[y * W + x] = 1
    }
    last = 1e9
    for (let x = W - 1; x >= 0; x--) {
      if (m[y * W + x]) last = x
      if (last - x <= r) tmp[y * W + x] = 1
    }
  }
  for (let x = 0; x < W; x++) {
    let last = -1e9
    for (let y = 0; y < H; y++) {
      if (tmp[y * W + x]) last = y
      if (y - last <= r) out[y * W + x] = 1
    }
    last = 1e9
    for (let y = H - 1; y >= 0; y--) {
      if (tmp[y * W + x]) last = y
      if (last - y <= r) out[y * W + x] = 1
    }
  }
  return out
}

/**
 * Faded or yellowed photo: stretch each colour channel between its darkest and brightest 0.5%,
 * which takes the colour cast out and brings the contrast back. Alters `rgba` in place.
 */
export function autoColor(rgba: Buffer, W: number, H: number): void {
  const n = W * H
  const lut: Uint8Array[] = []
  for (let c = 0; c < 3; c++) {
    const hist = new Float64Array(256)
    for (let i = 0; i < n; i++) hist[rgba[i * 4 + c]]++
    let acc = 0
    let lo = 0
    while (lo < 255 && (acc += hist[lo]) < n * 0.005) lo++
    acc = 0
    let hi = 255
    while (hi > 0 && (acc += hist[hi]) < n * 0.005) hi--
    // Don't blow up noise on a nearly flat channel.
    if (hi - lo < 64) {
      const mid = (hi + lo) / 2
      lo = Math.max(0, mid - 32)
      hi = Math.min(255, mid + 32)
    }
    const t = new Uint8Array(256)
    for (let v = 0; v < 256; v++) t[v] = Math.max(0, Math.min(255, Math.round(((v - lo) / (hi - lo)) * 255)))
    lut.push(t)
  }
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) rgba[i * 4 + c] = lut[c][rgba[i * 4 + c]]
}

export interface RestoreOptions {
  color: boolean
  face: boolean
  /** 0…1: how much of the redrawn face replaces the original. */
  faceStrength: number
  scale: 1 | 2 | 4
}
