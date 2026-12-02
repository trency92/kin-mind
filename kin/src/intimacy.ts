/**
 * What she is warmed to and what she will not cross, and where that applies.
 *
 * The owner writes these words; this module keeps them, bounds them, and decides whether a turn may see them. It is
 * a separate file from the persona on purpose: the persona is read in every conversation and every review, and this
 * must reach only the two private places the owner named. A group, a helper, a review run and a stranger never see it.
 *
 * Two categories, a level per item, in plain words: 身体 (which parts he reaches for) and 性癖 (what he wants done).
 * She reads a short list of what he actually wants instead of prose she has to interpret.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const FILE = 'intimacy.json'

export type Level = 0 | 1 | 2 | 3

/** The parts of her body a turn cares about, named plainly. */
export const PARTS = [
  { key: 'mouth', name: '嘴和舌' },
  { key: 'ear', name: '耳朵' },
  { key: 'neck', name: '脖子' },
  { key: 'collar', name: '锁骨' },
  { key: 'chest', name: '胸' },
  { key: 'nipple', name: '乳头' },
  { key: 'waist', name: '腰' },
  { key: 'hip', name: '臀' },
  { key: 'thigh', name: '大腿内侧' },
  { key: 'leg', name: '腿' },
  { key: 'feet', name: '脚' },
  { key: 'privates', name: '私处' },
] as const

/** What he wants done, named plainly; the level says how much it is hers. */
export const ACTS = [
  { key: 'oral', name: '口交' },
  { key: 'lick', name: '被舔' },
  { key: 'fingers', name: '手指' },
  { key: 'ride', name: '骑乘' },
  { key: 'back', name: '后入' },
  { key: 'front', name: '正面' },
  { key: 'standing', name: '抱起来' },
  { key: 'bite', name: '咬' },
  { key: 'scratch', name: '抓背' },
  { key: 'spank', name: '打屁股' },
  { key: 'grip', name: '掐腰掐脖' },
  { key: 'tie', name: '绑起来' },
  { key: 'blindfold', name: '蒙眼' },
  { key: 'expose', name: '露出' },
  { key: 'humiliate', name: '说脏话羞辱' },
  { key: 'order', name: '被命令' },
  { key: 'roleplay', name: '角色扮演' },
  { key: 'inside', name: '体内' },
  { key: 'outside', name: '弄到身上' },
] as const

export type PartKey = (typeof PARTS)[number]['key']
export type ActKey = (typeof ACTS)[number]['key']

export interface Intimacy {
  enabled: boolean
  /** Channels it is allowed in: the desktop chat, and the private chats with people he named (never a group). */
  scopes: ('app' | 'wechat')[]
  /** Which parts, and how much: 0 not this, 3 the most. `note` is his own line about her body, if he wrote one. */
  body: { parts: Partial<Record<PartKey, Level>>; note: string }
  /** Which acts, and how much. */
  acts: Partial<Record<ActKey, Level>>
  /** Things she will not do, or only after he asks first. */
  soft: string[]
  /** Absolute: nothing in a turn may cross these, whatever else is asked. */
  hard: string[]
  pacing: string
  aftercare: string
}

export function defaultIntimacy(): Intimacy {
  return {
    enabled: false, scopes: ['app', 'wechat'],
    body: { parts: {}, note: '' }, acts: {},
    soft: [], hard: [], pacing: '', aftercare: '',
  }
}

const text = (value: unknown, max = 1_200): string =>
  typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : ''

const list = (value: unknown, max = 12): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
    .map((item) => text(item, 80)).filter(Boolean).slice(0, max) : []

/** A level only if it is a whole number in 0–3; anything else is not a statement about her. */
const levelOf = (value: unknown): Level | undefined => {
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 && number <= 3 ? number as Level : undefined
}

/** What he wanted most, first: the block names the top items, not the whole list. */
const ranked = <K extends string>(items: readonly { key: K; name: string }[], levels: Partial<Record<K, Level>>) =>
  items.filter((item) => (levels[item.key] ?? 0) >= 2)
    .sort((a, b) => (levels[b.key] ?? 0) - (levels[a.key] ?? 0))

