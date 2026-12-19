import { randomUUID } from 'node:crypto'
import type { RpcHandlers } from './rpc/dispatcher'
import { createDispatcher, RpcFailure, type Dispatcher } from './rpc/dispatcher'
import { attachPort, portEmitter, type Emitter, type Port } from './transport'
import { LinkRegistry } from './links/registry'
import { createLinkStore } from './links/store'
import { MarketService } from './markets/service'
import { MarketDataError } from './markets/types'
import { PolymarketClient } from './markets/polymarket/client'
import type { FetchLike } from './markets/polymarket/http'
import { createClaudeRunner } from './agent/claude'
import { createScriptedRunner } from './agent/scripted'
import { ApprovalGate } from './agent/approvals'
import { ChatService, type AgentRunner, type ChatSessionPort } from './agent/service'
import { recoverJournal } from './journal/recover'
import { openJournal } from './journal/store'
import type { DetectedCli } from './agent/detect'
import { createSettingsStore } from './settings/store'
import type { ClaudeStatus, JournalEvent } from '@whale/contracts'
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
  /** Where issued links are saved, so a card in a restored conversation still opens. */
  linksFile?: string
  /** Development smoke run only: replace Claude Code with the scripted stand-in. */
  scriptedAgent?: boolean
  /** Tool calls the scripted stand-in asks the user to approve before it finishes. */
  scriptedApprovals?: { toolName: string; input: Record<string, unknown> }[]
  /** Finds Claude Code; given the path the user chose in settings, or null to search. */
  detectCli?: (chosenPath: string | null) => Promise<DetectedCli>
}

export type { Port } from './transport'

export interface Core {
  dispatcher: Dispatcher
  attach(port: Port): void
  /** Called with the result of Claude Code detection. A path produces the real runner. */
  setCli(cli: DetectedCli): void
  /** Runs detection with the current settings and applies the result. */
  detectCli(): Promise<DetectedCli>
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
  const linkStore = createLinkStore(deps.linksFile ?? null)
  const links = new LinkRegistry((issued) => linkStore.save(issued))
  links.restore(linkStore.load())
  const market = new MarketService(new PolymarketClient(deps.fetch ?? fetch), links, deps.now)
  const approvals = new ApprovalGate()
  const settings = createSettingsStore(deps.settingsFile ?? null)
  let cli: DetectedCli = { path: null, version: null }
  let detecting = true
  const claudeStatus = (): ClaudeStatus => ({
    state: detecting ? 'detecting' : cli.path ? 'found' : 'missing',
    path: cli.path,
    version: cli.version
  })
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
      claude: claudeStatus(),
      turn: chat.running ? 'running' : 'idle'
    }),
    'claude.detect': async () => {
      await detectCli()
      return claudeStatus()
    },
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
    'market.history': (params) =>
      fromPolymarket(async () => ({
        conditionId: params.conditionId,
        range: params.range,
        outcomes: await market.history(params.conditionId, params.range)
      })),
    'positions.list': async () => {
      const address = settings.get().watchAddress
      return {
        address,
        // Nothing is asked of Polymarket until there is a wallet to ask about.
        positions: address ? await fromPolymarket(() => market.positions(address)) : []
      }
    },
    'market.showLink': (params) =>
      fromPolymarket(async () => {
        const link = await market.link(params.conditionId)
        const card = { linkId: link.linkId, title: link.title }
        // Through the chat service, so the card is in the journal before the window shows it.
        chat.publishEvent({ type: 'link.ready', link: card })
        return { link: card }
      }),
    'market.link': (params) => fromPolymarket(() => market.link(params.conditionId)),
    'market.resolveLink': (params) => market.resolveLink(params.linkId),
    'session.current': () => recordOf(journal.current()),
    'session.start': () => {
      refuseWhileRunning()
      return recordOf(journal.start())
    },
    'session.list': () => ({ sessions: journal.list() }),
    'session.open': (params) => {
      refuseWhileRunning()
      const opened = journal.open(params.id)
      if (!opened) {
        throw new RpcFailure('not_found', 'that conversation does not exist')
      }
      return recordOf(opened)
    },
    'settings.get': () => settings.get(),
    'settings.update': async (params) => {
      const before = settings.get()
      const after = settings.update(params)
      log.info('settings', 'updated', {
        claudeConfig: after.claudeConfig,
        claudePathSet: after.claudePath !== null
      })
      if (after.claudePath !== before.claudePath) {
        // A new location for Claude Code takes effect at once: the UI shows the result.
        await detectCli()
      }
      return after
    }
  }
  /** A conversation as the window sees it: its id and what was said. Not which Claude Code session it uses. */
  const recordOf = (record: { session: { id: string }; events: JournalEvent[] } | null) => ({
    session: record ? { id: record.session.id } : null,
    events: record?.events ?? []
  })
  const dispatcher = createDispatcher(handlers)

  /**
   * The events of a running turn are recorded in whichever conversation is current at that
   * moment, so the current conversation must not change until the turn is over.
   */
  function refuseWhileRunning(): void {
    if (chat.running) {
      throw new RpcFailure('unavailable', 'a turn is already running')
    }
  }

  function setCli(detected: DetectedCli): void {
    cli = detected
    detecting = false
    if (deps.scriptedAgent) {
      chat.setRunner(createScriptedRunner(market, deps.scriptedApprovals ?? []))
      return
    }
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

  async function detectCli(): Promise<DetectedCli> {
    if (!deps.detectCli) {
      return cli
    }
    detecting = true
    let detected: DetectedCli
    try {
      detected = await deps.detectCli(settings.get().claudePath)
    } catch (error) {
      log.error('core', 'Claude Code detection failed', { error: String(error) })
      detected = { path: null, version: null }
    }
    setCli(detected)
    chat.publishEvent({ type: 'claude.status', claude: claudeStatus() })
    return detected
  }

  return {
    dispatcher,
    attach(port) {
      emit = portEmitter(port)
      // Through the chat service, so approval requests and decisions are journaled first.
      approvals.bind((event) => chat.publishEvent(event))
      attachPort(port, dispatcher)
    },
    setCli,
    detectCli
  }
}
