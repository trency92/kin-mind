/**
 * One file for what this deployment sees: the plugin logger has no exporter here, so the lines it writes only
 * live in DSH's in-memory buffer and are gone on a restart. This exporter appends the same records as JSON
 * lines to a file (rotated by size), so a failure can still be read after the fact. Where the file goes:
 * `KIN_LOG_FILE`, else `/var/log/kin.log` when that directory is writable, else `<dataDir>/logs/kin.log`.
 */
import { appendFileSync, accessSync, chmodSync, constants, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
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

// --- The bounded rotating writer upstream ships (`createRotatingLog`) ----------------------------
// Kept beside the JSON exporter above: `index.ts` writes her operational log through it, the exporter
// keeps `ctx.logger("kin")` records (where a failure is read after the fact) as JSON lines.

export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024
export const DEFAULT_LOG_MAX_FILES = 2

export type LogLevel = 'INFO' | 'WARN' | 'ERROR'

export interface RotatingLog {
  write(level: LogLevel, message: string): void
}

/**
 * Create a bounded rotating log writer (`kin.log` + `kin.log.1`, default 2 × 5 MiB).
 * Best-effort: filesystem errors never throw into the runtime.
 */
export function createRotatingLog(
  filePath: string,
  maxBytes = DEFAULT_LOG_MAX_BYTES,
  maxFiles = DEFAULT_LOG_MAX_FILES,
): RotatingLog {
  let size: number | undefined
  let dirReady = false

  const ensureSize = () => {
    if (size !== undefined) return
    try {
      size = existsSync(filePath) ? statSync(filePath).size : 0
    } catch {
      size = 0
    }
  }

  const rotate = () => {
    const backups = Math.max(1, maxFiles - 1)
    for (let i = backups; i >= 1; i--) {
      const from = i === 1 ? filePath : `${filePath}.${i - 1}`
      const to = `${filePath}.${i}`
      if (!existsSync(from)) continue
      try {
        renameSync(from, to)
      } catch {}
    }
    size = 0
  }

  return {
    write(level, message) {
      try {
        if (!dirReady) {
          mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
          dirReady = true
        }
        const line = `${new Date().toISOString()} [${level}] ${message.replace(/\r?\n/g, ' ')}\n`
        const bytes = Buffer.byteLength(line, 'utf8')
        ensureSize()
        if (size! > 0 && size! + bytes > maxBytes) rotate()
        const existed = existsSync(filePath)
        appendFileSync(filePath, line, { encoding: 'utf8', mode: 0o600 })
        if (!existed) {
          try { chmodSync(filePath, 0o600) } catch {}
        }
        size = (size ?? 0) + bytes
      } catch {
        // Logging must never crash runtime execution.
      }
    },
  }
}
