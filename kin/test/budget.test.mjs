import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-budget-'))
const outDir = join(tempRoot, 'dist')
let mod
let UsageLedger

before(async () => {
  await build({
    entryPoints: [join(kinRoot, 'src/budget.ts'), join(kinRoot, 'src/usage.ts')],
    outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external',
  })
  mod = await import(pathToFileURL(join(outDir, 'budget.js')).href)
  ;({ UsageLedger } = await import(pathToFileURL(join(outDir, 'usage.js')).href))
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

function setup(limit = 1000, tokens = 1200, at = new Date(2026, 11, 5, 9)) {
  const usage = new UsageLedger(join(tempRoot, `usage-${Math.random()}.json`))
  usage.record('chat', 'p', 'm', { inputTokens: tokens, outputTokens: 0 }, at)
  usage.setBudget(limit)
  const calls = []
  const mind = { call: async (action, args) => { calls.push([action, args]); return {} } }
  const logs = []
  return { usage, calls, logs, governor: new mod.SpendGovernor(mind, usage, 2, (line) => logs.push(line), 1) }
}

describe('the daily spend governor', () => {
  it('lowers background capacity once when the day crosses the ceiling', async () => {
    const { governor, calls, usage, logs } = setup()
    assert.equal(await governor.check(new Date(2026, 11, 5, 10)), 'degraded')
    assert.deepEqual(calls, [['configure-model-capacity', { limit: 1 }]])
    assert.equal(usage.summary(1, new Date(2026, 11, 5, 10)).budget.degradedOn, '2026-12-05')
    assert.equal(await governor.check(new Date(2026, 11, 5, 11)), 'held')
    // Every later look re-asserts 1: startup recovery or the pressure governor may have restored 2.
    assert.deepEqual(calls[1], ['configure-model-capacity', { limit: 1 }])
    assert.equal(logs.filter((line) => /lowered/.test(line)).length, 1)
  })

  it('counts cached prompt tokens toward the ceiling', async () => {
    const usage = new UsageLedger(join(tempRoot, 'usage-cache.json'))
    usage.record('chat', 'p', 'm', { inputTokens: 10, outputTokens: 0, cacheReadTokens: 2000 }, new Date(2026, 11, 5, 9))
    usage.setBudget(500)
    const calls = []
    const governor = new mod.SpendGovernor({ call: async (action, args) => { calls.push([action, args]); return {} } }, usage, 2, () => {}, 1)
    assert.equal(await governor.check(new Date(2026, 11, 5, 10)), 'degraded')
    assert.deepEqual(calls, [['configure-model-capacity', { limit: 1 }]])
  })

  it('restores the configured capacity when the day turns over', async () => {
    const { governor, calls } = setup()
    await governor.check(new Date(2026, 11, 5, 10))
    assert.equal(await governor.check(new Date(2026, 11, 6, 0)), 'restored')
    assert.deepEqual(calls[1], ['configure-model-capacity', { limit: 2 }])
  })

  it('restores when the owner removes the ceiling', async () => {
    const { governor, calls, usage } = setup()
    await governor.check(new Date(2026, 11, 5, 10))
    usage.setBudget(0)
    assert.equal(await governor.check(new Date(2026, 11, 5, 11)), 'restored')
    assert.deepEqual(calls[1], ['configure-model-capacity', { limit: 2 }])
  })

  it('does nothing under the ceiling or with no ceiling', async () => {
    const under = setup(10_000, 500)
    assert.equal(await under.governor.check(new Date(2026, 11, 5, 10)), 'held')
    assert.deepEqual(under.calls, [])
    const off = setup(0, 500)
    assert.equal(await off.governor.check(new Date(2026, 11, 5, 10)), 'none')
    assert.deepEqual(off.calls, [])
  })

  it('keeps the mark when capacity cannot be lowered, so the next look retries', async () => {
    const usage = new UsageLedger(join(tempRoot, 'usage-fail.json'))
    usage.record('chat', 'p', 'm', { inputTokens: 1200, outputTokens: 0 }, new Date(2026, 11, 5, 9))
    usage.setBudget(1000)
    const mind = { call: async () => { throw new Error('core down') } }
    const governor = new mod.SpendGovernor(mind, usage, 2, () => {}, 1)
    assert.equal(await governor.check(new Date(2026, 11, 5, 10)), 'unavailable')
    assert.equal(usage.summary(1, new Date(2026, 11, 5, 10)).budget.degradedOn, '2026-12-05')
  })
})
