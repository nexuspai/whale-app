import { describe, expect, it } from 'vitest'
import { buildEventUrl, isPolymarketEventUrl, isValidEventSlug, resolveLinkTarget } from './link'

describe('isValidEventSlug', () => {
  it.each([
    ['nba-2027-champion', true],
    ['will-x-happen-2026-12-14', true],
    ['a', true],
    ['', false],
    ['-leading', false],
    ['trailing-', false],
    ['double--hyphen', false],
    ['UPPERCASE', false],
    ['under_score', false],
    ['dot.slug', false],
    ['slash/slug', false],
    ['space slug', false],
    ['../etc', false],
    ['x'.repeat(201), false]
  ])('%j -> %s', (slug, expected) => {
    expect(isValidEventSlug(slug)).toBe(expected)
  })
})

describe('buildEventUrl', () => {
  it('builds an https URL on the Polymarket host from a valid slug', () => {
    expect(buildEventUrl('nba-2027-champion')).toBe(
      'https://polymarket.com/event/nba-2027-champion'
    )
  })

  it.each(['', 'UPPER', 'a/b', 'a b', '-x', 'x-', 'https://evil.com'])('refuses %j', (slug) => {
    expect(() => buildEventUrl(slug)).toThrow(RangeError)
  })
})

describe('isPolymarketEventUrl', () => {
  it('accepts an exact event URL', () => {
    expect(isPolymarketEventUrl('https://polymarket.com/event/nba-2027-champion')).toBe(true)
  })

  it.each([
    'http://polymarket.com/event/x',
    'https://www.polymarket.com/event/x',
    'https://polymarket.com.evil.com/event/x',
    'https://evil.com/polymarket.com/event/x',
    'https://polymarket.com@evil.com/event/x',
    'https://user@polymarket.com/event/x',
    'https://polymarket.com:8443/event/x',
    'https://polymarket.com/event/x?ref=abc',
    'https://polymarket.com/event/x#y',
    'https://polymarket.com/event/x/',
    'https://polymarket.com/event/../settings',
    'https://polymarket.com/event/',
    'https://polymarket.com/market/x',
    'https://polymarket.com/',
    'https://polymarket.com/event/UPPER',
    'https://polymarket.com/event/a%2Fb',
    'https://polymarket.com/event/js:alert(1)',
    'javascript:alert(1)',
    'file:///event/x',
    ' https://polymarket.com/event/x',
    'https://polymarket.com./event/x',
    'not a url'
  ])('refuses %j', (value) => {
    expect(isPolymarketEventUrl(value)).toBe(false)
  })

  it('refuses input that is not a string', () => {
    expect(isPolymarketEventUrl(null as unknown as string)).toBe(false)
    expect(isPolymarketEventUrl(undefined as unknown as string)).toBe(false)
    expect(
      isPolymarketEventUrl({
        toString: () => 'https://polymarket.com/event/x'
      } as unknown as string)
    ).toBe(false)
  })
})

describe('resolveLinkTarget', () => {
  const link = {
    linkId: 'lnk_abc',
    conditionId: `0x${'a'.repeat(64)}`,
    eventSlug: 'nba-2027-champion',
    title: 'NBA: 2027 Champion',
    url: 'https://polymarket.com/event/nba-2027-champion'
  }

  it('returns the URL of a well-formed link', () => {
    expect(resolveLinkTarget(link)).toBe('https://polymarket.com/event/nba-2027-champion')
  })

  it.each([
    { ...link, url: 'https://evil.example/event/nba-2027-champion' },
    { ...link, url: 'https://polymarket.com.evil.example/event/x' },
    { ...link, eventSlug: 'other-event' },
    {
      ...link,
      eventSlug: 'nba-2027-champion',
      url: 'https://polymarket.com/event/nba-2027-champion/'
    },
    { ...link, conditionId: 'nope' },
    { ...link, extra: true }
  ])('refuses a link that is not exactly what Whale builds: %j', (candidate) => {
    expect(resolveLinkTarget(candidate as never)).toBeNull()
  })

  it('refuses input that is not a link object', () => {
    expect(resolveLinkTarget(null as never)).toBeNull()
    expect(resolveLinkTarget('https://polymarket.com/event/nba-2027-champion' as never)).toBeNull()
  })
})
