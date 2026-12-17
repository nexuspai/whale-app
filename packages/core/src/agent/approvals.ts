import type { ApprovalDecision } from '@whale/contracts'
import type { Emitter } from '../transport'
import { log } from '../log'
import { summarizeToolCall } from './policy'

const DEFAULT_TIMEOUT_MS = 10 * 60_000

interface Pending {
  toolName: string
  settle: (decision: ApprovalDecision) => void
}

/**
 * Holds tool calls that wait for the user. Every pending request ends in exactly one
 * decision, and anything unusual (timeout, interrupt, shutdown) counts as a refusal.
 */
export class ApprovalGate {
  private readonly pending = new Map<string, Pending>()
  private counter = 0
  private emitter: Emitter | null = null

  constructor(private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS) {}

  /** The gate pushes `approval.*` events here. One emitter at a time. */
  bind(emitter: Emitter): void {
    this.emitter = emitter
  }

  get size(): number {
    return this.pending.size
  }

  request(toolName: string, input: unknown): Promise<ApprovalDecision> {
    this.counter += 1
    const approvalId = `apr_${this.counter}_${Date.now().toString(36)}`
    return new Promise<ApprovalDecision>((resolve) => {
      const timer = setTimeout(() => this.settle(approvalId, 'deny', 'timed out'), this.timeoutMs)
      this.pending.set(approvalId, {
        toolName,
        settle: (decision) => {
          clearTimeout(timer)
          resolve(decision)
        }
      })
      log.info('approval', 'awaiting user decision', { approvalId, toolName })
      this.emit({
        type: 'approval.required',
        approvalId,
        toolName,
        summary: summarizeToolCall(toolName, input)
      })
    })
  }

  respond(approvalId: string, decision: ApprovalDecision): boolean {
    return this.settle(approvalId, decision, 'user decision')
  }

  /** Refuses one request that can no longer be answered. */
  cancel(approvalId: string): boolean {
    return this.settle(approvalId, 'deny', 'cancelled')
  }

  /** Refuses everything still waiting, for example when a turn is interrupted. */
  cancelAll(): void {
    for (const approvalId of [...this.pending.keys()]) {
      this.settle(approvalId, 'deny', 'cancelled')
    }
  }

  private settle(approvalId: string, decision: ApprovalDecision, cause: string): boolean {
    const pending = this.pending.get(approvalId)
    if (!pending) {
      return false
    }
    this.pending.delete(approvalId)
    log.info('approval', 'resolved', { approvalId, decision, cause, toolName: pending.toolName })
    this.emit({ type: 'approval.resolved', approvalId, decision })
    pending.settle(decision)
    return true
  }

  private emit(event: Parameters<Emitter>[0]): void {
    if (!this.emitter) {
      return
    }
    try {
      this.emitter(event)
    } catch (error) {
      log.error('approval', 'could not deliver an event', { error: String(error) })
    }
  }
}
