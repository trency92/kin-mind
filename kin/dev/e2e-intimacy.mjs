// Offline check of the intimacy settings: two categories (身体/性癖), where they may reach, and what she is told.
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

try {
  await build({ entryPoints: [join(kin, 'src/intimacy.ts')], outfile: join(out, 'intimacy.mjs'), format: 'esm', platform: 'node', bundle: true, packages: 'external' })
  const { defaultIntimacy, loadIntimacy, saveIntimacy, blockFor, PARTS, ACTS } = await import(join(out, 'intimacy.mjs'))
  const base = defaultIntimacy()

  check('off by default, and off means nothing is said', () => {
    assert.equal(base.enabled, false)
    assert.equal(blockFor(base, { channel: 'app', recipient: 'person:person_a' }), undefined)
  })
  check('the desktop chat sees it when it is on', () => {
    const said = blockFor({ ...base, enabled: true, body: { parts: { nipple: 3 }, note: '旧羊毛衫和木头的味道' } },
      { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said && said.includes('乳首'), String(said))
    assert.ok(said.includes('旧羊毛衫'), String(said))
  })
  check('a private chat on WeChat sees it, a group never does', () => {
    const value = { ...base, enabled: true }
    assert.ok(blockFor(value, { channel: 'wechat', recipient: 'person:person_a' }))
    assert.equal(blockFor(value, { channel: 'wechat', recipient: 'group:family' }), undefined)
  })
  check('her own lane does not see it', () => {
    assert.equal(blockFor({ ...base, enabled: true }, { channel: 'own', recipient: 'person:person_a' }), undefined)
  })
  check('scopes decide: an app-only setting says nothing on WeChat', () => {
    const value = { ...base, enabled: true, scopes: ['app'] }
    assert.ok(blockFor(value, { channel: 'app', recipient: 'person:person_a' }))
    assert.equal(blockFor(value, { channel: 'wechat', recipient: 'person:person_a' }), undefined)
  })
  check('hard limits are in the block even with no preferences at all', () => {
    const value = { ...base, enabled: true, hard: ['不伤害身体'] }
    const said = blockFor(value, { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said.includes('绝对不做') && said.includes('不伤害身体'), said)
  })
  check('only items rated two or more are staged, and one scene is not a list', () => {
    const value = { ...base, enabled: true, body: { parts: { other: 3, mouth: 2, nipple: 1 }, note: '' }, acts: { oral_him: 2, spank: 1 } }
    const said = blockFor(value, { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said.includes('别的地方') && said.includes('口'), said)
    assert.ok(!said.includes('乳首'), said)
    assert.ok(said.includes('给他口'), said)
    assert.ok(!said.includes('打屁股'), said)
    assert.ok(!said.includes('、他想要的：'), 'no list header: the block is a scene')
  })
  check('禁止 is said as a limit, never staged', () => {
    const value = { ...base, enabled: true, body: { parts: { other: 3, anus: -1 }, note: '' }, acts: { choke: -1 } }
    const said = blockFor(value, { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said.includes('绝对不做') && said.includes('肛门') && said.includes('掐脖'), said)
    assert.ok(!said.includes('吻过他常碰的肛门'), said)
  })
  check('force and tone are one choice each, and ride along with the scene', () => {
    const value = { ...base, enabled: true, body: { parts: { neck: 3 }, note: '' }, force: 'real', tone: 'order' }
    const said = blockFor(value, { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said.includes('力度实'), said)
    assert.ok(said.includes('语气命令'), said)
  })
  check('a saved file round-trips, clamps and drops unknown items', () => {
    const dir = mkdtempSync(join(out, 'data-'))
    try {
      const saved = saveIntimacy(dir, {
        enabled: true, scopes: ['app', 'wechat', 'own'],
        body: { parts: { chest: 3, nonsense: 2, mouth: 9 }, note: 'n'.repeat(5_000) },
        acts: { oral_him: 3, bogus: 2 }, force: 'rough', tone: 'nowhere',
        soft: ['慢一点', ''], hard: ['不伤害'], pacing: 'p'.repeat(999),
      })
      assert.equal(saved.body.note.length, 1_200)
      assert.equal(saved.pacing.length, 300)
      assert.deepEqual(saved.scopes, ['app', 'wechat'])
      assert.equal(saved.body.parts.nonsense, undefined)
      assert.equal(saved.body.parts.mouth, undefined, 'a level above three is not a statement')
      assert.equal(saved.acts.bogus, undefined)
      assert.equal(saved.force, 'rough')
      assert.equal(saved.tone, '', 'a tone that is not on the list is not a tone')
      assert.equal(loadIntimacy(dir).acts.oral_him, 3)
      assert.equal(PARTS.length, 6)
      assert.ok(ACTS.length >= 12)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('a file from before the split keeps his words and his levels', () => {
    const dir = mkdtempSync(join(out, 'old-'))
    try {
      writeFileSync(join(dir, 'intimacy.json'), JSON.stringify({
        enabled: true, body: '她腰很细', likes: { fingers: 3 }, scopes: ['app'],
      }))
      const read = loadIntimacy(dir)
      assert.equal(read.body.note, '她腰很细')
      assert.equal(read.acts.fingers, 3, 'a level he set about an act survives the rename')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('a damaged file leaves the defaults rather than guessing', () => {
    const dir = mkdtempSync(join(out, 'bad-'))
    try {
      saveIntimacy(dir, { enabled: true })
      writeFileSync(join(dir, 'intimacy.json'), '{not json')
      assert.equal(loadIntimacy(dir).enabled, false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  for (const [name, ok] of checks) console.log(`${ok === true ? '✓' : '✗'} ${name}${ok instanceof Error ? `\n${ok.stack}` : ''}`)
  process.exit(checks.every(([, ok]) => ok === true) ? 0 : 1)
} finally {
  rmSync(out, { recursive: true, force: true })
}
