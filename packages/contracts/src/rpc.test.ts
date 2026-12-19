import { describe, expect, it } from 'vitest'
import {
  RPC_CALLER_SCOPES,
  RPC_METHODS,
  coreFrameSchema,
  isRpcMethod,
  isUiRpcMethod,
  rpcRequestSchema
} from './rpc'

const GOOD = 'https://polymarket.com/event/nba-2027-champion'
const FIRST = `0x${'a'.repeat(64)}`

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

  it('lets the window ask for a link card, and gives it no URL to open', () => {
    expect(RPC_METHODS['market.showLink'].callers).toEqual(['ui'])
    expect(isUiRpcMethod('market.showLink')).toBe(true)
    const card = RPC_METHODS['market.showLink'].result
    expect(card.parse({ link: { linkId: 'lnk_1', title: 'NBA' } })).toEqual({
      link: { linkId: 'lnk_1', title: 'NBA' }
    })
    // Nothing a link could be built or opened from, and no extra key, ever leaves core.
    for (const result of [
      { link: { linkId: 'lnk_1', title: 'NBA', url: GOOD } },
      { link: { linkId: 'lnk_1', title: 'NBA', eventSlug: 'nba' } },
      { link: { linkId: 'lnk_1', title: 'NBA' }, url: GOOD },
      { link: { linkId: 'lnk_1', title: 'NBA', conditionId: FIRST } },
      { url: GOOD }
    ]) {
      expect(card.safeParse(result).success).toBe(false)
    }
  })

  it('issues a card for a condition id only, never for a slug the window supplies', () => {
    const params = RPC_METHODS['market.showLink'].params
    expect(params.safeParse({ conditionId: FIRST }).success).toBe(true)
    for (const bad of [
      { eventSlug: 'nba-2027-champion' },
      { conditionId: FIRST, eventSlug: 'evil' },
      { conditionId: 'nba-2027-champion' },
      {}
    ]) {
      expect(params.safeParse(bad).success).toBe(false)
    }
  })

  it('keeps switching conversations a matter for the window alone', () => {
    for (const method of ['session.start', 'session.list', 'session.open', 'session.current']) {
      expect(RPC_METHODS[method as keyof typeof RPC_METHODS].callers).toEqual(['ui'])
    }
    // A conversation is opened by its id, and nothing else.
    expect(RPC_METHODS['session.open'].params.safeParse({ id: 'abc' }).success).toBe(true)
    for (const bad of [{}, { id: '' }, { id: 'abc', scope: 'main' }, { title: 'abc' }]) {
      expect(RPC_METHODS['session.open'].params.safeParse(bad).success).toBe(false)
    }
  })

  it('describes a conversation without leaking anything that is not its own', () => {
    const summary = RPC_METHODS['session.list'].result
    expect(summary.safeParse({ sessions: [{ id: 'a', title: 'Hi', updatedAt: 1 }] }).success).toBe(
      true
    )
    for (const bad of [
      { sessions: [{ id: 'a', title: 'Hi', updatedAt: 1, events: [] }] },
      { sessions: [{ id: 'a', title: 'Hi', updatedAt: -1 }] },
      { sessions: [{ id: 'a' }] }
    ]) {
      expect(summary.safeParse(bad).success).toBe(false)
    }
  })

  it('gives the window a price history to draw: thinned points between 0 and 1', () => {
    expect(RPC_METHODS['market.history'].callers).toEqual(['ui'])
    expect(isUiRpcMethod('market.history')).toBe(true)
    const params = RPC_METHODS['market.history'].params
    // A week by default.
    expect(params.parse({ conditionId: FIRST })).toEqual({ conditionId: FIRST, range: '1w' })
    expect(params.safeParse({ conditionId: FIRST, range: '1y' }).success).toBe(false)
    expect(params.safeParse({ conditionId: FIRST, tokenId: '1' }).success).toBe(false)
    const history = RPC_METHODS['market.history'].result
    const good = {
      conditionId: FIRST,
      range: '1w',
      outcomes: [{ name: 'Yes', points: [{ t: 1, p: 0.5 }] }]
    }
    expect(history.safeParse(good).success).toBe(true)
    for (const bad of [
      { ...good, outcomes: [{ name: 'Yes', points: [{ t: 1, p: 1.5 }] }] },
      { ...good, outcomes: [{ name: 'Yes', points: [{ t: -1, p: 0.5 }] }] },
      { ...good, outcomes: [{ name: 'Yes', points: [{ t: 1, p: 0.5, extra: true }] }] },
      { ...good, outcomes: [{ name: 'Yes' }] },
      { ...good, outcomes: [{ name: 'Yes', points: [] }], url: GOOD }
    ]) {
      expect(history.safeParse(bad).success).toBe(false)
    }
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
