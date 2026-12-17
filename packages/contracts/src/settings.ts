import { z } from 'zod'

/**
 * How a chat session relates to the user's own Claude Code configuration.
 * - `harness`: use the user's global Claude Code settings (~/.claude): skills, hooks, MCP
 *   servers and allow rules, exactly as Claude Code itself would.
 * - `isolated`: load none of them; the session only has Whale's own tools.
 */
export const claudeConfigSchema = z.enum(['harness', 'isolated'])
export type ClaudeConfig = z.infer<typeof claudeConfigSchema>

export const settingsSchema = z
  .object({ claudeConfig: claudeConfigSchema.default('harness') })
  .strict()
export type Settings = z.infer<typeof settingsSchema>

export const DEFAULT_SETTINGS: Settings = { claudeConfig: 'harness' }
