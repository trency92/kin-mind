/**
 * What she is warmed to and what she will not cross, and where that applies.
 *
 * Two categories the owner sets on 此刻 — 身体 (where he reaches) and 性癖 (what he wants) — each a level per item, plus
 * one force and one tone for the night. What a turn reads is one scene, not the list: one anchor place, one secondary
 * place, one act. A list read every turn becomes recitation, and recitation is what a companion must never sound like.
 *
 * 情境 items (掐脖、绑、蒙眼、露出、羞辱、角色、体内、弄到身上) stay here so the owner can say how much they are his, but
 * they are never named in the routine line: they are the exception he asks for, not the texture of every evening.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const FILE = 'intimacy.json'

/** -1 禁止 (never, not even as a joke), 0 不要, 1 可以, 2 喜欢, 3 最想要. */
export type Level = -1 | 0 | 1 | 2 | 3

/**
 * Six places: the ones he named, the three he asked to keep apart, and 其他 last as the catch-all for anything he did
 * not want to spell out.
 */
export const PARTS = [
  { key: 'mouth', name: '口', kind: 'anchor' },
  { key: 'nipple', name: '乳首', kind: 'anchor' },
  { key: 'clit', name: '阴蒂', kind: 'support' },
  { key: 'hole', name: '小穴', kind: 'support' },
  { key: 'anus', name: '肛门', kind: 'support' },
  { key: 'other', name: '其他', kind: 'support' },
] as const

/** What he wants done; positions compete for one slot, 情境 for none. */
export const ACTS = [
  { key: 'oral_him', name: '给他口', kind: 'act' },
  { key: 'lick_her', name: '舔她', kind: 'act' },
  { key: 'fingers', name: '手指', kind: 'act' },
  { key: 'front', name: '正面', kind: 'position' },
  { key: 'ride', name: '骑乘', kind: 'position' },
  { key: 'back', name: '后入', kind: 'position' },
  { key: 'standing', name: '抱起来', kind: 'position' },
  { key: 'bite', name: '咬', kind: 'act' },
  { key: 'scratch', name: '抓背', kind: 'act' },
  { key: 'spank', name: '打屁股', kind: 'act' },
  { key: 'grip_waist', name: '掐腰', kind: 'act' },
  { key: 'choke', name: '掐脖', kind: 'situational' },
  { key: 'tie', name: '绑起来', kind: 'situational' },
  { key: 'blindfold', name: '蒙眼', kind: 'situational' },
  { key: 'expose', name: '露出', kind: 'situational' },
  { key: 'humiliate', name: '说脏话羞辱', kind: 'situational' },
  { key: 'roleplay', name: '角色扮演', kind: 'situational' },
  { key: 'inside', name: '体内', kind: 'situational' },
  { key: 'outside', name: '弄到身上', kind: 'situational' },
] as const

/** How hard the night goes: one choice, not a menu. */
export const FORCES = [
  { key: 'light', name: '轻' },
  { key: 'tease', name: '逗' },
  { key: 'real', name: '实' },
  { key: 'rough', name: '狠' },
] as const

/** How she sounds: one choice; 脏 and 命令 belong here, not in her boundaries. */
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
  enabled: boolean
  /** Channels it is allowed in: the desktop chat, and the private chats with people he named (never a group). */
  scopes: ('app' | 'wechat')[]
  /** Which parts, and how much; `note` is his own line about her body, if he wrote one. */
  body: { parts: Partial<Record<PartKey, Level>>; note: string }
  /** Which acts, and how much; positions and 情境 included, but only one is staged per turn. */
  acts: Partial<Record<ActKey, Level>>
  /** The night's force and tone; empty means she reads it off his words like always. */
  force: ForceKey | ''
  tone: ToneKey | ''
  soft: string[]
  hard: string[]
  pacing: string
  aftercare: string
}

export function defaultIntimacy(): Intimacy {
  return {
    enabled: false, scopes: ['app', 'wechat'],
    body: { parts: {}, note: '' }, acts: {}, force: '', tone: '',
    soft: [], hard: [], pacing: '', aftercare: '',
  }
}

const text = (value: unknown, max = 1_200): string =>
  typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : ''

const list = (value: unknown, max = 12): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
    .map((item) => text(item, 80)).filter(Boolean).slice(0, max) : []

