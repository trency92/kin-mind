/**
 * What she had to give up, and when. The paths that degrade write one row here; the five-minute watch reads it and
 * puts a problem on her page, so "it answered but did not really remember" is visible instead of living only in a
 * log nobody opens. A row stops counting after a day, which is also how its problem clears.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type DegradationKind = 'compaction-fallback' | 'compaction-salvaged' | 'reply-boundary' | 'reply-envelope' | 'stray-rejection' | 'channel-down' | 'pressure-throttle' | 'memory-ingest' | 'inbox-dropped'

export interface Degradation { at: string; kind: DegradationKind; detail: string }

const FILE = 'degradations.json'
const KEEP = 20
const DAY = 24 * 60 * 60_000

/** What was given up recently; one problem per kind, gone once its last row is a day old. */
export function recentDegradations(dataDir: string, withinMs = DAY): Degradation[] {
  try {
    const path = join(dataDir, FILE)
    if (!existsSync(path)) return []
    const rows = JSON.parse(readFileSync(path, 'utf8')) as Degradation[]
    const since = Date.now() - withinMs
    return rows.filter((row) => row && typeof row.at === 'string' && row.kind && row.detail && Date.parse(row.at) >= since)
  } catch {
    return []
  }
}

/** One degradation, on disk where the watch can see it. Never throws: the caller is already handling a fault. */
export function noteDegradation(dataDir: string, kind: DegradationKind, detail: string): void {
  try {
    const path = join(dataDir, FILE)
    const kept = recentDegradations(dataDir).slice(1 - KEEP)
    const row: Degradation = { at: new Date().toISOString(), kind, detail: detail.replace(/\s+/g, ' ').slice(0, 500) }
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify([...kept, row]) + '\n')
    renameSync(tmp, path)
  } catch { /* a degradation we cannot record is still one the caller handled */ }
}
