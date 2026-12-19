import { nativeTheme, type BrowserWindow } from 'electron'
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
 * WHALE_SMOKE_SHOTS=<dir> saves pictures of the hidden window to that directory, in both
 * the light and the dark appearance.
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
    report.fonts = await checkFonts(window)
    if (!(report.fonts as { loaded: boolean }).loaded) {
      code = 1
    }
    await shots(window, 'empty')
    // The narrowest window the app allows: everything in the top bar has to still fit.
    const [width, height] = window.getContentSize() as [number, number]
    window.setContentSize(720, 560)
    // A hidden window needs a moment to lay itself out again after a resize.
    await new Promise((resolve) => setTimeout(resolve, 800))
    await shots(window, 'narrow')
    report.narrow = await window.webContents.executeJavaScript(
      `(() => {
        const bar = document.querySelector('.topbar')
        const last = bar.lastElementChild.getBoundingClientRect()
        const first = bar.firstElementChild.getBoundingClientRect()
        return {
          fits: first.left >= 0 && last.right <= bar.clientWidth + 1,
          barWidth: bar.clientWidth,
          lastRight: last.right
        }
      })()`
    )
    window.setContentSize(width, height)
    if ((report.narrow as { fits: boolean }).fits === false) {
      code = 1
    }

    report.language = await checkLanguage(window, core)
    if (!(report.language as { pass: boolean }).pass) {
      code = 1
    }
    report.positions = await checkPositions(window, core)
    if (!(report.positions as { pass: boolean }).pass) {
      code = 1
    }

    if (deps.scripted) {
      // The conversation is left in Chinese from here on, so its cards and menus are seen in
      // that language too.
      report.scripted = await runScripted(window, deps.scripted.opened)
      if (!(report.scripted as { pass: boolean }).pass) {
        code = 1
      }
      await shots(window, 'scripted')
      report.markets = await checkMarkets(window, deps.scripted.opened)
      if (!(report.markets as { pass: boolean }).pass) {
        code = 1
      }
      report.conversations = await checkConversations(window, deps.scripted.opened)
      if (!(report.conversations as { pass: boolean }).pass) {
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
      const turn = core.request(
        'chat.send',
        {
          text: 'Use search_markets to find one active NBA market, then call show_market_link for it. Reply with one short sentence and no links.'
        },
        // The smoke run stands in for the window here, so it is stamped as the UI.
        'ui'
      )
      // A picture of the reply while it is still arriving, if the model streamed any text.
      const streamed = await waitForPage(
        window,
        `!!document.querySelector('.item.assistant.streaming')`,
        60_000
      )
      if (streamed) {
        await shots(window, 'streaming')
      }
      const session = await turn
      core.removeSmokeListener(listenerId)
      report.chat = { session, eventTypes: [...new Set(types)], links, streamed }
      report.turnCompleted = types.includes('turn.completed')
      await shots(window, 'chat')
    }
    report.restart = await checkRestart(core)
    if (!(report.restart as { pass: boolean }).pass) {
      code = 1
    }
    // Core started again: the window asked it for the settings and shows the same language.
    const kept = await waitForPage(window, `document.documentElement.lang === 'zh-CN'`, 10_000)
    report.languageAfterRestart = kept
    if (!kept) {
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

async function waitForPage(window: BrowserWindow, condition: string, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(condition)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return false
}

async function shots(window: BrowserWindow, name: string): Promise<void> {
  if (!SHOTS_DIR) {
    return
  }
  mkdirSync(SHOTS_DIR, { recursive: true })
  const original = nativeTheme.themeSource
  for (const theme of ['light', 'dark'] as const) {
    nativeTheme.themeSource = theme
    // A hidden window paints only when something asks it to. The first picture would catch
    // buttons at the very start of their colour transition, still in the previous appearance,
    // so one frame is drawn and thrown away first, and the transition is given time to end.
    await window.webContents.capturePage()
    await new Promise((resolve) => setTimeout(resolve, 500))
    const image = await window.webContents.capturePage()
    writeFileSync(join(SHOTS_DIR, `${name}-${theme}.png`), image.toPNG())
  }
  nativeTheme.themeSource = original
}

/**
 * The three typefaces ship with the app. A packaged build serves them from its own asar under
 * a strict content security policy, so this is checked in the real window.
 */
async function checkFonts(window: BrowserWindow): Promise<Record<string, unknown>> {
  const families = ['Newsreader Variable', 'IBM Plex Sans', 'IBM Plex Mono']
  const faces = (await window.webContents.executeJavaScript(`(async () => {
    const families = ${JSON.stringify(families)}
    await Promise.all(families.map((family) => document.fonts.load('16px "' + family + '"')))
    return families.map((family) => [...document.fonts].filter(
      (face) => face.family.replace(/"/g, '') === family && face.status === 'loaded'
    ).length)
  })()`)) as number[]
  const counts = Object.fromEntries(families.map((family, index) => [family, faces[index] ?? 0]))
  return { loaded: faces.every((count) => count > 0), ...counts }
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
    inputEnabled: boolean
    sendEnabled: boolean
    statusText: string
  } = { onboarding: false, inputEnabled: false, sendEnabled: false, statusText: '' }
  while (Date.now() < deadline) {
    state = await page(`(() => {
      const input = document.querySelector('.composer textarea')
      if (input && !input.disabled && !input.value) {
        // Send stays disabled until there is something to send, so type first.
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'x')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return {
        onboarding: !!document.querySelector('.onboarding'),
        inputEnabled: !!input && !input.disabled,
        sendEnabled: !document.querySelector('.composer button[type="submit"]').disabled,
        // A missing translation key shows up as the key itself or as "[object Object]".
        statusText: document.querySelector('.status')?.textContent ?? ''
      }
    })()`)
    if (state.onboarding || (state.inputEnabled && state.sendEnabled)) {
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const usable = state.onboarding || (state.inputEnabled && state.sendEnabled)
  const statusShown = state.statusText.length > 0 && !state.statusText.includes('app.')
  // Leave the composer as it was found.
  await page(`(() => {
    const input = document.querySelector('.composer textarea')
    if (input && input.value === 'x') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    return true
  })()`)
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
  const waitFor = (condition: string, ms = 20_000) => waitForPage(window, condition, ms)
  // Type into the composer and press Enter, as a user would. Not awaited: the request
  // resolves when the whole turn is over, and the turn cannot finish until the cards below
  // are answered.
  await page(`(() => {
    const input = document.querySelector('.composer textarea')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, 'scripted')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    return true
  })()`)
  const started = await waitFor(`document.querySelectorAll('.item.user').length === 1`, 10_000)

  // One card is shown at a time: answer it, then the next appears.
  const firstCard = `document.querySelectorAll('.item.approval[data-decision="pending"]').length === 1`
  await waitFor(firstCard)
  const firstSummary = (await page(
    `document.querySelector('.item.approval pre').textContent`
  )) as string
  await shots(window, 'approval')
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
      notedAllow: thread.textContent.includes('Allowed: WebFetch'),
      scrollable: thread.scrollHeight - thread.clientHeight > 0
    }
  })()`)) as Record<string, number | boolean | (string | undefined)[]>
  // A reader who scrolls back up must not be dragged to the bottom, and must be able to
  // return there in one click.
  await page(`(() => {
    const thread = document.querySelector('.thread')
    thread.scrollTop = 0
    return true
  })()`)
  const jumpShown = await waitFor(`!!document.querySelector('.jump')`, 5_000)
  await shots(window, 'scrolled-up')
  await page(`(document.querySelector('.jump')?.click(), true)`)
  const jumpHidden = await waitFor(`!document.querySelector('.jump')`, 5_000)
  const backAtBottom = await page(`(() => {
    const thread = document.querySelector('.thread')
    return thread.scrollHeight - thread.scrollTop - thread.clientHeight <= 48
  })()`)
  const follow = {
    jumpShown,
    jumpHidden,
    backAtBottom,
    ok: !dom.scrollable || (jumpShown && jumpHidden && backAtBottom)
  }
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
    follow.ok &&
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
  return {
    pass,
    started,
    follow,
    approvals,
    firstSummary,
    secondSummary,
    dom,
    opened: [...opened]
  }
}

/**
 * The Markets view, as a reader uses it: switch to it, search, open a market for its order
 * book, leave for Polymarket from it, and start a question about it. Nothing in the view may
 * be a link or an image, and leaving goes through the same link card as the conversation.
 */
async function checkMarkets(
  window: BrowserWindow,
  opened: string[]
): Promise<Record<string, unknown>> {
  const page = (script: string) => window.webContents.executeJavaScript(script)
  await page(`document.querySelectorAll('.switch button')[1].click()`)
  const shown = await page(
    `!document.querySelector('.markets').hidden && document.querySelector('.view').hidden`
  )
  await shots(window, 'market-start')
  await page(`(() => {
    const input = document.querySelector('.market-search input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'NBA')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.form.requestSubmit()
    return true
  })()`)
  const listed = await waitForPage(
    window,
    `document.querySelectorAll('.market-list .market').length > 1`,
    20_000
  )
  await shots(window, 'markets')
  // The first market already has its card from the conversation; take another one.
  await page(`document.querySelectorAll('.market-row')[1].click()`)
  const bookRead = await waitForPage(
    window,
    `!!document.querySelector('.market .ladder tbody tr')`,
    20_000
  )
  // The price charts: drawn for the range that is selected, redrawn for another, and read
  // wherever the pointer is.
  const chartDrawn = await waitForPage(
    window,
    `!!document.querySelector('.market .chart path.line')`,
    20_000
  )
  const readout = () => page(`document.querySelector('.chart-readout')?.textContent ?? ''`)
  const latest = await readout()
  const month = `document.querySelectorAll('.chart-controls .switch button')[2]`
  await page(`${month}.click()`)
  const monthChosen = await waitForPage(
    window,
    `${month}.getAttribute('aria-pressed') === 'true'`,
    5_000
  )
  const monthRead = await waitForPage(
    window,
    `document.querySelector('.charts')?.getAttribute('data-loading') === 'false'`,
    20_000
  )
  await shots(window, 'market-open')
  await page(`(() => {
    const svg = document.querySelector('.market .chart')
    const box = svg.getBoundingClientRect()
    svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: box.left + box.width * 0.25, clientY: box.top + box.height / 2 }))
    return true
  })()`)
  const hovered = await waitForPage(
    window,
    `!!document.querySelector('.market .chart .crosshair') && !!document.querySelector('.market .chart .dot')`,
    5_000
  )
  const pointed = await readout()
  await page(`(() => {
    const svg = document.querySelector('.market .chart')
    const box = svg.getBoundingClientRect()
    svg.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, clientX: box.left - 40, clientY: box.top - 40 }))
    return true
  })()`)
  const left = await waitForPage(
    window,
    `!document.querySelector('.market .chart .crosshair')`,
    5_000
  )
  const dom = (await page(`(() => {
    const view = document.querySelector('.markets')
    const openedMarket = view.querySelector('.market[data-open="true"]')
    return {
      anchors: view.querySelectorAll('a').length,
      hrefs: view.querySelectorAll('[href]').length,
      // Nothing that can load or embed content from elsewhere. A chart is an inline SVG of
      // lines and words, drawn by the app; the elements named here are not that.
      media: view.querySelectorAll('img, picture, image, iframe, script, object, embed, use, foreignObject').length,
      ladderRows: view.querySelectorAll('.ladder tbody tr').length,
      question: openedMarket.querySelector('.question').textContent,
      prices: [...openedMarket.querySelectorAll('.price .value')].map((n) => n.textContent),
    // The draft names the market by the id Whale knows it under.
    conditionId: openedMarket.dataset.id
    }
  })()`)) as {
    anchors: number
    hrefs: number
    media: number
    ladderRows: number
    question: string
    prices: string[]
    conditionId: string
  }
  const before = opened.length
  await page(`document.querySelector('.market-actions [data-action="open"]').click()`)
  const leaveDeadline = Date.now() + 5_000
  while (Date.now() < leaveDeadline && opened.length === before) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  // The card is in the conversation too, as every link Whale issues is.
  const cardAdded = await waitForPage(
    window,
    `document.querySelectorAll('.thread .item.link').length === 2`,
    10_000
  )
  await page(`document.querySelector('.market-actions [data-action="ask"]').click()`)
  // Back in the conversation, and only the conversation: exactly one view is in front.
  const asked = (await page(`(() => ({
    back: !document.querySelector('.view').hidden && document.querySelector('.markets').hidden,
    draft: document.querySelector('.composer textarea').value
  }))()`)) as { back: boolean; draft: string }
  const question = dom.question
  const url = opened[before] ?? ''
  const pass =
    shown &&
    listed &&
    bookRead &&
    dom.anchors === 0 &&
    dom.hrefs === 0 &&
    dom.media === 0 &&
    dom.ladderRows > 0 &&
    opened.length === before + 1 &&
    /^https:\/\/polymarket\.com\/event\/[a-z0-9-]+$/.test(url) &&
    cardAdded &&
    // Two charts, one per outcome, with a line each; the month range has data too.
    chartDrawn &&
    monthChosen &&
    monthRead &&
    (await page(`document.querySelectorAll('.market .chart path.line').length === 2`)) &&
    hovered &&
    pointed !== latest &&
    left &&
    asked.back &&
    asked.draft.includes(question) &&
    asked.draft.includes(dom.conditionId)
  return {
    pass,
    shown,
    listed,
    bookRead,
    dom,
    opened: url,
    cardAdded,
    chart: { drawn: chartDrawn, monthChosen, monthRead, hovered, left, latest, pointed },
    draft: asked.draft
  }
}

/**
 * Conversations, as a reader uses them: open the menu, start a new conversation, open the
 * menu again, come back to the one before, and find everything still there and still working.
 */
async function checkConversations(
  window: BrowserWindow,
  opened: string[]
): Promise<Record<string, unknown>> {
  const page = (script: string) => window.webContents.executeJavaScript(script)
  const menuIsOpen = `document.querySelector('.menu')?.matches(':popover-open') ?? false`
  const titles = async () =>
    (await page(
      `[...document.querySelectorAll('.menu .entry .title')].map((node) => node.textContent)`
    )) as string[]
  const openMenu = async () => {
    await page(`document.querySelector('.sessions').click()`)
    return waitForPage(window, menuIsOpen, 5_000)
  }
  const firstOpen = await openMenu()
  const listed = await waitForPage(
    window,
    `document.querySelectorAll('.menu .entry').length === 1`,
    10_000
  )
  const before = await titles()
  await page(`document.querySelector('.menu [data-action="new"]').click()`)
  const cleared = await waitForPage(
    window,
    `document.querySelectorAll('.thread .item').length === 0 && !(${menuIsOpen})`,
    10_000
  )
  const secondOpen = await openMenu()
  const two = await waitForPage(
    window,
    `document.querySelectorAll('.menu .entry').length === 2`,
    10_000
  )
  const after = await titles()
  // The menu sits under its button, inside the window.
  const placed = (await page(`(() => {
    const menu = document.querySelector('.menu').getBoundingClientRect()
    const button = document.querySelector('.sessions').getBoundingClientRect()
    return menu.width > 0 && menu.top >= button.bottom && menu.left >= 0 && menu.right <= innerWidth
  })()`)) as boolean
  await shots(window, 'conversations')
  await page(`document.querySelector('.menu .entry[data-current="false"]').click()`)
  const restored = await waitForPage(
    window,
    `document.querySelectorAll('.thread .item.user').length === 1 &&
      document.querySelectorAll('.thread .item.approval').length === 2 &&
      document.querySelectorAll('.thread .item.link').length === 2 &&
      !(${menuIsOpen})`,
    10_000
  )
  // A card in the conversation that was left still opens.
  const count = opened.length
  await page(`document.querySelectorAll('.thread .item.link button')[1].click()`)
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && opened.length === count) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const pass =
    firstOpen &&
    listed &&
    before.length === 1 &&
    before[0] === 'scripted' &&
    cleared &&
    secondOpen &&
    two &&
    after.length === 2 &&
    // The new one is titled by the interface, in whatever language it is in.
    after[0] !== 'scripted' &&
    after[1] === 'scripted' &&
    placed &&
    restored &&
    opened.length === count + 1
  return { pass, firstOpen, listed, before, cleared, secondOpen, two, after, placed, restored }
}

/**
 * The interface in Chinese, chosen from the top bar: every word on screen changes, nothing is
 * left as the name of a missing string, and the choice is saved.
 */
async function checkLanguage(
  window: BrowserWindow,
  core: CoreClient
): Promise<Record<string, unknown>> {
  const page = (script: string) => window.webContents.executeJavaScript(script)
  const choose = (value: string) =>
    page(`(() => {
      const select = document.querySelector('.config select.language')
      select.value = ${JSON.stringify(value)}
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    })()`)
  const shown = () =>
    page(`(() => ({
      lang: document.documentElement.lang,
      view: document.querySelector('.switch button:nth-child(2)').textContent,
      placeholder: document.querySelector('.composer textarea').placeholder,
      footnote: document.querySelector('.footnote').textContent,
      // A string that is missing from a translation shows up as the name of its key.
      leaked: document.body.innerText.match(/\\b(?:app|chat|markets|onboarding)\\.[a-zA-Z]+(?:\\.[a-zA-Z]+)+/g) ?? []
    }))()`) as Promise<{
      lang: string
      view: string
      placeholder: string
      footnote: string
      leaked: string[]
    }>
  await choose('zh')
  await waitForPage(window, `document.documentElement.lang === 'zh-CN'`, 10_000)
  const chinese = await shown()
  await shots(window, 'chinese')
  await page(`document.querySelectorAll('.switch button')[1].click()`)
  await shots(window, 'chinese-markets')
  await page(`document.querySelectorAll('.switch button')[0].click()`)
  const saved = (await core.request('settings.get', {}, 'main')).language
  // English on request, and then back to Chinese for the rest of the run.
  await choose('en')
  await waitForPage(window, `document.documentElement.lang === 'en'`, 10_000)
  const english = await shown()
  await choose('zh')
  await waitForPage(window, `document.documentElement.lang === 'zh-CN'`, 10_000)
  const pass =
    chinese.lang === 'zh-CN' &&
    chinese.view === '市场' &&
    chinese.placeholder === '问一个市场…' &&
    chinese.footnote === 'Whale 只做研究：不保管密钥，不下单，内容不构成投资建议。' &&
    chinese.leaked.length === 0 &&
    saved === 'zh' &&
    english.view === 'Markets' &&
    english.leaked.length === 0
  return { pass, chinese, english: english.view, saved }
}

/**
 * The Positions view, as a reader uses it: open it, be refused an address that is not one,
 * watch a wallet that holds nothing, find that said plainly, and stop watching it.
 */
async function checkPositions(
  window: BrowserWindow,
  core: CoreClient
): Promise<Record<string, unknown>> {
  const page = (script: string) => window.webContents.executeJavaScript(script)
  const view = `document.querySelector('.positions')`
  const type = (value: string) =>
    page(`(() => {
      const input = document.querySelector('.positions-form input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.form.requestSubmit()
      return true
    })()`)
  await page(`document.querySelectorAll('.switch button')[2].click()`)
  const shown = await page(
    `!${view}.hidden && document.querySelector('.view').hidden && document.querySelector('.markets').hidden`
  )
  await shots(window, 'positions-start')
  await type('0x123')
  const refused = await waitForPage(window, `!!document.querySelector('.positions .notice')`, 5_000)
  // A well-formed address that holds nothing. Not the zero address: Polymarket refuses that
  // one, because it is one of its own contracts.
  const EMPTY = '0x1234567890abcdef1234567890abcdef12345678'
  await type(EMPTY)
  const watching = await waitForPage(window, `${view}.dataset.state !== 'intro'`, 10_000)
  const empty = await waitForPage(window, `${view}.dataset.state === 'empty'`, 20_000)
  await shots(window, 'positions-empty')
  const media = await page(
    `${view}.querySelectorAll('a, [href], img, picture, image, iframe, script, object, embed, use, foreignObject').length`
  )
  await page(`document.querySelector('.positions-bar button').click()`)
  const stopped = await waitForPage(window, `${view}.dataset.state === 'intro'`, 10_000)
  await page(`document.querySelectorAll('.switch button')[0].click()`)
  const saved = (await core.request('settings.get', {}, 'main')).watchAddress
  const pass =
    shown &&
    refused &&
    watching &&
    empty &&
    media === 0 &&
    stopped &&
    // Refused before it reached the settings, and forgotten when the reader stopped watching.
    saved === null
  return { pass, shown, refused, watching, empty, media, stopped, saved }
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
