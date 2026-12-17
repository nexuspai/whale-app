import type { BrowserWindow } from 'electron'
import type { SessionEvent } from '@whale/contracts'
import type { CoreClient } from './core-client'

/**
 * `electron . --smoke`: starts the real app with a hidden window, exercises the whole path
 * (core process, network, link issue and validation, renderer) and exits. Set
 * WHALE_SMOKE_CHAT=1 to also run one real turn through the user's Claude Code.
 */
export async function runSmoke(deps: {
  core: CoreClient
  window: BrowserWindow
  report: (report: Record<string, unknown>) => void
  finish: (code: number) => void
}): Promise<void> {
  const { core, window, finish } = deps
  const report: Record<string, unknown> = { smoke: true }
  const timeout = setTimeout(() => finish(1), 150_000)
  let code = 0
  try {
    report.ping = await core.request('app.ping', {}, 'main')
    const settingsBefore = await core.request('settings.get', {}, 'ui')
    report.settings = { default: settingsBefore.claudeConfig }

    // Claude Code detection happens in the background; give it a moment.
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const status = await core.request('app.getStatus', {}, 'main')
      if (status.claude.path) {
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
  } catch (error) {
    code = 1
    report.error = error instanceof Error ? error.message : String(error)
  }
  clearTimeout(timeout)
  deps.report(report)
  deps.finish(code)
}
