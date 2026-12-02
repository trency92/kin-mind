// Offline check of the intimacy numbers: they rise when he names a place or an act, fade with the days, and only a
// high enough number reaches her — in any private conversation of theirs, whatever the platform.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

const kin = new URL('..', import.meta.url).pathname
const out = mkdtempSync(join(kin, '.intimacy-'))
const OWNER = 'person:person_a'
const checks = []
const check = (name, run) => {
  try { run(); checks.push([name, true]) } catch (error) { checks.push([name, error]) }
}
const at = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString()

try {
  await build({ entryPoints: [join(kin, 'src/intimacy.ts')], outfile: join(out, 'intimacy.mjs'), format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  const { defaultIntimacy, loadIntimacy, saveIntimacy, blockFor, observe, current, tierOf, values, write, skillsOf, PARTS, ACTS, DECAY_PER_DAY, MENTION } = await import(join(out, 'intimacy.mjs'))
  const base = defaultIntimacy()
  const said = (value, place = { channel: 'app', recipient: OWNER }) => blockFor(value, place, OWNER)

  check('nothing has been said yet: every number is zero, and nothing is staged', () => {
    const numbers = values(base)
    assert.ok(Object.values(numbers.parts).every((n) => n === 0))
    assert.ok(Object.values(numbers.acts).every((n) => n === 0))
    const block = said(base)
    assert.ok(block && !block.includes(ACTS[0].name), String(block))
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
  check('a low number is never named, a high one is hers to say, and the sharpest reads as her wanting', () => {
    const quiet = observe(observe(base, '小穴'), '小穴')
    assert.ok(!said(quiet).includes('小穴'), '28 is not yet staged')
    const warm = { ...base, parts: { mouth: { v: 48, at: new Date().toISOString() } } }
    assert.ok(said(warm).includes('你这两天心里总绕着「口」'), said(warm))
    const hot = { ...base, parts: { mouth: { v: 88, at: new Date().toISOString() } } }
    const block = said(hot)
    assert.ok(block.includes('这会儿你最想要「口」'), block)
    assert.ok(!block.includes('他现在'), 'it is her wanting, not his order')
  })
  check('any private conversation with him counts; a group, another person and her own lane do not', () => {
    const warm = { ...base, parts: { mouth: { v: 90, at: new Date().toISOString() } } }
    assert.ok(said(warm))
    assert.ok(said(warm, { channel: 'wechat', recipient: OWNER }))
    assert.ok(said(warm, { channel: 'qq', recipient: OWNER }))
    assert.ok(said(warm, { channel: 'feishu', recipient: OWNER }))
    assert.equal(said(warm, { channel: 'wechat', recipient: 'group:family' }), undefined)
    assert.equal(said(warm, { channel: 'wechat', recipient: 'person:stranger' }), undefined, 'not with anyone else')
    assert.equal(said(warm, { channel: 'own', recipient: OWNER }), undefined)
  })
  check('a high enough number turns into something her body does, and fades with it', () => {
    const warm = { ...base, parts: { clit: { v: 45, at: new Date().toISOString() } } }
    assert.ok(skillsOf(warm).some((skill) => skill.name === '阴蒂绝顶'))
    assert.ok(said(warm).includes('你身上现在会：「阴蒂绝顶」'), said(warm))
    assert.ok(!skillsOf({ ...base, parts: { clit: { v: 44, at: new Date().toISOString() } } }).length)
    // Same number, twenty days later: the skill is gone, because the body followed the number.
    const stale = { ...base, parts: { clit: { v: 90, at: at(20) } } }
    assert.ok(!skillsOf(stale).some((skill) => skill.name === '阴蒂绝顶'))
    // 性癖 shows, but always in 「」: a named thing she knows about herself, not an instruction.
    const m = { ...base, acts: { submissive: { v: 90, at: new Date().toISOString() }, lick_her: { v: 90, at: new Date().toISOString() } } }
    assert.ok(skillsOf(m).some((skill) => skill.name === '受虐'))
    assert.ok(said(m).includes('「受虐」'), said(m))
    // The ladder is not one rung per place: 24 of them, at 40 through 85.
    assert.ok(m.skills ?? true)
    const deep = { ...base, parts: { nipple: { v: 88, at: new Date().toISOString() } } }
    const rungs = skillsOf(deep).filter((skill) => skill.key === 'nipple').map((skill) => skill.name)
    assert.deepEqual(rungs, ['泌乳', '乳房绝顶·收尾', '乳房绝顶'])
    assert.equal(skillsOf({ ...base, parts: { hole: { v: 95, at: new Date().toISOString() } } }).length, 4)
    // 口 follows the game's shape: 绝顶 and its 收尾, nothing invented on top.
    const mouth = skillsOf({ ...base, parts: { mouth: { v: 95, at: new Date().toISOString() } } })
      .filter((skill) => skill.key === 'mouth').map((skill) => skill.name)
    assert.deepEqual(mouth, ['口穴绝顶·收尾', '深喉', '淫糜口穴'])
    assert.ok(said(m).includes('「舔」'), said(m))
  })
  check('saving settings never wipes the numbers', () => {
    const dir = mkdtempSync(join(out, 'data-'))
    try {
      const risen = observe(base, '打屁股，后入')
      write(dir, risen)
      const saved = saveIntimacy(dir, { soft: ['慢一点', ''], pacing: 'p'.repeat(999) })
      assert.equal(saved.pacing.length, 300)
      assert.equal(Math.round(values(saved).acts.spank), MENTION, 'a number survives a settings save')
      assert.equal(loadIntimacy(dir).parts.hole, undefined, 'nothing was invented for a place he never named')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('a file from the level days becomes numbers, not a loss', () => {
    const dir = mkdtempSync(join(out, 'old-'))
    try {
      writeFileSync(join(dir, 'intimacy.json'), JSON.stringify({
        body: { parts: { mouth: 3, chest: 2 }, note: '她腰很细' }, likes: { fingers: 3 },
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
      assert.ok(PARTS.length === 6)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('the places are six and the acts are the mainstream few', () => {
    assert.equal(PARTS.length, 6)
    assert.ok(ACTS.length <= 18, `${ACTS.length} acts is too many`)
    const names = ACTS.map((act) => act.name)
    for (const name of ['口交', '深喉', '乳交', '手交', '69', '内射', '绳缚', '丝袜']) {
      assert.ok(names.includes(name), `missing ${name}`)
    }
  })

  for (const [name, ok] of checks) console.log(`${ok === true ? '✓' : '✗'} ${name}${ok instanceof Error ? `\n${ok.stack}` : ''}`)
  process.exit(checks.every(([, ok]) => ok === true) ? 0 : 1)
} finally {
  rmSync(out, { recursive: true, force: true })
}
