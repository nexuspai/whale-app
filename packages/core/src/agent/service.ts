import {
  isJournalEvent,
  type JournalEvent,
  type SessionEvent,
  type TurnError
} from '@whale/contracts'
import { log } from '../log'
import { RpcFailure, describe } from '../rpc/dispatcher'
import type { Emitter } from '../transport'
import { ApprovalGate } from './approvals'
import { classifyFailure } from './errors'
import type { TurnOutcome } from './projector'

export interface TurnHooks {
  emit: Emitter
  approvals: ApprovalGate
}

/**
 * Where the conversation is kept between turns and across restarts. The journal is the
 * single source of truth for the transcript; the UI is a projection of it.
 */
export interface ChatSessionPort {
  /** The Claude Code session to continue, or null to start a new one. */
  resumeId(): string | null
  /** Stores one event of the transcript. Called in order, before the event reaches the UI. */
  record(event: JournalEvent): void
  setCliSessionId(cliSessionId: string | null): void
}

export interface AgentRunner {
  run(args: {
    text: string
    resumeSessionId: string | null
    hooks: TurnHooks
    signal: AbortSignal
    turnId: string
  }): Promise<TurnOutcome>
}

/**
 * One conversation at a time. A turn is one run of the agent; its events stream to the UI
 * while it runs, and the request itself returns when the turn is over.
 */
export class ChatService {
  private current: AbortController | null = null

  private runner: AgentRunner | null
  /** Used when there is no journal: the Claude Code session is remembered for this process only. */
  private lastCliSessionId: string | null = null

  constructor(
    private readonly deps: {
      runner: AgentRunner | null
      emit: Emitter
      approvals: ApprovalGate
      newTurnId: () => string
      /** Without a session, nothing is kept between turns (tests and in-memory use). */
      session?: ChatSessionPort | null
      /** Called to obtain the session once a turn is actually about to start. */
      openSession?: () => ChatSessionPort
    }
  ) {
    this.runner = deps.runner
  }

  private session(): ChatSessionPort | null {
    if (this.deps.session) {
      return this.deps.session
    }
    if (this.deps.openSession) {
      this.deps.session = this.deps.openSession()
      return this.deps.session
    }
    return null
  }

  /** One place for every event: journal events are stored first, then shown. */
  private publish(session: ChatSessionPort | null, event: SessionEvent): void {
    if (session && isJournalEvent(event)) {
      try {
        session.record(event)
      } catch (error) {
        log.error('chat', 'could not write to the session journal', { error: describe(error) })
      }
    }
    this.deps.emit(event)
  }

  /**
   * For events raised outside the runner, such as the approval gate's. They go through the
   * same path as everything else, so the journal records them before the UI sees them.
   */
  publishEvent(event: SessionEvent): void {
    this.publish(this.session(), event)
  }

  /** Set once Claude Code has been located (or when it goes missing). */
  setRunner(runner: AgentRunner | null): void {
    this.runner = runner
  }

  get running(): boolean {
    return this.current !== null
  }

  async send(text: string): Promise<{ sessionId: string }> {
    if (this.current) {
      throw new RpcFailure('unavailable', 'a turn is already running')
    }
    if (!this.runner) {
      throw new RpcFailure(
        'unavailable',
        'Claude Code was not found on this Mac. Install it from https://claude.ai/download, then restart Whale.'
      )
    }
    const controller = new AbortController()
    this.current = controller
    const turnId = this.deps.newTurnId()
    const session = this.session()
    // A conversation that has no Claude Code session yet starts a new one. The fallback is
    // only for when there is no journal at all.
    let cliSessionId = session ? session.resumeId() : this.lastCliSessionId
    const publish = (event: SessionEvent) => this.publish(session, event)
    const hooks: TurnHooks = {
      emit: publish,
      approvals: this.deps.approvals
    }
    const remember = (id: string | null) => {
      cliSessionId = id
      this.lastCliSessionId = id
      try {
        session?.setCliSessionId(id)
      } catch (error) {
        log.error('chat', 'could not remember the Claude Code session', { error: describe(error) })
      }
    }
    const attempt = (resumeSessionId: string | null) =>
      this.runner!.run({ text, resumeSessionId, hooks, signal: controller.signal, turnId })
    try {
      publish({ type: 'session.status', status: 'running' })
      publish({ type: 'user.message', blockId: `${turnId}:user`, text })
      let outcome = await attempt(cliSessionId)
      let failure = outcome.isError ? classifyFailure(outcome.failure ?? {}) : null
      if (failure === 'resume_missing' && cliSessionId) {
        // The Claude Code session is gone (deleted or from another machine): start a new one.
        log.warn('chat', 'Claude Code session to resume was not found; starting a new one')
        remember(null)
        outcome = await attempt(null)
        failure = outcome.isError ? classifyFailure(outcome.failure ?? {}) : null
      }
      if (outcome.sessionId && outcome.sessionId !== cliSessionId) {
        remember(outcome.sessionId)
      }
      const error: TurnError | undefined =
        failure === null ? undefined : failure === 'resume_missing' ? 'unknown' : failure
      publish({
        type: 'turn.completed',
        costUsd: outcome.costUsd,
        isError: outcome.isError,
        ...(error ? { error } : {})
      })
      return { sessionId: cliSessionId ?? '' }
    } catch (error) {
      this.deps.approvals.cancelAll()
      const interrupted = controller.signal.aborted
      if (interrupted) {
        publish({ type: 'turn.completed', costUsd: null, isError: false })
      } else {
        log.error('chat', 'turn failed', { error: describe(error) })
        const kind = classifyFailure({ text: describe(error) })
        publish({ type: 'session.status', status: 'error' })
        publish({
          type: 'turn.completed',
          costUsd: null,
          isError: true,
          error: kind === 'resume_missing' ? 'unknown' : kind
        })
      }
      return { sessionId: cliSessionId ?? '' }
    } finally {
      this.current = null
      if (!controller.signal.aborted) {
        publish({ type: 'session.status', status: 'idle' })
      }
    }
  }

  interrupt(): boolean {
    if (!this.current) {
      return false
    }
    // Refuse pending approvals first, so a runner that is waiting on one is released.
    this.deps.approvals.cancelAll()
    this.current.abort()
    return true
  }
}
