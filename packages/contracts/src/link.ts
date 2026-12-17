import { z } from 'zod'
import { conditionIdSchema } from './market'

/** The only host Whale ever opens in a browser on its own initiative. */
export const POLYMARKET_HOST = 'polymarket.com'

/** Lowercase letters and digits separated by single hyphens, as Polymarket event slugs are. */
const EVENT_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const EVENT_PATH_PATTERN = /^\/event\/([a-z0-9]+(?:-[a-z0-9]+)*)$/
const MAX_SLUG_LENGTH = 200

export const marketLinkSchema = z
  .object({
    /** Stable id the UI uses to ask for the link. The UI never passes URLs around. */
    linkId: z.string(),
    conditionId: conditionIdSchema,
    eventSlug: z.string(),
    title: z.string(),
    url: z.string()
  })
  .strict()

export type MarketLink = z.infer<typeof marketLinkSchema>

export function isValidEventSlug(slug: string): boolean {
  return slug.length <= MAX_SLUG_LENGTH && EVENT_SLUG_PATTERN.test(slug)
}

/**
 * Builds the URL of a Polymarket event page. The slug must come from Polymarket's own API
 * for a specific market; it must never come from model output or from text found on a page.
 */
export function buildEventUrl(eventSlug: string): string {
  if (!isValidEventSlug(eventSlug)) {
    throw new RangeError('not a valid Polymarket event slug')
  }
  return `https://${POLYMARKET_HOST}/event/${eventSlug}`
}

/**
 * Decides whether Whale may open a URL in the browser. Only exact `https://polymarket.com/event/<slug>`
 * URLs pass: no other host, scheme, port, credentials, query or fragment.
 */
export function isPolymarketEventUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length > 500 || value !== value.trim()) {
    return false
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  const match = EVENT_PATH_PATTERN.exec(url.pathname)
  return (
    url.protocol === 'https:' &&
    url.host === POLYMARKET_HOST &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    match !== null
  )
}

/**
 * The URL the desktop app may open for a link object that core returned, or null when the
 * object is not exactly what Whale would build. The main process calls this right before
 * handing a URL to the browser, so a tampered or corrupted payload never gets that far.
 */
export function resolveLinkTarget(link: MarketLink): string | null {
  const parsed = marketLinkSchema.safeParse(link)
  if (!parsed.success) {
    return null
  }
  const expected = buildEventUrl(parsed.data.eventSlug)
  return parsed.data.url === expected && isPolymarketEventUrl(expected) ? expected : null
}
