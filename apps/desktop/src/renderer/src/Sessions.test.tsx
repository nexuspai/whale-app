import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import './i18n'
import { SessionEntries, Sessions } from './Sessions'

const noop = () => undefined

describe('conversations menu', () => {
  it('names its button, offers a new conversation and opens as the browser’s own popover', () => {
    const html = renderToStaticMarkup(<Sessions currentId={null} blocked={false} onShow={noop} />)
    expect(html).toContain('Conversations')
    expect(html).toContain('New conversation')
    // React writes the attribute name in camel case; the page reads it case-insensitively.
    expect(html).toMatch(/popovertarget="sessions-menu"/i)
    expect(html).toContain('popover="auto"')
    expect(html).not.toMatch(/<(a|img)\b/)
  })

  it('does not let a conversation be changed while a turn is running', () => {
    const html = renderToStaticMarkup(<Sessions currentId={null} blocked onShow={noop} />)
    expect(html).toMatch(/<button[^>]*data-action="new"[^>]*disabled/)
  })

  it('lists conversations with their first message, and marks the one on screen', () => {
    const html = renderToStaticMarkup(
      <SessionEntries
        sessions={[
          { id: 'a', title: null, updatedAt: Date.UTC(2027, 6, 1, 12) },
          { id: 'b', title: 'Any NBA markets?', updatedAt: Date.UTC(2027, 6, 2, 12) }
        ]}
        currentId="b"
        blocked={false}
        onPick={noop}
        onClose={noop}
      />
    )
    expect(html).toContain('Empty conversation')
    expect(html).toContain('Any NBA markets?')
    expect(html.match(/aria-current="true"/g)).toHaveLength(1)
    expect(html).toMatch(/data-current="true"[^>]*>[\s\S]*Any NBA markets/)
    expect(html).toContain('Jul 2, 2027')
  })

  it('shows a title as text, whatever markup it contains', () => {
    const html = renderToStaticMarkup(
      <SessionEntries
        sessions={[{ id: 'a', title: '<img src=x onerror=alert(1)>', updatedAt: 0 }]}
        currentId={null}
        blocked={false}
        onPick={noop}
        onClose={noop}
      />
    )
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toMatch(/<(a|img)\b/)
  })

  it('keeps the conversation on screen clickable to close the menu, even during a turn', () => {
    const html = renderToStaticMarkup(
      <SessionEntries
        sessions={[{ id: 'a', title: 'Hi', updatedAt: 0 }]}
        currentId="a"
        blocked
        onPick={noop}
        onClose={noop}
      />
    )
    expect(html).not.toContain('disabled')
  })
})
