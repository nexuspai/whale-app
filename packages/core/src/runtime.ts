import { randomUUID } from 'node:crypto'
import type { RpcHandlers } from './rpc/dispatcher'
import { createDispatcher, RpcFailure, type Dispatcher } from './rpc/dispatcher'
import { attachPort, portEmitter, type Emitter, type Port } from './transport'
import { LinkRegistry } from './links/registry'
import { MarketService } from './markets/service'
import { MarketDataError } from './markets/types'
import { PolymarketClient } from './markets/polymarket/client'
import type { FetchLike } from './markets/polymarket/http'
import { createClaudeRunner } from './agent/claude'
import { ApprovalGate } from './agent/approvals'
import { ChatService, type AgentRunner, type ChatSessionPort } from './agent/service'
import { recoverJournal } from './journal/recover'
import { openJournal } from './journal/store'
import type { DetectedCli } from './agent/detect'
import { createSettingsStore } from './settings/store'
import { log } from './log'
import { CORE_VERSION } from './version'

export interface CoreDeps {
  fetch?: FetchLike
  /** A runner to start with. Tests inject a scripted one; the real app sets it after detection. */
  runner?: AgentRunner | null
  cwd?: string
  now?: () => number
  /** Where settings are saved. Without it they last only as long as the process. */
  settingsFile?: string
  /** Where the session journal is saved. ':memory:' or omitted keeps it for this process only. */
  journalFile?: string
}

export type { Port } from './transport'

export interface Core {
  dispatcher: Dispatcher
  attach(port: Port): void
  /** Called with the result of Claude Code detection. A path produces the real runner. */
  setCli(cli: DetectedCli): void
}

/** Turns a Polymarket outage into an error the UI can show, without network details. */
async function fromPolymarket<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (error instanceof MarketDataError) {
      throw new RpcFailure('unavailable', `Polymarket is unreachable right now: ${error.message}`)
    }
    throw error
  }
}

/** Wires core together. Every request goes through one dispatcher, and events leave through one emitter. */
export function createCore(deps: CoreDeps = {}): Core {
  const links = new LinkRegistry()
  const market = new MarketService(new PolymarketClient(deps.fetch ?? fetch), links, deps.now)
  const approvals = new ApprovalGate()
  const settings = createSettingsStore(deps.settingsFile ?? null)
  let cli: DetectedCli = { path: null, version: null }
  let emit: Emitter = () => undefined
  const journal = openJournal(deps.journalFile ?? ':memory:')
  // A turn that was running when the previous process ended must not look like it is still
  // going: unanswered approvals become refusals and the open turn is closed.
  const previous = journal.current()
  if (previous) {
    for (const repair of recoverJournal(previous.events)) {
      journal.append(previous.session.id, repair)
    }
  }
  const sessionPort: ChatSessionPort = {
    resumeId: () => journal.current()?.session.cliSessionId ?? null,
    record: (event) => {
      const session = journal.ensureSession(randomUUID())
      journal.append(session.id, event)
    },
    setCliSessionId: (cliSessionId) => {
      const session = journal.ensureSession(randomUUID())
      journal.setCliSessionId(session.id, cliSessionId)
    }
  }
  const chat = new ChatService({
    runner: deps.runner ?? null,
    emit: (event) => emit(event),
    approvals,
    newTurnId: randomUUID,
    session: sessionPort
  })

  const handlers: RpcHandlers = {
    'app.ping': () => ({ pong: true as const }),
    'app.getStatus': () => ({
      coreVersion: CORE_VERSION,
      claude: { path: cli.path, version: cli.version }
    }),
    'chat.send': (params) => chat.send(params.text),
    'chat.interrupt': () => {
      chat.interrupt()
      return {}
    },
    'approval.respond': (params) => {
      if (!approvals.respond(params.approvalId, params.decision)) {
        throw new RpcFailure('not_found', 'that approval is unknown or already settled')
      }
      return {}
    },
    'market.search': (params) =>
      fromPolymarket(async () => ({ markets: await market.search(params.query, params.limit) })),
    'market.orderbook': (params) => fromPolymarket(() => market.orderbook(params.conditionId)),
    'market.link': (params) => fromPolymarket(() => market.link(params.conditionId)),
    'market.resolveLink': (params) => market.resolveLink(params.linkId),
    'session.current': () => {
      const current = journal.current()
      return current
        ? { session: { id: current.session.id }, events: current.events }
        : { session: null, events: [] }
    },
    'settings.get': () => settings.get(),
    'settings.update': (params) => {
      log.info('settings', 'updated', { claudeConfig: params.claudeConfig })
      return settings.update(params)
    }
  }
  const dispatcher = createDispatcher(handlers)

  return {
    dispatcher,
    attach(port) {
      emit = portEmitter(port)
      approvals.bind(emit)
      attachPort(port, dispatcher)
    },
    setCli(detected) {
      cli = detected
      if (detected.path && deps.cwd) {
        chat.setRunner(
          createClaudeRunner({
            cliPath: detected.path,
            cwd: deps.cwd,
            market,
            claudeConfig: () => settings.get().claudeConfig
          })
        )
        log.info('core', 'Claude Code found', { version: detected.version })
      } else {
        chat.setRunner(null)
        log.warn('core', 'Claude Code not found', { version: detected.version })
      }
    }
  }
}
