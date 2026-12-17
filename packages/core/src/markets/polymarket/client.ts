import type { OrderBook } from '@whale/contracts'
import type { FetchedMarket, MarketDataSource } from '../types'
import { CLOB_API, GAMMA_API, getJson, type FetchLike } from './http'
import { parseMarketLookupResponse, parseOrderBook, parseSearchResponse } from './parse'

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
}
