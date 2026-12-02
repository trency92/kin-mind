// Offline check of the intimacy settings: where they may reach, and what she is told when they do.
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
  const { defaultIntimacy, loadIntimacy, saveIntimacy, blockFor, TOPICS } = await import(join(out, 'intimacy.mjs'))
  const base = defaultIntimacy()

  check('off by default, and off means nothing is said', () => {
    assert.equal(base.enabled, false)
    assert.equal(blockFor(base, { channel: 'app', recipient: 'person:person_a' }), undefined)
  })
  check('the desktop chat sees it when it is on', () => {
    const said = blockFor({ ...base, enabled: true, body: '旧羊毛衫和木头的味道' }, { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said && said.includes('旧羊毛衫'), String(said))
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
    assert.ok(said.includes('绝对不做'), said)
    assert.ok(said.includes('不伤害身体'), said)
  })
  check('only topics rated two or more are named', () => {
    const value = { ...base, enabled: true, likes: { whisper: 3, tease: 1, hands: 2 } }
    const said = blockFor(value, { channel: 'app', recipient: 'person:person_a' })
    assert.ok(said.includes('耳语与气息') && said.includes('手与触碰'), said)
    assert.ok(!said.includes('言语挑逗'), said)
  })
  check('a saved file round-trips, clamps and drops unknown topics', () => {
    const dir = mkdtempSync(join(out, 'data-'))
    try {
      const saved = saveIntimacy(dir, { enabled: true, scopes: ['app', 'wechat', 'own'], body: 'x'.repeat(5_000),
        likes: { whisper: 3, nonsense: 2, hands: 9 }, soft: ['慢一点', ''], hard: ['不伤害'], pacing: 'p'.repeat(999) })
      assert.equal(saved.body.length, 1_200)
      assert.equal(saved.pacing.length, 300)
      assert.deepEqual(saved.scopes, ['app', 'wechat'])
      assert.equal(saved.likes.nonsense, undefined)
      assert.equal(saved.likes.hands, undefined)
      assert.equal(loadIntimacy(dir).likes.whisper, 3)
      assert.ok(TOPICS.length >= 8)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  check('a damaged file leaves the defaults rather than guessing', () => {
    const dir = mkdtempSync(join(out, 'bad-'))
    try {
      saveIntimacy(dir, { enabled: true })
      const broken = join(dir, 'intimacy.json')
      writeFileSync(broken, '{not json')
      assert.equal(loadIntimacy(dir).enabled, false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  for (const [name, ok] of checks) console.log(`${ok === true && !(ok instanceof Error) ? '✓' : '✗'} ${name}${ok instanceof Error ? `\n${ok.stack}` : ''}`)
  process.exit(checks.every(([, ok]) => ok === true) ? 0 : 1)
} finally {
  rmSync(out, { recursive: true, force: true })
}
