// Checks the computer once at startup and picks how hard the app may push it.
// ok: everything on. low: works, with smaller limits and a warning. unsupported: too weak to run
// the AI models without freezing; the app says so in plain words.
import os from 'node:os'
import { execFileSync } from 'node:child_process'

/** Memory that programs can use right now, in GB. */
export function freeMemGB(): number {
  // A Mac counts file cache as used, so its "free" figure is tiny even on an idle machine;
  // inactive and purgeable pages are given back on demand, so they count as free here.
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('vm_stat', { encoding: 'utf8', timeout: 2000 })
      const page = Number(/page size of (\d+)/.exec(out)?.[1] ?? 4096)
      const pages = (k: string) => Number(new RegExp(`Pages ${k}:\\s+(\\d+)`).exec(out)?.[1] ?? 0)
      const n = pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')
      if (n > 0) return (n * page) / 2 ** 30
    } catch {
      /* fall back below */
    }
  }
  return os.freemem() / 2 ** 30
}

export type Tier = 'ok' | 'low' | 'unsupported'

export interface Limits {
  /** Pictures bigger than this are shrunk when opened. */
  maxPixels: number
  /** Results bigger than this (upscale, restore) are refused before they start. */
  maxOutPixels: number
  /** How many AI models may stay loaded at once. */
  maxModels: number
}

export interface Hardware {
  tier: Tier
  ramGB: number
  freeGB: number
  cores: number
  /** Plain-language reasons for the tier, shown to the user. */
  reasons: string[]
  limits: Limits
}

const LIMITS: Record<Tier, Limits> = {
  ok: { maxPixels: 60e6, maxOutPixels: 100e6, maxModels: 5 },
  low: { maxPixels: 24e6, maxOutPixels: 36e6, maxModels: 2 },
  unsupported: { maxPixels: 12e6, maxOutPixels: 16e6, maxModels: 1 }
}

export function detectHardware(): Hardware {
  // Windows reports a little less than the installed memory (8 GB shows as about 7.8).
  const ramGB = Math.round((os.totalmem() / 2 ** 30) * 10) / 10
  const freeGB = Math.round(freeMemGB() * 10) / 10
  const cores = os.cpus().length || 1
  const reasons: string[] = []
  let tier = 'ok' as Tier
  const at = (t: Tier) => {
    if (t === 'unsupported' || (t === 'low' && tier === 'ok')) tier = t
  }
  if (ramGB < 3.5) {
    at('unsupported')
    reasons.push(`内存只有 ${Math.round(ramGB)} GB，至少需要 4 GB`)
  } else if (ramGB < 7.5) {
    at('low')
    reasons.push(`内存 ${Math.round(ramGB)} GB，建议 8 GB 以上`)
  }
  if (cores < 2) {
    at('unsupported')
    reasons.push('处理器只有 1 个核心，至少需要 2 个')
  } else if (cores < 4) {
    at('low')
    reasons.push(`处理器 ${cores} 核，建议 4 核以上`)
  }
  // For testing the low-spec paths on a fast machine.
  const forced = process.env.TUDAO_TIER as Tier | undefined
  if (forced && forced in LIMITS && forced !== tier) {
    tier = forced
    if (forced !== 'ok' && !reasons.length) reasons.push(forced === 'low' ? '内存 4 GB，建议 8 GB 以上' : '内存只有 2 GB，至少需要 4 GB')
  }
  return { tier, ramGB, freeGB, cores, reasons, limits: LIMITS[tier] }
}

/** Short warning when the computer is busy right now (little free memory). */
export function memoryNote(): string | null {
  const free = freeMemGB()
  return free < 1.2 ? `电脑当前可用内存只剩 ${free.toFixed(1)} GB，建议先关闭其他程序` : null
}
