import { buildEventUrl, isValidEventSlug, type MarketLink } from '@whale/contracts'
import { createHash } from 'node:crypto'
import type { IssuedLink } from './store'

/**
 * Every Polymarket link Whale can show. A link exists only after core has fetched the
 * market from Polymarket's own API, so every event slug here came from Polymarket.
 */
export class LinkRegistry {
  private readonly byId = new Map<string, MarketLink>()

  /** `onIssue` is told about every new link, so it can be saved for after a restart. */
  constructor(private readonly onIssue: (link: IssuedLink) => void = () => undefined) {}

  /** Registers a market core has fetched and returns its link. Throws if the slug is unusable. */
  remember(input: IssuedLink): MarketLink {
    const link = this.build(input)
    if (this.byId.has(link.linkId)) {
      return this.byId.get(link.linkId)!
    }
    this.byId.set(link.linkId, link)
    this.onIssue({ conditionId: input.conditionId, eventSlug: input.eventSlug, title: input.title })
    return link
  }

  /**
   * Puts back the links issued by an earlier process. Each one is built again from its event
   * slug, so a restored link is exactly as safe as a fresh one; an entry that cannot be built
   * is left out.
   */
  restore(links: readonly IssuedLink[]): void {
    for (const input of links) {
      try {
        this.byId.set(LinkRegistry.idFor(input.conditionId, input.eventSlug), this.build(input))
      } catch {
        // Not a link Whale can build: it is dropped.
      }
    }
  }

  get(linkId: string): MarketLink | undefined {
    return this.byId.get(linkId)
  }

  private build(input: IssuedLink): MarketLink {
    if (!isValidEventSlug(input.eventSlug)) {
      throw new RangeError('market has no usable event slug')
    }
    return {
      linkId: LinkRegistry.idFor(input.conditionId, input.eventSlug),
      conditionId: input.conditionId,
      eventSlug: input.eventSlug,
      title: input.title,
      url: buildEventUrl(input.eventSlug)
    }
  }

  private static idFor(conditionId: string, eventSlug: string): string {
    return `lnk_${createHash('sha256').update(`${conditionId}:${eventSlug}`).digest('hex').slice(0, 16)}`
  }
}
