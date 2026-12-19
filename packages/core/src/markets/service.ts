import {
  conditionIdSchema,
  type MarketLink,
  type MarketSummary,
  type OrderBook,
  type Position,
  type PriceRange,
  type PriceSeries
} from '@whale/contracts'
import { LinkRegistry } from '../links/registry'
import { RpcFailure } from '../rpc/dispatcher'
import type { FetchedMarket, MarketDataSource } from './types'

const CACHE_TTL_MS = 60_000

interface CacheEntry {
  market: FetchedMarket
  fetchedAt: number
}

/**
 * Read-only market data plus the only place links are created. `link()` succeeds only for a
 * market that exists on Polymarket: the event slug always comes from Polymarket's response.
 */
export class MarketService {
  private readonly cache = new Map<string, CacheEntry>()

  constructor(
    private readonly source: MarketDataSource,
    private readonly links: LinkRegistry,
    private readonly now: () => number = () => Date.now()
  ) {}

  async search(query: string, limit: number): Promise<MarketSummary[]> {
    const markets = await this.source.search(query, limit)
    for (const market of markets) {
      this.cache.set(market.summary.conditionId, { market, fetchedAt: this.now() })
    }
    return markets.map((market) => market.summary)
  }

  async orderbook(conditionId: string): Promise<OrderBook> {
    return this.source.orderbook(await this.market(conditionId))
  }

  async positions(address: string): Promise<Position[]> {
    return this.source.positions(address)
  }

  async history(conditionId: string, range: PriceRange): Promise<PriceSeries[]> {
    return this.source.history(await this.market(conditionId), range)
  }

  async link(conditionId: string): Promise<MarketLink> {
    const { summary } = await this.market(conditionId)
    return this.links.remember({
      conditionId,
      eventSlug: summary.eventSlug,
      title: summary.question
    })
  }

  resolveLink(linkId: string): MarketLink {
    const link = this.links.get(linkId)
    if (!link) {
      throw new RpcFailure('not_found', 'unknown link')
    }
    return link
  }

  private async market(conditionId: string): Promise<FetchedMarket> {
    const cached = this.cache.get(conditionId)
    if (cached && this.now() - cached.fetchedAt < CACHE_TTL_MS) {
      return cached.market
    }
    if (!conditionIdSchema.safeParse(conditionId).success) {
      throw new RpcFailure('invalid_params', 'not a condition id')
    }
    const market = await this.source.getByConditionId(conditionId)
    if (!market) {
      throw new RpcFailure('not_found', 'market not found')
    }
    this.cache.set(conditionId, { market, fetchedAt: this.now() })
    return market
  }
}
