// Document scanning: find the page in a photo, flatten it, straighten text, clean up the paper.
// Plain JS on raw pixels (sharp only for decode / resize / encode), so it needs no extra models.
import sharp from 'sharp'

export type ScanMode = 'original' | 'enhance' | 'gray' | 'bw'

export interface ScanOptions {
  /** Page corners in image pixels: tl, tr, br, bl as [x0, y0, x1, y1, ...]. */
  quad: number[]
  deskew: boolean
  mode: ScanMode
}

export interface DetectResult {
  quad: number[]
  found: boolean
}

type Progress = (pct: number) => void

const DETECT_SIZE = 512

const fullQuad = (W: number, H: number): number[] => [0, 0, W, 0, W, H, 0, H]

// ---------- small raster helpers ----------

function integral(src: Uint8Array, w: number, h: number): Float64Array {
  const I = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += src[y * w + x]
      I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row
    }
  }
  return I
}

function boxSum(I: Float64Array, w: number, x0: number, y0: number, x1: number, y1: number): number {
  const W = w + 1
  return I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0]
}

// Binary dilate (any set pixel in the box) or erode (all in-image pixels in the box set).
function morph(m: Uint8Array, w: number, h: number, r: number, dilate: boolean): Uint8Array {
  const I = integral(m, w, h)
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r)
    const y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r)
      const x1 = Math.min(w, x + r + 1)
      const s = boxSum(I, w, x0, y0, x1, y1)
      out[y * w + x] = dilate ? (s > 0 ? 1 : 0) : s === (x1 - x0) * (y1 - y0) ? 1 : 0
    }
  }
  return out
}

function otsu(hist: Float64Array | Uint32Array): number {
  let total = 0
  let sum = 0
  for (let i = 0; i < 256; i++) {
    total += hist[i]
    sum += i * hist[i]
  }
  let wB = 0
  let sumB = 0
  let best = 0
  let t = 127
  for (let i = 0; i < 256; i++) {
    wB += hist[i]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += i * hist[i]
    const mB = sumB / wB
    const mF = (sum - sumB) / wF
    const v = wB * wF * (mB - mF) * (mB - mF)
    if (v > best) {
      best = v
      t = i
    }
  }
  return t
}

function median(a: number[]): number {
  a.sort((p, q) => p - q)
  return a[a.length >> 1] ?? 0
}

function hull(pts: [number, number][]): [number, number][] {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: [number, number][] = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper: [number, number][] = []
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
    upper.push(p)
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

function polyArea(p: [number, number][]): number {
  let a = 0
  for (let i = 0; i < p.length; i++) {
    const [x0, y0] = p[i]
    const [x1, y1] = p[(i + 1) % p.length]
    a += x0 * y1 - x1 * y0
  }
  return Math.abs(a) / 2
}

// ---------- page detection ----------

type P = [number, number]

// Biggest page-like quad in a mask: largest region, nearly convex, then the largest
// four-corner shape on its hull. null when the region doesn't look like a sheet.
function quadFromMask(m0: Uint8Array, w: number, h: number, r: number): P[] | null {
  let mask = morph(morph(m0, w, h, r, true), w, h, r, false) // close small gaps (text on the page)
  mask = morph(morph(mask, w, h, r, false), w, h, r, true) // drop specks

  const label = new Int32Array(w * h)
  const stack = new Int32Array(w * h)
  let bestLabel = 0
  let bestArea = 0
  let next = 0
  for (let p0 = 0; p0 < w * h; p0++) {
    if (!mask[p0] || label[p0]) continue
    next++
    let sp = 0
    let area = 0
    stack[sp++] = p0
    label[p0] = next
    while (sp) {
      const p = stack[--sp]
      area++
      const x = p % w
      const y = (p - x) / w
      if (x > 0 && mask[p - 1] && !label[p - 1]) (label[p - 1] = next), (stack[sp++] = p - 1)
      if (x < w - 1 && mask[p + 1] && !label[p + 1]) (label[p + 1] = next), (stack[sp++] = p + 1)
      if (y > 0 && mask[p - w] && !label[p - w]) (label[p - w] = next), (stack[sp++] = p - w)
      if (y < h - 1 && mask[p + w] && !label[p + w]) (label[p + w] = next), (stack[sp++] = p + w)
    }
    if (area > bestArea) {
      bestArea = area
      bestLabel = next
    }
  }
  if (bestArea < w * h * 0.1) return null

  const pts: P[] = []
  for (let y = 0; y < h; y++) {
    let a = -1
    let b = -1
    for (let x = 0; x < w; x++)
      if (label[y * w + x] === bestLabel) {
        if (a < 0) a = x
        b = x
      }
    if (a >= 0) pts.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1])
  }
  const hp = hull(pts)
  const hullArea = polyArea(hp)
  // A page is close to convex; people, objects and blobs are not.
  if (bestArea / hullArea < 0.85) return null

  const pick = (f: (p: P) => number) => hp.reduce((a, b) => (f(b) > f(a) ? b : a))
  const q: P[] = [pick((p) => -(p[0] + p[1])), pick((p) => p[0] - p[1]), pick((p) => p[0] + p[1]), pick((p) => p[1] - p[0])]
  for (let round = 0; round < 4; round++) {
    let moved = false
    for (let k = 0; k < 4; k++) {
      let best = polyArea(q)
      for (const p of hp) {
        const old = q[k]
        q[k] = p
        const a = polyArea(q)
        if (a > best + 1e-6) {
          best = a
          moved = true
        } else q[k] = old
      }
    }
    if (!moved) break
  }
  const qa = polyArea(q)
  if (qa < w * h * 0.12 || qa / hullArea < 0.85 || qa > w * h * 0.96) return null
  return q
}

