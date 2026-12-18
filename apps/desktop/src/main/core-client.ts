import { utilityProcess, type UtilityProcess } from 'electron'
import {
  coreFrameSchema,
  type RpcCallerScope,
  type RpcMethodName,
  type RpcParams,
  type RpcResult,
  type SessionEvent
} from '@whale/contracts'

type Settler = {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

export type CoreState = 'starting' | 'ready' | 'stopped'
export type CoreListener = (eventName: string, payload: SessionEvent) => void

/** Requests that wait for the user keep a request open for a long time; everything else is quick. */
const REQUEST_TIMEOUT_MS: Partial<Record<RpcMethodName, number>> = {
  'chat.send': 20 * 60_000
}
const DEFAULT_TIMEOUT_MS = 30_000
const START_TIMEOUT_MS = 15_000
const START_RETRY_MS = 150

/**
 * Owns the core process and talks to it over the channel utilityProcess provides out of the
 * box: requests are stamped with a caller scope, responses are matched back to requests, and
 * events are forwarded. The renderer never talks to core directly.
 */
export class CoreClient {
  private child: UtilityProcess | null = null
  private readonly pending = new Map<string, Settler>()
  private readonly extraListeners = new Set<CoreListener>()
  private counter = 0
  private stopping = false
  private startPromise: Promise<void> | null = null

  constructor(
    private readonly deps: {
      entry: string
      dataDir: string
      env: Record<string, string | undefined>
      onEvent: CoreListener
      onState: (state: CoreState) => void
      /** Called after an unexpected exit, once the state has been reported as stopped. */
      onExit: () => void
    }
  ) {}

  async start(): Promise<void> {
    this.stopping = false
    if (this.child) {
      return this.startPromise ?? Promise.resolve()
    }
    this.deps.onState('starting')
    this.startPromise = this.launch().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.failAll(new Error('core is shutting down'))
    this.child?.kill()
    this.child = null
  }

  /** The core process id, for diagnostics such as the smoke run's crash check. */
  get pid(): number | undefined {
    return this.child?.pid
  }

  get running(): boolean {
    return this.child !== null
  }

  /** Extra listeners for diagnostics such as the smoke run. */
  addSmokeListener(listener: CoreListener): CoreListener {
    this.extraListeners.add(listener)
    return listener
  }

  removeSmokeListener(listener: CoreListener): void {
    this.extraListeners.delete(listener)
  }

  request<M extends RpcMethodName>(
    method: M,
    params: RpcParams<M>,
    scope: RpcCallerScope
  ): Promise<RpcResult<M>> {
    const child = this.child
    if (!child) {
      return Promise.reject(new Error('core is not running'))
    }
    this.counter += 1
    const id = `req_${this.counter}`
    return new Promise<RpcResult<M>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, REQUEST_TIMEOUT_MS[method] ?? DEFAULT_TIMEOUT_MS)
      this.pending.set(id, { resolve: (result) => resolve(result as RpcResult<M>), reject, timer })
      child.postMessage({ kind: 'request', id, method, params, scope })
    })
  }

  private async launch(): Promise<void> {
    const child = utilityProcess.fork(this.deps.entry, [], {
      stdio: 'pipe',
      serviceName: 'whale-core',
      env: { ...this.deps.env, WHALE_DATA_DIR: this.deps.dataDir }
    })
    this.child = child

    child.stdout?.on('data', (chunk: Buffer) => process.stdout.write(chunk))
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(chunk))
    // utilityProcess hands over the message itself here (the child side gets a MessageEvent instead).
    child.on('message', (message: unknown) => this.onMessage(message))
    child.on('exit', (code) => {
      this.failAll(new Error(`core exited with code ${code}`))
      this.child = null
      if (!this.stopping) {
        this.deps.onState('stopped')
        this.deps.onExit()
      }
    })

    await this.waitForStart()
  }

  private onMessage(raw: unknown): void {
    const frame = coreFrameSchema.safeParse(raw)
    if (!frame.success) {
      return
    }
    if (frame.data.kind === 'response') {
      const settled = this.pending.get(frame.data.id)
      if (!settled) {
        return
      }
      clearTimeout(settled.timer)
      this.pending.delete(frame.data.id)
      if (frame.data.ok) {
        settled.resolve(frame.data.result)
      } else {
        settled.reject(
          Object.assign(new Error(frame.data.error.message), { code: frame.data.error.code })
        )
      }
    } else if (frame.data.kind === 'event') {
      const payload = frame.data.payload as SessionEvent
      this.deps.onEvent(frame.data.event, payload)
      for (const listener of this.extraListeners) {
        listener(frame.data.event, payload)
      }
    }
  }

  private async waitForStart(): Promise<void> {
    const deadline = Date.now() + START_TIMEOUT_MS
    let lastError: unknown = new Error('core did not start')
    while (Date.now() < deadline) {
      if (!this.child) {
        break
      }
      try {
        await this.request('app.ping', {}, 'main')
        this.deps.onState('ready')
        return
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, START_RETRY_MS))
      }
    }
    this.child?.kill()
    this.child = null
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  private failAll(error: Error): void {
    for (const [id, settled] of this.pending) {
      clearTimeout(settled.timer)
      settled.reject(error)
      this.pending.delete(id)
    }
  }
}
