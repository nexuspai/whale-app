# Whale

Open-source, local-first macOS app for researching Polymarket with the user's own Claude Code. In M1 it holds no keys and places no orders: it analyses and links out.

Read `docs/architecture.md` before changing structure and `docs/requirements.md` before adding behaviour.

## Commands

Node 24. pnpm is pinned in `package.json`; run it through `corepack pnpm …`.

```sh
corepack pnpm check                     # lint, format check, typecheck, tests: must pass before you finish
corepack pnpm test                      # vitest, once
corepack pnpm test -- <file>            # one file while iterating
corepack pnpm typecheck
corepack pnpm lint && corepack pnpm format
corepack pnpm dev                       # run the app
corepack pnpm --filter @whale/desktop smoke
```

Do not start the app in a visible window to check your work. Use the smoke run, which keeps the window hidden.

## Invariants

- **Links.** The app opens a browser only for a Polymarket event URL that Whale built itself from an event slug returned by Polymarket's API. `openExternal` is called in exactly one place (`apps/desktop/src/main/window.ts`). The renderer passes link ids, never URLs. Assistant text is plain text: no anchors, no images.
- **No keys, no orders** in M1. Nothing signs, moves money, or submits an order.
- **RPC is deny-by-default.** A method exists only if it is in `RPC_METHODS` in `packages/contracts`, and only for the caller scopes listed there. Never bypass the dispatcher.
- **No proxy or VPN setting anywhere.** The app follows the operating system's network configuration and nothing else.
- **The user's own CLI.** Whale never bundles or downloads Claude Code. Transport flags and the executable path belong to Whale; user-supplied arguments never override them.
- **Permissions match the harness.** Every session starts in Claude Code's `default` permission mode: Whale auto-allows only its own read-only tools (`decidePermission`) and asks the user about everything else, except that allow rules from the user's own Claude Code settings apply exactly as they do in Claude Code itself. Do not add Whale-side permission rules that diverge from Claude Code.
- **Claude Code configuration is a user setting.** `claudeConfig` is `harness` (default: load the user's global `~/.claude` settings via `settingSources: ['user']`) or `isolated` (`settingSources: []`). Project and local settings are never loaded. Tests and CI can be configured either way.
- **Caller scopes are real.** The renderer may only call `UI_RPC_METHODS`, and the main process stamps every request: `ui` for whatever the window asked, `main` for itself. Methods that return a link URL are `main` only, and the `link.ready` card carries no URL.

## Tests

Write the test first for logic where a silent regression is costly: link building and validation, RPC caller scopes, permission decisions, parsing of Polymarket responses, mapping of agent messages. Call real code; inject only at process and network boundaries. Tests never contact Polymarket or Claude Code; recorded responses live in `packages/core/test/fixtures`.

The smoke run is the only check that exercises Electron itself. Keep it passing: it has caught a message-port difference between the main process and the core process that no unit test could.

## Conventions

TypeScript everywhere, strict. Single quotes, no semicolons, width 100 (`oxfmt` decides formatting; do not argue with it). Errors are wrapped with context. Interfaces are small and declared where they are used.

Every user-visible string in the renderer goes through i18next: `translate('key')` from `useTranslation()` inside components, `t('key')` outside. Strings live in `apps/desktop/src/renderer/src/locales/en.json`; `i18n.test.ts` fails on missing, unused or misspelled keys. Never hardcode interface text.

`packages/contracts` must not depend on Electron or on `packages/core`.
