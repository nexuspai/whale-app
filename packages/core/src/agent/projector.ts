import type { Emitter } from '../transport'
import type { FailureReport } from './errors'

/** The subset of an agent SDK message that Whale reads. Anything else is ignored. */
interface SdkContent {
  type: string
  text?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  content?: unknown
  is_error?: boolean
}

interface SdkMessage {
  type: string
  subtype?: string
  session_id?: string
  message?: { content?: SdkContent[] | string }
  event?: { type?: string; delta?: { type?: string; text?: string } }
  total_cost_usd?: number
  is_error?: boolean
  result?: string
  errors?: string[]
  startup_failure_reason?: string
}

export interface TurnOutcome {
  sessionId: string | null
  costUsd: number | null
  isError: boolean
  /** What the SDK said about a failed turn; null when the turn succeeded. */
  failure?: FailureReport | null
}

const MAX_TOOL_RESULT_LENGTH = 1500

function textOfToolResult(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') {
          return part
        }
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
          return part.text
        }
        return part && typeof part === 'object' && 'type' in part ? `[${String(part.type)}]` : ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

/**
 * Turns the stream of agent SDK messages into Whale's session events. Pure apart from the
 * emitter, so it is tested with recorded messages and never needs a real CLI.
 */
export function createTurnProjector(emit: Emitter, newBlockId: () => string) {
  let streamingBlockId: string | null = null
  const outcome: TurnOutcome = { sessionId: null, costUsd: null, isError: false }

  const openStreamBlock = (): string => {
    if (streamingBlockId === null) {
      streamingBlockId = newBlockId()
    }
    return streamingBlockId
  }

  return {
    handle(input: unknown): void {
      const message = (input && typeof input === 'object' ? input : {}) as SdkMessage
      switch (message.type) {
        case 'system':
          if (message.subtype === 'init' && message.session_id) {
            outcome.sessionId = message.session_id
          }
          return
        case 'stream_event': {
          const delta = message.event?.delta
          if (
            message.event?.type === 'content_block_delta' &&
            delta?.type === 'text_delta' &&
            delta.text
          ) {
            emit({ type: 'message.text-delta', blockId: openStreamBlock(), text: delta.text })
          }
          return
        }
        case 'assistant': {
          const blocks = Array.isArray(message.message?.content) ? message.message.content : []
          const text = blocks
            .filter((block) => block.type === 'text' && typeof block.text === 'string')
            .map((block) => block.text ?? '')
            .join('')
            .trim()
          if (text) {
            // Deltas were streamed into this block; the completed text replaces them.
            const blockId = streamingBlockId ?? newBlockId()
            streamingBlockId = null
            emit({ type: 'message.text', blockId, text })
          }
          for (const block of blocks) {
            if (block.type === 'tool_use' && block.id && block.name) {
              streamingBlockId = null
              emit({
                type: 'tool.call',
                blockId: newBlockId(),
                toolUseId: block.id,
                name: block.name,
                inputSummary: safeJson(block.input)
              })
            }
          }
          return
        }
        case 'user': {
          const blocks = Array.isArray(message.message?.content) ? message.message.content : []
          for (const block of blocks) {
            if (block.type === 'tool_result' && block.tool_use_id) {
              emit({
                type: 'tool.result',
                toolUseId: block.tool_use_id,
                summary: textOfToolResult(block.content).slice(0, MAX_TOOL_RESULT_LENGTH),
                isError: block.is_error === true
              })
            }
          }
          return
        }
        case 'result':
          outcome.sessionId = message.session_id ?? outcome.sessionId
          outcome.costUsd =
            typeof message.total_cost_usd === 'number' ? message.total_cost_usd : null
          outcome.isError = message.is_error === true
          if (outcome.isError) {
            outcome.failure = {
              subtype: message.subtype ?? null,
              startupFailureReason: message.startup_failure_reason ?? null,
              text: [message.result, ...(message.errors ?? [])].filter(Boolean).join('\n') || null
            }
          }
          return
        default:
          return
      }
    },
    outcome: (): TurnOutcome => ({ ...outcome })
  }
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}
