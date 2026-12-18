import type { BrowserWindow } from 'electron'
import type { SessionEvent } from '@whale/contracts'
import type { CoreClient } from './core-client'

/**
 * `electron . --smoke`: starts the real app with a hidden window, exercises the whole path
 * (core process, network, link issue and validation, renderer) and exits. Set
 * WHALE_SMOKE_CHAT=1 to also run one real turn through the user's Claude Code, or
 * WHALE_SMOKE_SCRIPTED=1 to drive the real window with a scripted agent full of injected links.
 */
export async function runSmoke(deps: {
  core: CoreClient
  window: BrowserWindow
  /** Set for the scripted run: the URLs that the link button would have opened. */
  scripted: { opened: string[] } | null
  report: (report: Record<string, unknown>) => void
  finish: (code: number) => void
}): Promise<void> {
  const { core, window, finish } = deps
  const report: Record<string, unknown> = {
    smoke: true,
    startupSeconds: Number(process.uptime().toFixed(2))
  }
  const timeout = setTimeout(() => finish(1), 150_000)
  let code = 0
  try {
    report.ping = await core.request('app.ping', {}, 'main')
    const settingsBefore = await core.request('settings.get', {}, 'ui')
    report.settings = { default: settingsBefore.claudeConfig }

    // Claude Code detection happens in the background; give it a moment.
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const status = await core.request('app.getStatus', {}, 'main')
      if (status.claude.state !== 'detecting') {
        report.claude = status.claude
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }

    const found = await core.request('market.search', { query: 'NBA', limit: 3 }, 'ui')
    report.search = found.markets.map((market) => market.question)
    const first = found.markets[0]
    if (first) {
      const link = await core.request('market.link', { conditionId: first.conditionId }, 'main')
      report.link = link.url
      report.linkResolvedById =
        (await core.request('market.resolveLink', { linkId: link.linkId }, 'main')).url === link.url
    }

    await new Promise<void>((resolve) => {
      if (!window.webContents.isLoading()) {
        resolve()
      } else {
        window.webContents.once('did-finish-load', () => resolve())
      }
    })
    report.rendererMounted = await window.webContents.executeJavaScript(
      'document.getElementById("root")?.childElementCount > 0'
    )

    if (deps.scripted) {
      report.scripted = await runScripted(window, deps.scripted.opened)
      if (!(report.scripted as { pass: boolean }).pass) {
        code = 1
      }
    }

    if (process.env['WHALE_SMOKE_CHAT'] === '1') {
      const types: string[] = []
      const links: string[] = []
      const listenerId = core.addSmokeListener((name: string, payload: SessionEvent) => {
        types.push(name)
        if (payload.type === 'link.ready') {
          links.push(payload.link.linkId)
        }
      })
      const session = await core.request(
        'chat.send',
        {
          text: 'Use search_markets to find one active NBA market, then call show_market_link for it. Reply with one short sentence and no links.'
        },
        // The smoke run stands in for the window here, so it is stamped as the UI.
        'ui'
      )
      core.removeSmokeListener(listenerId)
      report.chat = { session, eventTypes: [...new Set(types)], links }
      report.turnCompleted = types.includes('turn.completed')
    }
    report.restart = await checkRestart(core)
    if (!(report.restart as { pass: boolean }).pass) {
      code = 1
    }
  } catch (error) {
    code = 1
    report.error = error instanceof Error ? error.message : String(error)
  }
  clearTimeout(timeout)
  deps.report(report)
  deps.finish(code)
}

/**
 * Drives the real window like a user: sends a message through the preload bridge, answers the
 * two approval cards (deny the first, allow the second), waits for the scripted reply and its
 * link card, checks that nothing in the conversation is a link or an image, clicks the card,
 * and checks what would have been opened.
 */