/** A level only if it is a whole number in −1…3; anything else is not a statement about her. */
const levelOf = (value: unknown): Level | undefined => {
  const number = Number(value)
  return Number.isInteger(number) && number >= -1 && number <= 3 ? number as Level : undefined
}

const choiceOf = <K extends string>(items: readonly { key: K; name: string }[], value: unknown): K | '' =>
  items.some((item) => item.key === value) ? value as K : ''

/** What he wanted most, first; only levels two and up have a say in the scene. */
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
      force?: unknown; tone?: unknown; soft?: unknown; hard?: unknown; pacing?: unknown; aftercare?: unknown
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
    // The shorter list must not lose what he said: 胸 becomes 乳首, 腰 becomes 其他, and 私处's halves go where they were
    // meant — 外侧 to 阴蒂, 进入 to 小穴.
    if (!parts.nipple && levelOf(savedParts?.chest) !== undefined) parts.nipple = levelOf(savedParts?.chest) as Level
    if (!parts.other && levelOf(savedParts?.waist) !== undefined) parts.other = levelOf(savedParts?.waist) as Level
    const privates = levelOf(savedParts?.privates)
    const outer = levelOf(savedParts?.outer) ?? privates
    const entry = levelOf(savedParts?.entry) ?? privates
    if (!parts.clit && outer !== undefined) parts.clit = outer
    if (!parts.hole && entry !== undefined) parts.hole = entry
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

export function saveIntimacy(dataDir: string, value: {
  enabled?: unknown; scopes?: unknown; body?: unknown; acts?: unknown; force?: unknown; tone?: unknown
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
    force: value.force === undefined ? clean.force : choiceOf(FORCES, value.force),
    tone: value.tone === undefined ? clean.tone : choiceOf(TONES, value.tone),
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
 * The block a turn may see, or undefined when it may not: one scene, not a list. One anchor place, one secondary
 * place, one act or position, plus the force and tone if he chose them. 情境 items are never named here — the
 * exception he wants he will ask for himself — and anything marked 禁止 is said as a limit, twice over.
 */
export function blockFor(value: Intimacy, place: { channel: string; recipient: string }): string | undefined {
  if (!value.enabled) return undefined
  if (place.recipient.startsWith('group:')) return undefined
  if (place.channel !== 'app' && place.channel !== 'wechat') return undefined
  if (!value.scopes.includes(place.channel)) return undefined
  const anchor = ranked(PARTS.filter((part) => part.kind === 'anchor'), value.body.parts)[0]
  const support = ranked(PARTS, value.body.parts).find((part) => part !== anchor)
  const act = ranked(ACTS.filter((item) => item.kind === 'act' || item.kind === 'position'), value.acts)[0]
  const force = FORCES.find((item) => item.key === value.force)
  const tone = TONES.find((item) => item.key === value.tone)
  const banned = [
    ...PARTS.filter((part) => value.body.parts[part.key] === -1).map((part) => part.name),
    ...ACTS.filter((item) => value.acts[item.key] === -1).map((item) => item.name),
  ]
  const where = (part: { key: string; name: string } | undefined) => part
    ? (part.key === 'other' ? '别的地方' : part.name)
    : undefined
  const scene = [
    anchor ? `吻过他常碰的${where(anchor)}` : '',
    support ? `手停在${where(support)}` : '',
    act ? `他要的是${act.name}` : '',
  ].filter(Boolean).join('，')
  const block = [
    scene ? `（私下里，这一轮可以更近：${scene}` : '（私下里，这一轮可以比平时更近',
    force ? `，力度${force.name}` : '',
    tone ? `，语气${tone.name}` : '',
    '。分寸是你的——他想要的，你愿意就跟就跟。',
    value.body.note ? `\n他写过一句：${value.body.note}` : '',
    value.pacing ? `\n节奏：${value.pacing}` : '',
    value.aftercare ? `\n结束以后：${value.aftercare}` : '',
    value.soft.length ? `\n要慢一点、先问过：${value.soft.join('、')}` : '',
    (value.hard.length || banned.length) ? `\n绝对不做：${[...value.hard, ...banned].join('、')}` : '',
    '）',
  ].join('')
  // A block longer than this is no longer read as a setting; the owner's own words are cut, never the limits.
  return block.length > 700 ? `${block.slice(0, 700)}\n（余下的在你的页面里）` : block
}