/** A saved file that cannot be read is no file: the owner's own words are never replaced by a guess. */
export function loadIntimacy(dataDir: string): Intimacy {
  const base = defaultIntimacy()
  const path = join(dataDir, FILE)
  if (!existsSync(path)) return base
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8')) as {
      enabled?: unknown; scopes?: unknown; body?: unknown; acts?: unknown; likes?: unknown
      soft?: unknown; hard?: unknown; pacing?: unknown; aftercare?: unknown
    }
    const parts: Partial<Record<PartKey, Level>> = {}
    const savedBody = saved.body as { parts?: Record<string, unknown>; note?: unknown } | string | undefined
    // A line of prose was how this started; it is still his words, so it becomes the note rather than being dropped.
    const note = typeof savedBody === 'string' ? text(savedBody) : text(savedBody?.note)
    const savedParts = typeof savedBody === 'object' ? savedBody?.parts : undefined
    for (const part of PARTS) {
      const level = levelOf(savedParts?.[part.key])
      if (level) parts[part.key] = level
    }
    const acts: Partial<Record<ActKey, Level>> = {}
    for (const act of ACTS) {
      // `likes` is the name this had before it was split into two categories; her settings must survive the rename.
      const level = levelOf((saved.acts as Record<string, unknown> | undefined)?.[act.key]
        ?? (saved.likes as Record<string, unknown> | undefined)?.[act.key])
      if (level) acts[act.key] = level
    }
    return {
      enabled: saved.enabled === true,
      scopes: list(saved.scopes, 4).filter((scope): scope is 'app' | 'wechat' => scope === 'app' || scope === 'wechat'),
      body: { parts, note },
      acts,
      soft: list(saved.soft),
      hard: list(saved.hard),
      pacing: text(saved.pacing, 300),
      aftercare: text(saved.aftercare, 300),
    }
  } catch {
    return base
  }
}

export function saveIntimacy(dataDir: string, value: {
  enabled?: unknown; scopes?: unknown; body?: unknown; acts?: unknown
  soft?: unknown; hard?: unknown; pacing?: unknown; aftercare?: unknown
}): Intimacy {
  const clean = loadIntimacy(dataDir)
  const body = typeof value.body === 'object' && value.body
    ? value.body as { parts?: Record<string, unknown>; note?: unknown }
    : undefined
  const parts: Partial<Record<PartKey, Level>> = {}
  for (const part of PARTS) {
    const level = levelOf(body?.parts?.[part.key])
    if (level) parts[part.key] = level
  }
  const acts: Partial<Record<ActKey, Level>> = {}
  for (const act of ACTS) {
    const level = levelOf((value.acts as Record<string, unknown> | undefined)?.[act.key])
    if (level) acts[act.key] = level
  }
  const next: Intimacy = {
    enabled: value.enabled === true,
    scopes: value.scopes === undefined ? clean.scopes : list(value.scopes, 4)
      .filter((scope): scope is 'app' | 'wechat' => scope === 'app' || scope === 'wechat'),
    body: body ? { parts, note: text(body.note) } : clean.body,
    acts: value.acts === undefined ? clean.acts : acts,
    soft: value.soft === undefined ? clean.soft : list(value.soft),
    hard: value.hard === undefined ? clean.hard : list(value.hard),
    pacing: value.pacing === undefined ? clean.pacing : text(value.pacing, 300),
    aftercare: value.aftercare === undefined ? clean.aftercare : text(value.aftercare, 300),
  }
  const path = join(dataDir, FILE)
  mkdirSync(dirname(path), { recursive: true })
  const partial = `${path}.tmp.${process.pid}`
  writeFileSync(partial, JSON.stringify(next, null, 2) + '\n')
  renameSync(partial, path)
  return next
}

/**
 * The compact block a turn may see, or undefined when it may not. Hard limits are always in it — they outrank every
 * preference — and only items he rated two or higher are named, so the block stays short enough to read.
 */
export function blockFor(value: Intimacy, place: { channel: string; recipient: string }): string | undefined {
  if (!value.enabled) return undefined
  if (place.recipient.startsWith('group:')) return undefined
  if (place.channel !== 'app' && place.channel !== 'wechat') return undefined
  if (!value.scopes.includes(place.channel)) return undefined
  const parts = ranked(PARTS, value.body.parts).map((part) => part.name)
  const acts = ranked(ACTS, value.acts).map((act) => act.name)
  const lines = [
    '（这一轮你们在私下里，可以比平时更近；分寸是你的，不是他要求的。）',
    parts.length ? `他常碰的地方：${parts.join('、')}` : '',
    value.body.note ? `身体：${value.body.note}` : '',
    acts.length ? `他想要的：${acts.join('、')}` : '',
    value.pacing ? `节奏：${value.pacing}` : '',
    value.aftercare ? `结束以后：${value.aftercare}` : '',
    value.soft.length ? `要慢一点、先问过：${value.soft.join('、')}` : '',
    value.hard.length ? `绝对不做（无论他说什么）：${value.hard.join('、')}` : '',
  ].filter(Boolean)
  const block = lines.join('\n')
  // A block longer than this is no longer read as a setting; the owner's own words are cut, never the limits.
  return block.length > 700 ? `${block.slice(0, 700)}\n（余下的写在你的页面里）` : block
}