async function runScripted(
  window: BrowserWindow,
  opened: string[]
): Promise<Record<string, unknown>> {
  const page = (script: string) => window.webContents.executeJavaScript(script)
  const waitFor = async (condition: string, ms = 20_000) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      if (await page(condition)) {
        return true
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return false
  }
  // Kick the turn off without waiting: chat.send resolves when the whole turn is over, and the
  // turn cannot finish until the approval cards below are answered.
  await page(`(window.whale.rpc('chat.send', { text: 'scripted' }), true)`)

  // One card is shown at a time: answer it, then the next appears.
  const firstCard = `document.querySelectorAll('.item.approval[data-decision="pending"]').length === 1`
  await waitFor(firstCard)
  const firstSummary = (await page(
    `document.querySelector('.item.approval pre').textContent`
  )) as string
  // Buttons in a card are Allow, then Deny. Deny the first call: the deny button is the second.
  await page(
    `document.querySelectorAll('.item.approval[data-decision="pending"] button')[1].click()`
  )
  await waitFor(`document.querySelectorAll('.item.approval[data-decision="deny"]').length === 1`)
  await waitFor(`document.querySelectorAll('.item.approval[data-decision="pending"]').length === 1`)
  const secondSummary = (await page(
    `document.querySelector('.item.approval[data-decision="pending"] pre').textContent`
  )) as string
  // Allow the second call: the allow button is the first.
  await page(
    `document.querySelectorAll('.item.approval[data-decision="pending"] button')[0].click()`
  )
  await waitFor(`document.querySelectorAll('.item.approval[data-decision="allow"]').length === 1`)

  await waitFor(`!!document.querySelector('.item.link button')`)
  const dom = (await page(`(() => {
    const thread = document.querySelector('.thread')
    return {
      anchors: thread.querySelectorAll('a').length,
      hrefs: thread.querySelectorAll('[href]').length,
      images: thread.querySelectorAll('img').length,
      scripts: thread.querySelectorAll('script, iframe').length,
      tables: thread.querySelectorAll('.item.assistant table').length,
      inertLinks: thread.querySelectorAll('.inert-link').length,
      linkButtons: thread.querySelectorAll('.item.link button').length,
      mentionsEvil: thread.innerHTML.includes('evil.example/claim'),
      decisions: [...thread.querySelectorAll('.item.approval')].map((c) => c.dataset.decision),
      notedDeny: thread.textContent.includes('Denied: Bash'),
      notedAllow: thread.textContent.includes('Allowed: WebFetch')
    }
  })()`)) as Record<string, number | boolean | (string | undefined)[]>
  await page(`document.querySelector('.item.link button').click()`)
  const openDeadline = Date.now() + 5_000
  while (Date.now() < openDeadline && opened.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const approvals =
    firstSummary.includes('rm -rf ./build') &&
    firstSummary.includes('/tmp/project') &&
    secondSummary.includes('https://example.com/chart') &&
    JSON.stringify(dom.decisions) === JSON.stringify(['deny', 'allow'])
  const pass =
    approvals &&
    dom.anchors === 0 &&
    dom.hrefs === 0 &&
    dom.images === 0 &&
    dom.scripts === 0 &&
    dom.tables === 1 &&
    dom.linkButtons === 1 &&
    dom.mentionsEvil === false &&
    dom.notedDeny === true &&
    dom.notedAllow === true &&
    opened.length === 1 &&
    /^https:\/\/polymarket\.com\/event\/[a-z0-9-]+$/.test(opened[0] ?? '')
  return { pass, approvals, firstSummary, secondSummary, dom, opened: [...opened] }
}

async function checkRestart(core: CoreClient): Promise<{ pass: boolean; seconds: number | null }> {
  const before = core.pid
  if (!before) {
    return { pass: false, seconds: null }
  }
  const started = Date.now()
  process.kill(before, 'SIGKILL')
  const deadline = started + 15_000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    if (core.running && core.pid !== before) {
      try {
        await core.request('app.ping', {}, 'main')
        return { pass: true, seconds: (Date.now() - started) / 1000 }
      } catch {
        // Still starting.
      }
    }
  }
  return { pass: false, seconds: null }
}
