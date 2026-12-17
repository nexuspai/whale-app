type Fields = Record<string, unknown>
type Level = 'debug' | 'info' | 'warn' | 'error'

function write(level: Level, component: string, message: string, fields?: Fields): void {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    component,
    message,
    ...fields
  })
  try {
    process.stderr.write(`${line}\n`)
  } catch {
    // Logging must never take the process down.
  }
}

/** Structured logs on stderr, one JSON object per line. The desktop app forwards them. */
export const log = {
  debug: (component: string, message: string, fields?: Fields) =>
    write('debug', component, message, fields),
  info: (component: string, message: string, fields?: Fields) =>
    write('info', component, message, fields),
  warn: (component: string, message: string, fields?: Fields) =>
    write('warn', component, message, fields),
  error: (component: string, message: string, fields?: Fields) =>
    write('error', component, message, fields)
}
