// Offline check of the memory governor: a synthetic cgroup shows how full the unit is, and the plugin lowers her
// background capacity to one lane at 90% and puts it back at 70% — nothing else about her changes. The bands are
// only for a real runaway, so nothing happens in between.
// Usage: node dev/e2e-pressure.mjs        (run `npm run build` first; about a minute)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bootDsh, repo, stopDsh } from './env.mjs'

const MIB = 1048576
const home = join(repo, '.dev', 'e2e-pressure')
const cgroup = join(home, 'cgroup')
const state = join(home, 'kin-data', 'pressure.json')
const degradations = join(home, 'kin-data', 'degradations.json')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const checks = {}

function fill(usedMib, ceilingMib) {
  writeFileSync(join(cgroup, 'memory.current'), `${usedMib * MIB}\n`)
  writeFileSync(join(cgroup, 'memory.max'), `${ceilingMib * MIB}\n`)
}

function readState() {
  try { return JSON.parse(readFileSync(state, 'utf8')) } catch { return undefined }
}

async function until(predicate, deadlineMs = 20_000) {
  for (const end = Date.now() + deadlineMs; Date.now() < end;) {
    const value = predicate()
    if (value) return value
    await wait(200)
  }
  return undefined
}

process.env.KIN_CGROUP_DIR = cgroup
process.env.KIN_PRESSURE_MS = '300'

// bootDsh wipes the instance root, so the synthetic cgroup is written after it boots.
const dsh = await bootDsh({ name: 'e2e-pressure' })
try {
  mkdirSync(cgroup, { recursive: true })
  fill(500, 1000)
  // Nothing in the middle band: 50% is not a runaway.
  await wait(2_000)
  checks['a calm unit keeps every lane'] = readState()?.throttled !== true

  fill(950, 1000)
  const throttled = await until(() => {
    const state = readState()
    return state?.throttled === true ? state : undefined
  })
  checks['at 95% the background lane drops to one'] = throttled?.changes?.at(-1)?.to === 'throttled'
  const rows = await until(() => {
    try { return JSON.parse(readFileSync(degradations, 'utf8')) } catch { return undefined }
  })
  checks['the page is told why, with how full the unit is'] = rows?.some((row) => row.kind === 'pressure-throttle'
    && /\d+M of \d+M/.test(row.detail))

  // 80% is still inside the band: nothing is restored yet, so the two limits cannot flap against each other.
  fill(800, 1000)
  await wait(2_000)
  checks['between the bands the lane stays where it is'] = readState()?.throttled === true

  fill(500, 1000)
  const restored = await until(() => {
    const state = readState()
    return state?.throttled === false ? state : undefined
  })
  checks['at 50% every lane comes back'] = restored?.changes?.at(-1)?.to === 'normal'

  // Swap is memory this unit is still holding: the kernel moved those pages out of RAM, it did not give them back.
  // The watch used to read only `anon` and reported 43% for a unit 780M deep in swap.
  writeFileSync(join(cgroup, 'memory.stat'), `anon ${500 * MIB}\nfile ${10 * MIB}\n`)
  writeFileSync(join(cgroup, 'memory.swap.current'), `${300 * MIB}\n`)
  const swapped = await until(() => {
    const state = readState()
    return state?.ratio === 0.8 ? state : undefined
  })
  checks['swap counts toward how full the unit is'] = swapped?.ratio === 0.8
  checks['near the ceiling her extra background runs wait their turn'] = swapped?.shed === true && swapped?.throttled === false
} finally {
  await stopDsh(dsh)
}

for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? '✓' : '✗'} ${name}`)
process.exit(Object.values(checks).every(Boolean) ? 0 : 1)
