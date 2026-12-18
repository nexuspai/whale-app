import type { SessionEvent } from '@whale/contracts'

export type Decision = 'allow' | 'deny'

export type Item =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'text'; id: string; text: string; streaming: boolean }
  | {
      kind: 'tool'
      id: string
      toolUseId: string
      name: string
      inputSummary: string
      result: string | null
      isError: boolean
    }
  | { kind: 'link'; id: string; linkId: string; title: string }
  | {
      kind: 'approval'
      id: string
      approvalId: string
      toolName: string
      summary: string
      decision: Decision | null
    }

type Action =
  | { type: 'event'; event: SessionEvent }
  /** Replace the whole conversation, e.g. with the journal restored on start. */
  | { type: 'restore'; events: SessionEvent[] }

function patch(
  items: Item[],
  matches: (item: Item) => boolean,
  update: (item: Item) => Item
): Item[] {
  let done = false
  const next = items.map((item) => {
    if (!done && matches(item)) {
      done = true
      return update(item)
    }
    return item
  })
  return done ? next : items
}

const isText = (item: Item, id: string): item is Extract<Item, { kind: 'text' }> =>
  item.kind === 'text' && item.id === id

/** Applies one core event to the conversation. Pure; the React component only decides when to call it. */
export function applyEvent(items: Item[], event: SessionEvent): Item[] {
  switch (event.type) {
    case 'user.message':
      return items.some((item) => item.kind === 'user' && item.id === event.blockId)
        ? items
        : [...items, { kind: 'user', id: event.blockId, text: event.text }]
    case 'message.text-delta':
      return items.some((item) => isText(item, event.blockId))
        ? patch(
            items,
            (item) => isText(item, event.blockId),
            (item) =>
              isText(item, event.blockId) ? { ...item, text: item.text + event.text } : item
          )
        : [...items, { kind: 'text', id: event.blockId, text: event.text, streaming: true }]
    case 'message.text':
      return items.some((item) => isText(item, event.blockId))
        ? patch(
            items,
            (item) => isText(item, event.blockId),
            (item) =>
              isText(item, event.blockId) ? { ...item, text: event.text, streaming: false } : item
          )
        : [...items, { kind: 'text', id: event.blockId, text: event.text, streaming: false }]
    case 'tool.call':
      // Replaying the journal must not show the same call twice.
      if (items.some((item) => item.kind === 'tool' && item.toolUseId === event.toolUseId)) {
        return items
      }
      return [
        ...items,
        {
          kind: 'tool',
          id: event.blockId,
          toolUseId: event.toolUseId,
          name: event.name,
          inputSummary: event.inputSummary,
          result: null,
          isError: false
        }
      ]
    case 'tool.result':
      return patch(
        items,
        (item) => item.kind === 'tool' && item.toolUseId === event.toolUseId,
        (item) =>
          item.kind === 'tool' ? { ...item, result: event.summary, isError: event.isError } : item
      )
    case 'link.ready':
      return items.some((item) => item.kind === 'link' && item.linkId === event.link.linkId)
        ? items
        : [
            ...items,
            {
              kind: 'link',
              id: event.link.linkId,
              linkId: event.link.linkId,
              title: event.link.title
            }
          ]
    case 'approval.required':
      if (items.some((item) => item.kind === 'approval' && item.approvalId === event.approvalId)) {
        return items
      }
      return [
        ...items,
        {
          kind: 'approval',
          id: event.approvalId,
          approvalId: event.approvalId,
          toolName: event.toolName,
          summary: event.summary,
          decision: null
        }
      ]
    case 'approval.resolved':
      return patch(
        items,
        (item) => item.kind === 'approval' && item.approvalId === event.approvalId,
        (item) => (item.kind === 'approval' ? { ...item, decision: event.decision } : item)
      )
    case 'session.status':
    case 'turn.completed':
    case 'claude.status':
      return items
  }
}

/** Folds the restored journal through the same projection as live events. */
export function restoreItems(events: readonly SessionEvent[]): Item[] {
  return events.reduce<Item[]>((items, event) => applyEvent(items, event), [])
}

export function itemReducer(items: Item[], action: Action): Item[] {
  return action.type === 'restore' ? restoreItems(action.events) : applyEvent(items, action.event)
}
