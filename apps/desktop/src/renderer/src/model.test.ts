import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@whale/contracts'
import { applyEvent, itemReducer, restoreItems } from './model'

const run = (...events: SessionEvent[]) => events.reduce(applyEvent, [])

describe('applyEvent', () => {
  it('accumulates text deltas and finalises them with the completed text', () => {
    expect(
      run(
        { type: 'message.text-delta', blockId: 'b1', text: 'Hel' },
        { type: 'message.text-delta', blockId: 'b1', text: 'lo' },
        { type: 'message.text', blockId: 'b1', text: 'Hello.' }
      )
    ).toEqual([{ kind: 'text', id: 'b1', text: 'Hello.', streaming: false }])
  })

  it('shows a completed text block even when no deltas arrived', () => {
    expect(run({ type: 'message.text', blockId: 'b1', text: 'Done' })).toEqual([
      { kind: 'text', id: 'b1', text: 'Done', streaming: false }
    ])
  })

  it('keeps separate text blocks apart', () => {
    expect(
      run(
        { type: 'message.text', blockId: 'b1', text: 'First' },
        { type: 'message.text-delta', blockId: 'b2', text: 'Second' }
      )
    ).toEqual([
      { kind: 'text', id: 'b1', text: 'First', streaming: false },
      { kind: 'text', id: 'b2', text: 'Second', streaming: true }
    ])
  })

  it('attaches a tool result to its tool call', () => {
    expect(
      run(
        {
          type: 'tool.call',
          blockId: 'b1',
          toolUseId: 'tu1',
          name: 'mcp__whale__search_markets',
          inputSummary: '{"query":"NBA"}'
        },
        { type: 'tool.result', toolUseId: 'tu1', summary: '[]', isError: false }
      )
    ).toEqual([
      {
        kind: 'tool',
        id: 'b1',
        toolUseId: 'tu1',
        name: 'mcp__whale__search_markets',
        inputSummary: '{"query":"NBA"}',
        result: '[]',
        isError: false
      }
    ])
  })

  it('shows a link card once per link', () => {
    const link = {
      linkId: 'lnk_1',
      conditionId: `0x${'a'.repeat(64)}`,
      eventSlug: 'nba',
      title: 'NBA',
      url: 'https://polymarket.com/event/nba'
    }
    expect(run({ type: 'link.ready', link }, { type: 'link.ready', link })).toEqual([
      { kind: 'link', id: 'lnk_1', linkId: 'lnk_1', title: 'NBA' }
    ])
  })

  it('records the decision on its approval card', () => {
    expect(
      run(
        { type: 'approval.required', approvalId: 'apr1', toolName: 'Bash', summary: 'Bash: ls' },
        { type: 'approval.resolved', approvalId: 'apr1', decision: 'deny' }
      )
    ).toEqual([
      {
        kind: 'approval',
        id: 'apr1',
        approvalId: 'apr1',
        toolName: 'Bash',
        summary: 'Bash: ls',
        decision: 'deny'
      }
    ])
  })

  it('ignores events that carry no conversation content', () => {
    expect(
      run(
        { type: 'session.status', status: 'running' },
        { type: 'turn.completed', costUsd: 0.1, isError: false }
      )
    ).toEqual([])
  })

  it('never mutates the previous list', () => {
    const before = run({ type: 'message.text', blockId: 'b1', text: 'a' })
    const after = applyEvent(before, { type: 'message.text-delta', blockId: 'b2', text: 'b' })
    expect(before).toHaveLength(1)
    expect(after).toHaveLength(2)
  })
})

describe('journal restore', () => {
  const journal: SessionEvent[] = [
    { type: 'user.message', blockId: 't1:user', text: 'Any NBA markets?' },
    { type: 'message.text', blockId: 't1:1', text: 'Here is one.' },
    {
      type: 'tool.call',
      blockId: 't1:2',
      toolUseId: 'tu1',
      name: 'mcp__whale__search_markets',
      inputSummary: '{}'
    },
    { type: 'tool.result', toolUseId: 'tu1', summary: '[]', isError: false },
    { type: 'link.ready', link: { linkId: 'lnk_1', title: 'NBA' } },
    { type: 'approval.required', approvalId: 'apr1', toolName: 'Bash', summary: 'Bash: ls' },
    { type: 'approval.resolved', approvalId: 'apr1', decision: 'deny' },
    { type: 'turn.completed', costUsd: 0.01, isError: false }
  ]

  it('turns a stored transcript into the same items as the live events did', () => {
    expect(restoreItems(journal)).toEqual([
      { kind: 'user', id: 't1:user', text: 'Any NBA markets?' },
      { kind: 'text', id: 't1:1', text: 'Here is one.', streaming: false },
      {
        kind: 'tool',
        id: 't1:2',
        toolUseId: 'tu1',
        name: 'mcp__whale__search_markets',
        inputSummary: '{}',
        result: '[]',
        isError: false
      },
      { kind: 'link', id: 'lnk_1', linkId: 'lnk_1', title: 'NBA' },
      {
        kind: 'approval',
        id: 'apr1',
        approvalId: 'apr1',
        toolName: 'Bash',
        summary: 'Bash: ls',
        decision: 'deny'
      }
    ])
  })

  it('replaying the same events twice adds nothing', () => {
    const once = restoreItems(journal)
    expect(restoreItems([...journal, ...journal])).toEqual(once)
  })

  it('shows a user message from core once', () => {
    const restored = restoreItems(journal)
    expect(
      applyEvent(restored, { type: 'user.message', blockId: 't1:user', text: 'Any NBA markets?' })
    ).toBe(restored)
  })

  it('restores through the reducer', () => {
    expect(itemReducer([], { type: 'restore', events: journal })).toEqual(restoreItems(journal))
  })
})
