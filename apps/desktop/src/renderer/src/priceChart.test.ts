import { describe, expect, it } from 'vitest'
import type { PricePoint } from '@whale/contracts'
import { chartGeometry, nearestIndex, priceDomain, summarize, timeline } from './priceChart'

const at = (minute: number, p: number): PricePoint => ({ t: minute * 60_000, p })
const week = { start: 0, end: 60 * 60_000 }

describe('priceDomain', () => {
  it('is the whole scale from 0 to 1 when nothing is known', () => {
    expect(priceDomain([])).toEqual({ from: 0, to: 1, ticks: [0, 0.25, 0.5, 0.75, 1] })
  })

  it('shows a market whose price moved widely on the whole scale', () => {
    expect(priceDomain([at(0, 0.02), at(30, 0.7), at(60, 0.98)])).toEqual({
      from: 0,
      to: 1,
      ticks: [0, 0.25, 0.5, 0.75, 1]
    })
  })

  it('comes close to a long shot, but is never less than ten cents wide', () => {
    // Between 1.05 and 1.25 cents: a tenth of the scale, starting at zero, in clean steps.
    expect(priceDomain([at(0, 0.0105), at(60, 0.0125)])).toEqual({
      from: 0,
      to: 0.1,
      ticks: [0, 0.05, 0.1]
    })
  })

  it('comes close to a near certainty without going past one', () => {
    const domain = priceDomain([at(0, 0.885), at(60, 0.915)])
    expect(domain.from).toBeGreaterThanOrEqual(0.75)
    expect(domain.to).toBe(1)
    expect(domain.to - domain.from).toBeGreaterThanOrEqual(0.1)
  })

  it('gives a price that never moved a window to sit in the middle of', () => {
    expect(priceDomain([at(0, 0.5), at(60, 0.5)])).toEqual({
      from: 0.4,
      to: 0.6,
      ticks: [0.4, 0.45, 0.5, 0.55, 0.6]
    })
  })

  it('always has clean ticks that cover the range, five at most', () => {
    for (const points of [
      [at(0, 0.0085), at(60, 0.23)],
      [at(0, 0.33), at(60, 0.37)],
      [at(0, 0.99), at(60, 1)],
      [at(0, 0), at(60, 0.01)]
    ]) {
      const { from, to, ticks } = priceDomain(points)
      expect(ticks[0]).toBe(from)
      expect(ticks.at(-1)).toBe(to)
      expect(ticks.length).toBeLessThanOrEqual(5)
      expect(ticks.length).toBeGreaterThanOrEqual(3)
      for (const tick of ticks) {
        // Clean: at most two decimal digits in cents.
        expect(Math.round(tick * 1000)).toBe(Math.round(tick * 100) * 10)
      }
    }
  })
})

describe('chartGeometry', () => {
  const frame = { width: 280, height: 120 }
  const domain = { from: 0, to: 0.5, ticks: [0, 0.25, 0.5] }

  it('puts the first point at the left edge of the plot and the last at the right', () => {
    const chart = chartGeometry([at(0, 0), at(60, 0.5)], week, domain, frame)
    expect(chart.first).toEqual({ x: chart.plot.x, y: chart.plot.y + chart.plot.height })
    expect(chart.last).toEqual({ x: chart.plot.x + chart.plot.width, y: chart.plot.y })
  })

  it('draws the line through every point, and the area down to the bottom', () => {
    const chart = chartGeometry([at(0, 0.1), at(30, 0.3), at(60, 0.2)], week, domain, frame)
    const y = (p: number) =>
      chart.plot.y + chart.plot.height * (1 - (p - domain.from) / (domain.to - domain.from))
    expect(chart.line).toBe(
      `M${chart.plot.x},${y(0.1)}L${chart.plot.x + chart.plot.width / 2},${y(0.3)}L${chart.plot.x + chart.plot.width},${y(0.2)}`
    )
    const bottom = chart.plot.y + chart.plot.height
    expect(chart.area.startsWith(`M${chart.plot.x},${bottom}L${chart.plot.x},${y(0.1)}`)).toBe(true)
    expect(chart.area.endsWith(`L${chart.plot.x + chart.plot.width},${bottom}Z`)).toBe(true)
  })

  it('has no line to draw from one point, but still says where it is', () => {
    const chart = chartGeometry([at(30, 0.25)], week, domain, frame)
    expect(chart.line).toBe('')
    expect(chart.area).toBe('')
    expect(chart.last).not.toBeNull()
  })

  it('lays a single moment out across the plot instead of dividing by zero', () => {
    const chart = chartGeometry(
      [at(5, 0.25), at(5, 0.4)],
      { start: 300_000, end: 300_000 },
      domain,
      frame
    )
    expect(Number.isFinite(chart.last?.x)).toBe(true)
    expect(Number.isFinite(chart.last?.y)).toBe(true)
  })

  it('places the gridlines where their prices are', () => {
    const chart = chartGeometry([], week, domain, frame)
    expect(chart.ticks.map((tick) => tick.p)).toEqual([0, 0.25, 0.5])
    expect(chart.ticks[0]?.y).toBe(chart.plot.y + chart.plot.height)
    expect(chart.ticks.at(-1)?.y).toBe(chart.plot.y)
  })

  it('keeps room on the right for the latest price and on the left for the scale', () => {
    const { plot } = chartGeometry([], week, domain, frame)
    expect(plot.x).toBeGreaterThan(20)
    expect(plot.x + plot.width).toBeLessThan(frame.width - 30)
    expect(plot.y + plot.height).toBeLessThan(frame.height - 10)
  })
})

describe('nearestIndex', () => {
  const points = [at(0, 0.1), at(10, 0.2), at(20, 0.3)]

  it('finds the point closest in time', () => {
    expect(nearestIndex(points, 0)).toBe(0)
    expect(nearestIndex(points, 12 * 60_000)).toBe(1)
    expect(nearestIndex(points, 16 * 60_000)).toBe(2)
    expect(nearestIndex(points, -5)).toBe(0)
    expect(nearestIndex(points, 99 * 60_000)).toBe(2)
  })

  it('has nothing to find in an empty series', () => {
    expect(nearestIndex([], 10)).toBeNull()
  })
})

describe('timeline', () => {
  it('merges the moments of every outcome, once each, in order', () => {
    expect(
      timeline([
        [at(0, 0.1), at(20, 0.2)],
        [at(10, 0.9), at(20, 0.8), at(30, 0.7)]
      ]).map((t) => t / 60_000)
    ).toEqual([0, 10, 20, 30])
  })
})

describe('summarize', () => {
  it('names the first and the last price and the high and the low', () => {
    expect(summarize([at(0, 0.4), at(10, 0.7), at(20, 0.2), at(30, 0.5)])).toEqual({
      first: 0.4,
      last: 0.5,
      high: 0.7,
      low: 0.2
    })
    expect(summarize([])).toBeNull()
  })
})
