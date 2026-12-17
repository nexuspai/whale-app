import { describe, expect, it, vi } from 'vitest'

const never = vi.fn()
import type { SessionEvent } from '@whale/contracts'
import { createDispatcher, type RpcHandlers } from './rpc/dispatcher'
import { attachPort, portEmitter, type Port } from './transport'

/** A hand-rolled port that records what is posted and lets the test deliver raw input. */
function fakePort(deliver: 'electron' | 'node') {
  const posted: unknown[] = []
  let listener: (event: unknown) => void = () => undefined
  const port: Port & { receive: (value: unknown) => void } = {
    on: (_event, callback) => {
      listener = callback as (event: unknown) => void
    },
    postMessage: (value) => {
      posted.push(value)
    },
    receive: (value) => listener(deliver === 'electron' ? { data: value } : value)
  }
  return { port, posted }
}

// Only app.ping is exercised here; the dispatcher is tested in its own file.
const dispatcher = createDispatcher({
  'app.ping': () => ({ pong: true as const })
} as unknown as RpcHandlers)

describe('attachPort', () => {
  it.each(['electron', 'node'] as const)('reads requests delivered the %s way', async (deliver) => {
    const { port, posted } = fakePort(deliver)
    attachPort(port, dispatcher)
    port.receive({ kind: 'request', id: 'r1', method: 'app.ping', params: {}, scope: 'ui' })
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toEqual({ kind: 'response', id: 'r1', ok: true, result: { pong: true } })
  })

  it('ignores anything that is not a well-formed request', () => {
    const { port, posted } = fakePort('node')
    attachPort(port, dispatcher)
    port.receive({ kind: 'event', event: 'x', payload: {} })
    port.receive('hello')
    port.receive(null)
    expect(posted).toEqual([])
  })
})

describe('attachPort scoping', () => {
  it('refuses a request that arrives without a scope', async () => {
    const { port, posted } = fakePort('node')
    attachPort(port, dispatcher)
    port.receive({ kind: 'request', id: 'r1', method: 'app.ping', params: {} })
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({
      kind: 'response',
      id: 'r1',
      ok: false,
      error: { code: 'forbidden' }
    })
    expect(never).not.toHaveBeenCalled()
  })

  it('refuses a scope the method does not allow', async () => {
    const { port, posted } = fakePort('node')
    // ping is declared for ui and main; this dispatcher only has a handler that records calls.
    attachPort(
      port,
      createDispatcher({ 'market.link': () => never() as never } as unknown as RpcHandlers)
    )
    port.receive({
      kind: 'request',
      id: 'r2',
      method: 'market.link',
      params: { conditionId: 'x' },
      scope: 'ui'
    })
    await vi.waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(never).not.toHaveBeenCalled()
  })

  it('ignores a request whose scope is not a known scope', () => {
    const { port, posted } = fakePort('node')
    attachPort(port, dispatcher)
    port.receive({ kind: 'request', id: 'r3', method: 'app.ping', params: {}, scope: 'root' })
    expect(posted).toEqual([])
  })
})

describe('portEmitter', () => {
  it('passes contract events through and drops the rest', () => {
    const { port, posted } = fakePort('node')
    const emit = portEmitter(port)
    const event: SessionEvent = { type: 'session.status', status: 'idle' }
    emit(event)
    emit({ type: 'nonsense' } as unknown as SessionEvent)
    expect(posted).toEqual([{ kind: 'event', event: 'session.status', payload: event }])
  })
})