// How clearly each side of the quad sits on a paper edge: either a brightness step across it
// (blurred copy) or a thin shadow/highlight line along it (sharper copy), measured as the median
// over the side and weighted by how consistent it is. 0 when any side shows no edge; otherwise
// the mean over the sides.
const SIDE_MIN = 3.5

// Edge strength along one side (a -> b), with the normal pointing into the page.
function sideScore(L: Uint8Array, Ls: Uint8Array, w: number, h: number, a: P, b: P, nx: number, ny: number): number {
  const pix = (A: Uint8Array, x: number, y: number) => A[Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))]
  const [ax, ay] = a
  const [bx, by] = b
  const len = Math.hypot(bx - ax, by - ay)
  const D = 3
  const diffs: number[] = []
  const ridges: number[] = []
  const N = Math.max(16, Math.round(len / 4))
  for (let i = 1; i < N; i++) {
    const t = 0.08 + (0.84 * i) / N
    const px = ax + (bx - ax) * t
    const py = ay + (by - ay) * t
    diffs.push(pix(L, px + nx * D, py + ny * D) - pix(L, px - nx * D, py - ny * D))
    // Thin line (a shadow or highlight along the paper edge) on the sharper copy; the
    // strongest of three offsets, since the corner fit is only good to a pixel or so.
    let rd = 0
    for (const o of [-1, 0, 1]) {
      const cx0 = px + nx * o
      const cy0 = py + ny * o
      const v = 2 * pix(Ls, cx0, cy0) - pix(Ls, cx0 + nx * 3, cy0 + ny * 3) - pix(Ls, cx0 - nx * 3, cy0 - ny * 3)
      if (Math.abs(v) > Math.abs(rd)) rd = v
    }
    ridges.push(rd)
  }
  const consistent = (arr: number[]) => {
    const med = median(arr.slice())
    const sign = Math.sign(med) || 1
    return Math.abs(med) * (arr.filter((d) => d * sign > 1.5).length / arr.length)
  }
  return Math.max(consistent(diffs), consistent(ridges) * 0.8)
}

function inwardNormal(q: P[], k: number): [number, number] {
  const [ax, ay] = q[k]
  const [bx, by] = q[(k + 1) % 4]
  const len = Math.hypot(bx - ax, by - ay) || 1
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4
  const cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4
  let nx = (by - ay) / len
  let ny = -(bx - ax) / len
  if ((cx - (ax + bx) / 2) * nx + (cy - (ay + by) / 2) * ny < 0) {
    nx = -nx
    ny = -ny
  }
  return [nx, ny]
}

