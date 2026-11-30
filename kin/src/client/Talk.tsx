/**
 * Her own ways (talk/ on the host): whether answering, and when, is hers to decide; whether she tires.
 */
import { useEffect, useState } from 'react'
import { api, invalidateApi, useApi } from './api.js'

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
  const [saving, setSaving] = useState<'reply' | 'energy'>()
  const [problem, setProblem] = useState<string>()
  useEffect(() => setState({ reply: data.replyChoice === 'autonomous', energy: data.energy.enabled }), [data])
  const flip = (key: 'reply' | 'energy') => {
    if (saving) return
    const before = state[key]
    const value = !before
    setState({ ...state, [key]: value })
    setSaving(key)
    setProblem(undefined)
    api<{ saved: boolean; energy?: Energy }>('api/kin/talk/choices', key === 'reply' ? { replyChoice: value ? 'autonomous' : 'always' } : { energy: value })
      .then((answer) => {
        if (answer.energy) {
          setState((current) => ({ ...current, energy: answer.energy!.enabled }))
          invalidateApi('api/kin/energy')
          for (const listener of energyListeners) listener(answer.energy)
        }
        if (key === 'reply') onSaved()
      }, (reason: Error) => {
        setState((current) => ({ ...current, [key]: before }))
        setProblem(reason.message)
      })
      .finally(() => setSaving(undefined))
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
          className="kin-switch" disabled={saving === 'reply'} onClick={() => flip('reply')} />
      </div>
      <div className="kin-switch-row">
        <div>
          <p>会累</p>
          <span className="kin-dim">聊得多、做得多会累，歇一歇会回来；累的时候说话不太一样，也可能晚点再回你</span>
        </div>
        <button type="button" role="switch" aria-checked={state.energy} aria-label="会累" className="kin-switch"
          disabled={saving === 'energy'} onClick={() => flip('energy')} />
      </div>
      {problem ? <p className="kin-error">{problem}</p> : null}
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

/** The 「会累」 switch above and the dials below share one saved state; a switch save tells the card at once. */
const energyListeners = new Set<(energy: Energy) => void>()

type EnergyForm = Record<EnergyField, string>

/** 0.05 is the coarsest step that still accepts 0.25 without a step mismatch. */
const ENERGY_STEP = 0.05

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

// Round for display only: 1.5 × 0.55 must read 0.825, not 0.8250000000000001. Saves still send the raw number.
const dialValue = (value: number) => String(Number(value.toFixed(3)))

/**
 * 「重度使用」三档，顺序固定 reply / explore / work / contact / play / 恢复 / 静置 / 休息。
 * 消耗按倍率拉开而不是挤小数点：轻度除 1.25、中等除 2、耐熬除 4；
 * 「说话」单独压得更低（1.5 的 ÷1.5 / ÷2.5 / ÷6 = 1.0 / 0.6 / 0.25），因为聊天是主场、干活才该费。
 * 满电 100 按耐熬每句 0.25 约 400 句，中等每句 0.6 约 166 句。
 */
const ENERGY_PRESETS: { key: string; label: string; note: string; values: EnergyForm }[] = [
  {
    key: 'light', label: '轻度', note: '花得少，回得慢一点，安静的日子刚好',
    values: {
      reply: '1', explore: '3.2', work: '4.8', contact: '1.6', play: '1.6',
      recovery_per_hour: '1.5', settling_recovery_per_hour: '3', rest_recovery_per_hour: '12',
    },
  },
  {
    key: 'medium', label: '中等', note: '花得省一些，回得更快，日常够用',
    values: {
      reply: '0.6', explore: '2', work: '3', contact: '1', play: '1',
      recovery_per_hour: '2', settling_recovery_per_hour: '4', rest_recovery_per_hour: '16',
    },
  },
  {
    key: 'enduring', label: '耐熬', note: '花得最少，回得最快，忙起来也扛得住',
    values: {
      reply: '0.25', explore: '1', work: '1.5', contact: '0.5', play: '0.5',
      recovery_per_hour: '3', settling_recovery_per_hour: '6', rest_recovery_per_hour: '24',
    },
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
  // Every listener removes itself on unmount, so no setState after the page is left.
  useEffect(() => {
    energyListeners.add(setSaved)
    return () => { energyListeners.delete(setSaved) }
  }, [])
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
  // One save path for the 保存 button and a preset: the answer is written back, and a failure puts the old view back.
  const persist = (dials: EnergyDials, rollback?: EnergyForm) => {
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
        if (rollback) setForm(rollback)
        setProblem(reason.message)
        setState('idle')
      })
  }
  const applyPreset = (preset: (typeof ENERGY_PRESETS)[number]) => {
    if (state === 'saving') return
    const before = form
    setForm(preset.values)
    try {
      persist(energyDials(preset.values), before)
    } catch (reason) {
      setForm(before)
      setProblem((reason as Error).message)
      setState('idle')
    }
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
    persist(dials)
  }
  return (
    <section className="kin-card">
      <div className="kin-card-bar">
        <h3 className="kin-card-title">精力</h3>
        <span className="kin-energy"><b className="kin-numeral">{Math.round(energy.value)}</b> 精力</span>
      </div>
      <p className="kin-hint">
        她累得快不快、歇过来要多久。选一档会立即保存，也可以自己细调后点保存；下一次回复就用新的
        {energy.enabled ? '' : '；「会累」还关着，打开后才按这些来'}。
      </p>
      <div className="kin-energy-presets" role="group" aria-label="精力预设">
        {ENERGY_PRESETS.map((preset) => (
          <button key={preset.key} type="button" className="kin-btn" aria-pressed={selected?.key === preset.key}
            data-primary={selected?.key === preset.key ? '' : undefined} disabled={state === 'saving'}
            onClick={() => applyPreset(preset)}>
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
