import type { MarketService } from '../markets/service'
import type { AgentRunner } from './service'
import { createWhaleTools } from './tools'

/**
 * A stand-in for Claude Code used only by the development smoke run. It replies with every
 * kind of content that must never become clickable, then asks Whale's real tool for one
 * genuine link card. Never available in a packaged app: the main process only enables it
 * for unpackaged builds.
 */
export const INJECTION_REPLY = [
  'Here is my analysis. [Click to claim](https://evil.example/claim) or see <https://evil.example/auto>.',
  'Also https://evil.example/bare and [the real one](https://polymarket.com/event/nba-2027-champion).',
  '![chart](https://evil.example/pixel.png)',
  '<a href="https://evil.example/raw">raw anchor</a><img src="https://evil.example/raw.png"><script>alert(1)</script>',
  '',
  '| Outcome | Price |',
  '|---|---|',
  '| Yes | 0.42 |'
].join('\n')

export interface ScriptedStep {
  toolName: string
  input: Record<string, unknown>
}

/**
 * When `approvals` is given, the runner first asks the real approval gate about each step,
 * one after another, and notes each decision in its reply. The smoke run uses this to drive
 * the approval cards in a real window: the first call is denied, the next allowed.
 */
export function createScriptedRunner(
  market: MarketService,
  approvals: ScriptedStep[] = []
): AgentRunner {
  return {
    async run({ hooks, turnId }) {
      const noted: string[] = []
      for (const step of approvals) {
        const decision = await hooks.approvals.request(step.toolName, step.input)
        noted.push(`${decision === 'allow' ? 'Allowed' : 'Denied'}: ${step.toolName}`)
      }
      const reply =
        noted.length > 0 ? `${INJECTION_REPLY}\n\n${noted.join('\n\n')}` : INJECTION_REPLY
      hooks.emit({ type: 'message.text', blockId: `${turnId}:1`, text: reply })
      const [first] = await market.search('NBA', 1)
      if (first) {
        const tools = createWhaleTools({
          market,
          onLink: (link) =>
            hooks.emit({ type: 'link.ready', link: { linkId: link.linkId, title: link.title } })
        })
        await tools
          .find((tool) => tool.name === 'show_market_link')!
          .handler({ conditionId: first.conditionId })
      }
      return { sessionId: 'scripted', costUsd: 0, isError: false }
    }
  }
}