function edgeScore(L: Uint8Array, Ls: Uint8Array, w: number, h: number, q: P[]): number {
  let total = 0
  for (let k = 0; k < 4; k++) {
    const a = q[k]
    const b = q[(k + 1) % 4]
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 10) return 0
    const [nx, ny] = inwardNormal(q, k)
    const sc = sideScore(L, Ls, w, h, a, b, nx, ny)
    if (sc < SIDE_MIN) return 0
    total += Math.min(sc, 25)
  }
  return total / 4
}

// Nudge each side (both ends separately, a few pixels along its normal) to where its edge is
// strongest, then rebuild the corners from the four lines. Fixes corners that came from a mask
// or a coarse line a little off the real paper edge.
function refineQuad(L: Uint8Array, Ls: Uint8Array, w: number, h: number, q: P[]): P[] {
  const lines: [P, P][] = []
  for (let k = 0; k < 4; k++) {
    const a = q[k]
    const b = q[(k + 1) % 4]
    const [nx, ny] = inwardNormal(q, k)
    let best = sideScore(L, Ls, w, h, a, b, nx, ny)
    let bestLine: [P, P] = [a, b]
    for (let da = -6; da <= 6; da++)
      for (let db = -6; db <= 6; db++) {
        if (!da && !db) continue
        const a2: P = [a[0] + nx * da, a[1] + ny * da]
        const b2: P = [b[0] + nx * db, b[1] + ny * db]
        // Small preference for no move, so flat areas don't drift.
        const sc = sideScore(L, Ls, w, h, a2, b2, nx, ny) - 0.05 * (Math.abs(da) + Math.abs(db))
        if (sc > best) {
          best = sc
          bestLine = [a2, b2]
        }
      }
    lines.push(bestLine)
  }
  const meet = ([p1, p2]: [P, P], [p3, p4]: [P, P]): P | null => {
    const d = (p1[0] - p2[0]) * (p3[1] - p4[1]) - (p1[1] - p2[1]) * (p3[0] - p4[0])
    if (Math.abs(d) < 1e-9) return null
    const u = p1[0] * p2[1] - p1[1] * p2[0]
    const v = p3[0] * p4[1] - p3[1] * p4[0]
    return [(u * (p3[0] - p4[0]) - (p1[0] - p2[0]) * v) / d, (u * (p3[1] - p4[1]) - (p1[1] - p2[1]) * v) / d]
  }
  const out: P[] = []
  for (let k = 0; k < 4; k++) {
    // Corner k is where side k-1 (ending at k) meets side k (starting at k).
    const c = meet(lines[(k + 3) % 4], lines[k])
    if (!c || Math.hypot(c[0] - q[k][0], c[1] - q[k][1]) > 12) return q
    out.push([Math.min(w, Math.max(0, c[0])), Math.min(h, Math.max(0, c[1]))])
  }
  return out
}

// Straight edges via a Hough transform on the gradient, then quads from two near-horizontal
// and two near-vertical lines. Works where the page and the desk overlap in brightness (shadows, uneven light).
type Line = { th: number; rho: number }

