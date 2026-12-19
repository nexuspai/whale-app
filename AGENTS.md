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

- **Links.** The app opens a browser only for a Polymarket event URL that Whale built itself from an event slug returned by Polymarket's API. `openExternal` is called in exactly one place (`apps/desktop/src/main/window.ts`). The renderer passes link ids, never URLs. Assistant text goes through `SafeMarkdown`: links become their text, images their alt text, raw HTML is dropped; `markdown.test.tsx` proves no anchor or image can come out of it. Never add another link or image source to the renderer (the onboarding install address is plain text for this reason). The price charts are inline SVG that the app draws itself from numbers; they are not an image, and nothing in the renderer fetches one.
- **No keys, no orders** in M1. Nothing signs, moves money, or submits an order. Reading what a wallet holds (`positions.list`) is as close as the app gets: it takes no argument, reads the address from the settings, and returns no token id.
- **Journal is the transcript.** Core appends every journal event to `sessions.db` before it reaches the UI (`ChatService.publish`); the renderer only projects what core sends, including user messages. Anything that emits conversation events outside the runner must go through `ChatService.publishEvent`. There can be several conversations; starting or switching one is refused while a turn is running, because a turn's events are recorded in whichever conversation is current.
- **Error kinds, not raw errors.** A failed turn reports a `TurnError` kind (`errors.ts`); the UI owns the wording. Raw SDK or exception text never reaches the interface.
- **RPC is deny-by-default.** A method exists only if it is in `RPC_METHODS` in `packages/contracts`, and only for the caller scopes listed there. Never bypass the dispatcher.
- **No proxy or VPN setting anywhere.** The app follows the operating system's network configuration and nothing else.
- **The user's own CLI.** Whale never bundles or downloads Claude Code. Transport flags and the executable path belong to Whale; user-supplied arguments never override them.
- **Permissions match the harness.** Every session starts in Claude Code's `default` permission mode: Whale auto-allows only its own read-only tools (`decidePermission`) and asks the user about everything else, except that allow rules from the user's own Claude Code settings apply exactly as they do in Claude Code itself. Do not add Whale-side permission rules that diverge from Claude Code.
- **Claude Code configuration is a user setting.** `claudeConfig` is `harness` (default: load the user's global `~/.claude` settings via `settingSources: ['user']`) or `isolated` (`settingSources: []`). Project and local settings are never loaded. Tests and CI can be configured either way.
- **Caller scopes are real.** The renderer may only call `UI_RPC_METHODS`, and the main process stamps every request: `ui` for whatever the window asked, `main` for itself. Methods that return a link URL are `main` only, and the `link.ready` card carries no URL.

## Tests

Write the test first for logic where a silent regression is costly: link building and validation, RPC caller scopes, permission decisions, parsing of Polymarket responses, mapping of agent messages, which conversation is current. Call real code; inject only at process and network boundaries. Tests never contact Polymarket or Claude Code; recorded responses live in `packages/core/test/fixtures`.

The smoke run is the only check that exercises Electron itself. Keep it passing: it has caught a message-port difference between the main process and the core process that no unit test could. It drives the real window like a reader (typing, clicking cards and menus, switching views); when you add a view or a control, make the smoke run use it and look at its screenshots (`WHALE_SMOKE_SHOTS`), in both directions of any switch.

## Conventions

TypeScript everywhere, strict. Single quotes, no semicolons, width 100 (`oxfmt` decides formatting; do not argue with it). Errors are wrapped with context. Interfaces are small and declared where they are used.

Every user-visible string in the renderer goes through i18next: `translate('key')` from `useTranslation()` inside components, `t('key')` outside. Strings live in `apps/desktop/src/renderer/src/locales/` (`en.json` is the source; every other language defines the same keys with the same placeholders); `i18n.test.ts` fails on missing, unused or misspelled keys, on a language that is missing a key, and on a string copied from English. Names and anything sent to Polymarket's search (`markets.preset.*`) stay the same in every language. Never hardcode interface text.

`packages/contracts` must not depend on Electron or on `packages/core`.
