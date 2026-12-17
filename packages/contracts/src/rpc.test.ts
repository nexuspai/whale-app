import { describe, expect, it } from 'vitest'
import {
  RPC_CALLER_SCOPES,
  RPC_METHODS,
  coreFrameSchema,
  isRpcMethod,
  isUiRpcMethod,
  rpcRequestSchema
} from './rpc'

describe('RPC_METHODS', () => {
  it('only lets the UI drive chat and approvals', () => {
    expect(RPC_METHODS['chat.send'].callers).toEqual(['ui'])
    expect(RPC_CALLER_SCOPES).toEqual(['ui', 'main'])
    expect(RPC_METHODS['approval.respond'].callers).toEqual(['ui'])
  })

  it('rejects unexpected keys in params', () => {
    const parsed = RPC_METHODS['chat.send'].params.safeParse({ text: 'hi', extra: 1 })
    expect(parsed.success).toBe(false)
  })

  it('defaults the search limit and bounds it', () => {
    expect(RPC_METHODS['market.search'].params.parse({ query: 'nba' })).toEqual({
      query: 'nba',
      limit: 10
    })
    expect(RPC_METHODS['market.search'].params.safeParse({ query: 'nba', limit: 21 }).success).toBe(
      false
    )
  })
})

describe('isRpcMethod', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'does not treat %s as a method',
    (name) => {
      expect(isRpcMethod(name)).toBe(false)
    }
  )

  it('accepts declared methods', () => {
    expect(isRpcMethod('app.ping')).toBe(true)
  })
})

describe('rpcRequestSchema', () => {
  it('refuses malformed envelopes', () => {
    expect(rpcRequestSchema.safeParse(null).success).toBe(false)
    expect(rpcRequestSchema.safeParse({ id: '', method: 'app.ping', params: {} }).success).toBe(
      false
    )
    expect(rpcRequestSchema.safeParse({ id: 'a', method: 'app.ping' }).success).toBe(false)
  })
})

describe('coreFrameSchema', () => {
  it.each([
    { kind: 'request', id: '1', method: 'app.ping', params: {} },
    { kind: 'response', id: '1', ok: true, result: { pong: true } },
    { kind: 'response', id: '1', ok: false, error: { code: 'forbidden', message: 'no' } },
    { kind: 'event', event: 'session.status', payload: { type: 'session.status', status: 'idle' } }
  ])('accepts every frame shape Whale sends: %j', (frame) => {
    expect(coreFrameSchema.safeParse(frame).success).toBe(true)
  })

  it.each([
    { kind: 'response', id: '1' },
    { kind: 'response', id: '1', ok: true, result: 1, extra: true },
    { kind: 'response', id: '1', ok: false, error: { code: 'nope', message: '' } },
    { kind: 'response', id: '1', ok: 'yes', result: 1 },
    { kind: 'request', id: '1', method: 'app.ping' },
    { kind: 'event', event: '' },
    null
  ])('refuses a malformed frame: %j', (frame) => {
    expect(coreFrameSchema.safeParse(frame).success).toBe(false)
  })
})

describe('caller scopes', () => {
  const scopes = ['ui', 'main'] as const

  it('lists a known scope for every method', () => {
    for (const method of Object.values(RPC_METHODS)) {
      for (const scope of method.callers) {
        expect(scopes).toContain(scope)
      }
    }
  })

  it('keeps everything that returns a link URL away from the UI', () => {
    expect(RPC_METHODS['market.link'].callers).toEqual(['main'])
    expect(RPC_METHODS['market.resolveLink'].callers).toEqual(['main'])
    expect(isUiRpcMethod('market.link')).toBe(false)
    expect(isUiRpcMethod('market.resolveLink')).toBe(false)
  })

  it('lets the UI call exactly the methods declared for it', () => {
    for (const [method, spec] of Object.entries(RPC_METHODS)) {
      expect(isUiRpcMethod(method)).toBe((spec.callers as readonly string[]).includes('ui'))
    }
  })

  it('refuses names that merely look like UI methods', () => {
    expect(isUiRpcMethod('constructor')).toBe(false)
    expect(isUiRpcMethod('market.search ')).toBe(false)
    expect(isUiRpcMethod('__proto__')).toBe(false)
  })
})