function houghQuads(L: Uint8Array, w: number, h: number): P[][] {
  const n = w * h
  const mag = new Float32Array(n)
  const ang = new Float32Array(n)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      const gx = L[i - w + 1] + 2 * L[i + 1] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - 1] - L[i + w - 1]
      const gy = L[i + w - 1] + 2 * L[i + w] + L[i + w + 1] - L[i - w - 1] - 2 * L[i - w] - L[i - w + 1]
      mag[i] = Math.hypot(gx, gy)
      ang[i] = Math.atan2(gy, gx)
    }
  const sorted = Array.from(mag).sort((a, b) => a - b)
  const gmin = 8
  const diag = Math.ceil(Math.hypot(w, h))
  const NT = 180
  const R = 2 * diag + 1
  const acc = new Float32Array(NT * R)
  const cosT = new Float32Array(NT)
  const sinT = new Float32Array(NT)
  for (let t = 0; t < NT; t++) {
    cosT[t] = Math.cos((t * Math.PI) / NT)
    sinT[t] = Math.sin((t * Math.PI) / NT)
  }
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x
      if (mag[i] < gmin) continue
      let t0 = Math.round((ang[i] * NT) / Math.PI)
      for (let dt = -5; dt <= 5; dt++) {
        const t = (((t0 + dt) % NT) + NT) % NT
        const rho = Math.round(x * cosT[t] + y * sinT[t]) + diag
        acc[t * R + rho] += Math.min(mag[i], 30) // length matters more than contrast
      }
    }
  // Strongest separate lines, picked per direction so rows of text can't crowd out the sides.
  const lines: Line[] = []
  const work = acc.slice()
  const horiz = (t: number) => Math.abs(t - NT / 2) < NT / 4
  for (let k = 0; k < 40; k++) {
    const wantH = k % 2 === 0
    let bi = -1
    for (let i = 0; i < work.length; i++) if (horiz(Math.floor(i / R)) === wantH && (bi < 0 || work[i] > work[bi])) bi = i
    if (bi < 0 || work[bi] <= 0) continue
    const t = Math.floor(bi / R)
    const rho = (bi % R) - diag
    lines.push({ th: (t * Math.PI) / NT, rho })
    for (let dt = -6; dt <= 6; dt++) {
      const tt = (((t + dt) % NT) + NT) % NT
      // Wrapping past 180° flips the sign of rho.
      const rr = t + dt < 0 || t + dt >= NT ? -rho : rho
      for (let dr = -12; dr <= 12; dr++) {
        const ri = rr + dr + diag
        if (ri >= 0 && ri < R) work[tt * R + ri] = 0
      }
    }
  }
  const isH = (l: Line) => Math.abs(l.th - Math.PI / 2) < Math.PI / 4
  const hs = lines.filter(isH)
  const vs = lines.filter((l) => !isH(l))
  const yAt = (l: Line, x: number) => (l.rho - x * Math.cos(l.th)) / Math.sin(l.th)
  const xAt = (l: Line, y: number) => (l.rho - y * Math.sin(l.th)) / Math.cos(l.th)
  const meet = (a: Line, b: Line): P | null => {
    const d = Math.cos(a.th) * Math.sin(b.th) - Math.sin(a.th) * Math.cos(b.th)
    if (Math.abs(d) < 1e-6) return null
    return [(a.rho * Math.sin(b.th) - b.rho * Math.sin(a.th)) / d, (b.rho * Math.cos(a.th) - a.rho * Math.cos(b.th)) / d]
  }
  const out: P[][] = []
  for (let a = 0; a < hs.length; a++)
    for (let b = a + 1; b < hs.length; b++) {
      let top = hs[a]
      let bot = hs[b]
      if (yAt(top, w / 2) > yAt(bot, w / 2)) [top, bot] = [bot, top]
      if (yAt(bot, w / 2) - yAt(top, w / 2) < h * 0.2) continue
      for (let c = 0; c < vs.length; c++)
        for (let d = c + 1; d < vs.length; d++) {
          let left = vs[c]
          let right = vs[d]
          if (xAt(left, h / 2) > xAt(right, h / 2)) [left, right] = [right, left]
          if (xAt(right, h / 2) - xAt(left, h / 2) < w * 0.2) continue
          const q = [meet(top, left), meet(top, right), meet(bot, right), meet(bot, left)]
          if (q.some((p) => !p || p[0] < -w * 0.03 || p[0] > w * 1.03 || p[1] < -h * 0.03 || p[1] > h * 1.03)) continue
          const qq = (q as P[]).map(([x, y]): P => [Math.min(w, Math.max(0, x)), Math.min(h, Math.max(0, y))])
          // Convex, corners in order.
          let sgn = 0
          let ok = true
          for (let k = 0; k < 4; k++) {
            const [x0, y0] = qq[k]
            const [x1, y1] = qq[(k + 1) % 4]
            const [x2, y2] = qq[(k + 2) % 4]
            const cr = Math.sign((x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1))
            if (!cr || (sgn && cr !== sgn)) ok = false
            sgn = cr
          }
          const qa = polyArea(qq)
          if (ok && qa >= n * 0.12 && qa <= n * 0.96) out.push(qq)
        }
    }
  return out
}

