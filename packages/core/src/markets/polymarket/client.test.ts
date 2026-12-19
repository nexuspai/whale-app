import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MarketDataError } from '../types'
import { PolymarketClient } from './client'
import { CLOB_API, DATA_API, GAMMA_API } from './http'

const fixture = (name: string) =>
  readFileSync(new URL(`../../../test/fixtures/polymarket/${name}.json`, import.meta.url), 'utf8')
const FIRST = '0x1111111111111111111111111111111111111111111111111111111111111111'
const SECOND = '0x2222222222222222222222222222222222222222222222222222222222222222'

function fakeFetch(
  routes: Record<string, unknown>,
  calls: string[],
  respond?: (url: string) => Response | undefined
) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    const custom = respond?.(url)
    if (custom) {
      return custom
    }
    const body = routes[url]
    return body === undefined
      ? new Response('nope', { status: 404 })
      : new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
  }) as typeof fetch
}

describe('PolymarketClient.search', () => {
  it('parses the recorded search response', async () => {
    const calls: string[] = []
    const body = JSON.parse(fixture('search'))
    const client = new PolymarketClient(
      fakeFetch(
        { [`${GAMMA_API}/public-search?q=NBA&limit_per_type=10&events_status=active`]: body },
        calls
      )
    )
    const markets = await client.search('NBA', 10)
    expect(markets.map((market) => market.summary.question)).toEqual([
      'Will Atlanta Hawks win the 2027 NBA Finals?',
      'Will Boston Celtics win the 2027 NBA Finals?'
    ])
    expect(markets[0]?.summary).toEqual({
      conditionId: FIRST,
      slug: 'will-atlanta-hawks-win-the-2027-nba-finals',
      eventSlug: 'nba-2027-champion',
      question: 'Will Atlanta Hawks win the 2027 NBA Finals?',
      outcomes: [
        { name: 'Yes', price: 0.011 },
        { name: 'No', price: 0.989 }
      ],
      volume24hr: 350,
      liquidity: 299980.126666996,
      endsAt: '2027-07-01T03:59:00.000Z',
      acceptingOrders: true,
      feeRate: 0.05
    })
    expect(markets[1]?.summary.endsAt).toBeNull()
    expect(calls).toEqual([
      `GET ${GAMMA_API}/public-search?q=NBA&limit_per_type=10&events_status=active`
    ])
  })

  it('honours the limit', async () => {
    const body = JSON.parse(fixture('search'))
    const client = new PolymarketClient(
      fakeFetch(
        { [`${GAMMA_API}/public-search?q=NBA&limit_per_type=1&events_status=active`]: body },
        []
      )
    )
    expect((await client.search('NBA', 1)).length).toBe(1)
  })

  it('encodes the query so it cannot add parameters', async () => {
    const calls: string[] = []
    const client = new PolymarketClient(fakeFetch({}, calls))
    await client.search('a&limit_per_type=999', 5).catch(() => undefined)
    expect(calls[0]).toBe(
      `GET ${GAMMA_API}/public-search?q=a%26limit_per_type%3D999&limit_per_type=5&events_status=active`
    )
  })
})

describe('PolymarketClient.getByConditionId', () => {
  it('takes the event slug from the market lookup, not from the caller', async () => {
    const body = JSON.parse(fixture('market-lookup'))
    const client = new PolymarketClient(
      fakeFetch({ [`${GAMMA_API}/markets?condition_ids=${FIRST}`]: body }, [])
    )
    const market = await client.getByConditionId(FIRST)
    expect(market?.summary.eventSlug).toBe('nba-2027-champion')
    expect(market?.tokenIds).toHaveLength(2)
  })

  it('returns null when the id is not in the response', async () => {
    const body = JSON.parse(fixture('market-lookup'))
    const client = new PolymarketClient(
      fakeFetch({ [`${GAMMA_API}/markets?condition_ids=${SECOND}`]: body }, [])
    )
    expect(await client.getByConditionId(SECOND)).toBeNull()
  })
})

describe('PolymarketClient.orderbook', () => {
  it('reads one book per outcome token and drops malformed levels', async () => {
    const market = {
      summary: { conditionId: FIRST, outcomes: [{ name: 'Yes' }, { name: 'No' }] },
      tokenIds: ['111', '222']
    } as never
    const client = new PolymarketClient(
      fakeFetch(
        {
          [`${CLOB_API}/book?token_id=111`]: JSON.parse(fixture('book-yes')),
          [`${CLOB_API}/book?token_id=222`]: JSON.parse(fixture('book-no'))
        },
        []
      )
    )
    const book = await client.orderbook(market)
    expect(book.outcomes[0]).toEqual({
      name: 'Yes',
      tokenId: '111',
      bestBid: 0.001,
      bestAsk: 0.999,
      bids: [{ price: 0.001, size: 1058915 }],
      asks: [
        { price: 0.999, size: 21250203.46 },
        { price: 0.998, size: 4096000 }
      ],
      minOrderSize: 5,
      tickSize: 0.001
    })
    expect(book.outcomes[1]?.bestBid).toBeNull()
  })
})

