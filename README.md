# Whale

Open-source, local-first macOS app that helps you research Polymarket prediction markets with your own Claude Code.

Whale reads public market data, lets an AI analyse it, and gives you a button that opens the market on Polymarket. You trade there, with your own account. Whale holds no keys and places no orders.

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
```

## Layout

| Path                 | What it is                                                               |
| -------------------- | ------------------------------------------------------------------------ |
| `apps/desktop`       | Electron app: main process, preload bridge, React renderer               |
| `packages/core`      | Core runtime, a pure Node process started by the app over a message port |
| `packages/contracts` | Schemas shared by both: RPC methods, events, market data, link rules     |

## License

AGPL-3.0-only, except `packages/contracts`, which is Apache-2.0.