export async function detectDocument(input: Buffer): Promise<DetectResult> {
  const meta = await sharp(input).metadata()
  const W = meta.width!
  const H = meta.height!
  const none = { quad: fullQuad(W, H), found: false }
  const s = Math.min(1, DETECT_SIZE / Math.max(W, H))
  const w = Math.max(16, Math.round(W * s))
  const h = Math.max(16, Math.round(H * s))
  const { data } = await sharp(input)
    .flatten({ background: '#808080' })
    .resize(w, h, { fit: 'fill' })
    .blur(1.2)
    .raw()
    .toBuffer({ resolveWithObject: true })

  const n = w * h
  const L = new Uint8Array(n)
  for (let p = 0; p < n; p++) L[p] = (data[p * 3] * 77 + data[p * 3 + 1] * 151 + data[p * 3 + 2] * 28) >> 8
  const sortedL = Array.from(L).sort((a, b) => a - b)
  const level = (pct: number, brighter: boolean) => {
    const t = sortedL[Math.floor(n * pct)]
    const m = new Uint8Array(n)
    for (let p = 0; p < n; p++) m[p] = (brighter ? L[p] > t : L[p] < t) ? 1 : 0
    return m
  }

  // Candidate masks: brighter than a range of levels (white paper on a desk), darker than a
  // range of levels (dark card on a light table), and different in colour from the border.
  const masks: Uint8Array[] = []
  for (const pct of [0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85]) masks.push(level(pct, true))
  for (const pct of [0.3, 0.5, 0.7]) masks.push(level(pct, false))
  const t = Math.max(2, Math.round(Math.min(w, h) * 0.03))
  const ring: number[][] = [[], [], []]
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (x >= t && y >= t && x < w - t && y < h - t) continue
      const i = (y * w + x) * 3
      ring[0].push(data[i])
      ring[1].push(data[i + 1])
      ring[2].push(data[i + 2])
    }
  const bg = ring.map(median)
  const dist = new Uint8Array(n)
  for (let p = 0; p < n; p++) {
    const i = p * 3
    dist[p] = Math.min(255, Math.round(Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2])))
  }
  for (const th of [20, 35, 55]) {
    const m = new Uint8Array(n)
    for (let p = 0; p < n; p++) m[p] = dist[p] > th ? 1 : 0
    masks.push(m)
  }

  const r = Math.max(1, Math.round(Math.min(w, h) * 0.012))
  const cands: P[][] = []
  for (const m of masks) {
    const q = quadFromMask(m, w, h, r)
    if (q) cands.push(q)
  }
  // Softer copy for edges and scoring, so print and desk texture fade but page edges stay.
  const Lb = await sharp(Buffer.from(L), { raw: { width: w, height: h, channels: 1 } }).blur(2).extractChannel(0).raw().toBuffer()
  const Lbu = new Uint8Array(Lb.buffer, Lb.byteOffset, Lb.length)
  // Heavier blur for line finding: print fades into flat grey, page edges stay as steps.
  const Lh = await sharp(Buffer.from(L), { raw: { width: w, height: h, channels: 1 } }).blur(4).extractChannel(0).raw().toBuffer()
  cands.push(...houghQuads(new Uint8Array(Lh.buffer, Lh.byteOffset, Lh.length), w, h))
  // The largest quad whose four sides all sit on an edge: a printed box or the block of text
  // on the page also has edges, but is smaller than the sheet itself.
  const byArea = cands.map((q) => ({ q, a: polyArea(q) })).sort((x, y) => y.a - x.a)
  let best: P[] | null = null
  for (const { q } of byArea) {
    if (edgeScore(Lbu, L, w, h, q) >= 5) {
      best = q
      break
    }
  }
  if (!best) return none
  best = refineQuad(Lbu, L, w, h, best)
  const quad = best.flatMap(([x, y]) => [Math.min(W, Math.max(0, x / s)), Math.min(H, Math.max(0, y / s))])
  return { quad: quad.map((v) => Math.round(v * 10) / 10), found: true }
}

