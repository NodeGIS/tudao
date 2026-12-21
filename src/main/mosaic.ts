// Mosaic (pixelation) helpers for the engine: find the block grid and where the mosaic is.
// The AI step (Real-ESRGAN on the block grid) lives in engine.ts.

export interface MosaicGrid {
  /** Block size in pixels and where the grid starts (0 … s−1). */
  s: number
  px: number
  py: number
  /** 1 where the mosaic is (or where the user marked), full image size. */
  region: Uint8Array
  /** Bounding box of `region`. */
  x0: number
  y0: number
  x1: number
  y1: number
}

const TOL = 6
const MIN_RUN = 4
const MAX_RUN = 96

function gray(rgba: Buffer, n: number): Int16Array {
  const g = new Int16Array(n)
  for (let i = 0; i < n; i++) g[i] = (rgba[i * 4] * 2 + rgba[i * 4 + 1] * 5 + rgba[i * 4 + 2]) >> 3
  return g
}

/**
 * Walk lines of the image (rows, or columns when `vertical`) splitting them into runs of near
 * equal pixels. A mosaic shows up as runs of the same length one after another. Marks those
 * pixels and counts run lengths and run starts.
 */
function periodicRuns(
  g: Int16Array,
  W: number,
  H: number,
  vertical: boolean,
  inside: Uint8Array | null,
  mark: Uint8Array,
  lens: Float64Array,
  starts: Map<number, Float64Array>
): void {
  const lines = vertical ? W : H
  const len = vertical ? H : W
  const at = (line: number, k: number) => (vertical ? k * W + line : line * W + k)
  const runs: number[] = []
  for (let l = 0; l < lines; l++) {
    runs.length = 0
    let s = 0
    for (let k = 1; k <= len; k++) {
      if (k === len || Math.abs(g[at(l, k)] - g[at(l, k - 1)]) > TOL) {
        runs.push(s, k - s)
        s = k
      }
    }
    for (let r = 2; r < runs.length - 2; r += 2) {
      const n = runs[r + 1]
      if (n < MIN_RUN || n > MAX_RUN) continue
      const prev = runs[r - 1]
      const next = runs[r + 3]
      if (Math.abs(prev - n) > 1 && Math.abs(next - n) > 1) continue
      const st = runs[r]
      if (inside && !inside[at(l, st + (n >> 1))]) continue
      for (let k = st; k < st + n; k++) mark[at(l, k)] = 1
      lens[n] += 1
      let h = starts.get(n)
      if (!h) starts.set(n, (h = new Float64Array(n)))
      h[st % n] += 1
    }
  }
}

function boxMean(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src.slice()
  const tmp = new Float32Array(w * h)
  const out = new Float32Array(w * h)
  const n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    const row = y * w
    let acc = 0
    for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]
    }
  }
  return out
}

/**
 * Turn a rough mosaic area into whole blocks: blocks mostly inside it count, then flat blocks
 * next to those are added (the edge blocks, whose neighbours outside don't repeat).
 */
function snapToCells(g: Int16Array, W: number, H: number, s: number, px: number, py: number, rough: Uint8Array): Uint8Array {
  const ox = px - s
  const oy = py - s
  const cw = Math.ceil((W - ox) / s)
  const ch = Math.ceil((H - oy) / s)
  const flat = new Uint8Array(cw * ch)
  const on = new Uint8Array(cw * ch)
  const inset = s >= 6 ? 1 : 0
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      let lo = 255
      let hi = 0
      let inside = 0
      let n = 0
      for (let y = Math.max(0, oy + j * s + inset); y < Math.min(H, oy + (j + 1) * s - inset); y++) {
        for (let x = Math.max(0, ox + i * s + inset); x < Math.min(W, ox + (i + 1) * s - inset); x++) {
          const v = g[y * W + x]
          if (v < lo) lo = v
          if (v > hi) hi = v
          inside += rough[y * W + x]
          n++
        }
      }
      if (!n) continue
      const c = j * cw + i
      // 2 = flat enough to be a block on its own, 1 = flat enough when next to the mosaic.
      flat[c] = hi - lo <= 10 ? 2 : hi - lo <= 14 ? 1 : 0
      on[c] = flat[c] && inside > n / 2 ? 1 : 0
    }
  }
  for (let round = 0; round < 4; round++) {
    const add: number[] = []
    for (let j = 0; j < ch; j++)
      for (let i = 0; i < cw; i++) {
        const c = j * cw + i
        if (on[c] || flat[c] < (round === 0 ? 1 : 2)) continue
        if ((i > 0 && on[c - 1]) || (i < cw - 1 && on[c + 1]) || (j > 0 && on[c - cw]) || (j < ch - 1 && on[c + cw])) add.push(c)
      }
    for (const c of add) on[c] = 1
  }
  const out = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    const j = Math.floor((y - oy) / s)
    for (let x = 0; x < W; x++) if (on[j * cw + Math.floor((x - ox) / s)]) out[y * W + x] = 1
  }
  return out
}

