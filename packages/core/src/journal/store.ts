import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { JournalEvent, SessionSummary } from '@whale/contracts'
import { journalEventSchema } from '@whale/contracts'
import { log } from '../log'

export interface SessionInfo {
  id: string
  /** The id of the Claude Code session this conversation runs in, once known. */
  cliSessionId: string | null
}

/** A conversation and everything said in it, in order. */
export interface SessionRecord {
  session: SessionInfo
  events: JournalEvent[]
}

/** How many conversations the list shows. */
const LIST_LIMIT = 50
/** How much of a first message is kept as a conversation's title. */
const TITLE_LENGTH = 80

export interface SessionJournal {
  /** The conversation to show on start: the most recently used one. */
  current(): SessionRecord | null
  /** Returns the current session, creating it on first use. */
  ensureSession(id: string): SessionInfo
  /** Appends one event to the session. Events are never changed or removed afterwards. */
  append(sessionId: string, event: JournalEvent): void
  setCliSessionId(sessionId: string, cliSessionId: string | null): void
  /**
   * Starts a new, empty conversation and makes it the current one. An existing conversation
   * that is still empty is used again rather than adding another empty one. Returns null when
   * there is no conversation yet, because then the current one is already new and empty.
   */
  start(): SessionRecord | null
  /** The conversations, the most recently used first. */
  list(): SessionSummary[]
  /** Makes an earlier conversation the current one again, or returns null when there is none with that id. */
  open(id: string): SessionRecord | null
  close(): void
}

interface EventRow {
  event: string
}

/**
 * The session journal, in a SQLite file. Events are append-only by construction: the only
 * write is an INSERT with the next sequence number; there is no update or delete path, and
 * the schema refuses both with a trigger as well. Conversations can be started, listed and
 * reopened; their events are never touched by that.
 */
