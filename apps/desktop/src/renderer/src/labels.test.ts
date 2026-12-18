import { describe, expect, it } from 'vitest'
import { approvalBody, displayToolName } from './labels'

describe('displayToolName', () => {
  it('shows Whale’s own tools without the MCP prefix', () => {
    expect(displayToolName('mcp__whale__search_markets')).toBe('search_markets')
    expect(displayToolName('mcp__whale__show_market_link')).toBe('show_market_link')
  })

  it('leaves every other tool name as it is', () => {
    expect(displayToolName('Bash')).toBe('Bash')
    expect(displayToolName('mcp__other__thing')).toBe('mcp__other__thing')
    expect(displayToolName('mcp__whale__')).toBe('')
  })
})

describe('approvalBody', () => {
  it('drops the tool name that the card already shows as its title', () => {
    expect(approvalBody('Bash', 'Bash: rm -rf ./build (in /tmp/project)')).toBe(
      'rm -rf ./build (in /tmp/project)'
    )
  })

  it('keeps a summary that does not start with the tool name', () => {
    expect(approvalBody('Bash', 'Bashful: something else')).toBe('Bashful: something else')
    expect(approvalBody('Bash', '')).toBe('')
    expect(approvalBody('Bash', 'Bash:')).toBe('Bash:')
  })
})
