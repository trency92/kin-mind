import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-media-'))
const outDir = join(tempRoot, 'dist')
let mod

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 5)
const ago = (days) => (NOW - days * DAY) / 1000

function message(root, channel, key, files) {
  const dir = join(root, channel, 'media', key)
  mkdirSync(dir, { recursive: true })
  for (const [name, age] of files) {
    const path = join(dir, name)
    writeFileSync(path, 'x'.repeat(10))
    utimesSync(path, ago(age), ago(age))
  }
}

before(async () => {
  await build({ entryPoints: [join(kinRoot, 'src/channels/media.ts')], outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  mod = await import(pathToFileURL(join(outDir, 'media.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('inbound media lifecycle', () => {
  it('counts files, bytes, folders and both ages', async () => {
    const root = join(tempRoot, 'count')
    message(root, 'wechat', 'a', [['1.jpg', 10]])
    message(root, 'feishu', 'b', [['1.pdf', 400]])
    const usage = await mod.mediaUsage(root, NOW)
    assert.equal(usage.files, 2)
    assert.equal(usage.bytes, 20)
    assert.equal(usage.folders, 2)
    assert.equal(usage.oldestDays, 400)
    // Folder b's newest file is 400 days old: that folder should already have been swept.
    assert.equal(usage.oldestSweepableDays, 400)
  })

  it('moves only whole folders whose newest file is past the retention', async () => {
    const root = join(tempRoot, 'sweep')
    const trash = join(tempRoot, 'trash')
    message(root, 'wechat', 'old', [['1.jpg', 400]])
    message(root, 'wechat', 'mixed', [['old.jpg', 400], ['new.jpg', 3]])
    message(root, 'feishu', 'recent', [['1.pdf', 2]])
    const result = await mod.sweepMedia(root, { days: 365, trash, now: NOW })
    assert.deepEqual(result, { moved: 1, blocked: 0 })
    assert.equal(existsSync(join(root, 'wechat', 'media', 'old')), false)
    assert.equal(existsSync(join(root, 'wechat', 'media', 'mixed')), true)
    assert.equal(existsSync(join(root, 'feishu', 'media', 'recent')), true)
    assert.equal((await mod.mediaUsage(root, NOW)).folders, 2)
  })

  it('does nothing when retention is disabled', async () => {
    const root = join(tempRoot, 'off')
    message(root, 'wechat', 'old', [['1.jpg', 400]])
    assert.deepEqual(await mod.sweepMedia(root, { days: 0, trash: join(tempRoot, 'trash2'), now: NOW }), { moved: 0, blocked: 0 })
    assert.equal(existsSync(join(root, 'wechat', 'media', 'old')), true)
  })
})
