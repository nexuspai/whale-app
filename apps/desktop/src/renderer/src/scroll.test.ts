import { describe, expect, it } from 'vitest'
import { isNearBottom } from './scroll'

describe('isNearBottom', () => {
  it('is true when the end of the content is in view', () => {
    expect(isNearBottom({ scrollTop: 300, scrollHeight: 1000, clientHeight: 700 })).toBe(true)
  })

  it('is true when the content fits without scrolling', () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 400, clientHeight: 700 })).toBe(true)
  })

  it('is false while the reader has scrolled up into the transcript', () => {
    expect(isNearBottom({ scrollTop: 100, scrollHeight: 1000, clientHeight: 700 })).toBe(false)
  })

  it('allows a little slack so a partly hidden last line still counts', () => {
    expect(isNearBottom({ scrollTop: 280, scrollHeight: 1000, clientHeight: 700 })).toBe(true)
    expect(isNearBottom({ scrollTop: 240, scrollHeight: 1000, clientHeight: 700 }, 0)).toBe(false)
  })

  it('is false when the page is at the top of a long transcript', () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 5000, clientHeight: 700 })).toBe(false)
  })
})
