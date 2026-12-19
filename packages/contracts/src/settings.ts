import { z } from 'zod'
import { walletAddressSchema } from './market'

/**
 * How a chat session relates to the user's own Claude Code configuration.
 * - `harness`: use the user's global Claude Code settings (~/.claude): skills, hooks, MCP
 *   servers and allow rules, exactly as Claude Code itself would.
 * - `isolated`: load none of them; the session only has Whale's own tools.
 */
export const claudeConfigSchema = z.enum(['harness', 'isolated'])
export type ClaudeConfig = z.infer<typeof claudeConfigSchema>

/** An executable the user picked by hand. Absolute only: a relative path would depend on the cwd. */
export const claudePathSchema = z
  .string()
  .max(1024)
  .regex(/^\/[^\0\n]*$/, 'must be an absolute path')
  .nullable()

/**
 * The language of the interface.
 * - `system`: the language of macOS, when Whale has one for it (Chinese); English otherwise.
 * - `en`, `zh`: always this one.
 */
export const languageSchema = z.enum(['system', 'en', 'zh'])
export type Language = z.infer<typeof languageSchema>

export const settingsSchema = z
  .object({
    claudeConfig: claudeConfigSchema.default('harness'),
    /** Where Claude Code is, when it is not on the PATH. Null means "find it automatically". */
    claudePath: claudePathSchema.default(null),
    language: languageSchema.default('system'),
    /** The Polymarket wallet whose positions the Positions view reads. Null: none is watched. */
    watchAddress: walletAddressSchema.nullable().default(null)
  })
  .strict()
export type Settings = z.infer<typeof settingsSchema>

/** A change to some settings. Fields that are left out keep their current value. */
export const settingsPatchSchema = z
  .object({
    claudeConfig: claudeConfigSchema.optional(),
    claudePath: claudePathSchema.optional(),
    language: languageSchema.optional(),
    watchAddress: walletAddressSchema.nullable().optional()
  })
  .strict()
export type SettingsPatch = z.infer<typeof settingsPatchSchema>

export const DEFAULT_SETTINGS: Settings = {
  claudeConfig: 'harness',
  claudePath: null,
  language: 'system',
  watchAddress: null
}
