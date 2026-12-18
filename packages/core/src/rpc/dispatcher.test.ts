import { describe, expect, it } from 'vitest'
import type { RpcMethodName } from '@whale/contracts'
import { createDispatcher, RpcFailure, type RpcCaller, type RpcHandlers } from './dispatcher'

const UI: RpcCaller = { scope: 'ui' }

// Every method answers with an empty object; a test replaces the one it exercises.
const stub = <M extends RpcMethodName>(_method: M): RpcHandlers[M] =>
  (() => ({})) as unknown as RpcHandlers[M]

function handlers(overrides: Partial<RpcHandlers> = {}): RpcHandlers {
  return {
    ...({
      'app.ping': stub('app.ping'),
      'app.getStatus': stub('app.getStatus'),
      'chat.send': stub('chat.send'),
      'chat.interrupt': stub('chat.interrupt'),
      'approval.respond': stub('approval.respond'),
      'market.search': stub('market.search'),
      'market.orderbook': stub('market.orderbook'),
      'market.link': stub('market.link'),
      'market.resolveLink': stub('market.resolveLink'),
      'session.current': stub('session.current'),
      'claude.detect': stub('claude.detect'),
      'settings.get': stub('settings.get'),
      'settings.update': stub('settings.update')
    } satisfies RpcHandlers),
    ...overrides
  }
}

describe('createDispatcher', () => {
  it('runs a declared method for an allowed caller', async () => {
    const dispatcher = createDispatcher(
      handlers({
        'app.ping': () => ({ pong: true })
      })
    )
    expect(await dispatcher.dispatch(UI, { id: '1', method: 'app.ping', params: {} })).toEqual({
      kind: 'response',
      id: '1',
      ok: true,
      result: { pong: true }
    })
  })

  it('refuses a caller without a scope, whatever it asks for', async () => {
    const dispatcher = createDispatcher(handlers())
    expect(
      await dispatcher.dispatch(null, { id: '1', method: 'app.ping', params: {} })
    ).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
  })

  it('refuses a method the caller is not allowed to use', async () => {
    const dispatcher = createDispatcher(handlers())
    expect(
      await dispatcher.dispatch(
        { scope: 'main' },
        { id: '1', method: 'chat.send', params: { text: 'hi' } }
      )
    ).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
  })

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'app.nope'])(
    'treats %j as an unknown method',
    async (method) => {
      const dispatcher = createDispatcher(handlers())
      expect(await dispatcher.dispatch(UI, { id: '1', method, params: {} })).toMatchObject({
        ok: false,
        error: { code: 'method_not_found' }
      })
    }
  )

  it('refuses malformed envelopes', async () => {
    const dispatcher = createDispatcher(handlers())
    for (const raw of [
      null,
      undefined,
      42,
      'x',
      {},
      { id: '1' },
      { id: 1, method: 'app.ping', params: {} },
      { id: '1', method: 'app.ping', params: {}, extra: true }
    ]) {
      expect(await dispatcher.dispatch(UI, raw)).toMatchObject({
        ok: false,
        error: { code: 'invalid_request' }
      })
    }
  })

  it('refuses params that do not match the schema, without running the handler', async () => {
    let ran = 0
    const dispatcher = createDispatcher(
      handlers({
        'market.search': () => {
          ran += 1
          return { markets: [] }
        }
      })
    )
    const response = await dispatcher.dispatch(UI, {
      id: '1',
      method: 'market.search',
      params: { query: '' }
    })
    expect(response).toMatchObject({ ok: false, error: { code: 'invalid_params' } })
    expect(ran).toBe(0)
  })

  it('passes a handler refusal through and keeps its message', async () => {
    const dispatcher = createDispatcher(
      handlers({
        'market.link': () => {
          throw new RpcFailure('not_found', 'market not found')
        }
      })
    )
    const response = await dispatcher.dispatch(
      { scope: 'main' },
      {
        id: '7',
        method: 'market.link',
        params: { conditionId: `0x${'a'.repeat(64)}` }
      }
    )
    expect(response).toEqual({
      kind: 'response',
      id: '7',
      ok: false,
      error: { code: 'not_found', message: 'market not found' }
    })
  })

  it('hides unexpected failures from the caller', async () => {
    const dispatcher = createDispatcher(
      handlers({
        'app.ping': () => {
          throw new TypeError('secret internal detail')
        }
      })
    )
    const response = await dispatcher.dispatch(UI, { id: '1', method: 'app.ping', params: {} })
    expect(response).toEqual({
      kind: 'response',
      id: '1',
      ok: false,
      error: { code: 'internal', message: 'internal error' }
    })
  })

  it('answers with the request id even when the envelope is invalid', async () => {
    const dispatcher = createDispatcher(handlers())
    expect(await dispatcher.dispatch(UI, { id: 'abc', method: 'app.ping' })).toMatchObject({
      id: 'abc'
    })
  })
})
