import { coreFrameSchema, sessionEventSchema, type SessionEvent } from '@whale/contracts'
import { log } from './log'
import type { Dispatcher } from './rpc/dispatcher'

/**
 * The slice of a message port that core needs. Electron's `process.parentPort` in a
 * utility process and Node's `worker_threads` MessagePort both fit, so the same runtime
 * runs in the desktop app and in tests. They differ in one detail, which the smoke test
 * caught and unit tests could not: on core's side Electron delivers a `MessageEvent` whose
 * `data` holds the message, while Node (and the main process's side of the same channel)
 * deliver the message itself.
 */
export interface Port {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown
  postMessage(message: unknown): void
}

export type Emitter = (event: SessionEvent) => void

/** Frames never carry a `data` key, so an object with one can only be an Electron MessageEvent. */
function delivered(event: unknown): unknown {
  return typeof event === 'object' && event !== null && 'data' in event
    ? (event as { data: unknown }).data
    : event
}

/**
 * Connects one port to the dispatcher. Whoever holds the other end stamps each request with
 * its own scope; a request that arrives without one has no scope and is refused.
 */
export function attachPort(port: Port, dispatcher: Dispatcher): void {
  port.on('message', (event: unknown) => {
    const frame = coreFrameSchema.safeParse(delivered(event))
    if (!frame.success || frame.data.kind !== 'request') {
      return
    }
    const { id, method, params, scope } = frame.data
    void dispatcher
      .dispatch(scope ? { scope } : null, { id, method, params })
      .then((response) => port.postMessage(response))
      .catch((error: unknown) => {
        // The dispatcher never throws; this only guards the port itself.
        log.error('transport', 'could not answer a request', { id, error: String(error) })
      })
  })
}

/** Validates every event against the contract before it leaves core. */
export function portEmitter(port: Port): Emitter {
  return (event) => {
    const parsed = sessionEventSchema.safeParse(event)
    if (!parsed.success) {
      log.error('transport', 'dropped an event that does not match the contract', { event })
      return
    }
    port.postMessage({ kind: 'event', event: parsed.data.type, payload: parsed.data })
  }
}