describe('PolymarketClient.history', () => {
  const market = {
    summary: { conditionId: FIRST, outcomes: [{ name: 'Yes' }, { name: 'No' }] },
    tokenIds: ['111', '222']
  } as never
  const historyUrl = (token: string, interval: string, bucket: number) =>
    `${DATA_API}/v2/prices-history?token_id=${token}&interval=${interval}&bucket_seconds=${bucket}`
  const oneToken = (tokenId: string) =>
    ({ summary: { conditionId: FIRST, outcomes: [{ name: 'Yes' }] }, tokenIds: [tokenId] }) as never
  const yesWeek = historyUrl('111', '1w', 10800)
  const noWeek = historyUrl('222', '1w', 10800)

  it('reads one series per outcome, oldest first, with times in milliseconds', async () => {
    const calls: string[] = []
    const client = new PolymarketClient(
      fakeFetch(
        {
          [yesWeek]: JSON.parse(fixture('history-yes-1w')),
          [noWeek]: JSON.parse(fixture('history-no-1w'))
        },
        calls
      )
    )
    const series = await client.history(market, '1w')
    expect(calls).toEqual([`GET ${yesWeek}`, `GET ${noWeek}`])
    expect(series.map((one) => [one.name, one.points.length])).toEqual([
      ['Yes', 44],
      ['No', 44]
    ])
    expect(series[0]?.points[0]).toEqual({ t: 1797076800000, p: 0.0125 })
    expect(series[0]?.points.at(-1)).toEqual({ t: 1797556390000, p: 0.0105 })
    for (const one of series) {
      const times = one.points.map((point) => point.t)
      expect([...times].sort((a, b) => a - b)).toEqual(times)
    }
  })

  it('asks for buckets a chart can draw, wider the further back it looks', async () => {
    const calls: string[] = []
    const client = new PolymarketClient(
      fakeFetch({}, calls, () => new Response('{"data":[]}', { status: 200 }))
    )
    for (const [range, interval, bucket] of [
      ['1d', '1d', 1800],
      ['1w', '1w', 10800],
      ['1m', '1m', 43200],
      ['all', 'max', 43200]
    ] as const) {
      await client.history(market, range)
      expect(
        calls.filter((call) => call.includes(`interval=${interval}&bucket_seconds=${bucket}`))
      ).toHaveLength(2)
    }
  })

  it('gives an empty series when nothing traded in the range', async () => {
    const client = new PolymarketClient(
      fakeFetch(
        {
          [historyUrl('111', '1d', 1800)]: JSON.parse(fixture('history-yes-1d')),
          [historyUrl('222', '1d', 1800)]: JSON.parse(fixture('history-yes-1d'))
        },
        []
      )
    )
    expect((await client.history(market, '1d')).map((one) => one.points)).toEqual([[], []])
  })

  it('thins a long history to what a chart draws, and keeps both of its ends', async () => {
    const all = historyUrl('111', 'max', 43200)
    const recorded = JSON.parse(fixture('history-yes-all'))
    expect(recorded.data).toHaveLength(436)
    const client = new PolymarketClient(
      fakeFetch({ [all]: recorded, [historyUrl('222', 'max', 43200)]: recorded }, [])
    )
    const [series] = await client.history(market, 'all')
    expect(series?.points.length).toBeLessThanOrEqual(200)
    expect(series?.points.length).toBeGreaterThanOrEqual(100)
    expect(series?.points[0]).toEqual({ t: 1778716800000, p: 0.23 })
    expect(series?.points.at(-1)).toEqual({ t: 1797556390000, p: 0.0105 })
    // The highest price of the whole history is still in it.
    expect(Math.max(...series!.points.map((point) => point.p))).toBe(0.23)
  })

  it('drops what is not a price, orders what the API sends in any order, and keeps the last of a moment', async () => {
    const body = {
      data: [
        { timestamp: 200, price: 0.5 },
        { timestamp: 100, price: 0.4 },
        { timestamp: 150, price: 1.5 },
        { timestamp: 300, price: 'abc' },
        { timestamp: null, price: 0.5 },
        { timestamp: 250, price: 0.6 },
        { timestamp: 250, price: 0.7 },
        'not a point'
      ]
    }
    const client = new PolymarketClient(
      fakeFetch({}, [], () => new Response(JSON.stringify(body), { status: 200 }))
    )
    const [series] = await client.history(oneToken('111'), '1w')
    expect(series?.points).toEqual([
      { t: 100000, p: 0.4 },
      { t: 200000, p: 0.5 },
      { t: 250000, p: 0.7 }
    ])
  })

  it('returns nothing for a response that is not a history', async () => {
    const refused = new PolymarketClient(
      fakeFetch({}, [], () => new Response(fixture('history-bad-request'), { status: 400 }))
    )
    await expect(refused.history(oneToken('111'), '1w')).rejects.toBeInstanceOf(MarketDataError)
    const odd = new PolymarketClient(
      fakeFetch({}, [], () => new Response('{"data":"everything"}', { status: 200 }))
    )
    const [series] = await odd.history(oneToken('111'), '1w')
    expect(series?.points).toEqual([])
  })
})

