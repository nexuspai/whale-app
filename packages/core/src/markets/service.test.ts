import { describe, expect, it } from 'vitest'
import { isPolymarketEventUrl, type MarketLink } from '@whale/contracts'
import { LinkRegistry } from '../links/registry'
import { RpcFailure } from '../rpc/dispatcher'
import { MarketService } from './service'
import type { FetchedMarket, MarketDataSource } from './types'

const FIRST = `0x${'a'.repeat(64)}`
const EVIL = `0x${'b'.repeat(64)}`

function market(conditionId: string, eventSlug: string): FetchedMarket {
  return {
    summary: {
      conditionId,
      slug: `market-${eventSlug}`,
      eventSlug,
      question: `Question ${eventSlug}`,
      outcomes: [
        { name: 'Yes', price: 0.4 },
        { name: 'No', price: 0.6 }
      ],
      volume24hr: 1,
      liquidity: 1,
      endsAt: null,
      acceptingOrders: true,
      feeRate: null
    },
    tokenIds: []
  }
}

function harness(markets: Record<string, FetchedMarket | null>) {
  const asked: string[] = []
  const source: MarketDataSource = {
    search: async () => [],
    getByConditionId: async (id) => {
      asked.push(id)
      return markets[id] ?? null
    },
    orderbook: async () => ({ conditionId: FIRST, outcomes: [] }),
    history: async () => [],
    positions: async () => []
  }
  const service = new MarketService(source, new LinkRegistry())
  return { service, asked }
}

describe('MarketService.link', () => {
  it('builds the link from the event slug in the fetched market', async () => {
    const { service } = harness({ [FIRST]: market(FIRST, 'nba-2027-champion') })
    const link = await service.link(FIRST)
    expect(link.url).toBe('https://polymarket.com/event/nba-2027-champion')
    expect(isPolymarketEventUrl(link.url)).toBe(true)
  })

  it('refuses a market Polymarket does not return', async () => {
    const { service } = harness({})
    await expect(service.link(FIRST)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses a caller-supplied slug: only the condition id is accepted', async () => {
    const { service, asked } = harness({ [FIRST]: market(FIRST, 'nba-2027-champion') })
    await service.link(FIRST)
    expect(asked).toEqual([FIRST])
    await service.link(`${FIRST}&slug=evil`).catch(() => undefined)
    expect(asked).toEqual([FIRST])
  })

  it('resolveLink hands back exactly what was issued and nothing else', async () => {
    const { service } = harness({
      [FIRST]: market(FIRST, 'nba-2027-champion'),
      [EVIL]: market(EVIL, 'other-event')
    })
    const issued: MarketLink = await service.link(FIRST)
    expect(service.resolveLink(issued.linkId)).toEqual(issued)
    expect(() => service.resolveLink('lnk_0000000000000000')).toThrow(RpcFailure)
    expect(() => service.resolveLink('__proto__')).toThrow(RpcFailure)
  })
})

describe('MarketService cache', () => {
  function timedHarness(markets: Record<string, FetchedMarket | null>) {
    let now = 0
    const asked: string[] = []
    const source: MarketDataSource = {
      search: async () => [],
      getByConditionId: async (id) => {
        asked.push(id)
        return markets[id] ?? null
      },
      orderbook: async () => ({ conditionId: FIRST, outcomes: [] }),
      history: async () => [],
      positions: async () => []
    }
    return {
      service: new MarketService(source, new LinkRegistry(), () => now),
      asked,
      advance: (ms: number) => (now += ms)
    }
  }

  it('fetches a market once within the TTL and again after it expires', async () => {
    const { service, asked, advance } = timedHarness({
      [FIRST]: market(FIRST, 'nba-2027-champion')
    })
    await service.link(FIRST)
    await service.orderbook(FIRST)
    expect(asked).toEqual([FIRST])
    advance(61_000)
    await service.link(FIRST)
    expect(asked).toEqual([FIRST, FIRST])
  })

  it('rejects an id that is not a condition id before asking Polymarket', async () => {
    const { service, asked } = timedHarness({})
    await expect(service.link('1 OR 1=1')).rejects.toMatchObject({ code: 'invalid_params' })
    expect(asked).toEqual([])
  })

  it('does not cache a market that was not found', async () => {
    const { service, asked, advance } = timedHarness({})
    await expect(service.link(FIRST)).rejects.toMatchObject({ code: 'not_found' })
    advance(1)
    await expect(service.link(FIRST)).rejects.toMatchObject({ code: 'not_found' })
    expect(asked).toEqual([FIRST, FIRST])
  })
})
