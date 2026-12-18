import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { journalEventSchema, type JournalEvent } from '@whale/contracts'
import { log } from '../log'

export interface SessionInfo {
  id: string
  /** The id of the Claude Code session this conversation runs in, once known. */
  cliSessionId: string | null
}

export interface SessionJournal {
  /** The session to show on start: the most recently used one. */
  current(): { session: SessionInfo; events: JournalEvent[] } | null
  /** Returns the current session, creating it on first use. */
  ensureSession(id: string): SessionInfo
  /** Appends one event to the session. Events are never changed or removed afterwards. */
  append(sessionId: string, event: JournalEvent): void
  setCliSessionId(sessionId: string, cliSessionId: string | null): void
  close(): void
}

interface EventRow {
  event: string
}

/**
 * The session journal, in a SQLite file. It is append-only by construction: the only write
 * is an INSERT with the next sequence number; there is no update or delete path, and the
 * schema refuses both with a trigger as well.
 */
export function openJournal(file: string): SessionJournal {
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
      const now = Date.now()
      insertSession.run(id, now, now)
      return { id, cliSessionId: null }
    },
    append(sessionId, event) {
      // Re-validate on the way in so a live-only or malformed event can never reach the file.
      const parsed = journalEventSchema.parse(event)
      const now = Date.now()
      const seq = Number((nextSeq.get(sessionId) as { seq: unknown }).seq)
      insertEvent.run(sessionId, seq, JSON.stringify(parsed), now)
      touchSession.run(now, sessionId)
    },
    setCliSessionId(sessionId, cliSessionId) {
      updateCliSession.run(cliSessionId, Date.now(), sessionId)
    },
    close() {
      db.close()
    }
  }
}