describe('PolymarketClient.positions', () => {
  const ADDRESS = `0x${'b'.repeat(40)}`

  it('reads what a wallet holds, the largest first, from the data API', async () => {
    const calls: string[] = []
    const client = new PolymarketClient(
      fakeFetch(
        {
          [`${DATA_API}/v2/positions?user=${ADDRESS}&limit=100`]: JSON.parse(fixture('positions'))
        },
        calls
      )
    )
    const positions = await client.positions(ADDRESS)
    expect(calls).toEqual([`GET ${DATA_API}/v2/positions?user=${ADDRESS}&limit=100`])
    expect(positions).toEqual([
      {
        conditionId: '0x1111111111111111111111111111111111111111111111111111111111111111',
        marketTitle: 'Will the example market settle in time?',
        outcome: 'Yes',
        size: 120.5,
        avgPrice: 0.4,
        currentPrice: 0.55,
        value: 66.28,
        cost: 48.2,
        pnl: 18.08,
        percentPnl: 0.375,
        redeemable: false
      },
      {
        conditionId: '0x2222222222222222222222222222222222222222222222222222222222222222',
        marketTitle: 'Will the other example market settle in time?',
        outcome: 'No',
        size: 30,
        avgPrice: null,
        currentPrice: 1,
        value: 30,
        cost: 0,
        pnl: 30,
        percentPnl: null,
        redeemable: true
      }
    ])
  })

  it('drops a row that is not a position rather than showing a wrong number', async () => {
    const body = {
      data: [
        { title: 'no condition id', outcome: 'Yes', current_size: 1 },
        { conditionId: 'not-an-id', outcome: 'Yes', current_size: 1 },
        {
          conditionId: '0x1111111111111111111111111111111111111111111111111111111111111111',
          title: 'a price out of range',
          outcome: 'Yes',
          current_size: 1,
          current_price: 3
        },
        'not an object'
      ],
      pagination: { limit: 100, offset: 0, has_more: false, next_cursor: null }
    }
    const client = new PolymarketClient(
      fakeFetch({}, [], () => new Response(JSON.stringify(body), { status: 200 }))
    )
    expect(await client.positions(ADDRESS)).toEqual([])
  })

  it('gives nothing for a wallet that holds nothing', async () => {
    const client = new PolymarketClient(
      fakeFetch(
        {},
        [],
        () =>
          new Response('{"data":[],"pagination":{"has_more":false,"next_cursor":null}}', {
            status: 200
          })
      )
    )
    expect(await client.positions(ADDRESS)).toEqual([])
  })
})

describe('PolymarketClient failures', () => {
  const market = {
    summary: { conditionId: FIRST, outcomes: [{ name: 'Yes' }] },
    tokenIds: ['111']
  } as never

  it('turns HTTP errors into MarketDataError', async () => {
    const client = new PolymarketClient(
      fakeFetch({}, [], () => new Response('boom', { status: 503 }))
    )
    await expect(client.getByConditionId(FIRST)).rejects.toBeInstanceOf(MarketDataError)
  })

  it('turns network failures into MarketDataError', async () => {
    const client = new PolymarketClient((async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch)
    await expect(client.getByConditionId(FIRST)).rejects.toThrow('could not reach Polymarket')
    await expect(client.orderbook(market)).rejects.toBeInstanceOf(MarketDataError)
  })

  it('refuses non-JSON and oversized responses', async () => {
    const html = new PolymarketClient(
      fakeFetch({}, [], () => new Response('<html>', { status: 200 }))
    )
    await expect(html.getByConditionId(FIRST)).rejects.toThrow('not JSON')
    const huge = new PolymarketClient(
      fakeFetch(
        {},
        [],
        () =>
          new Response('{}', {
            status: 200,
            headers: { 'content-length': String(9 * 1024 * 1024) }
          })
      )
    )
    await expect(huge.getByConditionId(FIRST)).rejects.toThrow('too large')
  })
})
