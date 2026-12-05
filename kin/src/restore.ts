/**
 * Applying a staged restore at the only safe moment: process start, before the store is opened.
 *
 * Core verifies the archive and restores it into `restore-staged/<stamp>`, then writes
 * `restore-pending.json`. On the next process start this swaps that directory into `db` and keeps
 * the previous store as `db.before-restore-<stamp>` so a bad restore can be undone by hand.
 * A plugin reload is not a process start: the old mind worker may still hold the database, so the
 * caller must only invoke this once per process (see `__kinBooted` in index.ts).
 */
import { copyFileSync, constants as fsConstants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

interface Pending {
  archive?: string
  target?: string
  at?: string
}

const isPlainDir = (path: string): boolean => {
  try { const stat = lstatSync(path); return stat.isDirectory() && !stat.isSymbolicLink() } catch { return false }
}
const isPlainFile = (path: string): boolean => {
  try { const stat = lstatSync(path); return stat.isFile() && !stat.isSymbolicLink() } catch { return false }
}

/** New content first, then replace: a failed write never leaves her without a persona. */
function writePersona(dataDir: string, content: string, stamp: string): void {
  const current = join(dataDir, 'persona.md')
  const temporary = join(dataDir, `.persona.restore-${process.pid}-${stamp}-${Date.now()}`)
  writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' })
  try {
    let kind: 'missing' | 'file' | 'other' = 'missing'
    try {
      const stat = lstatSync(current)
      kind = stat.isFile() ? 'file' : 'other'
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (kind === 'other') {
      // A symlink, directory or FIFO must not stay on persona.md: startup reads that path plainly.
      let aside = join(dataDir, `persona.unexpected-${stamp}`)
      for (let n = 2; existsSync(aside); n++) aside = join(dataDir, `persona.unexpected-${stamp}-${n}`)
      renameSync(current, aside)
    }
    if (kind === 'file') {
      let copied = false
      for (let n = 1; n <= 50 && !copied; n++) {
        const backup = n === 1 ? join(dataDir, `persona.before-restore-${stamp}.md`) : join(dataDir, `persona.before-restore-${stamp}-${n}.md`)
        try {
          copyFileSync(current, backup, fsConstants.COPYFILE_EXCL)
          copied = true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
      if (!copied) throw new Error('could not save the current persona beside the restore')
    }
    renameSync(temporary, current)
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch {}
    throw error
  }
}

/** Keep the newest two stores and personas, and the newest five applied markers. */
function prune(dataDir: string, log: (message: string) => void): void {
  const sweep = (prefix: string, keep: number) => {
    let entries: string[]
    try { entries = readdirSync(dataDir).filter((name) => name.startsWith(prefix)) } catch { return }
    // Names carry the restore stamp, so keep the newest by name; directory mtime is the old store's.
    const dated = entries.sort().reverse()
    for (const name of dated.slice(keep)) {
      try { rmSync(join(dataDir, name), { recursive: true, force: true }); log(`removed old restore copy ${name}`) } catch {}
    }
  }
  sweep('db.before-restore-', 2)
  sweep('persona.before-restore-', 2)
  sweep('restore-applied-', 5)
}

/** A killed stage (SIGKILL, timeout) leaves a target behind; a fresh process clears it after an hour. */
export function sweepStaged(dataDir: string, log: (message: string) => void): void {
  const root = join(dataDir, 'restore-staged')
  if (!isPlainDir(root)) return
  let keep: string | undefined
  let raw: string | undefined
  try {
    raw = readFileSync(join(dataDir, 'restore-pending.json'), 'utf8')
  } catch (error) {
    // Without knowing the pending target, sweeping could delete the very store waiting to apply.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
  }
  if (raw !== undefined) {
    try {
      const pending = JSON.parse(raw) as Pending
      if (pending && typeof pending.target === 'string' && pending.target) keep = resolve(pending.target)
    } catch {}
  }
  let entries: string[]
  try { entries = readdirSync(root) } catch { return }
  for (const name of entries) {
    const path = join(root, name)
    if (keep && resolve(path) === keep) continue
    try {
      if (Date.now() - lstatSync(path).mtimeMs > 3_600_000) {
        rmSync(path, { recursive: true, force: true })
        log(`removed stale restore staging ${name}`)
      }
    } catch {}
  }
  try { if (!readdirSync(root).length) rmSync(root, { recursive: true, force: true }) } catch {}
}

export function applyPendingRestore(dataDir: string, log: (message: string) => void): boolean {
  const marker = join(dataDir, 'restore-pending.json')
  if (!existsSync(marker)) return false
  let raw: string
  try {
    raw = readFileSync(marker, 'utf8')
  } catch (error) {
    // A permission or I/O error must not be mistaken for a broken record: keep it for the next start.
    log(`restore not applied: the marker could not be read: ${(error as Error).message}`)
    return false
  }
  let pending: Pending
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as Pending).target !== 'string' || !(value as Pending).target) {
      throw new Error('marker is not a restore record')
    }
    pending = value as Pending
  } catch (error) {
    log(`restore not applied: ${(error as Error).message}`)
    try { renameSync(marker, join(dataDir, `restore-pending.bad-${Date.now()}.json`)) } catch {}
    return false
  }
  const root = resolve(dataDir, 'restore-staged')
  const staged = resolve(String(pending.target ?? ''))
  if (!isPlainDir(root) || !isPlainDir(staged) || dirname(staged) !== realpathSync(root)) {
    log('restore not applied: staged store is missing, a symlink, or outside her data directory')
    try { unlinkSync(marker) } catch {}
    return false
  }
  const realStaged = realpathSync(staged)
  if (dirname(realStaged) !== realpathSync(root) || !isPlainFile(join(realStaged, 'memory.sqlite3'))) {
    log('restore not applied: staged store has no plain database file')
    try { unlinkSync(marker) } catch {}
    return false
  }
  const stamp = String(pending.at ?? new Date().toISOString()).replace(/[^0-9]/g, '').slice(0, 14) || String(Date.now())
  const db = join(dataDir, 'db')
  const hadStore = existsSync(db)
  let previous = join(dataDir, `db.before-restore-${stamp}`)
  for (let n = 2; existsSync(previous); n++) previous = join(dataDir, `db.before-restore-${stamp}-${n}`)
  let persona: string | undefined
  if (isPlainFile(join(realStaged, 'persona.md'))) persona = readFileSync(join(realStaged, 'persona.md'), 'utf8')
  if (hadStore) {
    try { renameSync(db, previous) } catch (error) {
      log(`restore not applied: the current store could not be set aside: ${(error as Error).message}`)
      return false
    }
  }
  try {
    renameSync(realStaged, db)
  } catch (error) {
    if (hadStore) {
      try {
        if (!existsSync(db)) renameSync(previous, db)
      } catch (rollback) {
        log(`restore failed and the previous store could not be put back: ${(rollback as Error).message}`)
        throw new Error('restore rollback failed; refusing to start on a missing store')
      }
    } else {
      log(`restore not applied: ${(error as Error).message}`)
      return false
    }
    log(`restore not applied: ${(error as Error).message}`)
    return false
  }
  if (persona !== undefined) {
    try { writePersona(dataDir, persona, stamp) } catch (error) {
      log(`restore applied but the persona was kept: ${(error as Error).message}`)
    }
  }
  // One atomic rename: a marker can never be both applied and still pending.
  try { renameSync(marker, join(dataDir, `restore-applied-${stamp}.json`)) } catch (error) {
    log(`restore applied but its marker was left behind: ${(error as Error).message}`)
  }
  try { if (isPlainDir(root) && !readdirSync(root).length) rmSync(root, { recursive: true, force: true }) } catch {}
  prune(dataDir, log)
  log(`restore applied from ${pending.archive ?? basename(staged)}; the previous store is ${hadStore ? previous : 'absent'}`)
  return true
}
