import type { OrderBook, Position, PriceRange, PriceSeries } from '@whale/contracts'
import type { FetchedMarket, MarketDataSource } from '../types'
import { CLOB_API, DATA_API, GAMMA_API, getJson, type FetchLike } from './http'
import {
  parseMarketLookupResponse,
  parseOrderBook,
  parsePositions,
  parsePriceHistory,
  parseSearchResponse
} from './parse'

/**
 * How finely a range is read. Left to itself the service returns five-minute points, over a
 * thousand for a week: more than a small chart can draw. These widths keep every range under
 * about sixty points. A day at half an hour is sparse enough to be empty on a quiet market.
 */
const BUCKETS: Record<PriceRange, number> = { '1d': 1800, '1w': 10800, '1m': 43200, all: 43200 }

/**
 * Read-only access to Polymarket's public market data. It only ever issues GET requests to
 * Polymarket's own hosts and needs no account, key or login.
 *
 * M1 reads the public Gamma and CLOB endpoints directly. The official SDK pulls in signing
 * libraries that only become necessary with in-app ordering, so it is left for that phase.
 */
export class PolymarketClient implements MarketDataSource {
  constructor(private readonly fetch: FetchLike) {}

  async search(query: string, limit: number): Promise<FetchedMarket[]> {
    const url = `${GAMMA_API}/public-search?q=${encodeURIComponent(query)}&limit_per_type=${limit}&events_status=active`
    return parseSearchResponse(await getJson(url, { fetch: this.fetch }), limit)
  }

  async getByConditionId(conditionId: string): Promise<FetchedMarket | null> {
    const url = `${GAMMA_API}/markets?condition_ids=${encodeURIComponent(conditionId)}`
    return parseMarketLookupResponse(await getJson(url, { fetch: this.fetch }), conditionId)
  }

  async orderbook(market: FetchedMarket): Promise<OrderBook> {
    const books = await Promise.all(
      market.tokenIds.map((tokenId) =>
        getJson(`${CLOB_API}/book?token_id=${encodeURIComponent(tokenId)}`, { fetch: this.fetch })
      )
    )
    const outcomes = market.summary.outcomes
      .map((_, index) => parseOrderBook(market, books, index))
      .filter((outcome) => outcome !== null)
    return { conditionId: market.summary.conditionId, outcomes }
  }

  async history(market: FetchedMarket, range: PriceRange): Promise<PriceSeries[]> {
    // "all" is the whole life of the market, which the service calls "max".
    const interval = range === 'all' ? 'max' : range
    const responses = await Promise.all(
      market.tokenIds.map((tokenId) =>
        getJson(
          `${DATA_API}/v2/prices-history?token_id=${encodeURIComponent(tokenId)}&interval=${interval}&bucket_seconds=${BUCKETS[range]}`,
          { fetch: this.fetch }
        )
      )
    )
    return responses.map((payload, index) => ({
      name: market.summary.outcomes[index]?.name ?? `Outcome ${index + 1}`,
      points: parsePriceHistory(payload)
    }))
  }

  async positions(address: string): Promise<Position[]> {
    // The first page, largest holding first. A wallet with more than a hundred positions
    // shows its hundred largest.
    const page = await getJson(
      `${DATA_API}/v2/positions?user=${encodeURIComponent(address)}&limit=100`,
      {
        fetch: this.fetch
      }
    )
    return parsePositions(page)
  }
}
