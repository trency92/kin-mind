// Offline check of the energy dials on the settings page: defaults before her first save, the eight
// values round-tripping, the version moving only on a real change, and every bad input refused.
// Usage: node dev/e2e-energy.mjs        (run `npm run build` first)
import { bootDsh } from './env.mjs'

const { root, mock, dsh, url } = await bootDsh({ name: 'energy', mockText: '嗯嗯，我在呢。' })
const at = await url
const login = await fetch(at, { redirect: 'manual' })
const cookie = login.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
const page = async (route, body) => {
  const response = await fetch(new URL('api/kin/' + route, at), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => ({})) }
}

const checks = []
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' · ' + detail : ''}`) }
const costs = (reply, explore, work, contact, play) => ({ reply, explore, work, contact, play })
const dials = (values, recovery, settling, rest) => ({
  costs: values, recovery_per_hour: recovery, settling_recovery_per_hour: settling, rest_recovery_per_hour: rest,
})
// Keep these three tables in sync with ENERGY_PRESETS in src/client/Talk.tsx.
const light = dials(costs(1, 3.2, 4.8, 1.6, 1.6), 1.5, 3, 12)
const medium = dials(costs(0.6, 2, 3, 1, 1), 2, 4, 16)
const enduring = dials(costs(0.25, 1, 1.5, 0.5, 0.5), 3, 6, 24)
const custom = dials(costs(1.1, 2.2, 4.4, 1.4, 1.4), 1.4, 2.8, 11.0)
const presets = [{ label: '轻度', values: light }, { label: '中等', values: medium }, { label: '耐熬', values: enduring }]
const sameDials = (energy, values) => Boolean(energy?.costs)
  && ['reply', 'explore', 'work', 'contact', 'play'].every((key) => energy.costs[key] === values.costs[key])
  && energy.recovery_per_hour === values.recovery_per_hour
  && energy.settling_recovery_per_hour === values.settling_recovery_per_hour
  && energy.rest_recovery_per_hour === values.rest_recovery_per_hour

try {
  // A fresh mind has never configured energy: the page must still get the eight defaults and a zero version.
  const initial = await page('energy')
  const before = initial.body.energy ?? { costs: {} }
  check('a fresh mind reads the eight defaults', initial.status === 200 && before.config_version === 0
    && before.costs.reply === 1.5 && before.costs.play === 2 && before.recovery_per_hour === 1
    && before.settling_recovery_per_hour === 2 && before.rest_recovery_per_hour === 8,
    `v${before.config_version}, ${JSON.stringify(before.costs)}`)

  const saved = await page('energy', custom)
  const after = saved.body.energy ?? { costs: {} }
  check('the eight values save and come back', saved.status === 200 && saved.body.saved === true
    && after.config_version === 1 && JSON.stringify(after.costs) === JSON.stringify(custom.costs)
    && after.recovery_per_hour === 1.4 && after.settling_recovery_per_hour === 2.8 && after.rest_recovery_per_hour === 11,
    `v${after.config_version}`)
  check('the save reports her current energy', typeof after.value === 'number' && ['low', 'normal', 'high'].includes(after.tier), `${after.value} ${after.tier}`)

  const reread = await page('energy')
  check('a later read sees the saved values', reread.status === 200 && reread.body.energy.config_version === 1
    && JSON.stringify(reread.body.energy.costs) === JSON.stringify(custom.costs))

  const again = await page('energy', custom)
  check('saving the same values does not bump the version', again.status === 200 && again.body.energy.config_version === 1, `v${again.body.energy.config_version}`)

  // Every preset must come back exactly as its table says, and the next read must see the same live values.
  let version = 1
  for (const preset of presets) {
    version += 1
    const savedPreset = await page('energy', preset.values)
    check(`${preset.label} preset values are correct`, savedPreset.status === 200
      && sameDials(savedPreset.body.energy, preset.values) && savedPreset.body.energy.config_version === version,
      `v${savedPreset.body.energy?.config_version}, ${JSON.stringify(savedPreset.body.energy?.costs)}`)
    const rereadPreset = await page('energy')
    check(`${preset.label} preset writes exactly its values`, rereadPreset.status === 200
      && sameDials(rereadPreset.body.energy, preset.values),
      `v${rereadPreset.body.energy?.config_version}, ${JSON.stringify(rereadPreset.body.energy?.costs)}`)
  }

  // The 「会累」 switch and these dials share the same live state; the switch answer must carry the state
  // it just saved, so the page can show it without waiting for another read.
  const enabled = await page('talk/choices', { energy: true })
  const live = await page('energy')
  check('「会累」 turns on and answers with the saved state', enabled.status === 200 && enabled.body.saved === true
    && enabled.body.energy?.enabled === true && sameDials(enabled.body.energy, enduring) && enabled.body.energy.config_version === 5,
    `v${enabled.body.energy?.config_version}`)
  check('「会累」 turns on without losing the saved dials', live.status === 200 && live.body.energy.enabled === true
    && sameDials(live.body.energy, enduring) && live.body.energy.config_version === 5,
    `v${live.body.energy.config_version}`)

  const disabled = await page('talk/choices', { energy: false })
  check('「会累」 turns off and answers with the saved state', disabled.status === 200
    && disabled.body.energy?.enabled === false && sameDials(disabled.body.energy, enduring)
    && disabled.body.energy.config_version === 6, `v${disabled.body.energy?.config_version}`)
  const off = await page('energy')
  check('the switch answer matches the next read', off.body.energy.enabled === false
    && off.body.energy.config_version === 6 && sameDials(off.body.energy, enduring), `v${off.body.energy.config_version}`)

  const reenabled = await page('talk/choices', { energy: true })
  check('「会累」 turns back on and answers with the saved state', reenabled.status === 200
    && reenabled.body.energy?.enabled === true && reenabled.body.energy.config_version === 7,
    `v${reenabled.body.energy?.config_version}`)

  const bad = [
    ['reply below 0.1', { ...medium, costs: { ...medium.costs, reply: 0.05 } }, '0.1 到 10'],
    ['reply above 10', { ...medium, costs: { ...medium.costs, reply: 10.5 } }, '0.1 到 10'],
    ['recovery below 0.1', { ...medium, recovery_per_hour: 0.05 }, '0.1 到 30'],
    ['rest recovery above 30', { ...medium, rest_recovery_per_hour: 30.5 }, '0.1 到 30'],
    ['a string instead of a number', { ...medium, costs: { ...medium.costs, work: '3.9' } }, '填数字'],
    ['a missing cost', { ...medium, costs: { reply: 0.975, explore: 2.6, work: 3.9, contact: 1.3 } }, '填数字'],
    ['an unknown cost', { ...medium, costs: { ...medium.costs, sleep: 1 } }, '不认识的类别'],
    ['an unknown top-level field', { ...medium, enabled: true }, '认不出的项'],
  ]
  for (const [name, body, text] of bad) {
    const refused = await page('energy', body)
    check(`refuses ${name}`, refused.status === 500 && String(refused.body.error).includes(text), `${refused.status} ${refused.body.error ?? ''}`)
  }
  const still = await page('energy')
  check('a refused save leaves the live state alone', still.body.energy.config_version === 7
    && sameDials(still.body.energy, enduring), `v${still.body.energy.config_version}`)

  const edges = await page('energy', dials(costs(0.1, 10, 0.1, 10, 0.1), 0.1, 30, 0.1))
  check('the range edges are accepted', edges.status === 200 && edges.body.energy.config_version === 8, `v${edges.body.energy.config_version}`)
} finally {
  dsh.kill('SIGTERM')
  await Promise.race([new Promise((done) => dsh.once('exit', done)), new Promise((done) => setTimeout(done, 5000))])
  if (dsh.exitCode === null && dsh.signalCode === null) dsh.kill('SIGKILL')
  await mock.close()
}

const failed = checks.filter((item) => !item.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed · instance ${root}`)
if (failed.length) process.exitCode = 1
