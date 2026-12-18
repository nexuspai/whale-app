import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@whale/contracts'
import { createTurnProjector } from './projector'

function record(messages: unknown[]) {
  const events: SessionEvent[] = []
  let n = 0
  const projector = createTurnProjector(
    (event) => events.push(event),
    () => `t1:${++n}`
  )
  for (const message of messages) {
    projector.handle(message)
  }
  return { events, outcome: projector.outcome() }
}

describe('createTurnProjector', () => {
  it('streams text, then replaces it with the completed text', () => {
    const { events } = record([
      {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } }
      },
      {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: ' there' } }
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello there.' }] } }
    ])
    expect(events).toEqual([
      { type: 'message.text-delta', blockId: 't1:1', text: 'Hello' },
      { type: 'message.text-delta', blockId: 't1:1', text: ' there' },
      { type: 'message.text', blockId: 't1:1', text: 'Hello there.' }
    ])
  })

  it('keeps text, tool calls and tool results in order across several assistant messages', () => {
    const { events } = record([
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Let me look.' },
            {
              type: 'tool_use',
              id: 'tu_1',
              name: 'mcp__whale__search_markets',
              input: { query: 'NBA' }
            }
          ]
        }
      },
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu_1', content: [{ type: 'text', text: 'ok' }] }
          ]
        }
      },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done' }] } }
    ])
    expect(events).toEqual([
      { type: 'message.text', blockId: 't1:1', text: 'Let me look.' },
      {
        type: 'tool.call',
        blockId: 't1:2',
        toolUseId: 'tu_1',
        name: 'mcp__whale__search_markets',
        inputSummary: '{"query":"NBA"}'
      },
      { type: 'tool.result', toolUseId: 'tu_1', summary: 'ok', isError: false },
      { type: 'message.text', blockId: 't1:3', text: 'Done' }
    ])
  })

  it('marks failed tool results and caps their size', () => {
    const { events } = record([
      {
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu_9', content: 'x'.repeat(5000), is_error: true }
          ]
        }
      }
    ])
    expect(events[0]).toMatchObject({ type: 'tool.result', toolUseId: 'tu_9', isError: true })
    expect((events[0] as { summary: string }).summary).toHaveLength(1500)
  })

  it('captures the session id, cost and error flag from the result', () => {
    const { outcome } = record([
      { type: 'system', subtype: 'init', session_id: 'sess_1' },
      {
        type: 'result',
        subtype: 'success',
        session_id: 'sess_1',
        total_cost_usd: 0.0123,
        is_error: false
      }
    ])
    expect(outcome).toEqual({ sessionId: 'sess_1', costUsd: 0.0123, isError: false })
  })

  it('survives messages it does not understand', () => {
    const { events, outcome } = record([
      null,
      42,
      { type: 'stream_event', event: {} },
      { type: 'whatever' }
    ])
    expect(events).toEqual([])
    expect(outcome).toEqual({ sessionId: null, costUsd: null, isError: false })
  })
})

describe('createTurnProjector failures', () => {
  it('keeps what the SDK said about a failed turn', () => {
    const { outcome } = record([
      {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        session_id: 's',
        total_cost_usd: 0,
        errors: ['boom'],
        startup_failure_reason: 'cli_version_too_old'
      }
    ])
    expect(outcome.failure).toEqual({
      subtype: 'error_during_execution',
      startupFailureReason: 'cli_version_too_old',
      text: 'boom'
    })
  })
})
