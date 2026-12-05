/**
 * Her mind's backup, kept without her asking: one verified archive a day.
 *
 * The archive itself is written by Core (`kin_mind.backup`, on top of eventmem's `transfer.backup`):
 * one consistent snapshot, the blobs it references, the persona and configuration files, closed by
 * a digest manifest and read back once to prove it. This keeper only decides when, and runs it in a
 * process of its own (`mind.run`) so a large store never holds up a reply on the resident worker.
 *
 * A failed backup is said once in the log; it never reaches a conversation as an error.
 */
import type { Mind } from './mind.js'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A backup younger than this is current: the keeper does not write another. */
const FRESH_HOURS = 20
/** The first look waits for boot to settle; then it is enough to look a few times a day. */
const FIRST_LOOK = 5 * MINUTE
const LOOK_EVERY = 6 * HOUR
/** A large store takes a while; this is not a model call and has no other bound. */
const CREATE_TIMEOUT = 15 * MINUTE

export interface BackupStatus {
  state: 'ok' | 'none' | 'failed'
  count: number
  age_hours?: number | null
  latest?: { name: string; bytes: number; integrity: string; files?: number }
}

export class BackupKeeper {
  private first?: NodeJS.Timeout
  private every?: NodeJS.Timeout
  private running = false
  private closed = false

  constructor(
    private readonly mind: Mind,
    private readonly log: (message: string) => void,
    /** Dev pace: the first look and the interval pass this many times as fast. */
    private readonly pace = 1,
  ) {}

  start(): void {
    this.first = setTimeout(() => void this.check(), FIRST_LOOK * this.pace)
    this.first.unref()
    this.every = setInterval(() => void this.check(), LOOK_EVERY * this.pace)
    this.every.unref()
  }

  close(): void {
    this.closed = true
    clearTimeout(this.first)
    clearInterval(this.every)
  }

  /** One look: write only when the newest archive is missing, failed, or a day old. */
  async check(): Promise<void> {
    if (this.closed || this.running) return
    this.running = true
    try {
      const status = await this.mind.call<BackupStatus>('backup-status', {}, 30_000)
      if (status.state === 'ok' && (status.age_hours ?? Infinity) < FRESH_HOURS) return
      const result = await this.mind.run<{ state?: string; reason?: string; bytes?: number; removed?: number }>(
        'backup-create', {}, CREATE_TIMEOUT)
      if (result?.state === 'ok') {
        this.log(`mind backup written (${Math.round((result.bytes ?? 0) / 1024 / 1024)} MB, ${result.removed ?? 0} old removed)`)
      } else {
        this.log(`mind backup not written: ${result?.reason ?? result?.state ?? 'unknown'}`)
      }
    } catch (error) {
      // A snapshot that cannot be written is a warning in the log, never a failed turn.
      this.log('mind backup failed: ' + (error as Error).message)
    } finally {
      this.running = false
    }
  }
}
