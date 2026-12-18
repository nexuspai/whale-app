import { describe, expect, it, vi } from 'vitest'
import type { SessionEvent } from '@whale/contracts'
import { ApprovalGate } from './approvals'
import { ChatService, type AgentRunner } from './service'

function harness(runner: AgentRunner | null) {
  const events: SessionEvent[] = []
  const gate = new ApprovalGate()
  gate.bind((event) => events.push(event))
  let n = 0
  const chat = new ChatService({
    runner,
    emit: (event) => events.push(event),
    approvals: gate,
    newTurnId: () => `t${++n}`
  })
  return { events, chat, gate }
}

describe('ChatService.send', () => {
  it('refuses politely when Claude Code is missing', async () => {
    const { events, chat } = harness(null)
    await expect(chat.send('hi')).rejects.toMatchObject({ code: 'unavailable' })
    expect(events).toEqual([])
    expect(chat.running).toBe(false)
  })

  it('runs one turn and remembers the CLI session for the next one', async () => {
    const seen: (string | null)[] = []
    const runner: AgentRunner = {
      run: async ({ resumeSessionId, hooks, turnId }) => {
        seen.push(resumeSessionId)
        hooks.emit({ type: 'message.text', blockId: `${turnId}:1`, text: 'hello' })
        return { sessionId: 'sess_1', costUsd: 0.5, isError: false }
      }
    }
    const { events, chat } = harness(runner)
    expect(await chat.send('first')).toEqual({ sessionId: 'sess_1' })
    expect(await chat.send('second')).toEqual({ sessionId: 'sess_1' })
    expect(seen).toEqual([null, 'sess_1'])
    expect(events).toEqual([
      { type: 'session.status', status: 'running' },
      { type: 'user.message', blockId: 't1:user', text: 'first' },
      { type: 'message.text', blockId: 't1:1', text: 'hello' },
      { type: 'turn.completed', costUsd: 0.5, isError: false },
      { type: 'session.status', status: 'idle' },
      { type: 'session.status', status: 'running' },
      { type: 'user.message', blockId: 't2:user', text: 'second' },
      { type: 'message.text', blockId: 't2:1', text: 'hello' },
      { type: 'turn.completed', costUsd: 0.5, isError: false },
      { type: 'session.status', status: 'idle' }
    ])
  })

  it('refuses a second message while a turn is running', async () => {
    let release: () => void = () => undefined
    const runner: AgentRunner = {
      run: () =>
        new Promise((resolve) => {
          release = () => resolve({ sessionId: 's', costUsd: null, isError: false })
        })
    }
    const { chat } = harness(runner)
    const first = chat.send('one')
    await expect(chat.send('two')).rejects.toMatchObject({ code: 'unavailable' })
    release()
    await first
    expect(chat.running).toBe(false)
  })

  it('reports a failing turn as an error without leaking details to events', async () => {
    const runner: AgentRunner = {
      run: async () => {
        throw new Error('secret internal detail')
      }
    }
    const { events, chat } = harness(runner)
    expect(await chat.send('hi')).toEqual({ sessionId: '' })
    expect(events.at(-3)).toEqual({ type: 'session.status', status: 'error' })
    expect(events.at(-2)).toEqual({
      type: 'turn.completed',
      costUsd: null,
      isError: true,
      error: 'unknown'
    })
    // The turn is over, so the user can try again.
    expect(events.at(-1)).toEqual({ type: 'session.status', status: 'idle' })
    expect(JSON.stringify(events)).not.toContain('secret internal detail')
  })

  it('interrupts the running turn and refuses its pending approvals', async () => {
    const runner: AgentRunner = {
      run: async ({ hooks, signal }) => {
        const approval = hooks.approvals.request('Bash', { command: 'rm -rf /' })
        await approval
        if (signal.aborted) {
          throw new Error('aborted')
        }
        return { sessionId: null, costUsd: null, isError: false }
      }
    }
    const { events, chat, gate } = harness(runner)
    const turn = chat.send('do it')
    await vi.waitFor(() => expect(gate.size).toBe(1))
    expect(chat.interrupt()).toBe(true)
    await turn
    expect(gate.size).toBe(0)
    expect(events.filter((event) => event.type === 'approval.resolved')).toEqual([
      { type: 'approval.resolved', approvalId: expect.any(String), decision: 'deny' }
    ])
    // An interrupted turn is not an error, and no 'idle' status follows an abort.
    expect(events.at(-1)).toEqual({ type: 'turn.completed', costUsd: null, isError: false })
    expect(chat.interrupt()).toBe(false)
  })
})

describe('ChatService failures', () => {
  const ok = { sessionId: 'cli-new', costUsd: 0.01, isError: false }

  it('starts a new Claude Code session when the one to resume is gone', async () => {
    const seen: (string | null)[] = []
    const remembered: (string | null)[] = []
    let first = true
    const runner: AgentRunner = {
      run: async ({ resumeSessionId }) => {
        seen.push(resumeSessionId)
        if (first) {
          first = false
          return {
            sessionId: null,
            costUsd: 0,
            isError: true,
            failure: {
              subtype: 'error_during_execution',
              startupFailureReason: 'resume_target_not_found'
            }
          }
        }
        return ok
      }
    }
    const events: SessionEvent[] = []
    const chat = new ChatService({
      runner,
      emit: (event) => events.push(event),
      approvals: new ApprovalGate(),
      newTurnId: () => 't1',
      session: {
        resumeId: () => 'cli-old',
        record: () => undefined,
        setCliSessionId: (id) => remembered.push(id)
      }
    })
    expect(await chat.send('hi')).toEqual({ sessionId: 'cli-new' })
    expect(seen).toEqual(['cli-old', null])
    expect(remembered).toEqual([null, 'cli-new'])
    expect(events.find((event) => event.type === 'turn.completed')).toEqual({
      type: 'turn.completed',
      costUsd: 0.01,
      isError: false
    })
  })

  it('tells the UI why a turn failed', async () => {
    const runner: AgentRunner = {
      run: async () => ({
        sessionId: 's',
        costUsd: 0,
        isError: true,
        failure: { subtype: 'error_during_execution', text: 'Invalid API key · Please run /login' }
      })
    }
    const { events, chat } = harness(runner)
    await chat.send('hi')
    expect(events.find((event) => event.type === 'turn.completed')).toEqual({
      type: 'turn.completed',
      costUsd: 0,
      isError: true,
      error: 'auth'
    })
  })

  it('classifies a thrown error too', async () => {
    const runner: AgentRunner = {
      run: async () => {
        throw new TypeError('fetch failed')
      }
    }
    const { events, chat } = harness(runner)
    await chat.send('hi')
    expect(events.find((event) => event.type === 'turn.completed')).toMatchObject({
      isError: true,
      error: 'network'
    })
  })
})
