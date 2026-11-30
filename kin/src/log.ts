/**
 * One file for what this deployment sees: the plugin logger has no exporter here, so the lines it writes only
 * live in DSH's in-memory buffer and are gone on a restart. This exporter appends the same records as JSON
 * lines to a file (rotated by size), so a failure can still be read after the fact. Where the file goes:
 * `KIN_LOG_FILE`, else `/var/log/kin.log` when that directory is writable, else `<dataDir>/logs/kin.log`.
 */
import { appendFileSync, accessSync, constants, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { format } from 'node:util'
import { noteDegradation } from './health/degradations.js'
import type { Context, Exporter, Message } from '@deepseek-ai/cordis'

/** One file of at most this much; the previous one is kept beside it as `<file>.1`. */
const MAX_BYTES = 4 * 1024 * 1024
const writable = (dir: string) => { try { accessSync(dir, constants.W_OK); return true } catch { return false } }

let chosen: string | undefined
/** The file this deployment logs to, decided once. */
export function logFile(dataDir: string): string {
  if (chosen) return chosen
  const path = process.env.KIN_LOG_FILE
    || (writable('/var/log') ? join('/var/log', 'kin.log') : join(dataDir, 'logs', 'kin.log'))
  try { mkdirSync(dirname(path), { recursive: true }) } catch { /* the fallback below is still worth trying */ }
  return chosen = path
}

/** One JSON line: never throws into a caller that is already reporting a failure. */
export function appendLog(path: string, event: string, fields: Record<string, unknown> = {}): void {
  try {
    if (statSync(path).size > MAX_BYTES) renameSync(path, path + '.1')
  } catch { /* no file yet, or it cannot be rotated: appending still works */ }
  try {
    // Owner-only: what she logs can carry a name or a message's gist.
    appendFileSync(path, JSON.stringify({ time: new Date().toISOString(), event, ...fields }) + '\n', { mode: 0o600 })
  } catch { /* nowhere to write */ }
}

/** Route `ctx.logger('kin')` into the file as well; installed once, by the channels module, at startup. */
export function fileLogExporter(ctx: Context, dataDir: string): void {
  const path = logFile(dataDir)
  const exporter: Exporter = {
    // Adds every level the deployment logs at (info, warn, error); debug stays in memory.
    levels: { default: 2 },
    export: (message: Message) => {
      if (message.name !== 'kin') return
      try { appendLog(path, 'log', { level: message.type, message: format(...message.args) }) } catch { /* see appendLog */ }
    },
  }
  try { ctx.logger.exporter(exporter) } catch { /* an old host without exporters keeps its in-memory log */ }
}

/**
 * Keep one promise nobody awaited from taking the whole host down. Node ends the process on an unhandled
 * rejection and this plugin shares that process with every other session DSH serves, so a single missed
 * `.catch` inside her channels or steward would stop the harness rather than her step. The line is written to the
 * deployment log instead — the bug stays visible, it just costs a log line rather than everyone's session.
 * Uncaught exceptions are left alone: the process is in an unknown state there, and systemd restarts it.
 */
export function catchStrayRejections(ctx: Context, dataDir: string): void {
  const path = logFile(dataDir)
  process.on('unhandledRejection', (reason: unknown) => {
    const message = reason instanceof Error ? `${reason.message}\n${reason.stack ?? ''}` : String(reason)
    appendLog(path, 'stray', { kind: 'unhandledRejection', message: message.slice(0, 4000) })
    noteDegradation(dataDir, 'stray-rejection', message.split('\n')[0] ?? '')
    try { ctx.logger('kin').error('unhandled rejection kept from stopping the host: %s', message.slice(0, 500)) } catch { /* see appendLog */ }
  })
}
