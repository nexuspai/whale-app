import { z } from 'zod'

/** A Polymarket condition id, as returned by its market APIs. */
export const conditionIdSchema = z.string().regex(/^0x[0-9a-fA-F]{64}$/)

export const outcomeSchema = z
  .object({ name: z.string(), price: z.number().min(0).max(1) })
  .strict()

export const marketSummarySchema = z
  .object({
    conditionId: conditionIdSchema,
    /** Market slug, for display. Links are never built from it. */
    slug: z.string(),
    /** Slug of the event page the market belongs to. This is what links are built from. */
    eventSlug: z.string(),
    question: z.string(),
    outcomes: z.array(outcomeSchema),
    volume24hr: z.number().nonnegative(),
    liquidity: z.number().nonnegative(),
    endsAt: z.string().datetime().nullable(),
    acceptingOrders: z.boolean(),
    /** Taker fee rate of the market, or null when the API does not report one. */
    feeRate: z.number().nonnegative().nullable()
  })
  .strict()

export const orderLevelSchema = z.object({ price: z.number(), size: z.number() }).strict()

export const orderBookSchema = z
  .object({
    conditionId: conditionIdSchema,
    outcomes: z.array(
      z
        .object({
          name: z.string(),
          tokenId: z.string(),
          bestBid: z.number().nullable(),
          bestAsk: z.number().nullable(),
          bids: z.array(orderLevelSchema),
          asks: z.array(orderLevelSchema),
          minOrderSize: z.number().nullable(),
          tickSize: z.number().nullable()
        })
        .strict()
    )
  })
  .strict()

export type MarketSummary = z.infer<typeof marketSummarySchema>
export type OrderBook = z.infer<typeof orderBookSchema>

/** How far back a price chart looks. */
export const priceRangeSchema = z.enum(['1d', '1w', '1m', 'all'])
export type PriceRange = z.infer<typeof priceRangeSchema>

/** The price of one outcome at one moment. `t` is in milliseconds since the epoch, `p` from 0 to 1. */
export const pricePointSchema = z
  .object({ t: z.number().int().nonnegative(), p: z.number().min(0).max(1) })
  .strict()

/** The prices of one outcome over a range, oldest first. Already thinned to what a chart draws. */
export const priceSeriesSchema = z
  .object({ name: z.string(), points: z.array(pricePointSchema) })
  .strict()

export const priceHistorySchema = z
  .object({
    conditionId: conditionIdSchema,
    range: priceRangeSchema,
    /** One for every outcome of the market, in the market's order. Empty when nothing traded. */
    outcomes: z.array(priceSeriesSchema)
  })
  .strict()
export type PriceHistory = z.infer<typeof priceHistorySchema>

/**
 * A Polymarket wallet address: what positions are read by. Exactly `0x` and forty hexadecimal
 * characters, kept in lower case. Whale only ever reads what such a wallet holds.
 */
export const walletAddressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'not a wallet address')
  .transform((value) => value.toLowerCase())

/** One thing a wallet holds: shares of one outcome of one market. Nothing here can move it. */
export const positionSchema = z
  .object({
    conditionId: conditionIdSchema,
    marketTitle: z.string().min(1),
    outcome: z.string().min(1),
    /** Shares held now. */
    size: z.number().nonnegative(),
    /** What was paid per share, or null when Polymarket reports none (a position that was not bought). */
    avgPrice: z.number().min(0).max(1).nullable(),
    currentPrice: z.number().min(0).max(1),
    /** What the holding is worth now, in USDC. */
    value: z.number(),
    /** What was paid for it, in USDC. */
    cost: z.number(),
    /** How much it has gained or lost, in USDC, and as a share of what was paid (null when nothing was). */
    pnl: z.number(),
    percentPnl: z.number().nullable(),
    /** The market has settled and the winnings can be paid out. */
    redeemable: z.boolean()
  })
  .strict()

/** What the wallet being watched holds. No wallet, nothing to list. */
export const positionsSchema = z
  .object({ address: walletAddressSchema.nullable(), positions: z.array(positionSchema) })
  .strict()
export type Position = z.infer<typeof positionSchema>
export type Positions = z.infer<typeof positionsSchema>
export type PriceSeries = z.infer<typeof priceSeriesSchema>
export type PricePoint = z.infer<typeof pricePointSchema>