// ---------- perspective ----------

// Homography mapping the output rectangle corners to the source quad.
export function homography(src: number[], w: number, h: number): number[] {
  const dst = [0, 0, w, 0, w, h, 0, h]
  const A: number[][] = []
  for (let i = 0; i < 4; i++) {
    const u = dst[i * 2]
    const v = dst[i * 2 + 1]
    const x = src[i * 2]
    const y = src[i * 2 + 1]
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x])
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y, y])
  }
  // Gaussian elimination with partial pivoting.
  for (let c = 0; c < 8; c++) {
    let piv = c
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r
    ;[A[c], A[piv]] = [A[piv], A[c]]
    for (let r = 0; r < 8; r++) {
      if (r === c) continue
      const f = A[r][c] / A[c][c]
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k]
    }
  }
  const hv = A.map((row, i) => row[8] / row[i])
  return [...hv, 1]
}

const dist2 = (q: number[], a: number, b: number) => Math.hypot(q[a * 2] - q[b * 2], q[a * 2 + 1] - q[b * 2 + 1])

function warp(src: Buffer, W: number, H: number, quad: number[]): { data: Buffer; w: number; h: number } {
  const w = Math.max(1, Math.round(Math.max(dist2(quad, 0, 1), dist2(quad, 3, 2))))
  const h = Math.max(1, Math.round(Math.max(dist2(quad, 0, 3), dist2(quad, 1, 2))))
  const m = homography(quad, w, h)
  const out = Buffer.alloc(w * h * 3)
  for (let v = 0; v < h; v++) {
    const vv = v + 0.5
    for (let u = 0; u < w; u++) {
      const uu = u + 0.5
      const z = m[6] * uu + m[7] * vv + m[8]
      let x = (m[0] * uu + m[1] * vv + m[2]) / z - 0.5
      let y = (m[3] * uu + m[4] * vv + m[5]) / z - 0.5
      x = Math.min(W - 1, Math.max(0, x))
      y = Math.min(H - 1, Math.max(0, y))
      const x0 = Math.floor(x)
      const y0 = Math.floor(y)
      const x1 = Math.min(W - 1, x0 + 1)
      const y1 = Math.min(H - 1, y0 + 1)
      const fx = x - x0
      const fy = y - y0
      const a = (y0 * W + x0) * 3
      const b = (y0 * W + x1) * 3
      const c = (y1 * W + x0) * 3
      const d = (y1 * W + x1) * 3
      const o = (v * w + u) * 3
      for (let k = 0; k < 3; k++) {
        const top = src[a + k] + (src[b + k] - src[a + k]) * fx
        const bot = src[c + k] + (src[d + k] - src[c + k]) * fx
        out[o + k] = top + (bot - top) * fy + 0.5
      }
    }
  }
  return { data: out, w, h }
}

// ---------- deskew ----------

