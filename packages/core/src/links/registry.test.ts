import { describe, expect, it } from 'vitest'
import { isPolymarketEventUrl } from '@whale/contracts'
import { LinkRegistry } from './registry'

const market = {
  conditionId: `0x${'a'.repeat(64)}`,
  eventSlug: 'nba-2027-champion',
  title: 'NBA: 2027 Champion'
}

describe('LinkRegistry', () => {
  it('builds the URL itself from the event slug', () => {
    const link = new LinkRegistry().remember(market)
    expect(link.url).toBe('https://polymarket.com/event/nba-2027-champion')
    expect(isPolymarketEventUrl(link.url)).toBe(true)
  })

  it('gives the same market the same id and object', () => {
    const registry = new LinkRegistry()
    expect(registry.remember(market)).toEqual(registry.remember(market))
  })

  it.each(['UPPER', 'a b', 'a/b', '', 'x-', 'javascript:alert(1)'])(
    'refuses the slug %j',
    (eventSlug) => {
      expect(() => new LinkRegistry().remember({ ...market, eventSlug })).toThrow(RangeError)
    }
  )

  it('returns nothing for an id it never issued', () => {
    expect(new LinkRegistry().get('lnk_0000000000000000')).toBeUndefined()
  })
})
