/**
 * The inbound media her channels kept: how much there is, and when a message folder is old enough
 * to leave the data directory.
 *
 * Her mind keeps its own copy of what was remembered (eventmem blobs). These files are the original
 * a chat bubble opens, not the memory: after `KEEP_DAYS` the whole message folder moves to the
 * owner's Trash, recoverable. A folder with any recent file stays. The work is asynchronous: a
 * large folder must never hold the event loop her channels and replies share.
 *
 * A move across filesystems is refused rather than copied and deleted: a folder can gain a file
 * between the scan and the copy, and deleting the source afterwards would lose it.
 */
import { promises as fs, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const DAY = 86_400_000
export const KEEP_DAYS = 365

export interface MediaUsage {
  files: number
  bytes: number
  /** Whole days since the oldest file, when there is one. */
  oldestDays: number | null
  /** Whole days since the newest file of the oldest message folder: what the sweep can act on. */
  oldestSweepableDays: number | null
  /** Message folders, one per inbound message with media. */
  folders: number
}

export interface SweepResult {
  moved: number
  /** Folders left in place because the Trash is on another filesystem. */
  blocked: number
}

async function channelMedia(root: string): Promise<string[]> {
  let channels: string[]
  try { channels = await fs.readdir(root) } catch { return [] }
  const dirs: string[] = []
  for (const channel of channels) {
    const dir = join(root, channel, 'media')
    try {
      if ((await fs.stat(dir)).isDirectory()) dirs.push(dir)
    } catch { /* no media for this channel */ }
  }
  return dirs
}

async function folderFiles(dir: string): Promise<{ path: string; size: number; mtimeMs: number }[]> {
  let names: string[]
  try { names = await fs.readdir(dir) } catch { return [] }
  const out: { path: string; size: number; mtimeMs: number }[] = []
  await Promise.all(names.map(async (name) => {
    const path = join(dir, name)
    try {
      const info = await fs.stat(path)
      if (info.isFile()) out.push({ path, size: info.size, mtimeMs: info.mtimeMs })
    } catch { /* a file that vanished is not counted */ }
  }))
  return out
}

async function messageFolders(root: string): Promise<{ folder: string; files: Awaited<ReturnType<typeof folderFiles>> }[]> {
  const out: { folder: string; files: Awaited<ReturnType<typeof folderFiles>> }[] = []
  for (const dir of await channelMedia(root)) {
    let messages: string[]
    try { messages = await fs.readdir(dir) } catch { continue }
    for (const message of messages) {
      const folder = join(dir, message)
      const files = await folderFiles(folder)
      if (files.length) out.push({ folder, files })
    }
  }
  return out
}

export async function mediaUsage(root: string, now = Date.now()): Promise<MediaUsage> {
  let files = 0
  let bytes = 0
  let oldest = Infinity
  let sweepable = Infinity
  const folders = await messageFolders(root)
  for (const { files: found } of folders) {
    let newest = -Infinity
    for (const file of found) {
      files += 1
      bytes += file.size
      oldest = Math.min(oldest, file.mtimeMs)
      newest = Math.max(newest, file.mtimeMs)
    }
    sweepable = Math.min(sweepable, newest)
  }
  return {
    files,
    bytes,
    folders: folders.length,
    oldestDays: oldest === Infinity ? null : Math.max(0, Math.floor((now - oldest) / DAY)),
    oldestSweepableDays: sweepable === Infinity ? null : Math.max(0, Math.floor((now - sweepable) / DAY)),
  }
}

/** Move whole message folders whose newest file is older than `days` into the owner's Trash. */
export async function sweepMedia(root: string, { days = KEEP_DAYS, trash = join(homedir(), '.Trash'), now = Date.now() } = {}): Promise<SweepResult> {
  if (days <= 0) return { moved: 0, blocked: 0 }
  const cutoff = now - days * DAY
  let moved = 0
  let blocked = 0
  for (const { folder, files } of await messageFolders(root)) {
    if (Math.max(...files.map((file) => file.mtimeMs)) >= cutoff) continue
    const holder = join(trash, `kin-media-${randomUUID().slice(0, 8)}`)
    try {
      await fs.mkdir(trash, { recursive: true })
      // Re-read right before the move: a download that started after the scan makes the folder
      // recent, and moving it would invalidate the path `keep()` just returned to the message.
      const fresh = await folderFiles(folder)
      if (!fresh.length || Math.max(...fresh.map((file) => file.mtimeMs)) >= cutoff) continue
      // No await between this check and the move: the event loop cannot run another `keep()` in
      // between. A rename within one filesystem is fast and cannot lose content.
      renameSync(folder, holder)
      moved += 1
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EXDEV') {
        // Copy-then-delete could drop a file that appeared after the scan. Leave it; a same-filesystem
        // Trash (KIN_MEDIA_TRASH) or a later pass can move it without risking data.
        blocked += 1
      }
      // Any other failure leaves the folder in place for the next daily pass.
    }
  }
  return { moved, blocked }
}
