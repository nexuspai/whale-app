import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CoreFrame,
  RpcErrorCode,
  SessionEvent,
  SessionRecord,
  SessionSummary
} from '@whale/contracts'
import { DATA_API, GAMMA_API } from './markets/polymarket/http'
import type { AgentRunner } from './agent/service'
import { createCore, type Core } from './runtime'

const FIRST = '0x1111111111111111111111111111111111111111111111111111111111111111'
const MISSING = `0x${'9'.repeat(64)}`
type ResponseFrame = Extract<CoreFrame, { kind: 'response' }>

/** The other end of the real message channel; requests and events travel as frames. */
class Peer {
  readonly events: SessionEvent[] = []
  private readonly pending = new Map<string, (frame: ResponseFrame) => void>()
  constructor(
    private readonly port: {
      on(type: string, listener: (event: unknown) => void): void
      postMessage(value: unknown): void
      close(): void
    },
    onEvent: (event: SessionEvent) => void = (event) => this.events.push(event)
  ) {
    // Node's MessagePort hands over the frame itself.
    port.on('message', (value) => {
      const frame = value as CoreFrame
      if (frame.kind === 'response') {
        this.pending.get(frame.id)?.(frame)
        this.pending.delete(frame.id)
      } else if (frame.kind === 'event') {
        onEvent(frame.payload as SessionEvent)
      }
    })
  }
  request(
    id: string,
    method: string,
    params: unknown = {},
    scope: 'ui' | 'main' | null = 'ui'
  ): Promise<ResponseFrame> {
    return new Promise((resolve) => {
      this.pending.set(id, resolve)
      this.port.postMessage({ kind: 'request', id, method, params, ...(scope ? { scope } : {}) })
    })
  }
  async call<M extends string>(
    id: string,
    method: M,
    params?: unknown,
    scope: 'ui' | 'main' = 'ui'
  ) {
    const frame = await this.request(id, method, params, scope)
    if (!frame.ok) {
      throw Object.assign(new Error(frame.error.message), {
        code: frame.error.code as RpcErrorCode
      })
    }
    return frame.result
  }
  close(): void {
    this.port.close()
  }
}

const fixtures: Record<string, unknown> = {
  [`${GAMMA_API}/markets?condition_ids=${FIRST}`]: JSON.parse(
    readFileSync(new URL('../test/fixtures/polymarket/market-lookup.json', import.meta.url), 'utf8')
  ),
  // Polymarket answers an unknown id with an empty list, not an error.
  [`${GAMMA_API}/markets?condition_ids=${MISSING}`]: []
}

