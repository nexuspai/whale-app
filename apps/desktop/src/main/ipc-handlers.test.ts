import { describe, expect, it, vi } from 'vitest'
import { isPolymarketEventUrl } from '@whale/contracts'
import { createOpenLinkHandler, createRpcHandler, type CoreRequester } from './ipc-handlers'

const GOOD = 'https://polymarket.com/event/nba-2027-champion'
const FIRST = `0x${'a'.repeat(64)}`
const link = {
  linkId: 'lnk_1',
  conditionId: `0x${'a'.repeat(64)}`,
  eventSlug: 'nba-2027-champion',
  title: 'NBA: 2027 Champion',
  url: GOOD
}

function coreWith(result: unknown = { pong: true }) {
  const request = vi.fn(async () => result)
  return { core: { request } as unknown as CoreRequester, request }
}

describe('createRpcHandler', () => {
  it('forwards a UI method stamped as ui', async () => {
    const { core, request } = coreWith()
    expect(await createRpcHandler(core)({ method: 'app.ping', params: {} })).toEqual({
      ok: true,
      result: { pong: true }
    })
    expect(request).toHaveBeenCalledWith('app.ping', {}, 'ui')
  })

  it.each(['market.link', 'market.resolveLink', 'wallet.withdraw', 'constructor', '__proto__', ''])(
    'never forwards %j from the window',
    async (method) => {
      const { core, request } = coreWith()
      const result = await createRpcHandler(core)({ method, params: {} })
      expect(result).toMatchObject({
        ok: false,
        error: { code: method ? 'forbidden' : 'invalid_request' }
      })
      expect(request).not.toHaveBeenCalled()
    }
  )

  it('lets the window ask for a link card, which carries no URL', async () => {
    const card = { link: { linkId: 'lnk_1', title: 'NBA: 2027 Champion' } }
    const { core, request } = coreWith(card)
    expect(
      await createRpcHandler(core)({ method: 'market.showLink', params: { conditionId: FIRST } })
    ).toEqual({ ok: true, result: card })
    expect(request).toHaveBeenCalledWith('market.showLink', { conditionId: FIRST }, 'ui')
  })

  it('refuses a window that tries to choose a scope', async () => {
    const { core, request } = coreWith()
    expect(
      await createRpcHandler(core)({ method: 'app.ping', params: {}, scope: 'main' })
    ).toMatchObject({
      ok: false,
      error: { code: 'invalid_request' }
    })
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    null,
    undefined,
    42,
    'x',
    {},
    { method: 'app.ping' },
    { method: 'app.ping', params: {}, extra: 1 }
  ])('refuses a malformed request %j', async (raw) => {
    const { core, request } = coreWith()
    expect(await createRpcHandler(core)(raw)).toMatchObject({
      ok: false,
      error: { code: 'invalid_request' }
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('keeps a refusal message but hides internal details', async () => {
    const refused = coreWith()
    refused.request.mockRejectedValueOnce(
      Object.assign(new Error('market not found'), { code: 'not_found' })
    )
    expect(
      await createRpcHandler(refused.core)({ method: 'market.orderbook', params: {} })
    ).toEqual({
      ok: false,
      error: { code: 'unavailable', message: 'market not found' }
    })
    const broken = coreWith()
    broken.request.mockRejectedValueOnce(new TypeError('secret internal detail'))
    const result = await createRpcHandler(broken.core)({ method: 'app.ping', params: {} })
    expect(JSON.stringify(result)).not.toContain('secret internal detail')
  })
})

describe('createOpenLinkHandler', () => {
  it('opens exactly the URL Whale rebuilt from the slug', async () => {
    const openExternal = vi.fn(async () => undefined)
    const result = await createOpenLinkHandler({ resolveLink: async () => link, openExternal })({
      linkId: 'lnk_1'
    })
    expect(result).toEqual({ ok: true, result: { opened: true } })
    expect(openExternal).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith(GOOD)
    expect(isPolymarketEventUrl((openExternal.mock.calls as unknown as [string][])[0]![0]!)).toBe(
      true
    )
  })

  it.each([
    { ...link, url: 'https://evil.example/event/nba-2027-champion' },
    { ...link, url: 'https://polymarket.com.evil.example/event/x' },
    { ...link, url: 'http://polymarket.com/event/nba-2027-champion' },
    { ...link, eventSlug: 'some-other-event' },
    { ...link, extra: true },
    { url: GOOD },
    null
  ])('does not open a link core should never have produced: %j', async (tampered) => {
    const openExternal = vi.fn(async () => undefined)
    const result = await createOpenLinkHandler({ resolveLink: async () => tampered, openExternal })(
      { linkId: 'lnk_1' }
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('takes only an id, never a URL', async () => {
    const openExternal = vi.fn(async () => undefined)
    const resolveLink = vi.fn(async () => link)
    for (const raw of [GOOD, { url: GOOD }, { linkId: '' }, { linkId: 'lnk_1', url: GOOD }, null]) {
      expect(await createOpenLinkHandler({ resolveLink, openExternal })(raw)).toMatchObject({
        ok: false,
        error: { code: 'invalid_request' }
      })
    }
    expect(resolveLink).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('reports an unknown link without opening anything', async () => {
    const openExternal = vi.fn(async () => undefined)
    const result = await createOpenLinkHandler({
      resolveLink: async () => {
        throw Object.assign(new Error('unknown link'), { code: 'not_found' })
      },
      openExternal
    })({ linkId: 'lnk_missing' })
    expect(result).toEqual({ ok: false, error: { code: 'unavailable', message: 'unknown link' } })
    expect(openExternal).not.toHaveBeenCalled()
  })
})