/** Find the mosaic grid, inside `userMask` if given, otherwise anywhere in the image. */
export function findMosaic(rgba: Buffer, W: number, H: number, userMask: Uint8Array | null): MosaicGrid | null {
  const n = W * H
  const g = gray(rgba, n)
  const hm = new Uint8Array(n)
  const vm = new Uint8Array(n)
  const lens = new Float64Array(MAX_RUN + 1)
  const hStarts = new Map<number, Float64Array>()
  const vStarts = new Map<number, Float64Array>()
  periodicRuns(g, W, H, false, userMask, hm, lens, hStarts)
  periodicRuns(g, W, H, true, userMask, vm, lens, vStarts)

  // Block size: the run length covering the most pixels. Counting runs alone would favour the
  // short runs that textures make everywhere.
  let s = 0
  for (let k = MIN_RUN; k <= MAX_RUN; k++) if (lens[k] * k > (s ? lens[s] * s : 0)) s = k
  if (!s || lens[s] < 12) return null
  // Lengths one off (JPEG blur at block edges) still vote for the grid start.
  const phase = (m: Map<number, Float64Array>) => {
    const h = new Float64Array(s)
    for (const k of [s - 1, s, s + 1]) {
      const src = m.get(k)
      if (src) for (let i = 0; i < src.length; i++) h[i % s] += k === s ? src[i] : src[i] * 0.3
    }
    let best = 0
    for (let i = 1; i < s; i++) if (h[i] > h[best]) best = i
    return best
  }
  const px = phase(hStarts)
  const py = phase(vStarts)

  let region: Uint8Array
  if (userMask) {
    region = userMask
  } else {
    // Mosaic = pixels in periodic runs both across and down, smoothed into solid areas.
    const both = new Float32Array(n)
    for (let i = 0; i < n; i++) both[i] = hm[i] & vm[i]
    const dens = boxMean(both, W, H, s)
    region = new Uint8Array(n)
    let area = 0
    for (let i = 0; i < n; i++) if (dens[i] > 0.25) (region[i] = 1), area++
    if (area < s * s * 6) return null
    region = snapToCells(g, W, H, s, px, py, region)
  }

  let x0 = W
  let y0 = H
  let x1 = 0
  let y1 = 0
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (region[y * W + x]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  if (x1 < x0) return null
  return { s, px, py, region, x0, y0, x1: x1 + 1, y1: y1 + 1 }
}

/**
 * One pixel per block (the middle of each block, so blurred block edges don't leak in), for
 * the grid covering the region plus a margin of `pad` blocks. Returns RGB and where it starts.
 */
export function sampleGrid(rgba: Buffer, W: number, H: number, m: MosaicGrid, pad = 2): { rgb: Buffer; gw: number; gh: number; ox: number; oy: number } {
  const { s } = m
  const ox = m.px + Math.floor((m.x0 - m.px) / s) * s - pad * s
  const oy = m.py + Math.floor((m.y0 - m.py) / s) * s - pad * s
  const gw = Math.ceil((m.x1 - ox) / s) + pad
  const gh = Math.ceil((m.y1 - oy) / s) + pad
  const rgb = Buffer.alloc(gw * gh * 3)
  const a = Math.floor(s / 4)
  const b = Math.max(a + 1, Math.ceil((s * 3) / 4))
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      let r = 0
      let gg = 0
      let bb = 0
      let c = 0
      for (let y = oy + j * s + a; y < oy + j * s + b; y++) {
        const yy = Math.min(H - 1, Math.max(0, y))
        for (let x = ox + i * s + a; x < ox + i * s + b; x++) {
          const k = (yy * W + Math.min(W - 1, Math.max(0, x))) * 4
          r += rgba[k]
          gg += rgba[k + 1]
          bb += rgba[k + 2]
          c++
        }
      }
      const o = (j * gw + i) * 3
      rgb[o] = r / c
      rgb[o + 1] = gg / c
      rgb[o + 2] = bb / c
    }
  }
  return { rgb, gw, gh, ox, oy }
}

/**
 * Put the rebuilt patch (`patch`, pw × ph RGB, placed at ox, oy) back into the image inside
 * the region, grown to whole blocks and with soft edges. Alters `rgba` in place and returns the
 * blend weights (0…1, full image size).
 */
export function blendBack(rgba: Buffer, W: number, H: number, m: MosaicGrid, patch: Buffer, pw: number, ph: number, ox: number, oy: number): Float32Array {
  const n = W * H
  const f = new Float32Array(n)
  for (let i = 0; i < n; i++) f[i] = m.region[i]
  // Grow by half a block so cut blocks at the edge are covered, then soften.
  const grow = boxMean(f, W, H, Math.max(1, Math.round(m.s / 2)))
  for (let i = 0; i < n; i++) f[i] = grow[i] > 0.02 ? 1 : 0
  const w = boxMean(f, W, H, Math.max(1, Math.round(m.s / 3)))
  for (let y = Math.max(0, oy); y < Math.min(H, oy + ph); y++) {
    for (let x = Math.max(0, ox); x < Math.min(W, ox + pw); x++) {
      const i = y * W + x
      const a = w[i]
      if (a <= 0) continue
      const p = ((y - oy) * pw + (x - ox)) * 3
      for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(rgba[i * 4 + c] * (1 - a) + patch[p + c] * a)
    }
  }
  return w
}
