import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionEvent } from '@whale/contracts'
import { ApprovalGate } from './approvals'

describe('ApprovalGate', () => {
  let events: SessionEvent[]
  let gate: ApprovalGate

  beforeEach(() => {
    vi.useFakeTimers()
    events = []
    gate = new ApprovalGate(1000)
    gate.bind((event) => events.push(event))
  })
  afterEach(() => vi.useRealTimers())

  it('asks the UI and resolves with the user decision', async () => {
    const pending = gate.request('Bash', { command: 'ls' })
    expect(events).toEqual([
      {
        type: 'approval.required',
        approvalId: expect.any(String),
        toolName: 'Bash',
        summary: 'Bash: ls'
      }
    ])
    const approvalId = (events[0] as { approvalId: string }).approvalId
    expect(gate.respond(approvalId, 'allow')).toBe(true)
    await expect(pending).resolves.toBe('allow')
    expect(events.at(-1)).toEqual({ type: 'approval.resolved', approvalId, decision: 'allow' })
  })

  it('resolves each request exactly once', async () => {
    const pending = gate.request('Bash', { command: 'ls' })
    const approvalId = (events[0] as { approvalId: string }).approvalId
    expect(gate.respond(approvalId, 'deny')).toBe(true)
    expect(gate.respond(approvalId, 'allow')).toBe(false)
    await expect(pending).resolves.toBe('deny')
    expect(events.filter((event) => event.type === 'approval.resolved')).toHaveLength(1)
  })

  it('refuses a request nobody answers before the timeout', async () => {
    const pending = gate.request('WebFetch', { url: 'https://example.com' })
    await vi.advanceTimersByTimeAsync(999)
    expect(gate.size).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toBe('deny')
    expect(gate.size).toBe(0)
  })

  it('refuses everything when the turn is interrupted', async () => {
    const first = gate.request('Bash', { command: 'a' })
    const second = gate.request('Bash', { command: 'b' })
    gate.cancelAll()
    await expect(first).resolves.toBe('deny')
    await expect(second).resolves.toBe('deny')
  })

  it('ignores an unknown or already settled id', () => {
    expect(gate.respond('apr_does_not_exist', 'allow')).toBe(false)
    expect(gate.respond('__proto__', 'allow')).toBe(false)
    expect(events).toEqual([])
  })
})
