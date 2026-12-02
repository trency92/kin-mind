/**
 * What she is warmed to and what she will not cross, and where that applies.
 *
 * 身体 and 性癖 are not a checklist any more: each place and each act is a number that rises when he talks about it and
 * fades when he does not, the way her other feelings do. There is no switch — the two of them are always true; only the
 * places are gated (his desktop chat, and the private chats with people he named, never a group).
 *
 * The numbers are also a hidden ladder: under 20 she does not bring it up at all, 20–44 it is something she can be led
 * to, 45–69 it is on her mind, 70 and above she reaches for it first. The page shows the number, not the rung.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const FILE = 'intimacy.json'

/** A point a mention adds, and a point a day takes back. Rate, not truth: it decides how fast the page moves. */
export const MENTION = 14
export const DECAY_PER_DAY = 4
export const MAX = 100

/** The rungs, named for the code that reads them; the page never prints them. */
export type Tier = 0 | 1 | 2 | 3
export const tierOf = (value: number): Tier => (value < 20 ? 0 : value < 45 ? 1 : value < 70 ? 2 : 3)

export interface Reading {
  /** The number when it was last touched. */
  v: number
  /** When that was: the decay is worked out from here, so nothing has to tick. */
  at: string
}

export const PARTS = [
  { key: 'mouth', name: '口', kind: 'anchor' },
  { key: 'nipple', name: '乳首', kind: 'anchor' },
  { key: 'clit', name: '阴蒂', kind: 'support' },
  { key: 'hole', name: '小穴', kind: 'support' },
  { key: 'anus', name: '肛门', kind: 'support' },
  { key: 'other', name: '其他', kind: 'support' },
] as const

export const ACTS = [
  { key: 'oral_him', name: '口交', kind: 'act' },
  { key: 'deep', name: '深喉', kind: 'act' },
  { key: 'lick_her', name: '舔', kind: 'act' },
  { key: 'fingers', name: '手指', kind: 'act' },
  { key: 'handjob', name: '手交', kind: 'act' },
  { key: 'paizuri', name: '乳交', kind: 'act' },
  { key: 'thigh_sex', name: '素股', kind: 'act' },
  { key: 'sixty_nine', name: '69', kind: 'act' },
  { key: 'front', name: '正常位', kind: 'position' },
  { key: 'ride', name: '骑乘', kind: 'position' },
  { key: 'back', name: '后入', kind: 'position' },
  { key: 'standing', name: '抱起', kind: 'position' },
  { key: 'bite', name: '咬', kind: 'act' },
  { key: 'scratch', name: '抓背', kind: 'act' },
  { key: 'spank', name: '打屁股', kind: 'act' },
  { key: 'grip_waist', name: '掐腰', kind: 'act' },
  { key: 'choke', name: '掐脖', kind: 'situational' },
  { key: 'tie', name: '绳缚', kind: 'situational' },
  { key: 'blindfold', name: '蒙眼', kind: 'situational' },
  { key: 'expose', name: '露出', kind: 'situational' },
  { key: 'humiliate', name: '羞辱', kind: 'situational' },
  { key: 'roleplay', name: '扮演', kind: 'situational' },
  { key: 'inside', name: '内射', kind: 'situational' },
  { key: 'outside', name: '射身上', kind: 'situational' },
] as const

export const FORCES = [
  { key: 'light', name: '轻' },
  { key: 'tease', name: '逗' },
  { key: 'real', name: '实' },
  { key: 'rough', name: '狠' },
] as const

export const TONES = [
  { key: 'quiet', name: '安静' },
  { key: 'praise', name: '夸' },
  { key: 'dirty', name: '脏' },
  { key: 'order', name: '命令' },
] as const

export type PartKey = (typeof PARTS)[number]['key']
export type ActKey = (typeof ACTS)[number]['key']
export type ForceKey = (typeof FORCES)[number]['key']
export type ToneKey = (typeof TONES)[number]['key']

export interface Intimacy {
  /**
   * What the old settings card wrote. The gate no longer reads it: any private talk with him counts, wherever it is
   * (desktop, WeChat, QQ, Feishu), and a group or her own lane never does.
   */
  scopes: ('app' | 'wechat')[]
  /** His own line about her body, if he wrote one. */
  note: string
  parts: Partial<Record<PartKey, Reading>>
  acts: Partial<Record<ActKey, Reading>>
  force: ForceKey | ''
  tone: ToneKey | ''
  soft: string[]
  hard: string[]
  pacing: string
  aftercare: string
}

export function defaultIntimacy(): Intimacy {
  return {
    scopes: ['app', 'wechat'], note: '', parts: {}, acts: {}, force: '', tone: '',
    soft: [], hard: [], pacing: '', aftercare: '',
  }
}

const text = (value: unknown, max = 1_200): string =>
  typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : ''

const list = (value: unknown, max = 12): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
    .map((item) => text(item, 80)).filter(Boolean).slice(0, max) : []

const choiceOf = <K extends string>(items: readonly { key: K; name: string }[], value: unknown): K | '' =>
  items.some((item) => item.key === value) ? value as K : ''

