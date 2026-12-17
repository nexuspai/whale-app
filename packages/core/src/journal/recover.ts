import type { JournalEvent } from '@whale/contracts'

/**
 * Works out which events a journal is missing because the process went away mid-turn.
 * It is pure: given what was stored, it returns what to append so the transcript is
 * consistent again — every approval has a decision, and every turn that started has ended.
 */
export function recoverJournal(events: readonly JournalEvent[]): JournalEvent[] {
  const repairs: JournalEvent[] = []
  const openApprovals = new Set<string>()
  let turnOpen = false

  for (const event of events) {
    switch (event.type) {
      case 'user.message':
        turnOpen = true
        break
      case 'approval.required':
        openApprovals.add(event.approvalId)
        break
      case 'approval.resolved':
        openApprovals.delete(event.approvalId)
        break
      case 'turn.completed':
        turnOpen = false
        break
      default:
        break
    }
  }

  for (const approvalId of openApprovals) {
    // The user never answered: that is a refusal, exactly as if the turn had been interrupted.
    repairs.push({ type: 'approval.resolved', approvalId, decision: 'deny' })
  }
  if (turnOpen) {
    repairs.push({ type: 'turn.completed', costUsd: null, isError: true })
  }
  return repairs
}