const fetchWith = (routes: Record<string, unknown>, fail = false) =>
  (async (input: string | URL | Request) => {
    if (fail) {
      throw new TypeError('fetch failed')
    }
    const body = routes[String(input)]
    return body === undefined
      ? new Response('nf', { status: 404 })
      : new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch

const ports: { close(): void }[] = []
function connect(core: Core) {
  const { port1, port2 } = new MessageChannel()
  ports.push(port1, port2)
  core.attach(port1 as never)
  return new Peer(port2 as never)
}

afterEach(() => {
  for (const port of ports.splice(0)) {
    port.close()
  }
})

const scripted = (
  script: (args: Parameters<AgentRunner['run']>[0]) => Promise<void>
): AgentRunner => ({
  run: async (args) => {
    await script(args)
    return { sessionId: 'sess_1', costUsd: 0.02, isError: false }
  }
})

describe('core over a real message channel', () => {
  it('answers ping and reports that Claude Code is missing until it is detected', async () => {
    const core = createCore()
    const peer = connect(core)
    expect(await peer.call('1', 'app.ping')).toEqual({ pong: true })
    expect(await peer.call('2', 'app.getStatus')).toEqual({
      coreVersion: '0.0.1',
      claude: { state: 'detecting', path: null, version: null },
      turn: 'idle'
    })
    core.setCli({ path: null, version: null })
    expect(await peer.call('3', 'app.getStatus')).toMatchObject({
      claude: { state: 'missing', path: null }
    })
  })

  it('reports whether a turn is running, so a window that restores a session knows it may send', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const core = createCore({ runner: scripted(async () => gate) })
    const peer = connect(core)
    const turnState = async (id: string) =>
      (await peer.call(id, 'app.getStatus')) as { turn: string }
    expect((await turnState('1')).turn).toBe('idle')
    const turn = peer.call('2', 'chat.send', { text: 'hi' })
    await vi.waitFor(async () => expect((await turnState('3')).turn).toBe('running'))
    release()
    await turn
    expect((await turnState('4')).turn).toBe('idle')
  })

  it('refuses a request that arrives without a scope', async () => {
    const peer = connect(createCore())
    const frame = await peer.request('1', 'app.ping', {}, null)
    expect(frame).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  })

  it('streams a turn as events and answers the request when the turn is over', async () => {
    const core = createCore({
      runner: scripted(async ({ hooks, resumeSessionId, turnId }) => {
        expect(resumeSessionId).toBeNull()
        hooks.emit({ type: 'message.text', blockId: `${turnId}:1`, text: 'Try this market.' })
      })
    })
    const peer = connect(core)
    const result = await peer.call('1', 'chat.send', { text: 'any good NBA markets?' })
    expect(result).toEqual({ sessionId: 'sess_1' })
    expect(peer.events.map((event) => event.type)).toEqual([
      'session.status',
      'user.message',
      'message.text',
      'turn.completed',
      'session.status'
    ])
  })

  it('refuses to chat when Claude Code is not installed', async () => {
    const peer = connect(createCore())
    await expect(peer.call('1', 'chat.send', { text: 'hi' })).rejects.toMatchObject({
      code: 'unavailable'
    })
    expect(peer.events).toEqual([])
  })

  it('carries an approval request to the UI and the decision back', async () => {
    let decision = 'unset'
    const core = createCore({
      runner: scripted(async ({ hooks }) => {
        decision = await hooks.approvals.request('Bash', { command: 'ls' })
      })
    })
    const peer = connect(core)
    const turn = peer.call('1', 'chat.send', { text: 'list files' })
    await vi.waitFor(() =>
      expect(peer.events.some((event) => event.type === 'approval.required')).toBe(true)
    )
    const request = peer.events.find((event) => event.type === 'approval.required')!
    expect(
      await peer.call('2', 'approval.respond', {
        approvalId: (request as { approvalId: string }).approvalId,
        decision: 'allow'
      })
    ).toEqual({})
    await turn
    expect(decision).toBe('allow')
    expect(peer.events.map((event) => event.type)).toEqual([
      'session.status',
      'user.message',
      'approval.required',
      'approval.resolved',
      'turn.completed',
      'session.status'
    ])
  })

  it('rejects an approval for a request that was never made', async () => {
    const peer = connect(createCore())
    await expect(
      peer.call('1', 'approval.respond', { approvalId: 'apr_fake', decision: 'allow' })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('issues a link for main and never lets the UI see a URL', async () => {
    const peer = connect(createCore({ fetch: fetchWith(fixtures) }))
    await expect(peer.call('1', 'market.link', { conditionId: FIRST })).rejects.toMatchObject({
      code: 'forbidden'
    })
    await expect(peer.call('2', 'market.resolveLink', { linkId: 'lnk_x' })).rejects.toMatchObject({
      code: 'forbidden'
    })
    const link = (await peer.call('3', 'market.link', { conditionId: FIRST }, 'main')) as {
      linkId: string
      url: string
    }
    expect(link.url).toBe('https://polymarket.com/event/nba-2027-champion')
    expect(await peer.call('4', 'market.resolveLink', { linkId: link.linkId }, 'main')).toEqual(
      link
    )
    await expect(
      peer.call('5', 'market.resolveLink', { linkId: 'lnk_0' }, 'main')
    ).rejects.toMatchObject({
      code: 'not_found'
    })
  })

  it('gives the window a link card for a market it picked: no URL, and in the journal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-card-'))
    try {
      const peer = connect(
        createCore({ fetch: fetchWith(fixtures), journalFile: join(dir, 's.db') })
      )
      const result = (await peer.call('1', 'market.showLink', { conditionId: FIRST })) as {
        link: Record<string, unknown>
      }
      // The window learns only how to show the card and how to ask for it.
      expect(Object.keys(result)).toEqual(['link'])
      expect(Object.keys(result.link).sort()).toEqual(['linkId', 'title'])
      expect(JSON.stringify(result)).not.toMatch(/https?:|polymarket|0x1111/)
      expect(result.link['title']).toBe('Will Atlanta Hawks win the 2027 NBA Finals?')

      // The card reached the window as the same event the agent's tool produces, and it is
      // in the journal, so a restored conversation still shows it.
      expect(peer.events).toEqual([{ type: 'link.ready', link: result.link }])
      const current = (await peer.call('2', 'session.current', {})) as { events: SessionEvent[] }
      expect(current.events).toEqual([{ type: 'link.ready', link: result.link }])

      // The main process can still turn the id into the URL Whale builds.
      const resolved = (await peer.call(
        '3',
        'market.resolveLink',
        { linkId: result.link['linkId'] as string },
        'main'
      )) as { url: string }
      expect(resolved.url).toBe('https://polymarket.com/event/nba-2027-champion')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a link card for a market Polymarket does not return, and for the main process', async () => {
    const peer = connect(createCore({ fetch: fetchWith(fixtures) }))
    await expect(peer.call('1', 'market.showLink', { conditionId: MISSING })).rejects.toMatchObject(
      { code: 'not_found' }
    )
    expect(peer.events).toEqual([])
    await expect(
      peer.call('2', 'market.showLink', { conditionId: FIRST }, 'main')
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('does not link a market Polymarket does not return', async () => {
    const peer = connect(createCore({ fetch: fetchWith(fixtures) }))
    await expect(
      peer.call('1', 'market.link', { conditionId: MISSING }, 'main')
    ).rejects.toMatchObject({
      code: 'not_found'
    })
  })

  it('gives the window the price history of a market, one series per outcome, and only to the window', async () => {
    const history = `${DATA_API}/v2/prices-history`
    const peer = connect(
      createCore({
        fetch: fetchWith({
          ...fixtures,
          [`${history}?token_id=66978283296201729156011778181685232128845704002364165961550702560777069065938&interval=1w&bucket_seconds=10800`]:
            JSON.parse(
              readFileSync(
                new URL('../test/fixtures/polymarket/history-yes-1w.json', import.meta.url),
                'utf8'
              )
            ),
          [`${history}?token_id=53740243536528684702793012157848138286775243712655602201758957636071953867495&interval=1w&bucket_seconds=10800`]:
            JSON.parse(
              readFileSync(
                new URL('../test/fixtures/polymarket/history-no-1w.json', import.meta.url),
                'utf8'
              )
            )
        })
      })
    )
    const found = (await peer.call('1', 'market.history', { conditionId: FIRST })) as {
      range: string
      outcomes: { name: string; points: unknown[] }[]
    }
    expect(found.range).toBe('1w')
    expect(found.outcomes.map((one) => [one.name, one.points.length])).toEqual([
      ['Yes', 44],
      ['No', 44]
    ])
    await expect(peer.call('2', 'market.history', { conditionId: MISSING })).rejects.toMatchObject({
      code: 'not_found'
    })
    await expect(
      peer.call('3', 'market.history', { conditionId: FIRST }, 'main')
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('reads the positions of the wallet being watched, and nothing until there is one', async () => {
    const ADDRESS = `0x${'b'.repeat(40)}`
    const asked: string[] = []
    const answering = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.startsWith(`${DATA_API}/v2/positions?`)) {
        asked.push(url)
        return new Response(
          readFileSync(
            new URL('../test/fixtures/polymarket/positions.json', import.meta.url),
            'utf8'
          ),
          { status: 200 }
        )
      }
      return fetchWith(fixtures)(input)
    }) as typeof globalThis.fetch
    const peer = connect(createCore({ fetch: answering }))
    // Nothing is being watched: nothing is asked of Polymarket.
    expect(await peer.call('1', 'positions.list', {})).toEqual({ address: null, positions: [] })
    expect(asked).toEqual([])

    await peer.call('2', 'settings.update', { watchAddress: `0x${'B'.repeat(40)}` })
    const found = (await peer.call('3', 'positions.list', {})) as {
      address: string
      positions: { conditionId: string; pnl: number }[]
    }
    expect(found.address).toBe(ADDRESS)
    expect(found.positions.map((one) => one.conditionId)).toEqual([FIRST, `0x${'2'.repeat(64)}`])
    // What the window learns about a holding: the market, the outcome and the numbers.
    expect(Object.keys(found.positions[0]!).sort()).toEqual([
      'avgPrice',
      'conditionId',
      'cost',
      'currentPrice',
      'marketTitle',
      'outcome',
      'percentPnl',
      'pnl',
      'redeemable',
      'size',
      'value'
    ])
    // Only the address was sent, to Polymarket's own host, as a plain read.
    expect(asked).toEqual([`${DATA_API}/v2/positions?user=${ADDRESS}&limit=100`])
    await expect(peer.call('4', 'positions.list', {}, 'main')).rejects.toMatchObject({
      code: 'forbidden'
    })
  })

  it('refuses to watch something that is not a wallet address', async () => {
    const peer = connect(createCore())
    for (const bad of ['', '0x123', 'nexuspai.polymarket.com', `0x${'z'.repeat(40)}`]) {
      await expect(peer.call('1', 'settings.update', { watchAddress: bad })).rejects.toMatchObject({
        code: 'invalid_params'
      })
    }
  })

  it('reports a Polymarket outage as unavailable', async () => {
    const peer = connect(createCore({ fetch: fetchWith({}, true) }))
    await expect(peer.call('1', 'market.search', { query: 'NBA' })).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('Polymarket is unreachable')
    })
  })

  it('drops events that do not match the contract', async () => {
    const core = createCore({
      runner: scripted(async ({ hooks }) => {
        hooks.emit({ type: 'nonsense' } as unknown as SessionEvent)
      })
    })
    const peer = connect(core)
    await peer.call('1', 'chat.send', { text: 'hi' })
    expect(peer.events.some((event) => (event as { type: string }).type === 'nonsense')).toBe(false)
  })
})

describe('settings over a real message channel', () => {
  it('defaults to the harness configuration', async () => {
    const peer = connect(createCore())
    expect(await peer.call('1', 'settings.get')).toEqual({
      claudeConfig: 'harness',
      claudePath: null,
      language: 'system',
      watchAddress: null
    })
  })

  it('lets the window change it and keeps the change for the next start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-settings-'))
    try {
      const file = join(dir, 'settings.json')
      const peer = connect(createCore({ settingsFile: file }))
      expect(await peer.call('1', 'settings.update', { claudeConfig: 'isolated' })).toEqual({
        claudeConfig: 'isolated',
        claudePath: null,
        language: 'system',
        watchAddress: null
      })
      expect(await peer.call('2', 'settings.get')).toEqual({
        claudeConfig: 'isolated',
        claudePath: null,
        language: 'system',
        watchAddress: null
      })
      const restarted = connect(createCore({ settingsFile: file }))
      expect(await restarted.call('3', 'settings.get')).toEqual({
        claudeConfig: 'isolated',
        claudePath: null,
        language: 'system',
        watchAddress: null
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a value outside the choices and unknown keys', async () => {
    const peer = connect(createCore())
    await expect(
      peer.call('1', 'settings.update', { claudeConfig: 'everything' })
    ).rejects.toMatchObject({
      code: 'invalid_params'
    })
    await expect(
      peer.call('2', 'settings.update', { claudeConfig: 'isolated', proxy: 'x' })
    ).rejects.toMatchObject({ code: 'invalid_params' })
    expect(await peer.call('3', 'settings.get')).toEqual({
      claudeConfig: 'harness',
      claudePath: null,
      language: 'system',
      watchAddress: null
    })
  })

  it('is not available to the main process for writing', async () => {
    const peer = connect(createCore())
    await expect(
      peer.call('1', 'settings.update', { claudeConfig: 'isolated' }, 'main')
    ).rejects.toMatchObject({
      code: 'forbidden'
    })
  })
})

describe('session journal and resume', () => {
  const turnRunner = (seen: (string | null)[] = []): AgentRunner => ({
    run: async ({ resumeSessionId, hooks, turnId }) => {
      seen.push(resumeSessionId)
      hooks.emit({ type: 'message.text', blockId: `${turnId}:1`, text: 'answer' })
      return { sessionId: 'cli-1', costUsd: 0.02, isError: false }
    }
  })

  it('keeps the transcript, and a second process restores it with the same session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-journal-'))
    try {
      const journalFile = join(dir, 'sessions.db')
      const first = connect(createCore({ journalFile, cwd: '/tmp', runner: turnRunner() }))
      await first.call('1', 'chat.send', { text: 'first question' })
      first.close()

      const second = connect(createCore({ journalFile, runner: turnRunner() }))
      const restored = (await second.call('2', 'session.current')) as {
        session: { id: string } | null
        events: SessionEvent[]
      }
      expect(restored.session?.id).toBeTruthy()
      expect(restored.events.map((event) => event.type)).toEqual([
        'user.message',
        'message.text',
        'turn.completed'
      ])
      expect(restored.events[0]).toEqual({
        type: 'user.message',
        blockId: expect.any(String),
        text: 'first question'
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolves a link issued by the previous process, so a restored card still opens', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-links-'))
    try {
      const linksFile = join(dir, 'links.json')
      const first = connect(createCore({ fetch: fetchWith(fixtures), linksFile }))
      const issued = (await first.call('1', 'market.link', { conditionId: FIRST }, 'main')) as {
        linkId: string
        url: string
      }
      first.close()

      const second = connect(createCore({ fetch: fetchWith(fixtures), linksFile }))
      expect(
        await second.call('2', 'market.resolveLink', { linkId: issued.linkId }, 'main')
      ).toEqual(issued)
      await expect(
        second.call('3', 'market.resolveLink', { linkId: 'lnk_0' }, 'main')
      ).rejects.toMatchObject({ code: 'not_found' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('continues the same Claude Code session after a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-resume-'))
    try {
      const journalFile = join(dir, 'sessions.db')
      const seen: (string | null)[] = []
      const first = connect(createCore({ journalFile, runner: turnRunner(seen) }))
      await first.call('1', 'chat.send', { text: 'one' })
      first.close()

      const second = connect(createCore({ journalFile, runner: turnRunner(seen) }))
      await second.call('2', 'chat.send', { text: 'two' })
      expect(seen).toEqual([null, 'cli-1'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('starts a new conversation, which does not continue the Claude Code session of the old one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-conversations-'))
    try {
      const seen: (string | null)[] = []
      const peer = connect(
        createCore({ journalFile: join(dir, 'sessions.db'), runner: turnRunner(seen) })
      )
      await peer.call('1', 'chat.send', { text: 'one' })
      const started = (await peer.call('2', 'session.start', {})) as SessionRecord
      expect(started.events).toEqual([])
      await peer.call('3', 'chat.send', { text: 'two' })
      // The turn in the new conversation starts a fresh Claude Code session; it does not
      // resume the one the first conversation used.
      expect(seen).toEqual([null, null])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('lists conversations and opens an earlier one again, continuing its Claude Code session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-conversations-'))
    try {
      const seen: (string | null)[] = []
      const peer = connect(
        createCore({ journalFile: join(dir, 'sessions.db'), runner: turnRunner(seen) })
      )
      await peer.call('1', 'chat.send', { text: 'first question' })
      const first = (await peer.call('2', 'session.current', {})) as SessionRecord
      await peer.call('3', 'session.start', {})
      await peer.call('4', 'chat.send', { text: 'second question' })

      const list = (await peer.call('5', 'session.list', {})) as { sessions: SessionSummary[] }
      expect(list.sessions.map((conversation) => [conversation.title, conversation.id])).toEqual([
        ['second question', expect.any(String)],
        ['first question', first.session?.id]
      ])

      const reopened = (await peer.call('6', 'session.open', {
        id: first.session!.id
      })) as SessionRecord
      expect(reopened.session?.id).toBe(first.session?.id)
      expect(reopened.events.map((event) => event.type)).toEqual([
        'user.message',
        'message.text',
        'turn.completed'
      ])
      expect(reopened.events[0]).toMatchObject({ text: 'first question' })
      // Back in the first conversation, the next turn continues its Claude Code session.
      await peer.call('7', 'chat.send', { text: 'and again' })
      expect(seen).toEqual([null, null, 'cli-1'])
      const after = (await peer.call('8', 'session.list', {})) as { sessions: SessionSummary[] }
      expect(after.sessions.map((conversation) => conversation.title)).toEqual([
        'first question',
        'second question'
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to change conversations while a turn is running', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const peer = connect(createCore({ runner: scripted(async () => gate) }))
    const turn = peer.call('1', 'chat.send', { text: 'hi' })
    await vi.waitFor(async () =>
      expect(((await peer.call('2', 'app.getStatus')) as { turn: string }).turn).toBe('running')
    )
    // A turn's events are recorded in the conversation that is current at that moment, so
    // the current conversation must not change until the turn is over.
    await expect(peer.call('3', 'session.start', {})).rejects.toMatchObject({ code: 'unavailable' })
    await expect(peer.call('4', 'session.open', { id: 'any' })).rejects.toMatchObject({
      code: 'unavailable'
    })
    release()
    await turn
    expect(await peer.call('5', 'session.start', {})).toMatchObject({ events: [] })
  })

  it('refuses a conversation that does not exist, and every conversation method from main', async () => {
    const peer = connect(createCore())
    await expect(peer.call('1', 'session.open', { id: 'nope' })).rejects.toMatchObject({
      code: 'not_found'
    })
    for (const method of ['session.start', 'session.list', 'session.open', 'session.current']) {
      await expect(peer.call('2', method, { id: 'x' }, 'main')).rejects.toMatchObject({
        code: 'forbidden'
      })
    }
  })

  it('repairs a turn that the previous process never finished', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'whale-runtime-recover-'))
    try {
      const journalFile = join(dir, 'sessions.db')
      const crashed = connect(
        createCore({
          journalFile,
          runner: {
            run: async ({ hooks, signal }) => {
              hooks.emit({
                type: 'approval.required',
                approvalId: 'apr_1',
                toolName: 'Bash',
                summary: 'Bash: ls'
              })
              await new Promise<void>((resolve) =>
                signal.addEventListener('abort', () => resolve())
              )
              throw new Error('aborted')
            }
          }
        })
      )
      const pending = crashed.call('1', 'chat.send', { text: 'do it' }).catch(() => undefined)
      await vi.waitFor(async () => {
        const current = (await createCore({ journalFile }).dispatcher.dispatch(
          { scope: 'ui' },
          { id: 'x', method: 'session.current', params: {} }
        )) as { ok: true; result: { events: SessionEvent[] } }
        expect(current.result.events.some((event) => event.type === 'approval.required')).toBe(true)
      })
      crashed.close()
      void pending

      const restarted = connect(createCore({ journalFile }))
      const restored = (await restarted.call('2', 'session.current')) as { events: SessionEvent[] }
      expect(restored.events.map((event) => event.type)).toEqual([
        'user.message',
        'approval.required',
        'approval.resolved',
        'turn.completed'
      ])
      expect(restored.events.at(-2)).toMatchObject({ approvalId: 'apr_1', decision: 'deny' })
      expect(restored.events.at(-1)).toMatchObject({ isError: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the transcript in memory when there is no journal file', async () => {
    const peer = connect(createCore({ runner: turnRunner() }))
    await peer.call('1', 'chat.send', { text: 'hi' })
    const current = (await peer.call('2', 'session.current')) as {
      session: unknown
      events: SessionEvent[]
    }
    expect(current.session).toBeTruthy()
    expect(current.events.map((event) => event.type)).toEqual([
      'user.message',
      'message.text',
      'turn.completed'
    ])
  })
})

describe('approvals in the journal', () => {
  it('records the request before the decision, both through the real approval gate', async () => {
    const core = createCore({
      runner: scripted(async ({ hooks }) => {
        await hooks.approvals.request('Bash', { command: 'ls' })
      })
    })
    const peer = connect(core)
    const turn = peer.call('1', 'chat.send', { text: 'list files' })
    await vi.waitFor(() =>
      expect(peer.events.some((event) => event.type === 'approval.required')).toBe(true)
    )
    const request = peer.events.find((event) => event.type === 'approval.required') as {
      approvalId: string
    }
    const before = (await peer.call('2', 'session.current')) as { events: SessionEvent[] }
    expect(before.events.map((event) => event.type)).toEqual(['user.message', 'approval.required'])
    await peer.call('3', 'approval.respond', { approvalId: request.approvalId, decision: 'allow' })
    await turn
    const after = (await peer.call('4', 'session.current')) as { events: SessionEvent[] }
    expect(after.events.map((event) => event.type)).toEqual([
      'user.message',
      'approval.required',
      'approval.resolved',
      'turn.completed'
    ])
  })
})

describe('Claude Code detection', () => {
  it('pushes the result to the UI and applies a path chosen in settings at once', async () => {
    const asked: (string | null)[] = []
    const core = createCore({
      cwd: '/tmp',
      detectCli: async (chosen) => {
        asked.push(chosen)
        return chosen ? { path: chosen, version: '2.2.0' } : { path: null, version: null }
      }
    })
    const peer = connect(core)
    await core.detectCli()
    await vi.waitFor(() =>
      expect(peer.events.at(-1)).toEqual({
        type: 'claude.status',
        claude: { state: 'missing', path: null, version: null }
      })
    )
    await peer.call('1', 'settings.update', { claudePath: '/opt/claude' })
    expect(asked).toEqual([null, '/opt/claude'])
    expect(await peer.call('2', 'app.getStatus')).toMatchObject({
      claude: { state: 'found', path: '/opt/claude', version: '2.2.0' }
    })
    await peer.call('3', 'settings.update', { claudeConfig: 'isolated' })
    expect(asked).toHaveLength(2)
  })

  it('does not journal detection results', async () => {
    const core = createCore({ detectCli: async () => ({ path: null, version: null }) })
    const peer = connect(core)
    await core.detectCli()
    expect(await peer.call('1', 'session.current')).toEqual({ session: null, events: [] })
  })
})
