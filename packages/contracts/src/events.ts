import { z } from 'zod'

export const approvalDecisionSchema = z.enum(['allow', 'deny'])
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>

/** Everything the core runtime pushes to the UI without being asked. */
export const sessionEventSchema = z.discriminatedUnion('type', [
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
  z
    .object({
      type: z.literal('link.ready'),
      link: z.object({ linkId: z.string(), title: z.string() }).strict()
    })
    .strict(),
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
      isError: z.boolean()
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
  z
    .object({
      type: z.literal('link.ready'),
      link: z.object({ linkId: z.string(), title: z.string() }).strict()
    })
    .strict(),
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
      isError: z.boolean()
    })
    .strict()
])
export type JournalEvent = z.infer<typeof journalEventSchema>

/** Whether an event belongs in the journal. */
export function isJournalEvent(event: SessionEvent): event is JournalEvent {
  return journalEventSchema.safeParse(event).success
}
