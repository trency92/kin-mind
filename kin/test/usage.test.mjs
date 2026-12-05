import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-usage-'))
const outDir = join(tempRoot, 'dist')
let usageMod

before(async () => {
  await build({
    entryPoints: [join(kinRoot, 'src/usage.ts')],
    outdir: outDir,
    format: 'esm',
    platform: 'node',
    bundle: true,
    packages: 'external',
  })
  usageMod = await import(pathToFileURL(join(outDir, 'usage.js')).href)
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

const call = (input, output, cacheRead = 0) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead })

describe('the usage ledger', () => {
  it('adds calls by lane and route, and reads the cache share', () => {
    const file = join(tempRoot, 'usage.json')
    const ledger = new usageMod.UsageLedger(file)
    ledger.record('chat', 'opencode-go', 'deepseek-v4', call(100, 50, 300))
    ledger.record('task', 'opencode-go', 'deepseek-v4', call(200, 20))
    ledger.record('task', 'kin', 'chat', call(10, 5))
    const report = ledger.summary(7)
    assert.equal(report.window.calls, 3)
    assert.equal(report.window.input, 310)
    assert.equal(report.window.output, 75)
    assert.equal(report.today.input, 310)
    assert.equal(report.lanes.chat.input, 100)
    assert.equal(report.lanes.task.calls, 2)
    assert.equal(report.models[0].route, 'opencode-go/deepseek-v4')
    assert.equal(report.models[0].total.input, 300)
    // 300 cached of 610 prompt tokens.
    assert.ok(Math.abs(report.cacheHit - 300 / 610) < 1e-9)
    assert.equal(report.days.length, 7)
    ledger.close()
  })

  it('survives a restart and a corrupt file', () => {
    const file = join(tempRoot, 'kept.json')
    const first = new usageMod.UsageLedger(file)
    first.record('chat', 'p', 'm', call(5, 5))
    first.close()
    const second = new usageMod.UsageLedger(file)
    assert.equal(second.summary(1).today.calls, 1)
    second.close()

    const broken = join(tempRoot, 'broken.json')
    writeFileSync(broken, '{not json')
    const logs = []
    const third = new usageMod.UsageLedger(broken, (line) => logs.push(line))
    assert.equal(third.summary(1).today.calls, 0)
    assert.match(logs[0], /unreadable/)
  })

  it('survives a structurally broken ledger', () => {
    const file = join(tempRoot, 'shape.json')
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    writeFileSync(file, JSON.stringify({ days: { [today]: { chat: { calls: 1 } } } }))
    const logs = []
    const ledger = new usageMod.UsageLedger(file, (line) => logs.push(line))
    assert.doesNotThrow(() => ledger.record('chat', 'p', 'm', call(1, 1)))
    const report = ledger.summary(1)
    assert.ok(Number.isFinite(report.today.calls))
    assert.ok(Number.isFinite(report.today.input))
    assert.equal(report.today.calls, 2)
    ledger.close()
  })

  it('drops days past the retention window when it writes', () => {
    const file = join(tempRoot, 'old.json')
    writeFileSync(file, JSON.stringify({ version: 1, days: { '2020-01-01': { chat: { calls: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, models: {} } } } }))
    const ledger = new usageMod.UsageLedger(file)
    ledger.record('chat', 'p', 'm', call(1, 1))
    ledger.close()
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).days['2020-01-01'], undefined)
  })
})
