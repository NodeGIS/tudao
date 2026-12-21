// Runs the heavy image jobs in worker.ts, so the window never stalls on a big picture.
import type { Jobs } from './worker'

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void }
let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, Pending>()

function start(): Worker {
  if (worker) return worker
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  w.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
    const p = pending.get(e.data.id)
    if (!p) return
    pending.delete(e.data.id)
    if (e.data.error !== undefined) p.reject(new Error(e.data.error))
    else p.resolve(e.data.result)
  }
  // The worker died (usually out of memory): fail what was running and start afresh next time.
  w.onerror = (e) => {
    e.preventDefault()
    w.terminate()
    if (worker === w) worker = null
    for (const p of pending.values()) p.reject(new Error('处理图片时内存不够，请先把图片裁小或缩小再试'))
    pending.clear()
  }
  worker = w
  return w
}

/** Run one job in the worker. `transfer` hands objects over instead of copying them. */
export function work<K extends keyof Jobs>(job: K, args: Parameters<Jobs[K]>, transfer: Transferable[] = []): ReturnType<Jobs[K]> {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    start().postMessage({ id, job, args }, transfer)
  }) as ReturnType<Jobs[K]>
}
