/** Tools Whale runs for the AI without asking. They only read. */
const AUTO_ALLOW_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep'])

/** Whale's own built-in tools, all read-only, injected for this session only. Matched by exact name. */
const BUILTIN_TOOLS: ReadonlySet<string> = new Set(
  WHALE_TOOL_NAMES.map((name) => `mcp__whale__${name}`)
)

export type PermissionChoice = 'allow' | 'ask'

import { WHALE_TOOL_NAMES } from './tools'

/**
 * Decides whether a tool call needs the user's approval. Everything that is not Whale's
 * own read-only tool or a plain file lookup has to be approved in the UI: shell commands,
 * web access, and any tool a user-installed skill brings along.
 */
export function decidePermission(toolName: string): PermissionChoice {
  if (AUTO_ALLOW_TOOLS.has(toolName) || BUILTIN_TOOLS.has(toolName)) {
    return 'allow'
  }
  return 'ask'
}

const MAX_SUMMARY_LENGTH = 4000

/** What the approval card shows: the tool name and its full arguments, never shortened silently. */
export function summarizeToolCall(toolName: string, input: unknown): string {
  const record =
    typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  let text: string
  if (toolName === 'Bash' && typeof record.command === 'string') {
    const directory = typeof record.cwd === 'string' ? ` (in ${record.cwd})` : ''
    text = `${record.command}${directory}`
  } else {
    try {
      text = JSON.stringify(record, null, 2) ?? String(input)
    } catch {
      text = String(input)
    }
  }
  if (text.length > MAX_SUMMARY_LENGTH) {
    text = `${text.slice(0, MAX_SUMMARY_LENGTH)}… [truncated ${text.length - MAX_SUMMARY_LENGTH} characters]`
  }
  return `${toolName}: ${text}`
}