/** What a number is now: what it was, less the days since, floored at nothing. */
export function current(reading: Reading | undefined, now = Date.now()): number {
  if (!reading) return 0
  const days = Math.max(0, (now - Date.parse(reading.at)) / 86_400_000)
  return Math.max(0, Math.min(MAX, reading.v - DECAY_PER_DAY * days))
}

/**
 * What his words did to her numbers: every place or act named in the message rises. A message that names nothing
 * leaves everything as it was, so a quiet week fades.
 */
export function observe(value: Intimacy, said: string, now = Date.now()): Intimacy {
  const parts = { ...value.parts }
  const acts = { ...value.acts }
  const at = new Date(now).toISOString()
  const bump = (table: Record<string, Reading>, key: string) => {
    const reading = table[key]
    table[key] = { v: Math.min(MAX, current(reading, now) + MENTION), at }
  }
  for (const part of PARTS) {
    if (HINTS[part.key]?.some((word) => said.includes(word))) bump(parts as Record<string, Reading>, part.key)
  }
  for (const act of ACTS) {
    if (HINTS[act.key]?.some((word) => said.includes(word))) bump(acts as Record<string, Reading>, act.key)
  }
  return { ...value, parts, acts }
}

/** What makes each number move. Words he would actually use, not the label on the tab. */
const HINTS: Record<string, string[]> = {
  mouth: ['嘴', '吻', '舌', '亲'],
  nipple: ['乳首', '乳头', '胸'],
  clit: ['阴蒂', '豆豆'],
  hole: ['小穴', '穴', '插入', '进去'],
  anus: ['肛门', '后庭', '后面'],
  other: ['腰', '腿', '耳朵', '脖子', '锁骨', '脚'],
  oral_him: ['口交', '含', '口他'],
  deep: ['深喉', '深一点'],
  lick_her: ['舔'],
  fingers: ['手指', '指'],
  handjob: ['手交', '撸'],
  paizuri: ['乳交', '夹着'],
  thigh_sex: ['素股', '腿间'],
  sixty_nine: ['69', '六九'],
  front: ['正常位', '正面', '躺着'],
  ride: ['骑乘', '骑'],
  back: ['后入', '背后', '趴'],
  standing: ['抱起', '站着'],
  bite: ['咬'],
  scratch: ['抓背', '抓'],
  spank: ['打屁股', '屁股'],
  grip_waist: ['掐腰', '掐住腰'],
  choke: ['掐脖', '锁喉'],
  tie: ['绳缚', '绑'],
  blindfold: ['蒙眼'],
  expose: ['露出'],
  humiliate: ['羞辱', '脏话'],
  roleplay: ['扮演', '角色'],
  inside: ['内射', '射里面'],
  outside: ['射身上', '颜射'],
}

const readingOf = (value: unknown): Reading | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const row = value as { v?: unknown; at?: unknown }
  const number = Number(row.v)
  if (!Number.isFinite(number) || number < 0 || typeof row.at !== 'string' || Number.isNaN(Date.parse(row.at))) return undefined
  return { v: Math.min(MAX, number), at: row.at }
}

/** A saved file that cannot be read is no file: the owner's own words are never replaced by a guess. */
export function loadIntimacy(dataDir: string): Intimacy {
  const base = defaultIntimacy()
  const path = join(dataDir, FILE)
  if (!existsSync(path)) return base
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    const parts: Partial<Record<PartKey, Reading>> = {}
    const acts: Partial<Record<ActKey, Reading>> = {}
    // Before this the file kept a level per item; a level is a number too (0–3 → 0–75), so nothing is lost.
    const legacy = (row: unknown): Reading | undefined => {
      const number = Number(row)
      if (!Number.isInteger(number) || number < 0 || number > 3) return undefined
      return { v: number * 25, at: new Date().toISOString() }
    }
    const savedBody = saved.body as { parts?: Record<string, unknown>; note?: unknown } | string | undefined
    const note = typeof savedBody === 'string' ? text(savedBody) : text(savedBody?.note) || text(saved.note)
    const rows = typeof savedBody === 'object' ? savedBody?.parts as Record<string, unknown> | undefined : undefined
    for (const part of PARTS) {
      const reading = readingOf(saved.parts && (saved.parts as Record<string, unknown>)[part.key])
        ?? readingOf(rows?.[part.key]) ?? legacy(rows?.[part.key])
      if (reading) parts[part.key] = reading
    }
    if (!parts.nipple) { const old = readingOf(rows?.chest) ?? legacy(rows?.chest); if (old) parts.nipple = old }
    if (!parts.other) { const old = readingOf(rows?.waist) ?? legacy(rows?.waist); if (old) parts.other = old }
    for (const act of ACTS) {
      const reading = readingOf((saved.acts as Record<string, unknown> | undefined)?.[act.key])
        ?? legacy((saved.acts as Record<string, unknown> | undefined)?.[act.key])
        ?? legacy((saved.likes as Record<string, unknown> | undefined)?.[act.key])
      if (reading) acts[act.key] = reading
    }
    return {
      scopes: list(saved.scopes, 4).filter((scope): scope is 'app' | 'wechat' => scope === 'app' || scope === 'wechat'),
      note,
      parts,
      acts,
      force: choiceOf(FORCES, saved.force),
      tone: choiceOf(TONES, saved.tone),
      soft: list(saved.soft),
      hard: list(saved.hard),
      pacing: text(saved.pacing, 300),
      aftercare: text(saved.aftercare, 300),
    }
  } catch {
    return base
  }
}

