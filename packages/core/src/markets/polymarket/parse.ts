import {
  conditionIdSchema,
  isValidEventSlug,
  orderLevelSchema,
  type MarketSummary,
  type OrderBook
} from '@whale/contracts'
import { z } from 'zod'
import type { FetchedMarket } from '../types'

// Shapes were captured from the live Gamma and CLOB APIs on 2026-12-17. Every field is
// optional on purpose: a market that lacks something essential is skipped, not guessed.

const gammaEventSchema = z
  .object({
    slug: z.string().optional(),
    markets: z
      .array(
        z
          .object({
            conditionId: z.string().optional(),
            slug: z.string().optional(),
            question: z.string().optional(),
            outcomes: z.unknown().optional(),
            outcomePrices: z.unknown().optional(),
            clobTokenIds: z.unknown().optional(),
            volume24hr: z.unknown().optional(),
            liquidityNum: z.unknown().optional(),
            endDate: z.string().optional(),
            acceptingOrders: z.boolean().optional(),
            active: z.boolean().optional(),
            closed: z.boolean().optional(),
            feeSchedule: z.unknown().optional(),
            events: z.array(z.object({ slug: z.string().optional() }).passthrough()).optional()
          })
          .passthrough()
      )
      .optional()
  })
  .passthrough()

const gammaMarketListSchema = z.array(
  z
    .object({
      conditionId: z.string().optional(),
      slug: z.string().optional(),
      question: z.string().optional(),
      outcomes: z.unknown().optional(),
      outcomePrices: z.unknown().optional(),
      clobTokenIds: z.unknown().optional(),
      volume24hr: z.unknown().optional(),
      liquidityNum: z.unknown().optional(),
      endDate: z.string().optional(),
      acceptingOrders: z.boolean().optional(),
      active: z.boolean().optional(),
      closed: z.boolean().optional(),
      feeSchedule: z.unknown().optional(),
      events: z.array(z.object({ slug: z.string().optional() }).passthrough()).optional()
    })
    .passthrough()
)

const gammaSearchSchema = z.object({ events: z.array(gammaEventSchema).optional() }).passthrough()

const clobBookSchema = z
  .object({
    bids: z
      .array(z.object({ price: z.string().optional(), size: z.string().optional() }).passthrough())
      .optional(),
    asks: z
      .array(z.object({ price: z.string().optional(), size: z.string().optional() }).passthrough())
      .optional(),
    min_order_size: z.union([z.string(), z.number()]).optional(),
    tick_size: z.union([z.string(), z.number()]).optional()
  })
  .passthrough()

/** Gamma returns some arrays as JSON text and others as real arrays. */
function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item))
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? parsed.map((item) => String(item)) : []
    } catch {
      return []
    }
  }
  return []
}

function nonNegativeNumber(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

/** Converts one Gamma market into Whale's shape, or null when anything essential is missing. */
export function toFetchedMarket(
  gammaMarket: unknown,
  parentEventSlug?: string
): FetchedMarket | null {
  const parsed = gammaMarketListSchema.element.safeParse(gammaMarket)
  if (!parsed.success) {
    return null
  }
  const market = parsed.data
  // Only open, accepting markets are worth analysing or linking to.
  if (market.active !== true || market.closed === true || !market.question) {
    return null
  }
  const conditionId = conditionIdSchema.safeParse(market.conditionId)
  if (!conditionId.success) {
    return null
  }
  const eventSlug = market.events?.[0]?.slug ?? parentEventSlug
  if (!eventSlug || !isValidEventSlug(eventSlug)) {
    return null
  }
  const names = stringArray(market.outcomes)
  const prices = stringArray(market.outcomePrices)
  if (names.length === 0 || names.length !== prices.length) {
    return null
  }
  const outcomes = names.map((name, index) => ({ name, price: nonNegativeNumber(prices[index]) }))
  if (outcomes.some((outcome) => outcome.price > 1)) {
    return null
  }
  const feeRate = z.object({ rate: z.unknown() }).safeParse(market.feeSchedule)
  const endsAt = market.endDate ? new Date(market.endDate) : null
  const summary: MarketSummary = {
    conditionId: conditionId.data,
    slug: market.slug ?? market.question,
    eventSlug,
    question: market.question,
    outcomes,
    volume24hr: nonNegativeNumber(market.volume24hr),
    liquidity: nonNegativeNumber(market.liquidityNum),
    endsAt: endsAt && !Number.isNaN(endsAt.getTime()) ? endsAt.toISOString() : null,
    acceptingOrders: market.acceptingOrders === true,
    feeRate: feeRate.success ? nonNegativeNumber(feeRate.data.rate) || null : null
  }
  return { summary, tokenIds: stringArray(market.clobTokenIds).slice(0, outcomes.length) }
}

export function parseSearchResponse(payload: unknown, limit: number): FetchedMarket[] {
  const parsed = gammaSearchSchema.safeParse(payload)
  if (!parsed.success) {
    return []
  }
  const markets: FetchedMarket[] = []
  const seen = new Set<string>()
  for (const event of parsed.data.events ?? []) {
    for (const gammaMarket of event.markets ?? []) {
      const market = toFetchedMarket(gammaMarket, event.slug)
      if (market && !seen.has(market.summary.conditionId)) {
        seen.add(market.summary.conditionId)
        markets.push(market)
        if (markets.length >= limit) {
          return markets
        }
      }
    }
  }
  return markets
}

export function parseMarketLookupResponse(
  payload: unknown,
  conditionId: string
): FetchedMarket | null {
  const parsed = gammaMarketListSchema.safeParse(payload)
  if (!parsed.success) {
    return null
  }
  for (const gammaMarket of parsed.data) {
    const market = toFetchedMarket(gammaMarket)
    if (market && market.summary.conditionId.toLowerCase() === conditionId.toLowerCase()) {
      return market
    }
  }
  return null
}

export function parseOrderBook(
  market: FetchedMarket,
  books: unknown[],
  outcomeIndex: number
): OrderBook['outcomes'][number] | null {
  const parsed = clobBookSchema.safeParse(books[outcomeIndex])
  const outcome = market.summary.outcomes[outcomeIndex]
  const tokenId = market.tokenIds[outcomeIndex]
  if (!parsed.success || !outcome || !tokenId) {
    return null
  }
  const levels = (input: { price?: string; size?: string }[]) =>
    input
      .map((level) =>
        orderLevelSchema.safeParse({ price: Number(level.price), size: Number(level.size) })
      )
      .flatMap((level) => (level.success ? [level.data] : []))
  const bids = levels(parsed.data.bids ?? [])
  const asks = levels(parsed.data.asks ?? [])
  return {
    name: outcome.name,
    tokenId,
    bestBid: bids[0]?.price ?? null,
    bestAsk: asks[0]?.price ?? null,
    bids: bids.slice(0, 20),
    asks: asks.slice(0, 20),
    minOrderSize: nonNegativeNumber(parsed.data.min_order_size) || null,
    tickSize: nonNegativeNumber(parsed.data.tick_size) || null
  }
}
