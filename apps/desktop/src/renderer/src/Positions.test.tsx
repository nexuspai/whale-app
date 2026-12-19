import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Position } from '@whale/contracts'
import './i18n'
import { PositionTable, Positions, isWalletAddress, summarizePositions } from './Positions'

const ADDRESS = `0x${'b'.repeat(40)}`
const noop = async () => undefined

function position(over: Partial<Position> = {}): Position {
  return {
    conditionId: `0x${'a'.repeat(64)}`,
    marketTitle: 'Will the example market settle in time?',
    outcome: 'Yes',
    size: 120.5,
    avgPrice: 0.4,
    currentPrice: 0.55,
    value: 66.28,
    cost: 48.2,
    pnl: 18.08,
    percentPnl: 0.375,
    redeemable: false,
    ...over
  }
}

describe('isWalletAddress', () => {
  it('takes exactly 0x and forty hexadecimal characters', () => {
    expect(isWalletAddress(ADDRESS)).toBe(true)
    expect(isWalletAddress(`  0x${'B'.repeat(40)}  `)).toBe(true)
    // The 0x is written with a small x, as everywhere in Ethereum.
    expect(isWalletAddress(`0X${'B'.repeat(40)}`)).toBe(false)
    for (const bad of ['', '0x', `${ADDRESS}0`, 'nexuspai', `0x${'g'.repeat(40)}`]) {
      expect(isWalletAddress(bad)).toBe(false)
    }
  })
})

describe('summarizePositions', () => {
  it('adds up what the holdings are worth and what they have gained or lost', () => {
    expect(
      summarizePositions([position(), position({ pnl: -5.5, value: 20 }), position({ pnl: 0 })])
    ).toEqual({ value: 66.28 + 20 + 66.28, pnl: 18.08 - 5.5 })
    expect(summarizePositions([])).toEqual({ value: 0, pnl: 0 })
  })
})

describe('Positions view', () => {
  it('asks for a wallet address while none is watched', () => {
    const html = renderToStaticMarkup(<Positions address={null} active onAddress={noop} />)
    expect(html).toContain('Your positions on Polymarket')
    expect(html).toContain('Wallet address')
    expect(html).toContain('type="submit"')
    expect(html).not.toMatch(/<(a|img)\b/)
  })

  it('says it is reading while nothing has come back yet', () => {
    const html = renderToStaticMarkup(<Positions address={ADDRESS} active onAddress={noop} />)
    expect(html).toContain('Reading positions')
    expect(html).toContain(ADDRESS)
  })

  it('is kept but out of the way while another view is in front', () => {
    const html = renderToStaticMarkup(<Positions address={null} active={false} onAddress={noop} />)
    expect(html).toContain('hidden=""')
  })
})

describe('PositionTable', () => {
  it('shows each holding with its prices, its worth and its gain or loss', () => {
    const html = renderToStaticMarkup(
      <PositionTable
        positions={[
          position(),
          position({
            conditionId: `0x${'c'.repeat(64)}`,
            outcome: 'No',
            avgPrice: null,
            percentPnl: null,
            pnl: -12.5,
            redeemable: true
          })
        ]}
        onOpen={noop}
      />
    )
    expect(html).toContain('Will the example market settle in time?')
    expect(html).toContain('40¢')
    expect(html).toContain('55¢')
    expect(html).toContain('$66.28')
    expect(html).toContain('+$18.08')
    expect(html).toContain('37.5%')
    expect(html).toContain('−$12.50')
    expect(html).toContain('not bought')
    expect(html).toContain('Won, ready to redeem')
    // A gain and a loss are told apart by the number itself, not only by colour.
    expect(html).toMatch(/data-direction="up">\+\$18\.08/)
    expect(html).toMatch(/data-direction="down">−\$12\.50/)
  })

  it('offers the market page only for a holding that is still open', () => {
    const html = renderToStaticMarkup(
      <PositionTable positions={[position(), position({ redeemable: true })]} onOpen={noop} />
    )
    expect(html.match(/data-action="open"/g)).toHaveLength(1)
  })

  it('shows a title as text, whatever markup it contains, and has no link or image', () => {
    const html = renderToStaticMarkup(
      <PositionTable
        positions={[
          position({ marketTitle: '<img src=x onerror=alert(1)>', outcome: '<a href=x>y</a>' })
        ]}
        onOpen={noop}
      />
    )
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&lt;a href=x&gt;y&lt;/a&gt;')
    expect(html).not.toMatch(/<(a|img)\b/)
    // No tag carries an attribute beyond the ones this table sets itself.
    for (const tag of html.match(/<[^>]*>/g) ?? []) {
      const names = (tag.match(/[\w-]+="[^"]*"/g) ?? []).map((attribute) => attribute.split('=')[0])
      expect(
        names.every((name) => ['class', 'type', 'data-action', 'data-direction'].includes(name!))
      ).toBe(true)
    }
  })
})
