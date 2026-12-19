# Whale

Open-source, local-first macOS app that helps you research Polymarket prediction markets with your own Claude Code.

Whale reads public market data, lets an AI analyse it, and gives you a button that opens the market on Polymarket. You trade there, with your own account. Whale holds no keys and places no orders.

It has three views. In **Chat** you ask your own Claude Code about a market and get an analysis with a link card. In **Markets** you search Polymarket's open markets yourself, see their price history and order book, open one on Polymarket, or start a question about it. In **Positions** you give the address of a Polymarket wallet and see what it holds and how that is doing, read-only. You can keep several conversations and switch between them.

- Product: [`docs/product-plan.md`](docs/product-plan.md)
- Requirements: [`docs/requirements.md`](docs/requirements.md)
- Architecture: [`docs/architecture.md`](docs/architecture.md)
- M1 plan: [`docs/plan-m1.md`](docs/plan-m1.md)

## Development

Requires Node 24 and the Claude Code CLI on your `PATH` (Whale uses your own CLI and login; it never bundles one).

```sh
corepack pnpm install      # pnpm version is pinned in package.json
# If the Electron download is slow or fails on your network:
#   ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ corepack pnpm rebuild electron
corepack pnpm check        # lint, format, typecheck, tests
corepack pnpm dev          # run the app
corepack pnpm build
corepack pnpm --filter @whale/desktop smoke              # headless end-to-end smoke run
WHALE_SMOKE_CHAT=1 corepack pnpm --filter @whale/desktop smoke   # also runs one real turn through Claude Code
WHALE_SMOKE_SCRIPTED=1 corepack pnpm --filter @whale/desktop smoke   # drive the window with a stand-in agent: composer, approval cards, link card
WHALE_SMOKE_SHOTS=/tmp/shots corepack pnpm --filter @whale/desktop smoke   # save pictures of the window, light and dark
```

## Layout

| Path                 | What it is                                                               |
| -------------------- | ------------------------------------------------------------------------ |
| `apps/desktop`       | Electron app: main process, preload bridge, React renderer               |
| `packages/core`      | Core runtime, a pure Node process started by the app over a message port |
| `packages/contracts` | Schemas shared by both: RPC methods, events, market data, link rules     |

## Status (M1)

M1 is a link-only MVP: it analyses Polymarket with your own Claude Code and opens a Polymarket page for you to trade on. It holds no keys and places no orders.

- Packaging: `corepack pnpm --filter @whale/desktop package` builds an arm64 dmg and zip into `apps/desktop/dist`. Without Apple Developer ID credentials in the environment the build is ad-hoc signed and only meant for local testing.
- Languages: English and Simplified Chinese. The interface follows the language of macOS unless you choose one in the top bar.
- Known limits: no Traditional Chinese yet, macOS arm64 only, no auto-update, charts only in the Markets view (not as cards in a conversation), closed positions are not listed.

Whale is a tool, not investment advice. Prediction markets can lose your whole stake; you are responsible for your own trades and for following the rules of any platform you use.

## License

AGPL-3.0-only, except `packages/contracts`, which is Apache-2.0.

The app bundles three typefaces under the SIL Open Font License 1.1: Newsreader (Production Type) and IBM Plex Sans and IBM Plex Mono (IBM). Their licence texts are inside the app, in `out/licenses`.