/** Angle (degrees, clockwise-positive on screen) that text lines are tilted by. */
async function skewAngle(rgb: Buffer, w: number, h: number): Promise<number> {
  const s = Math.min(1, 1200 / Math.max(w, h))
  const sw = Math.max(16, Math.round(w * s))
  const sh = Math.max(16, Math.round(h * s))
  const g = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } })
    .resize(sw, sh, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer()
  // Ink = clearly darker than its surroundings.
  const I = integral(g, sw, sh)
  const R = 15
  const xs: number[] = []
  const ys: number[] = []
  for (let y = 0; y < sh; y++) {
    const y0 = Math.max(0, y - R)
    const y1 = Math.min(sh, y + R + 1)
    for (let x = 0; x < sw; x++) {
      const x0 = Math.max(0, x - R)
      const x1 = Math.min(sw, x + R + 1)
      const mean = boxSum(I, sw, x0, y0, x1, y1) / ((x1 - x0) * (y1 - y0))
      if (g[y * sw + x] < mean * 0.82 && mean - g[y * sw + x] > 12) {
        xs.push(x - sw / 2)
        ys.push(y - sh / 2)
      }
    }
  }
  const n = xs.length
  if (n < 400 || n > sw * sh * 0.35) return 0
  const step = Math.max(1, Math.floor(n / 150000))
  const span = Math.ceil(Math.hypot(sw, sh)) + 4
  const bins = new Float64Array(span)
  // Text rows give the sharpest horizontal projection when the angle matches.
  const score = (deg: number) => {
    const t = (deg * Math.PI) / 180
    const c = Math.cos(t)
    const sn = Math.sin(t)
    bins.fill(0)
    for (let i = 0; i < n; i += step) bins[Math.round(ys[i] * c - xs[i] * sn + span / 2)]++
    let sum = 0
    for (let i = 0; i < span; i++) sum += bins[i] * bins[i]
    return sum
  }
  let best = 0
  let bestScore = score(0)
  const base = bestScore
  for (let d = -15; d <= 15; d += 0.5) {
    const sc = score(d)
    if (sc > bestScore) (bestScore = sc), (best = d)
  }
  const coarse = best
  for (let d = coarse - 0.5; d <= coarse + 0.5; d += 0.05) {
    const sc = score(d)
    if (sc > bestScore) (bestScore = sc), (best = d)
  }
  // Too small to matter, or no real line structure (not a text page).
  if (Math.abs(best) < 0.15 || bestScore < base * 1.05) return 0
  return Math.round(best * 100) / 100
}

function paperColor(rgb: Buffer, w: number, h: number): { r: number; g: number; b: number } {
  const ch: number[][] = [[], [], []]
  const step = Math.max(1, Math.floor((w * h) / 40000))
  for (let p = 0; p < w * h; p += step) for (let k = 0; k < 3; k++) ch[k].push(rgb[p * 3 + k])
  const [r, g, b] = ch.map((a) => {
    a.sort((x, y) => x - y)
    return a[Math.floor(a.length * 0.9)]
  })
  return { r, g, b }
}

async function rotateKeep(rgb: Buffer, w: number, h: number, deg: number): Promise<Buffer> {
  const bg = paperColor(rgb, w, h)
  const rot = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } })
    .rotate(-deg, { background: bg })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const left = Math.floor((rot.info.width - w) / 2)
  const top = Math.floor((rot.info.height - h) / 2)
  return sharp(rot.data, { raw: { width: rot.info.width, height: rot.info.height, channels: 3 } })
    .extract({ left, top, width: w, height: h })
    .raw()
    .toBuffer()
}

// ---------- clean-up ----------

// Paper brightness map: shrink, spread the bright paper over the dark ink, blur, scale back.
async function paperMap(rgb: Buffer, w: number, h: number): Promise<Buffer> {
  const s = Math.min(1, 360 / Math.max(w, h))
  const sw = Math.max(8, Math.round(w * s))
  const sh = Math.max(8, Math.round(h * s))
  const small = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).resize(sw, sh, { fit: 'fill' }).raw().toBuffer()
  // Wide enough that solid blocks (headings, bars, stamps) are not taken for paper.
  const R = 12
  const tmp = Buffer.alloc(small.length)
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++)
      for (let k = 0; k < 3; k++) {
        let m = 0
        for (let d = Math.max(0, x - R); d <= Math.min(sw - 1, x + R); d++) m = Math.max(m, small[(y * sw + d) * 3 + k])
        tmp[(y * sw + x) * 3 + k] = m
      }
  const dil = Buffer.alloc(small.length)
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++)
      for (let k = 0; k < 3; k++) {
        let m = 0
        for (let d = Math.max(0, y - R); d <= Math.min(sh - 1, y + R); d++) m = Math.max(m, tmp[(d * sw + x) * 3 + k])
        dil[(y * sw + x) * 3 + k] = m
      }
  // Then shrink back (a closing): ink is gone, but the paper map now follows soft shadows
  // instead of running brighter than the paper beside a shadow.
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++)
      for (let k = 0; k < 3; k++) {
        let m = 255
        for (let d = Math.max(0, x - R); d <= Math.min(sw - 1, x + R); d++) m = Math.min(m, dil[(y * sw + d) * 3 + k])
        tmp[(y * sw + x) * 3 + k] = m
      }
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++)
      for (let k = 0; k < 3; k++) {
        let m = 255
        for (let d = Math.max(0, y - R); d <= Math.min(sh - 1, y + R); d++) m = Math.min(m, tmp[(d * sw + x) * 3 + k])
        dil[(y * sw + x) * 3 + k] = m
      }
  return sharp(dil, { raw: { width: sw, height: sh, channels: 3 } })
    .blur(2.5)
    .resize(w, h, { fit: 'fill', kernel: 'cubic' })
    .raw()
    .toBuffer()
}

