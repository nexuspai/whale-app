import { describe, expect, it } from 'vitest'
import type { JournalEvent } from '@whale/contracts'
import { recoverJournal } from './recover'

const user: JournalEvent = { type: 'user.message', blockId: 'u1', text: 'hi' }
const done: JournalEvent = { type: 'turn.completed', costUsd: 0.01, isError: false }
const ask = (id: string): JournalEvent => ({
  type: 'approval.required',
  approvalId: id,
  toolName: 'Bash',
  summary: 'Bash: ls'
})

describe('recoverJournal', () => {
  it('needs no repair when every turn ended', () => {
    expect(recoverJournal([user, done])).toEqual([])
    expect(recoverJournal([])).toEqual([])
  })

  it('closes a turn the process died in, as an error', () => {
    expect(
      recoverJournal([user, { type: 'message.text', blockId: 'b1', text: 'partial' }])
    ).toEqual([{ type: 'turn.completed', costUsd: null, isError: true }])
  })

  it('refuses approvals nobody ever answered, before closing the turn', () => {
    expect(
      recoverJournal([user, ask('apr_1'), { type: 'message.text', blockId: 'b1', text: 'x' }])
    ).toEqual([
      { type: 'approval.resolved', approvalId: 'apr_1', decision: 'deny' },
      { type: 'turn.completed', costUsd: null, isError: true }
    ])
  })

  it('leaves approvals that were answered alone', () => {
    expect(
      recoverJournal([
        user,
        ask('apr_1'),
        { type: 'approval.resolved', approvalId: 'apr_1', decision: 'allow' },
        done
      ])
    ).toEqual([])
  })
})
