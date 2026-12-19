import type { MarketSummary, OrderBook, Position, PriceRange, PriceSeries } from '@whale/contracts'

/** A market core has fetched, together with what is needed to read its order book. */
export interface FetchedMarket {
  summary: MarketSummary
  /** One CLOB token id per outcome, in the same order as `summary.outcomes`. */
  tokenIds: string[]
}

export interface MarketDataSource {
  search(query: string, limit: number): Promise<FetchedMarket[]>
  getByConditionId(conditionId: string): Promise<FetchedMarket | null>
  orderbook(market: FetchedMarket): Promise<OrderBook>
  /** Prices over a range, one series per outcome. Empty series when nothing traded. */
  history(market: FetchedMarket, range: PriceRange): Promise<PriceSeries[]>
  /** What a wallet holds, the largest first. Empty when it holds nothing. */
  positions(address: string): Promise<Position[]>
}

/** Thrown by a data source when Polymarket cannot be reached or returns something unusable. */
export class MarketDataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MarketDataError'
  }
}
