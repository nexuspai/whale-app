import { buildEventUrl, isValidEventSlug, type MarketLink } from '@whale/contracts'
import { createHash } from 'node:crypto'

/**
 * Every Polymarket link Whale can show. A link exists only after core has fetched the
 * market from Polymarket's own API, so every event slug here came from Polymarket.
 */
export class LinkRegistry {
  private readonly byId = new Map<string, MarketLink>()

  /** Registers a market core has fetched and returns its link. Throws if the slug is unusable. */
  remember(input: { conditionId: string; eventSlug: string; title: string }): MarketLink {
    if (!isValidEventSlug(input.eventSlug)) {
      throw new RangeError('market has no usable event slug')
    }
    const linkId = LinkRegistry.idFor(input.conditionId, input.eventSlug)
    const existing = this.byId.get(linkId)
    if (existing) {
      return existing
    }
    const link: MarketLink = {
      linkId,
      conditionId: input.conditionId,
      eventSlug: input.eventSlug,
      title: input.title,
      url: buildEventUrl(input.eventSlug)
    }
    this.byId.set(linkId, link)
    return link
  }

  get(linkId: string): MarketLink | undefined {
    return this.byId.get(linkId)
  }

  private static idFor(conditionId: string, eventSlug: string): string {
    return `lnk_${createHash('sha256').update(`${conditionId}:${eventSlug}`).digest('hex').slice(0, 16)}`
  }
}