async function enhance(rgb: Buffer, w: number, h: number, mode: ScanMode): Promise<sharp.Sharp> {
  const raw = (b: Buffer, c: 1 | 3) => sharp(b, { raw: { width: w, height: h, channels: c } })
  if (mode === 'original') return raw(rgb, 3)
  const bg = await paperMap(rgb, w, h)
  const out = Buffer.alloc(rgb.length)
  for (let i = 0; i < rgb.length; i++) out[i] = Math.min(255, (rgb[i] * 255) / Math.max(24, bg[i] * 0.98))
  // Darken the ink a little: stretch from the 1st percentile.
  const hist = new Uint32Array(256)
  for (let p = 0; p < w * h; p++) hist[(out[p * 3] * 77 + out[p * 3 + 1] * 151 + out[p * 3 + 2] * 28) >> 8]++
  let acc = 0
  let lo = 0
  while (lo < 255 && acc + hist[lo] < w * h * 0.01) acc += hist[lo++]
  lo = Math.min(lo, 110)
  // White point a little under the typical paper value, so faint shading turns pure white.
  let mid = 0
  acc = 0
  while (mid < 255 && acc + hist[mid] < w * h * 0.5) acc += hist[mid++]
  const hi = Math.max(lo + 60, Math.min(250, mid - 8))
  const lut = new Uint8Array(256)
  for (let v = 0; v < 256; v++) {
    const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)))
    lut[v] = Math.round(255 * Math.pow(t, 1.15))
  }
  for (let i = 0; i < out.length; i++) out[i] = lut[out[i]]

  if (mode === 'enhance') return raw(out, 3).modulate({ saturation: 1.2 })
  const gray = Buffer.alloc(w * h)
  for (let p = 0; p < w * h; p++) gray[p] = (out[p * 3] * 77 + out[p * 3 + 1] * 151 + out[p * 3 + 2] * 28) >> 8
  if (mode === 'gray') return raw(gray, 1)
  const gh = new Uint32Array(256)
  for (let p = 0; p < w * h; p++) gh[gray[p]]++
  const t = Math.min(215, Math.max(130, otsu(gh)))
  // Soft edge of ±12 levels keeps letters from looking jagged.
  for (let p = 0; p < w * h; p++) {
    const v = gray[p]
    gray[p] = v <= t - 12 ? 0 : v >= t + 12 ? 255 : Math.round(((v - (t - 12)) / 24) * 255)
  }
  return raw(gray, 1)
}

export async function scanDocument(input: Buffer, opts: ScanOptions, onProgress?: Progress): Promise<{ png: Buffer; angle: number }> {
  const { data, info } = await sharp(input).flatten({ background: '#ffffff' }).raw().toBuffer({ resolveWithObject: true })
  const W = info.width
  const H = info.height
  onProgress?.(10)
  const full = fullQuad(W, H)
  const same = opts.quad.length === 8 && opts.quad.every((v, i) => Math.abs(v - full[i]) < 0.5)
  let page = same ? { data, w: W, h: H } : warp(data, W, H, opts.quad)
  onProgress?.(45)
  let angle = 0
  if (opts.deskew) {
    angle = await skewAngle(page.data, page.w, page.h)
    if (angle) page = { ...page, data: await rotateKeep(page.data, page.w, page.h, angle) }
  }
  onProgress?.(65)
  const img = await enhance(page.data, page.w, page.h, opts.mode)
  onProgress?.(90)
  return { png: await img.png({ compressionLevel: 2 }).toBuffer(), angle }
}
