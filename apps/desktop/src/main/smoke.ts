import type { BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionEvent } from '@whale/contracts'
import type { CoreClient } from './core-client'

/** Set to a directory to save pictures of the hidden window there: WHALE_SMOKE_SHOTS=/tmp/shots. */
const SHOTS_DIR = process.env['WHALE_SMOKE_SHOTS']

/**
 * `electron . --smoke`: starts the real app with a hidden window, exercises the whole path
 * (core process, network, link issue and validation, renderer) and exits. Set
 * WHALE_SMOKE_CHAT=1 to also run one real turn through the user's Claude Code, or
 * WHALE_SMOKE_SCRIPTED=1 to drive the real window with a scripted agent full of injected links.
 * WHALE_SMOKE_SHOTS=<dir> saves pictures of the hidden window to that directory.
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
    report.composer = await checkComposer(window)
    if (!(report.composer as { usable: boolean }).usable) {
      code = 1
    }
    await shot(window, 'empty')

    if (deps.scripted) {
      report.scripted = await runScripted(window, deps.scripted.opened)
      if (!(report.scripted as { pass: boolean }).pass) {
        code = 1
      }
      await shot(window, 'scripted')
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

async function shot(window: BrowserWindow, name: string): Promise<void> {
  if (!SHOTS_DIR) {
    return
  }
  mkdirSync(SHOTS_DIR, { recursive: true })
  const image = await window.webContents.capturePage()
  writeFileSync(join(SHOTS_DIR, `${name}.png`), image.toPNG())
}

/**
 * The composer has to become usable without the user doing anything: a window that only
 * learns the turn state from live events could never send a first message.
 */
async function checkComposer(window: BrowserWindow): Promise<Record<string, unknown>> {
  const page = (script: string) => window.webContents.executeJavaScript(script)
  const deadline = Date.now() + 15_000
  let state: {
    onboarding: boolean
    sendEnabled: boolean
    stopShown: boolean
    statusText: string
  } = { onboarding: false, sendEnabled: false, stopShown: false, statusText: '' }
  while (Date.now() < deadline) {
    state = await page(`(() => {
      const composer = document.querySelector('.composer')
      return {
        onboarding: !!document.querySelector('.onboarding'),
        sendEnabled: !composer.querySelector('button[type="submit"]').disabled,
        stopShown: !!composer.querySelector('button[type="button"]'),
        // A missing translation key shows up as the key itself or as "[object Object]".
        statusText: document.querySelector('.status')?.textContent ?? ''
      }
    })()`)
    if (state.onboarding || state.sendEnabled) {
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const usable = state.onboarding || state.sendEnabled
  const statusShown = state.statusText.length > 0 && !state.statusText.includes('app.')
  return { usable, onboarding: state.onboarding, sendEnabled: state.sendEnabled, statusShown }
}

/**
 * Drives the real window like a user: types into the composer and submits the form, answers the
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
  // Type into the composer and submit the form, as a user would. Not awaited: the request
  // resolves when the whole turn is over, and the turn cannot finish until the cards below
  // are answered.
  await page(`(() => {
    const input = document.querySelector('.composer input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'scripted')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.composer').requestSubmit()
    return true
  })()`)
  const started = await waitFor(`document.querySelectorAll('.item.user').length === 1`, 10_000)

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
    started &&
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
  return { pass, started, approvals, firstSummary, secondSummary, dom, opened: [...opened] }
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
