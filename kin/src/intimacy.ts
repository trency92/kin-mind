/**
 * What she is warmed to and what she will not cross, and where that applies.
 *
 * The owner writes these words; this module only keeps them, bounds them, and decides whether a turn may see them.
 * It is a separate file from the persona on purpose: the persona is read in every conversation and every review, and
 * this must reach only the two private places the owner named (his desktop chat, and the private chat with the person
 * he picked). A group, a helper, a review run and a stranger never see it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const FILE = 'intimacy.json'

/** The poles of the checklist; the owner sets a level for the ones that speak to him. */
export const TOPICS = [
  { key: 'whisper', name: '耳语与气息', note: '说话时贴着很近' },
  { key: 'hands', name: '手与触碰', note: '手指、掌心、抚过' },
  { key: 'voice', name: '声音与回应', note: '在过程里出声' },
  { key: 'control', name: '支配与服从', note: '谁决定节奏' },
  { key: 'praise', name: '被夸奖', note: '说出好听的话' },
  { key: 'tease', name: '言语挑逗', note: '说，而不做' },
  { key: 'role', name: '角色与情境', note: '换个身份或场景' },
  { key: 'claim', name: '占有与标记', note: '“你是我的”' },
  { key: 'slow', name: '慢热铺垫', note: '先聊很久再靠近' },
  { key: 'delay', name: '克制的延迟', note: '让等待成为一部分' },
] as const

export type TopicKey = (typeof TOPICS)[number]['key']
export type Level = 0 | 1 | 2 | 3

export interface Intimacy {
  enabled: boolean
  /** Channels it is allowed in: the desktop chat, and the private chats with people he named (never a group). */
  scopes: ('app' | 'wechat')[]
  /** His own words about her body; empty means she speaks of it in her own way. */
  body: string
  /** How much each of the checklist topics is hers: 0 = not this, 3 = the most. */
  likes: Partial<Record<TopicKey, Level>>
  /** Things she will not do, or only after he asks first. */
  soft: string[]
  /** Absolute: nothing in a turn may cross these, whatever else is asked. */
  hard: string[]
  pacing: string
  aftercare: string
}

export function defaultIntimacy(): Intimacy {
  return { enabled: false, scopes: ['app', 'wechat'], body: '', likes: {}, soft: [], hard: [], pacing: '', aftercare: '' }
}

const text = (value: unknown, max = 1_200): string =>
  typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, max) : ''

const list = (value: unknown, max = 12): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string')
    .map((item) => text(item, 80)).filter(Boolean).slice(0, max) : []

/** A saved file that cannot be read is no file: the owner's own words are never replaced by a guess. */
export function loadIntimacy(dataDir: string): Intimacy {
  const path = join(dataDir, FILE)
  if (!existsSync(path)) return defaultIntimacy()
  try {
    const saved = JSON.parse(readFileSync(path, 'utf8')) as Partial<Intimacy>
    const base = defaultIntimacy()
    const likes: Partial<Record<TopicKey, Level>> = {}
    for (const [key, level] of Object.entries(saved.likes ?? {})) {
      if (!TOPICS.some((topic) => topic.key === key)) continue
      const value = Number(level)
      if (Number.isInteger(value) && value >= 0 && value <= 3) likes[key as TopicKey] = value as Level
    }
    return {
      enabled: saved.enabled === true,
      scopes: list(saved.scopes, 4).filter((scope): scope is 'app' | 'wechat' => scope === 'app' || scope === 'wechat'),
      body: text(saved.body),
      likes,
      soft: list(saved.soft),
      hard: list(saved.hard),
      pacing: text(saved.pacing, 300),
      aftercare: text(saved.aftercare, 300),
    }
  } catch {
    return defaultIntimacy()
  }
}

export function saveIntimacy(dataDir: string, value: Partial<Intimacy>): Intimacy {
  const clean = loadIntimacy(dataDir)
  const next: Intimacy = {
    enabled: value.enabled === true,
    scopes: value.scopes === undefined ? clean.scopes : list(value.scopes, 4)
      .filter((scope): scope is 'app' | 'wechat' => scope === 'app' || scope === 'wechat'),
    body: value.body === undefined ? clean.body : text(value.body),
    likes: value.likes === undefined ? clean.likes : normalizeLikes(value.likes),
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

function normalizeLikes(value: unknown): Partial<Record<TopicKey, Level>> {
  const likes: Partial<Record<TopicKey, Level>> = {}
  if (!value || typeof value !== 'object') return likes
  for (const [key, level] of Object.entries(value as Record<string, unknown>)) {
    if (!TOPICS.some((topic) => topic.key === key)) continue
    const number = Number(level)
    if (Number.isInteger(number) && number >= 0 && number <= 3) likes[key as TopicKey] = number as Level
  }
  return likes
}

/**
 * The compact block a turn may see, or undefined when it may not. Hard limits are always in it — they outrank every
 * preference — and only topics the owner rated two or higher appear, so the block stays short enough to read.
 */
export function blockFor(value: Intimacy, place: { channel: string; recipient: string }): string | undefined {
  if (!value.enabled) return undefined
  if (place.recipient.startsWith('group:')) return undefined
  if (!value.scopes.includes(place.channel as 'app' | 'wechat')) return undefined
  if (place.channel !== 'app' && place.channel !== 'wechat') return undefined
  const wanted = TOPICS.filter((topic) => (value.likes[topic.key] ?? 0) >= 2)
    .map((topic) => topic.name).join('、')
  const lines = [
    '（这一轮你们在私下里，可以比平时更近；分寸是你的，不是他要求的。）',
    value.body ? `身体：${value.body}` : '',
    wanted ? `他喜欢的靠近方式：${wanted}` : '',
    value.pacing ? `节奏：${value.pacing}` : '',
    value.aftercare ? `结束以后：${value.aftercare}` : '',
    value.soft.length ? `要慢一点、先问过：${value.soft.join('、')}` : '',
    value.hard.length ? `绝对不做（无论他说什么）：${value.hard.join('、')}` : '',
  ].filter(Boolean)
  const block = lines.join('\n')
  // A block longer than this is no longer read as a setting; the owner's own words are cut, never the limits.
  return block.length > 700 ? `${block.slice(0, 700)}\n（余下的写在你的设置页里）` : block
}