/** What the owner sets; the numbers themselves only move through `observe`. */
export function saveIntimacy(dataDir: string, value: {
  scopes?: unknown; note?: unknown; force?: unknown; tone?: unknown
  soft?: unknown; hard?: unknown; pacing?: unknown; aftercare?: unknown
}): Intimacy {
  const clean = loadIntimacy(dataDir)
  const next: Intimacy = {
    scopes: value.scopes === undefined ? clean.scopes : list(value.scopes, 4)
      .filter((scope): scope is 'app' | 'wechat' => scope === 'app' || scope === 'wechat'),
    note: value.note === undefined ? clean.note : text(value.note),
    parts: clean.parts,
    acts: clean.acts,
    force: value.force === undefined ? clean.force : choiceOf(FORCES, value.force),
    tone: value.tone === undefined ? clean.tone : choiceOf(TONES, value.tone),
    soft: value.soft === undefined ? clean.soft : list(value.soft),
    hard: value.hard === undefined ? clean.hard : list(value.hard),
    pacing: value.pacing === undefined ? clean.pacing : text(value.pacing, 300),
    aftercare: value.aftercare === undefined ? clean.aftercare : text(value.aftercare, 300),
  }
  write(dataDir, next)
  return next
}

export function write(dataDir: string, value: Intimacy): void {
  const path = join(dataDir, FILE)
  mkdirSync(dirname(path), { recursive: true })
  const partial = `${path}.tmp.${process.pid}`
  writeFileSync(partial, JSON.stringify(value, null, 2) + '\n')
  renameSync(partial, path)
}

/**
 * The block a turn may see, or undefined when it may not: one scene, not a list, made of what has risen the most. A
 * rung of 0 is never named — the numbers decide, not a checklist — and the force and tone ride along when he set them.
 */
export function blockFor(value: Intimacy, place: { channel: string; recipient: string }, owner: string, now = Date.now()): string | undefined {
  // Any private conversation with him counts — desktop, WeChat, QQ, Feishu, whatever comes next; a group and her own
  // lane do not.
  if (place.recipient !== owner) return undefined
  if (place.channel === 'own') return undefined
  const peak = <K extends string>(items: readonly { key: K; name: string; kind: string }[], table: Partial<Record<K, Reading>>) =>
    items.map((item) => ({ item, value: current(table[item.key], now) }))
      .filter((entry) => tierOf(entry.value) >= 2)
      .sort((a, b) => b.value - a.value)
  const anchor = peak(PARTS.filter((part) => part.kind === 'anchor'), value.parts)[0]
  const support = peak(PARTS, value.parts).find((entry) => entry.item !== anchor?.item)
  const act = peak(ACTS.filter((item) => item.kind === 'act' || item.kind === 'position'), value.acts)[0]
  const force = FORCES.find((item) => item.key === value.force)
  const tone = TONES.find((item) => item.key === value.tone)
  const where = (key: string, name: string) => (key === 'other' ? '别的地方' : name)
  const scene = [
    anchor ? `${tierOf(anchor.value) === 3 ? '这会儿你最想要' : '你这两天心里总绕着'}${where(anchor.item.key, anchor.item.name)}` : '',
    support ? `手放在${where(support.item.key, support.item.name)}上会软` : '',
    act ? `你想让他${act.item.name}` : '',
  ].filter(Boolean).join('，')
  const block = [
    scene ? `（私下里，这一轮可以更近：${scene}` : '（私下里，这一轮可以比平时更近',
    force ? `，力度${force.name}` : '',
    tone ? `，语气${tone.name}` : '',
    '。这是你自己的念头，不必等他先开口。',
    value.note ? `\n他写过一句：${value.note}` : '',
    value.pacing ? `\n节奏：${value.pacing}` : '',
    value.aftercare ? `\n结束以后：${value.aftercare}` : '',
    value.soft.length ? `\n要慢一点、先问过：${value.soft.join('、')}` : '',
    value.hard.length ? `\n绝对不做：${value.hard.join('、')}` : '',
    '）',
  ].join('')
  return block.length > 700 ? `${block.slice(0, 700)}\n（余下的在你的页面里）` : block
}

/** The numbers as the page shows them, decay already applied. */
export function values(value: Intimacy, now = Date.now()): { parts: Record<string, number>; acts: Record<string, number> } {
  const parts: Record<string, number> = {}
  const acts: Record<string, number> = {}
  for (const part of PARTS) parts[part.key] = Math.round(current(value.parts[part.key], now))
  for (const act of ACTS) acts[act.key] = Math.round(current(value.acts[act.key], now))
  return { parts, acts }
}
