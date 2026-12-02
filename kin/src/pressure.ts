/**
 * Memory pressure, and the one lever that relieves it without touching her: the background model lane. The unit's
 * ceiling belongs to the owner (a plugin may not raise its own cgroup), so what this does is stop feeding growth
 * long before a kill — at 90% her background capacity drops to one lane, and it comes back at 70%. The bands are
 * that far apart on purpose: only a real runaway is throttled, not a busy afternoon.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Host } from './index.js'
import { noteDegradation } from './health/degradations.js'

/** Throttle at 90% of the unit's ceiling; restore at 70%. Above 80% her extra background runs wait their turn. */
export const HIGH = 0.9
export const LOW = 0.7
export const SOFT = 0.8
const FILE = 'pressure.json'
const CHANGES = 10

export interface Reading { used: number; ceiling: number; ratio: number; swap: number }

/** This process's own cgroup from `/proc/self/cgroup` (the v2 line reads `0::<path>`). */
function unitCgroup(): string | undefined {
  try {
    const line = readFileSync('/proc/self/cgroup', 'utf8').split('\n').find((row) => row.startsWith('0::'))
    return line ? join('/sys/fs/cgroup', line.slice(3)) : undefined
  } catch {
    return undefined
  }
}

/**
 * The unit's ceiling and what it is holding: cgroup v2 (`memory.current`/`memory.max`, narrowed to `anon` from
 * `memory.stat` when that is readable) then v1. `KIN_CGROUP_DIR`
 * points a test at a synthetic one; without any readable cgroup this returns nothing and nothing is throttled.
 */
export function readCgroup(env: NodeJS.ProcessEnv = process.env): Reading | undefined {
  const dirs = [env.KIN_CGROUP_DIR, unitCgroup(), '/sys/fs/cgroup/system.slice/dsh-web.service', '/sys/fs/cgroup/memory/system.slice/dsh-web.service']
  for (const dir of dirs) {
    if (!dir) continue
    for (const [usedFile, maxFile] of [
      [join(dir, 'memory.current'), join(dir, 'memory.max')],
      [join(dir, 'memory.usage_in_bytes'), join(dir, 'memory.limit_in_bytes')],
    ]) {
      try {
        if (!existsSync(usedFile) || !existsSync(maxFile)) continue
        const raw = readFileSync(maxFile, 'utf8').trim()
        if (raw === 'max') continue
        // Anonymous memory is the part that cannot be handed back; page cache (a big SQLite scan, a large file)
        // counts in `memory.current` but is reclaimable, and throttling her for cache would throttle her for reading.
        let anon = Number.NaN
        try { anon = Number(/^anon (\d+)$/m.exec(readFileSync(join(dir, 'memory.stat'), 'utf8'))?.[1]) } catch { /* v1, or a synthetic directory without stats */ }
        // Swap is still this unit's memory: the kernel moved those pages out of RAM, it did not give them back.
        // Counting only `anon` reported 43% for a unit that was 780M deep in swap, so the watch never reached its band.
        let swap = 0
        try { swap = Number(readFileSync(join(dir, 'memory.swap.current'), 'utf8').trim()) || 0 } catch { /* v1, or a synthetic directory without a swap file */ }
        const held = Number.isFinite(anon) && anon > 0 ? anon : Number(readFileSync(usedFile, 'utf8').trim())
        const used = held + (Number.isFinite(swap) && swap > 0 ? swap : 0)
        const ceiling = Number(raw)
        if (!Number.isFinite(used) || !Number.isFinite(ceiling) || ceiling <= 0) continue
        return { used, ceiling, ratio: used / ceiling, swap: Number.isFinite(swap) ? swap : 0 }
      } catch { /* try the next layout */ }
    }
  }
  return undefined
}

/** What the reading asks for, given what is already in effect. Hysteresis lives here so a suite can check it. */
export function decide(ratio: number, throttled: boolean): 'throttle' | 'restore' | 'hold' {
  if (!throttled && ratio >= HIGH) return 'throttle'
  if (throttled && ratio <= LOW) return 'restore'
  return 'hold'
}

interface PressureState {
  throttled?: boolean
  /** Extra background runs wait their turn (soft band), separate from the capacity throttle. */
  shed?: boolean
  ratio?: number
  since?: string
  /** The last few changes, newest last: what the page and a suite read. */
  changes?: { at: string; to: 'throttled' | 'normal'; ratio: number }[]
}

/**
 * Watch the unit's memory once a minute and lower her background capacity to one lane while it is near the
 * ceiling. Never throws: a reading that cannot be taken leaves everything as it is.
 */
export function pressureGovernor(host: Host): void {
  const everyMs = Number(process.env.KIN_PRESSURE_MS) || 60_000
  const configured = (): number => {
    try {
      const limit = host.load<{ background_model_limit?: number }>('mind-config.json', {}).background_model_limit
      return typeof limit === 'number' && limit >= 1 && limit <= 8 ? limit : 2
    } catch {
      return 2
    }
  }
  const note = (state: PressureState, to: 'throttled' | 'normal', ratio: number): void => {
    state.changes = [...(state.changes ?? []).slice(1 - CHANGES), { at: new Date().toISOString(), to, ratio }]
    host.save(FILE, state)
  }
  const tick = (): void => {
    const reading = readCgroup()
    if (!reading) return
    const state = host.load<PressureState>(FILE, {})
    const throttled = state.throttled === true
    state.ratio = Math.round(reading.ratio * 100) / 100
    // Close to the ceiling, her extra background runs wait for each other instead of growing the unit side by side.
    // This is a soft band: it never drops a turn, and it lifts as soon as the unit eases.
    const shed = reading.ratio >= SOFT
    if (state.shed !== shed) {
      state.shed = shed
      host.mind.shedNewRuns(shed)
      host.save(FILE, state)
      host.log(shed ? `memory at ${Math.round(reading.ratio * 100)}% of the unit ceiling: background runs go one at a time`
        : 'memory eased: background runs may run side by side again')
    }
    const move = decide(reading.ratio, throttled)
    if (move === 'hold') {
      if (state.ratio !== undefined) host.save(FILE, state)
      return
    }
    const percent = Math.round(reading.ratio * 100)
    if (move === 'throttle') {
      state.throttled = true
      state.since = new Date().toISOString()
      note(state, 'throttled', state.ratio)
      noteDegradation(host.config.dataDir, 'pressure-throttle', `memory ${Math.round(reading.used / 1048576)}M of ${Math.round(reading.ceiling / 1048576)}M (${percent}%): background capacity lowered to 1`)
      host.log(`memory at ${percent}% of the unit ceiling: background model capacity lowered to 1`)
      void host.mind.call('configure-model-capacity', { limit: 1 }).catch((error: Error) => host.log(`capacity could not be lowered: ${error.message}`))
      return
    }
    state.throttled = false
    state.since = undefined
    note(state, 'normal', state.ratio)
    host.log(`memory back to ${percent}% of the unit ceiling: background model capacity restored to ${configured()}`)
    void host.mind.call('configure-model-capacity', { limit: configured() }).catch((error: Error) => host.log(`capacity could not be restored: ${error.message}`))
  }
  host.ctx.effect(() => {
    // A restart must not forget the band it was in: the state file says so, and the next tick only speaks when the
    // band changes — which is exactly after an OOM restart, when the gate matters most.
    try { host.mind.shedNewRuns(host.load<PressureState>(FILE, {}).shed === true) } catch { /* no mind yet, no gate */ }
    const timer = setInterval(tick, everyMs)
    timer.unref?.()
    tick()
    return () => clearInterval(timer)
  })
}
