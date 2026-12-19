import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PriceHistory } from '@whale/contracts'
import './i18n'
import { PriceCharts } from './PriceCharts'

const FIRST = `0x${'a'.repeat(64)}`
const points = [
  { t: new Date(2026, 11, 12, 12).getTime(), p: 0.125 },
  { t: new Date(2026, 11, 14, 12).getTime(), p: 0.115 },
  { t: new Date(2026, 11, 16, 12).getTime(), p: 0.105 }
]
const history: PriceHistory = {
  conditionId: FIRST,
  range: '1w',
  outcomes: [
    { name: 'Yes', points },
    { name: 'No', points: points.map((point) => ({ ...point, p: 1 - point.p })) }
  ]
}
const noop = () => undefined

const view = (over: Partial<Parameters<typeof PriceCharts>[0]> = {}) =>
  renderToStaticMarkup(
    <PriceCharts
      history={history}
      loading={false}
      failed={false}
      range="1w"
      onRange={noop}
      onRetry={noop}
      {...over}
    />
  )

describe('price charts', () => {
  it('draws one chart per outcome, with its latest price at the end of its line', () => {
    const html = view()
    expect(html.match(/class="chart"/g)).toHaveLength(2)
    expect(html.match(/<path class="line" d="M/g)).toHaveLength(2)
    // The latest price of each outcome, and the high and the low of the range.
    expect(html).toContain('10.5¢')
    expect(html).toContain('89.5¢')
    expect(html).toContain('High 12.5¢ · Low 10.5¢')
    expect(html).toContain('High 89.5¢ · Low 87.5¢')
    // Every outcome is read at the same moment.
    expect(html).toContain('Dec 16, 12:00')
    // The ends of the time axis.
    expect(html).toContain('Dec 12')
  })

  it('is read at the latest moment when nothing is hovered', () => {
    const html = view()
    expect(html).toMatch(/<time dateTime="[^"]+">Dec 16, 12:00<\/time>/)
    expect(html).not.toContain('crosshair')
  })

  it('has no link and no image, and shows an outcome name as text', () => {
    const html = view({
      history: { ...history, outcomes: [{ name: '<img src=x onerror=alert(1)>', points }] }
    })
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toMatch(/<(a|img)\b/)
    expect(html).not.toContain('href=')
  })

  it('keeps what was drawn, faded, while another range is read', () => {
    const html = view({ loading: true, range: '1m' })
    expect(html).toContain('data-loading="true"')
    expect(html).toMatch(/<path class="line" d="M/)
  })

  it('says when nothing traded in the range', () => {
    const html = view({
      history: { ...history, outcomes: [{ name: 'Yes', points: [] }] }
    })
    expect(html).toContain('No trades in this range')
    expect(html).not.toContain('<path class="line"')
  })

  it('says when the prices are still being read, and offers to try again when they were not', () => {
    expect(view({ history: null, loading: true })).toContain('Loading prices')
    const failed = view({ history: null, failed: true })
    expect(failed).toContain('The prices could not be read')
    expect(failed).toContain('Try again')
  })

  it('names the range that is selected', () => {
    const html = view({ range: 'all' })
    expect(html).toMatch(/aria-pressed="true"[^>]*>All<\/button>/)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
  })
})
