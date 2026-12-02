// Offline check of the intimacy numbers: they rise when he names a place or an act, fade with the days, and only a
// high enough number reaches her.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const kin = new URL('..', import.meta.url).pathname
const out = mkdtempSync(join(kin, '.intimacy-'))
const checks = []
const check = (name, run) => {
  try { run(); checks.push([name, true]) } catch (error) { checks.push([name, error]) }
}
const at = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString()

try {
  await build({ entryPoints: [join(kin, 'src/intimacy.ts')], outfile: join(out, 'intimacy.mjs'), format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  const { defaultIntimacy, loadIntimacy, saveIntimacy, blockFor, observe, current, tierOf, values, write, PARTS, ACTS, DECAY_PER_DAY, MENTION } = await import(join(out, 'intimacy.mjs'))
  const base = defaultIntimacy()

  check('nothing has been said yet: every number is zero, and nothing is staged', () => {
    const numbers = values(base)
    assert.ok(Object.values(numbers.parts).every((n) => n === 0))
    assert.ok(Object.values(numbers.acts).every((n) => n === 0))
    const said = blockFor(base, { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said && !said.includes(ACTS[0].name), String(said))
  })
  check('his words raise the numbers they name, and only those', () => {
    const after = observe(base, '想舔你的小穴，口交也可以')
    assert.equal(values(after).parts.hole, MENTION)
    assert.equal(values(after).acts.lick_her, MENTION)
    assert.equal(values(after).acts.oral_him, MENTION)
    assert.equal(values(after).parts.anus, 0)
  })
  check('a number fades with the days, and stops at nothing', () => {
    assert.equal(Math.round(current({ v: 60, at: at(5) })), 60 - DECAY_PER_DAY * 5)
    assert.equal(current({ v: 10, at: at(30) }), 0)
  })
  check('the rungs are hidden arithmetic: 20 起、45 熟、70 瘾', () => {
    assert.equal(tierOf(19), 0)
    assert.equal(tierOf(20), 1)
    assert.equal(tierOf(44), 1)
    assert.equal(tierOf(45), 2)
    assert.equal(tierOf(69), 2)
    assert.equal(tierOf(70), 3)
  })
  check('a low number is never named, a high one is staged, and the sharpest reads differently', () => {
    const quiet = observe(observe(base, '小穴'), '小穴')
    assert.ok(!blockFor(quiet, { channel: 'app', recipient: 'person:person_a' }).includes('小穴'), '28 is not yet staged')
    const warm = { ...base, parts: { mouth: { v: 48, at: new Date().toISOString() } } }
    assert.ok(blockFor(warm, { channel: 'app', recipient: 'person:person_a' }).includes('他近来常想口'))
    const hot = { ...base, parts: { mouth: { v: 88, at: new Date().toISOString() } } }
    assert.ok(blockFor(hot, { channel: 'app', recipient: 'person:person_a' }).includes('他现在最想要口'))
  })
  check('the places decide where it is said at all', () => {
    const warm = { ...base, parts: { mouth: { v: 90, at: new Date().toISOString() } } }
    assert.ok(blockFor(warm, { channel: 'app', recipient: 'person:person_a' }))
    assert.equal(blockFor(warm, { channel: 'wechat', recipient: 'group:family' }), undefined)
    assert.equal(blockFor(warm, { channel: 'own', recipient: 'person:person_a' }), undefined)
    assert.equal(blockFor({ ...warm, scopes: ['app'] }, { channel: 'wechat', recipient: 'person:person_a' }), undefined)
  })
  check('saving settings never wipes the numbers', () => {
    const dir = mkdtempSync(join(out, 'data-'))
    try {
      const risen = observe(base, '打屁股，后入')
      write(dir, risen)
      const saved = saveIntimacy(dir, { scopes: ['app', 'wechat', 'own'], soft: ['慢一点', ''], pacing: 'p'.repeat(999) })
      assert.deepEqual(saved.scopes, ['app', 'wechat'])
      assert.equal(saved.pacing.length, 300)
      assert.equal(Math.round(values(saved).acts.spank), MENTION, 'a number survives a settings save')
      assert.equal(loadIntimacy(dir).parts.hole, undefined, 'nothing was invented for a place he never named')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('a file from the level days becomes numbers, not a loss', () => {
    const dir = mkdtempSync(join(out, 'old-'))
    try {
      writeFileSync(join(dir, 'intimacy.json'), JSON.stringify({
        body: { parts: { mouth: 3, chest: 2 }, note: '她腰很细' }, likes: { fingers: 3 }, scopes: ['app'],
      }))
      const read = loadIntimacy(dir)
      assert.equal(read.note, '她腰很细')
      assert.equal(read.parts.mouth.v, 75)
      assert.equal(read.parts.nipple.v, 50, '胸 becomes 乳首')
      assert.equal(read.acts.fingers.v, 75)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('a damaged file leaves the defaults rather than guessing', () => {
    const dir = mkdtempSync(join(out, 'bad-'))
    try {
      saveIntimacy(dir, { hard: ['不伤害'] })
      writeFileSync(join(dir, 'intimacy.json'), '{not json')
      const read = loadIntimacy(dir)
      assert.deepEqual(read.hard, [])
      assert.deepEqual(read.scopes, ['app', 'wechat'])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('six places and the whole act list are still there', () => {
    assert.equal(PARTS.length, 6)
    assert.ok(ACTS.length >= 19)
  })

  for (const [name, ok] of checks) console.log(`${ok === true ? '✓' : '✗'} ${name}${ok instanceof Error ? `\n${ok.stack}` : ''}`)
  process.exit(checks.every(([, ok]) => ok === true) ? 0 : 1)
} finally {
  rmSync(out, { recursive: true, force: true })
}
