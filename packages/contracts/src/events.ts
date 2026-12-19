import { z } from 'zod'

export const approvalDecisionSchema = z.enum(['allow', 'deny'])

/** Why a turn failed, in terms the UI can turn into an instruction for the user. */
export const turnErrorSchema = z.enum(['auth', 'cli_version', 'network', 'max_turns', 'unknown'])
export type TurnError = z.infer<typeof turnErrorSchema>
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>

/** Where Claude Code is. `detecting` until the first search has finished. */
export const claudeStatusSchema = z
  .object({
    state: z.enum(['detecting', 'found', 'missing']),
    path: z.string().nullable(),
    version: z.string().nullable()
  })
  .strict()
export type ClaudeStatus = z.infer<typeof claudeStatusSchema>

/**
 * What the window is told about a link: enough to show a card and to ask for it by id.
 * Deliberately no URL, slug or condition id: the renderer never sees anything it could open.
 */
export const linkCardSchema = z.object({ linkId: z.string().min(1), title: z.string() }).strict()

/** Everything the core runtime pushes to the UI without being asked. */
export const sessionEventSchema = z.discriminatedUnion('type', [
  // Live only, not journaled: sent whenever Claude Code detection finishes.
  z.object({ type: z.literal('claude.status'), claude: claudeStatusSchema }).strict(),
  z
    .object({ type: z.literal('session.status'), status: z.enum(['idle', 'running', 'error']) })
    .strict(),
  z
    .object({ type: z.literal('message.text-delta'), blockId: z.string(), text: z.string() })
    .strict(),
  // What the user said. Core records it, so the journal is the only source of the transcript.
  z.object({ type: z.literal('user.message'), blockId: z.string(), text: z.string() }).strict(),
  z.object({ type: z.literal('message.text'), blockId: z.string(), text: z.string() }).strict(),
  z
    .object({
      type: z.literal('tool.call'),
      blockId: z.string(),
      toolUseId: z.string(),
      name: z.string(),
      inputSummary: z.string()
    })
    .strict(),
  z
    .object({
      type: z.literal('tool.result'),
      toolUseId: z.string(),
      summary: z.string(),
      isError: z.boolean()
    })
    .strict(),
  // The card the UI shows. Deliberately without the URL: the UI only ever passes the id back.
  z.object({ type: z.literal('link.ready'), link: linkCardSchema }).strict(),
  z
    .object({
      type: z.literal('approval.required'),
      approvalId: z.string(),
      toolName: z.string(),
      summary: z.string()
    })
    .strict(),
  z
    .object({
      type: z.literal('approval.resolved'),
      approvalId: z.string(),
      decision: approvalDecisionSchema
    })
    .strict(),
  z
    .object({
      type: z.literal('turn.completed'),
      costUsd: z.number().nonnegative().nullable(),
      isError: z.boolean(),
      // Optional so journals written before it existed still load.
      error: turnErrorSchema.optional()
    })
    .strict()
])

export type SessionEvent = z.infer<typeof sessionEventSchema>

/**
 * Events kept in the session journal. Everything the transcript is made of is here; live-only
 * signals (`session.status`, `message.text-delta`) are not: deltas are superseded by the final
 * `message.text`, and status is derived from the journal on load.
 */
export const journalEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user.message'), blockId: z.string(), text: z.string() }).strict(),
  z.object({ type: z.literal('message.text'), blockId: z.string(), text: z.string() }).strict(),
  z
    .object({
      type: z.literal('tool.call'),
      blockId: z.string(),
      toolUseId: z.string(),
      name: z.string(),
      inputSummary: z.string()
    })
    .strict(),
  z
    .object({
      type: z.literal('tool.result'),
      toolUseId: z.string(),
      summary: z.string(),
      isError: z.boolean()
    })
    .strict(),
  z.object({ type: z.literal('link.ready'), link: linkCardSchema }).strict(),
  z
    .object({
      type: z.literal('approval.required'),
      approvalId: z.string(),
      toolName: z.string(),
      summary: z.string()
    })
    .strict(),
  z
    .object({
      type: z.literal('approval.resolved'),
      approvalId: z.string(),
      decision: approvalDecisionSchema
    })
    .strict(),
  z
    .object({
      type: z.literal('turn.completed'),
      costUsd: z.number().nonnegative().nullable(),
      isError: z.boolean(),
      // Optional so journals written before it existed still load.
      error: turnErrorSchema.optional()
    })
    .strict()
])
export type JournalEvent = z.infer<typeof journalEventSchema>

/** A conversation and everything said in it, in order. No session at all before the first message. */
export const sessionRecordSchema = z
  .object({
    session: z.object({ id: z.string() }).strict().nullable(),
    events: z.array(journalEventSchema)
  })
  .strict()
export type SessionRecord = z.infer<typeof sessionRecordSchema>

/** One conversation in the list of conversations. `title` is its first message, or null while it is empty. */
export const sessionSummarySchema = z
  .object({
    id: z.string(),
    title: z.string().nullable(),
    /** When the conversation was last used, in milliseconds since the epoch. */
    updatedAt: z.number().int().nonnegative()
  })
  .strict()
export type SessionSummary = z.infer<typeof sessionSummarySchema>

/** Whether an event belongs in the journal. */
export function isJournalEvent(event: SessionEvent): event is JournalEvent {
  return journalEventSchema.safeParse(event).success
}
