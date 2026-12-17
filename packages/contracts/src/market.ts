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
