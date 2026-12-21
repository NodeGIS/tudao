// Main-process side of the engine: forwards calls to the utility process
// started from engineHost.ts, and restarts it if it ever crashes or is cancelled.
import { utilityProcess, UtilityProcess, WebContents } from 'electron'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { freeMemGB } from './hardware'

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; to?: WebContents }

export const CANCELLED = '已取消'

export class EngineClient {
  private child: UtilityProcess | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1

  constructor(
    private modelsDir: string,
    private binDir: string,
    private options: { maxModels: number }
  ) {}

  private proc(): UtilityProcess {
    if (this.child) return this.child
    const child = utilityProcess.fork(join(__dirname, 'engineHost.js'), [this.modelsDir, this.binDir, JSON.stringify(this.options)], {
      serviceName: 'TuDao Engine',
      stdio: 'inherit'
    })
    child.on('message', (m: { id: number; result?: unknown; error?: string; progress?: number; stage?: string }) => {
      const p = this.pending.get(m.id)
      if (!p) return
      if (m.progress !== undefined || m.stage !== undefined) {
        if (p.to && !p.to.isDestroyed()) {
          if (m.progress !== undefined) p.to.send('task:progress', m.progress)
          if (m.stage !== undefined) p.to.send('task:stage', m.stage)
        }
        return
      }
      this.pending.delete(m.id)
      if (m.error !== undefined) p.reject(new Error(m.error))
      else p.resolve(m.result)
    })
    child.on('exit', () => {
      if (this.child === child) this.child = null
      if (!this.pending.size) return
      // Usually out of memory: Windows ends the process without a message.
      const lowMem = freeMemGB() < 1.5
      const msg = lowMem
        ? '电脑内存不够，处理被中断了。请关闭其他程序，或换一张小一点的图片再试'
        : '处理被意外中断了，软件已自动恢复。请再试一次，如果还不行，换一张小一点的图片'
      for (const p of this.pending.values()) p.reject(new Error(msg))
      this.pending.clear()
    })
    this.child = child
    return child
  }

  /** `to` receives progress ('task:progress') and step names ('task:stage') while it runs. */
  call<T = any>(method: string, args: unknown[] = [], to?: WebContents): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, to })
      this.proc().postMessage({ id, method, args })
    })
  }

  /** Stop whatever is running: the engine process (and the upscaler it started) is ended and started fresh. */
  cancel(): void {
    const child = this.child
    if (!child) return
    this.child = null
    for (const p of this.pending.values()) p.reject(new Error(CANCELLED))
    this.pending.clear()
    const pid = child.pid
    if (pid && process.platform === 'win32') {
      // /T also ends child programs such as the upscaler.
      const k = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
      k.on('error', () => child.kill())
    } else child.kill() // the engine ends the upscaler itself on the way out (engineHost.ts)
    setTimeout(() => this.start(), 300)
  }

  /** Start the process early so the first task doesn't pay for it. */
  start(): void {
    this.proc()
  }

  stop(): void {
    this.child?.kill()
    this.child = null
  }
}
