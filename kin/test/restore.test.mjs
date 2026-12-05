import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-restore-'))
const outDir = join(tempRoot, 'dist')
let mod

before(async () => {
  await build({ entryPoints: [join(kinRoot, 'src/restore.ts')], outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  mod = await import(pathToFileURL(join(outDir, 'restore.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

function env() {
  const dataDir = mkdtempSync(join(tempRoot, 'data-'))
  mkdirSync(join(dataDir, 'db'))
  writeFileSync(join(dataDir, 'db', 'memory.sqlite3'), 'old')
  writeFileSync(join(dataDir, 'persona.md'), 'old persona')
  return dataDir
}

describe('applying a staged restore at startup', () => {
  it('swaps the staged store in and keeps the previous one', () => {
    const dataDir = env()
    mkdirSync(join(dataDir, 'db.before-restore-20260101'))
    mkdirSync(join(dataDir, 'db.before-restore-20260102'))
    const staged = join(dataDir, 'restore-staged', 'mind-1')
    mkdirSync(staged, { recursive: true })
    writeFileSync(join(staged, 'memory.sqlite3'), 'new')
    writeFileSync(join(staged, 'persona.md'), 'new persona')
    writeFileSync(join(dataDir, 'restore-pending.json'), JSON.stringify({ archive: 'mind-1.tar.gz', target: staged, at: '2026-12-05T12:00:00Z' }))

    assert.equal(mod.applyPendingRestore(dataDir, () => {}), true)
    assert.equal(readFileSync(join(dataDir, 'db', 'memory.sqlite3'), 'utf8'), 'new')
    assert.equal(readFileSync(join(dataDir, 'persona.md'), 'utf8'), 'new persona')
    assert.equal(existsSync(join(dataDir, 'restore-pending.json')), false)
    assert.equal(existsSync(join(dataDir, 'db.before-restore-20261205120000', 'memory.sqlite3')), true)
    assert.equal(existsSync(join(dataDir, 'db.before-restore-20260101')), false)
  })

  it('refuses a staged path outside her data directory and leaves the live store alone', () => {
    const dataDir = env()
    const outside = join(tempRoot, 'outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'memory.sqlite3'), 'hostile')
    writeFileSync(join(dataDir, 'restore-pending.json'), JSON.stringify({ target: outside, at: '2026-12-05T12:00:00Z' }))

    assert.equal(mod.applyPendingRestore(dataDir, () => {}), false)
    assert.equal(readFileSync(join(dataDir, 'db', 'memory.sqlite3'), 'utf8'), 'old')
    assert.equal(existsSync(join(dataDir, 'restore-pending.json')), false)
  })

  it('refuses a symlinked staged store', () => {
    const dataDir = env()
    const outside = join(tempRoot, 'symlink-outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'memory.sqlite3'), 'hostile')
    mkdirSync(join(dataDir, 'restore-staged'), { recursive: true })
    const link = join(dataDir, 'restore-staged', 'mind-link')
    try { symlinkSync(outside, link) } catch { return }
    writeFileSync(join(dataDir, 'restore-pending.json'), JSON.stringify({ target: link, at: '2026-12-05T12:00:00Z' }))
    assert.equal(mod.applyPendingRestore(dataDir, () => {}), false)
    assert.equal(readFileSync(join(dataDir, 'db', 'memory.sqlite3'), 'utf8'), 'old')
  })

  it('moves a non-file persona aside instead of leaving it to break startup', () => {
    const dataDir = env()
    rmSync(join(dataDir, 'persona.md'))
    mkdirSync(join(dataDir, 'persona.md'))
    const staged = join(dataDir, 'restore-staged', 'mind-1')
    mkdirSync(staged, { recursive: true })
    writeFileSync(join(staged, 'memory.sqlite3'), 'new')
    writeFileSync(join(staged, 'persona.md'), 'new persona')
    writeFileSync(join(dataDir, 'restore-pending.json'), JSON.stringify({ target: staged, at: '2026-12-05T12:00:00Z' }))
    assert.equal(mod.applyPendingRestore(dataDir, () => {}), true)
    assert.equal(readFileSync(join(dataDir, 'persona.md'), 'utf8'), 'new persona')
    assert.equal(existsSync(join(dataDir, 'persona.unexpected-20261205120000')), true)
  })

  it('sets a broken marker aside instead of blocking startup', () => {
    const dataDir = env()
    writeFileSync(join(dataDir, 'restore-pending.json'), 'null')
    assert.equal(mod.applyPendingRestore(dataDir, () => {}), false)
    assert.equal(existsSync(join(dataDir, 'restore-pending.json')), false)
    assert.equal(readFileSync(join(dataDir, 'db', 'memory.sqlite3'), 'utf8'), 'old')
  })

  it('does nothing when there is no pending marker', () => {
    const dataDir = env()
    assert.equal(mod.applyPendingRestore(dataDir, () => {}), false)
  })
})
