/**
 * Her own ways (talk/ on the host): whether answering, and when, is hers to decide; whether she tires.
 */
import { useEffect, useState } from 'react'
import { api, useApi } from './api.js'

interface Talk {
  /** Replies she is holding to give later. */
  held: number
  replyChoice: 'always' | 'autonomous'
  energy: { enabled: boolean; value?: number; tier?: 'low' | 'normal' | 'high' }
}

export function TalkSettings() {
  const { data, reload } = useApi<Talk>('api/kin/talk')
  if (!data) return null
  return (
    <>
      <OwnWays data={data} onSaved={reload} />
    </>
  )
}

function OwnWays({ data, onSaved }: { data: Talk; onSaved: () => void }) {
  const [state, setState] = useState({ reply: data.replyChoice === 'autonomous', energy: data.energy.enabled })
  useEffect(() => setState({ reply: data.replyChoice === 'autonomous', energy: data.energy.enabled }), [data])
  const flip = (key: 'reply' | 'energy') => {
    const value = !state[key]
    setState({ ...state, [key]: value })
    api('api/kin/talk/choices', key === 'reply' ? { replyChoice: value ? 'autonomous' : 'always' } : { energy: value })
      .then(onSaved, () => setState(state))
  }
  return (
    <section className="kin-card">
      <h3 className="kin-card-title">她自己拿主意</h3>
      <div className="kin-switch-row">
        <div>
          <p>回不回、什么时候回，她自己定</p>
          <span className="kin-dim">
            闲聊时她可以先不回、晚点再回，或者等你下一句一起回
            {data.held ? ` · 现在有 ${data.held} 条她说晚点再回` : ''}
          </span>
        </div>
        <button type="button" role="switch" aria-checked={state.reply} aria-label="回不回、什么时候回，她自己定"
          className="kin-switch" onClick={() => flip('reply')} />
      </div>
      <div className="kin-switch-row">
        <div>
          <p>会累</p>
          <span className="kin-dim">聊得多、做得多会累，歇一歇会回来；累的时候说话不太一样，也可能晚点再回你</span>
        </div>
        <button type="button" role="switch" aria-checked={state.energy} aria-label="会累" className="kin-switch" onClick={() => flip('energy')} />
      </div>
    </section>
  )
}

type EnergyCost = 'reply' | 'explore' | 'work' | 'contact' | 'play'
type EnergyRecovery = 'recovery_per_hour' | 'settling_recovery_per_hour' | 'rest_recovery_per_hour'
type EnergyField = EnergyCost | EnergyRecovery

interface EnergyDials {
  costs: Record<EnergyCost, number>
  recovery_per_hour: number
  settling_recovery_per_hour: number
  rest_recovery_per_hour: number
}

interface Energy extends EnergyDials {
  enabled: boolean
  value: number
  tier: 'low' | 'normal' | 'high'
  config_version: number
}

interface EnergyAnswer {
  energy: Energy
}

type EnergyForm = Record<EnergyField, string>

/** 0.005 keeps 0.825 exact; 0.05 and 0.1 both reject it as a step mismatch. */
const ENERGY_STEP = 0.005

const ENERGY_FIELDS: { key: EnergyField; label: string; hint: string; min: number; max: number; step: number }[] = [
  { key: 'reply', label: '回你一句', hint: '每回一次用掉多少', min: 0.1, max: 10, step: ENERGY_STEP },
  { key: 'explore', label: '出去看看', hint: '探索一次用掉多少', min: 0.1, max: 10, step: ENERGY_STEP },
  { key: 'work', label: '动手做事', hint: '做一件事用掉多少', min: 0.1, max: 10, step: ENERGY_STEP },
  { key: 'contact', label: '主动找你说话', hint: '开口一次用掉多少', min: 0.1, max: 10, step: ENERGY_STEP },
  { key: 'play', label: '自己玩一会儿', hint: '玩一次用掉多少', min: 0.1, max: 10, step: ENERGY_STEP },
  { key: 'recovery_per_hour', label: '平常恢复', hint: '醒着的时候，每小时回来多少', min: 0.1, max: 30, step: ENERGY_STEP },
  { key: 'settling_recovery_per_hour', label: '忙完缓一缓', hint: '刚忙完，每小时回来多少', min: 0.1, max: 30, step: ENERGY_STEP },
  { key: 'rest_recovery_per_hour', label: '睡着了', hint: '睡着的时候，每小时回来多少', min: 0.1, max: 30, step: ENERGY_STEP },
]

