import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-backup-'))
const outDir = join(tempRoot, 'dist')
let backupMod

before(async () => {
  await build({
    entryPoints: [join(kinRoot, 'src/backup.ts')],
    outdir: outDir,
    format: 'esm',
    platform: 'node',
    bundle: true,
    packages: 'external',
  })
  backupMod = await import(pathToFileURL(join(outDir, 'backup.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

function keeper(status, run) {
  const logs = []
  const calls = []
  const mind = {
    call: async (action) => { calls.push(action); return status },
    run: async (action) => { calls.push(action); return run() },
  }
  return { keeper: new backupMod.BackupKeeper(mind, (line) => logs.push(line), 1), logs, calls }
}

describe('the backup keeper', () => {
  it('writes nothing while the newest archive is fresh', async () => {
    const { keeper: k, calls } = keeper({ state: 'ok', count: 3, age_hours: 2 }, () => ({ state: 'ok' }))
    await k.check()
    assert.deepEqual(calls, ['backup-status'])
  })

  it('writes one when there is none, and says how it went', async () => {
    const { keeper: k, logs, calls } = keeper({ state: 'none', count: 0 }, () => ({ state: 'ok', bytes: 2 * 1024 * 1024, removed: 1 }))
    await k.check()
    assert.deepEqual(calls, ['backup-status', 'backup-create'])
    assert.match(logs[0], /2 MB, 1 old removed/)
  })

  it('replaces a backup that failed verification', async () => {
    const { keeper: k, calls } = keeper({ state: 'failed', count: 1, age_hours: 1 }, () => ({ state: 'ok', bytes: 10 }))
    await k.check()
    assert.deepEqual(calls, ['backup-status', 'backup-create'])
  })

  it('reports an ordinary refusal without throwing', async () => {
    const { keeper: k, logs } = keeper({ state: 'none', count: 0 }, () => ({ state: 'skipped', reason: 'disk-space' }))
    await k.check()
    assert.match(logs[0], /not written: disk-space/)
  })

  it('turns a failed call into one log line', async () => {
    const { keeper: k, logs } = keeper({ state: 'none', count: 0 }, () => { throw new Error('core exited') })
    await k.check()
    assert.match(logs[0], /backup failed: core exited/)
  })
})
