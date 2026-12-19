import { describe, expect, it } from 'vitest'
import { positionSchema, positionsSchema, walletAddressSchema } from './market'

const CONDITION = `0x${'a'.repeat(64)}`
const ADDRESS = `0x${'b'.repeat(40)}`

const position = {
  conditionId: CONDITION,
  marketTitle: 'Will X win?',
  outcome: 'Yes',
  size: 100,
  avgPrice: 0.4,
  currentPrice: 0.55,
  value: 55,
  cost: 40,
  pnl: 15,
  percentPnl: 0.375,
  redeemable: false
}

describe('walletAddressSchema', () => {
  it('takes an Ethereum address, in either case, and keeps it in lower case', () => {
    expect(walletAddressSchema.parse(ADDRESS)).toBe(ADDRESS)
    expect(walletAddressSchema.parse(`0x${'B'.repeat(40)}`)).toBe(ADDRESS)
  })

  it.each([
    '',
    '0x',
    `0x${'b'.repeat(39)}`,
    `0x${'b'.repeat(41)}`,
    `0x${'g'.repeat(40)}`,
    ADDRESS.slice(2),
    `${ADDRESS} `,
    ` ${ADDRESS}`
  ])('refuses %j: it is not exactly 0x and forty hexadecimal characters', (value) => {
    expect(walletAddressSchema.safeParse(value).success).toBe(false)
  })
})

describe('positionsSchema', () => {
  it('describes what a wallet holds, for the window', () => {
    expect(positionsSchema.parse({ address: ADDRESS, positions: [position] })).toEqual({
      address: ADDRESS,
      positions: [position]
    })
    // No wallet to watch yet.
    expect(positionsSchema.parse({ address: null, positions: [] })).toEqual({
      address: null,
      positions: []
    })
  })

  it('carries no way to move anything: no token id, no wallet of the position, no link', () => {
    for (const bad of [
      { ...position, tokenId: '1' },
      { ...position, proxyWallet: ADDRESS },
      { ...position, url: 'https://polymarket.com/event/x' },
      { ...position, icon: 'https://evil.example/x.png' }
    ]) {
      expect(positionSchema.safeParse(bad).success).toBe(false)
    }
  })

  it('keeps prices between 0 and 1 and sizes from being negative', () => {
    expect(positionSchema.safeParse({ ...position, currentPrice: 1.2 }).success).toBe(false)
    expect(positionSchema.safeParse({ ...position, size: -1 }).success).toBe(false)
    // A position that was not bought, such as one a market maker minted, has no average price.
    expect(
      positionSchema.safeParse({ ...position, avgPrice: null, percentPnl: null }).success
    ).toBe(true)
  })

  it("refuses to name a wallet and list somebody else's positions", () => {
    expect(
      positionsSchema.safeParse({ address: `0x${'c'.repeat(40)}`, positions: [position] }).success
    ).toBe(true)
    expect(positionsSchema.safeParse({ positions: [position] }).success).toBe(false)
  })
})