/** The original defaults every preset scales from. */
const ENERGY_BASE = {
  costs: { reply: 1.5, explore: 4, work: 6, contact: 2, play: 2 },
  recovery: { recovery_per_hour: 1, settling_recovery_per_hour: 2, rest_recovery_per_hour: 8 },
} as const

// Round for display only: 1.5 × 0.55 must read 0.825, not 0.8250000000000001. Saves still send the raw number.
const dialValue = (value: number) => String(Number(value.toFixed(3)))

const presetValues = (costScale: number, recoveryScale: number): EnergyForm => ({
  reply: dialValue(ENERGY_BASE.costs.reply * costScale),
  explore: dialValue(ENERGY_BASE.costs.explore * costScale),
  work: dialValue(ENERGY_BASE.costs.work * costScale),
  contact: dialValue(ENERGY_BASE.costs.contact * costScale),
  play: dialValue(ENERGY_BASE.costs.play * costScale),
  recovery_per_hour: dialValue(ENERGY_BASE.recovery.recovery_per_hour * recoveryScale),
  settling_recovery_per_hour: dialValue(ENERGY_BASE.recovery.settling_recovery_per_hour * recoveryScale),
  rest_recovery_per_hour: dialValue(ENERGY_BASE.recovery.rest_recovery_per_hour * recoveryScale),
})

/**
 * Presets are percentages of ENERGY_BASE, kept here so the three tables are easy to retune.
 * 轻度 costs ×0.8 (−20%), recovery ×1.2 (+20%).
 * 中等 costs ×0.55 (−45%), recovery ×1.7 (+70%).
 * 耐熬 costs ×0.4 (−60%), recovery ×2 (+100%).
 */
const ENERGY_PRESETS: { key: string; label: string; note: string; values: EnergyForm }[] = [
  {
    key: 'light', label: '轻度', note: '花得少，回得慢一点，安静的日子刚好',
    values: presetValues(0.8, 1.2),
  },
  {
    key: 'medium', label: '中等', note: '花得省一些，回得更快，日常够用',
    values: presetValues(0.55, 1.7),
  },
  {
    key: 'enduring', label: '耐熬', note: '花得最少，回得最快，忙起来也扛得住',
    values: presetValues(0.4, 2),
  },
]

const energyForm = (dials: EnergyDials): EnergyForm => ({
  reply: dialValue(dials.costs.reply),
  explore: dialValue(dials.costs.explore),
  work: dialValue(dials.costs.work),
  contact: dialValue(dials.costs.contact),
  play: dialValue(dials.costs.play),
  recovery_per_hour: dialValue(dials.recovery_per_hour),
  settling_recovery_per_hour: dialValue(dials.settling_recovery_per_hour),
  rest_recovery_per_hour: dialValue(dials.rest_recovery_per_hour),
})

const energyDials = (form: EnergyForm): EnergyDials => {
  const read = (key: EnergyField) => {
    const field = ENERGY_FIELDS.find((item) => item.key === key)
    if (!field) throw new Error('精力设置有认不出的项')
    const raw = form[key].trim()
    if (!raw) throw new Error(`${field.label}还没填`)
    const value = Number(raw)
    if (!Number.isFinite(value)) throw new Error(`${field.label}要填数字`)
    if (value < field.min || value > field.max) throw new Error(`${field.label}要在 ${field.min} 到 ${field.max} 之间`)
    return value
  }
  return {
    costs: { reply: read('reply'), explore: read('explore'), work: read('work'), contact: read('contact'), play: read('play') },
    recovery_per_hour: read('recovery_per_hour'),
    settling_recovery_per_hour: read('settling_recovery_per_hour'),
    rest_recovery_per_hour: read('rest_recovery_per_hour'),
  }
}

