import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SafeMarkdown } from './markdown'

const render = (text: string) => renderToStaticMarkup(<SafeMarkdown text={text} />)

describe('SafeMarkdown', () => {
  it('renders formatting and tables', () => {
    const html = render('**Yes** at 0.42\n\n| Outcome | Price |\n|---|---|\n| Yes | 0.42 |')
    expect(html).toContain('<strong>Yes</strong>')
    expect(html).toContain('<table>')
    expect(html).toContain('<td>0.42</td>')
  })

  it.each([
    '[Polymarket](https://polymarket.com/event/nba-2027-champion)',
    '[evil](https://evil.example/phish)',
    '<https://evil.example/auto>',
    'Visit https://evil.example/bare now',
    '[x](javascript:alert(1))',
    '[ref][1]\n\n[1]: https://evil.example/ref'
  ])('never produces a clickable link: %s', (text) => {
    const html = render(text)
    expect(html).not.toMatch(/<a[\s>]/)
    expect(html).not.toContain('href=')
  })

  it('shows the text of a link without its target', () => {
    const html = render('[the market](https://evil.example/phish)')
    expect(html).toContain('the market')
    expect(html).not.toContain('evil.example')
  })

  it.each(['![chart](https://evil.example/p.png)', '<img src="https://evil.example/p.png">'])(
    'never loads an image: %s',
    (text) => {
      const html = render(text)
      expect(html).not.toMatch(/<img[\s>]/)
      expect(html).not.toContain('src=')
    }
  )

  it.each([
    '<a href="https://evil.example">click</a>',
    '<script>alert(1)</script>',
    '<iframe src="https://evil.example"></iframe>',
    '<button onclick="alert(1)">x</button>',
    '<form action="https://evil.example"><input></form>'
  ])('drops raw HTML: %s', (text) => {
    const html = render(text)
    expect(html).not.toMatch(/<(a|script|iframe|button|form|input)[\s>]/)
    expect(html).not.toContain('onclick')
  })
})