export function openJournal(file: string, deps: { now?: () => number } = {}): SessionJournal {
  const now = deps.now ?? (() => Date.now())
  if (file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true })
  }
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = FULL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      cli_session_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      session_id TEXT NOT NULL REFERENCES sessions(id),
      seq INTEGER NOT NULL,
      event TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (session_id, seq)
    );
    CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
      BEGIN SELECT RAISE(ABORT, 'journal events are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
      BEGIN SELECT RAISE(ABORT, 'journal events are append-only'); END;
  `)

  const currentRow = db.prepare(
    'SELECT id, cli_session_id FROM sessions ORDER BY updated_at DESC, rowid DESC LIMIT 1'
  )
  const insertSession = db.prepare(
    'INSERT INTO sessions (id, created_at, updated_at) VALUES (?, ?, ?)'
  )
  const nextSeq = db.prepare(
    'SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM events WHERE session_id = ?'
  )
  const insertEvent = db.prepare(
    'INSERT INTO events (session_id, seq, event, created_at) VALUES (?, ?, ?, ?)'
  )
  const touchSession = db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
  const updateCliSession = db.prepare(
    'UPDATE sessions SET cli_session_id = ?, updated_at = ? WHERE id = ?'
  )
  const readEvents = db.prepare('SELECT event FROM events WHERE session_id = ? ORDER BY seq ASC')
  const byId = db.prepare('SELECT id, cli_session_id FROM sessions WHERE id = ?')
  const newest = db.prepare('SELECT COALESCE(MAX(updated_at), 0) AS at FROM sessions')
  const hasEvent = db.prepare('SELECT 1 AS has FROM events WHERE session_id = ? LIMIT 1')
  const emptyOne = db.prepare(
    'SELECT id, cli_session_id FROM sessions s WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id) LIMIT 1'
  )
  const listRows = db.prepare(`
    SELECT s.id, s.updated_at,
      (SELECT e.event FROM events e WHERE e.session_id = s.id ORDER BY e.seq LIMIT 1) AS first
    FROM sessions s
    ORDER BY s.updated_at DESC, s.rowid DESC
    LIMIT ?
  `)

  /**
   * When a conversation was last used. It never goes backwards, even if the system clock is
   * corrected: "the most recently used conversation" is what decides where the events of a
   * running turn are recorded, and it must not change under a turn because of the clock.
   */
  const lastUsed = () => Math.max(now(), Number((newest.get() as { at: unknown }).at) + 1)

  /** The title of a conversation: its first message on one line, or null when it has none. */
  function titleOf(raw: unknown): string | null {
    if (typeof raw !== 'string') {
      return null
    }
    try {
      const event = JSON.parse(raw) as { type?: unknown; text?: unknown }
      if (event.type !== 'user.message' || typeof event.text !== 'string') {
        return null
      }
      return event.text.replace(/\s+/g, ' ').trim().slice(0, TITLE_LENGTH) || null
    } catch {
      return null
    }
  }

  const toInfo = (row: { id: unknown; cli_session_id: unknown }): SessionInfo => ({
    id: String(row.id),
    cliSessionId: typeof row.cli_session_id === 'string' ? row.cli_session_id : null
  })

  function read(sessionId: string): JournalEvent[] {
    return (readEvents.all(sessionId) as unknown as EventRow[]).flatMap((row) => {
      try {
        const parsed = journalEventSchema.safeParse(JSON.parse(row.event))
        if (parsed.success) {
          return [parsed.data]
        }
        log.warn('journal', 'skipped a stored event that does not match the schema')
      } catch {
        log.warn('journal', 'skipped a stored event that is not JSON')
      }
      return []
    })
  }

  return {
    current() {
      const row = currentRow.get() as { id: unknown; cli_session_id: unknown } | undefined
      if (!row) {
        return null
      }
      const session = toInfo(row)
      return { session, events: read(session.id) }
    },
    ensureSession(id: string) {
      const row = currentRow.get() as { id: unknown; cli_session_id: unknown } | undefined
      if (row) {
        return toInfo(row)
      }
      const at = now()
      insertSession.run(id, at, lastUsed())
      return { id, cliSessionId: null }
    },
    start() {
      const row = currentRow.get() as { id: unknown; cli_session_id: unknown } | undefined
      if (!row) {
        return null
      }
      const session = toInfo(row)
      // Nothing to start from: the conversation on screen is already new and empty.
      if (!hasEvent.get(session.id)) {
        return { session, events: [] }
      }
      // A conversation that was started earlier and never used is good enough.
      const unused = emptyOne.get() as { id: unknown; cli_session_id: unknown } | undefined
      if (unused) {
        touchSession.run(lastUsed(), String(unused.id))
        return { session: toInfo(unused), events: [] }
      }
      const id = randomUUID()
      insertSession.run(id, now(), lastUsed())
      return { session: { id, cliSessionId: null }, events: [] }
    },
    list(): SessionSummary[] {
      return (
        listRows.all(LIST_LIMIT) as { id: unknown; updated_at: unknown; first: unknown }[]
      ).map((row) => ({
        id: String(row.id),
        title: titleOf(row.first),
        updatedAt: Number(row.updated_at)
      }))
    },
    open(id) {
      const touched = touchSession.run(lastUsed(), id)
      if (Number(touched.changes) === 0) {
        return null
      }
      const row = byId.get(id) as { id: unknown; cli_session_id: unknown } | undefined
      return row ? { session: toInfo(row), events: read(id) } : null
    },
    append(sessionId, event) {
      // Re-validate on the way in so a live-only or malformed event can never reach the file.
      const parsed = journalEventSchema.parse(event)
      const at = now()
      const seq = Number((nextSeq.get(sessionId) as { seq: unknown }).seq)
      insertEvent.run(sessionId, seq, JSON.stringify(parsed), at)
      touchSession.run(lastUsed(), sessionId)
    },
    setCliSessionId(sessionId, cliSessionId) {
      updateCliSession.run(cliSessionId, lastUsed(), sessionId)
    },
    close() {
      db.close()
    }
  }
}