/** The eight numbers behind 「会累」, on the same page as its switch. */
export function EnergySettings() {
  const { data, error } = useApi<EnergyAnswer>('api/kin/energy')
  const [saved, setSaved] = useState<Energy>()
  if (error) {
    return (
      <section className="kin-card">
        <h3 className="kin-card-title">精力</h3>
        <p className="kin-error">精力没读出来：{error}</p>
      </section>
    )
  }
  if (!data) return null
  return <EnergyCard initial={saved ?? data.energy} onSaved={setSaved} />
}

function EnergyCard({ initial, onSaved }: { initial: Energy; onSaved: (energy: Energy) => void }) {
  const [energy, setEnergy] = useState(initial)
  const [form, setForm] = useState<EnergyForm>(() => energyForm(initial))
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [problem, setProblem] = useState<string>()
  useEffect(() => {
    setEnergy(initial)
    setForm(energyForm(initial))
  }, [initial])
  const selected = ENERGY_PRESETS.find((preset) => ENERGY_FIELDS.every((field) => Math.abs(Number(form[field.key]) - Number(preset.values[field.key])) < 0.0001))
  const applyPreset = (preset: (typeof ENERGY_PRESETS)[number]) => {
    setForm(preset.values)
    setState('idle')
    setProblem(undefined)
  }
  const change = (key: EnergyField, value: string) => {
    setForm((current) => ({ ...current, [key]: value }))
    setState('idle')
    setProblem(undefined)
  }
  const save = () => {
    let dials: EnergyDials
    try {
      dials = energyDials(form)
    } catch (reason) {
      setProblem((reason as Error).message)
      setState('idle')
      return
    }
    setState('saving')
    setProblem(undefined)
    api<EnergyAnswer>('api/kin/energy', dials)
      .then((answer) => {
        setEnergy(answer.energy)
        setForm(energyForm(answer.energy))
        onSaved(answer.energy)
        setState('saved')
      })
      .catch((reason: Error) => {
        setProblem(reason.message)
        setState('idle')
      })
  }
  return (
    <section className="kin-card">
      <div className="kin-card-bar">
        <h3 className="kin-card-title">精力</h3>
        <span className="kin-energy"><b className="kin-numeral">{Math.round(energy.value)}</b> 精力</span>
      </div>
      <p className="kin-hint">
        她累得快不快、歇过来要多久。选一档，也可以自己细调；保存后下一次回复就用新的
        {energy.enabled ? '' : '；「会累」还关着，打开后才按这些来'}。
      </p>
      <div className="kin-energy-presets" role="group" aria-label="精力预设">
        {ENERGY_PRESETS.map((preset) => (
          <button key={preset.key} type="button" className="kin-btn" aria-pressed={selected?.key === preset.key}
            data-primary={selected?.key === preset.key ? '' : undefined} onClick={() => applyPreset(preset)}>
            {preset.label}
          </button>
        ))}
      </div>
      <p className="kin-hint">{selected ? selected.note : '现在的数不在任何一档里，就按你调的来。'}</p>
      {ENERGY_FIELDS.map((field) => (
        <div className="kin-switch-row" key={field.key}>
          <div>
            <p>{field.label}</p>
            <span className="kin-dim">{field.hint}</span>
          </div>
          <input className="kin-energy-input" type="number" inputMode="decimal" min={field.min} max={field.max}
            step={field.step} value={form[field.key]} aria-label={`${field.label}（${field.min} 到 ${field.max}）`}
            onChange={(event) => change(field.key, event.target.value)} />
        </div>
      ))}
      <div className="kin-row-end">
        {state === 'saving' ? <span className="kin-dim">保存中…</span> : null}
        {state === 'saved' ? <span className="kin-dim">已生效</span> : null}
        <button type="button" className="kin-btn" data-primary="" disabled={state === 'saving'} onClick={save}>保存</button>
      </div>
      {problem ? <p className="kin-error">{problem}</p> : null}
    </section>
  )
}
