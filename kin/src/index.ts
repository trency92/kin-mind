/** dsh-kin host plugin: KIN's mind, persona, model routes and page routes. The KIN preset (cordis.patch.yml) does the per-session work. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-workspace'
import z from '@deepseek-ai/schemastery'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startBridge, writeModelFile, type Bridge } from './bridge.js'
import { calendar } from './calendar.js'
import { channels } from './channels/index.js'
import type { Address } from './channels/transport.js'
import { contact } from './contact/index.js'
import { callOf, EMPTY, OWNER, rosterOf, type People } from './contact/people.js'
import { health } from './health/index.js'
import { Heartbeat } from './heartbeat.js'
import { Mind } from './mind.js'
import { catchStrayRejections } from './log.js'
import { pressureGovernor } from './pressure.js'
import { CONTEXT_WINDOW, IDLE_COMPACT_TOKENS, MIN_DECLARED_WINDOW, PRESSURE_RATIO, HEADROOM_TOKENS, OUTPUT_BUDGET } from './model-budget.js'
import { KinModel, LANES, PROVIDER, type Lane, type Route } from './models.js'
import { KIN, memoriesOf, RECALL, type Dimension } from './render.js'
import type { ReplyTarget } from './reply-output.js'
import { DEFAULT_PERSONA, personaText } from './persona.js'
import { steward } from './steward/index.js'
import { talk } from './talk/index.js'
import { Timeline } from './timeline.js'
import { SearchIndex } from './search/index.js'
import { backfill } from './search/backfill.js'
import { ACTS, blockFor, FORCES, loadIntimacy, PARTS, saveIntimacy, observe as noteIntimacy, TONES, values as intimacyValues, write as writeIntimacy, type Intimacy } from './intimacy.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    kin: Kin
  }
}

/** What the KIN preset's per-session plugin uses. */
export interface Kin {
  readonly replyTargets: Map<string, ReplyTarget>
  readonly mind: Mind
  /** Her data directory: where the paths that degrade leave a row the health watch reads. */
  readonly dataDir: string
  /** Her own words, searchable: a cache over the session logs, rebuildable at any time. */
  readonly search: SearchIndex
  /** What he is warmed to and what she will not cross, when this conversation may see it. */
  intimacy(channel: string, recipient: string): string | undefined
  /** His words move the numbers: a place or an act he names rises, everything else keeps fading. */
  observe(said: string): void
  /** The saved intimacy settings themselves, for her page. */
  intimacySettings(): Intimacy
  /** Her persona and who she knows, as her models read it. */
  persona(): string
  /** What she calls whoever an id in her memories names (contact/people.ts `callOf`); herself is 你. */
  nameOf(id: string): string
  dimensions(): Record<string, Dimension>
  /** Which channel a session speaks on; sessions KIN did not open are desktop chats. */
  channelOf(sessionId: string): string
  /**
   * Whose conversation a session is, as Core takes it with each call (`recipient_person_id`, `conversation_key`):
   * its channel, its person or group, and its key. A session KIN never opened keeps a scope of its own.
   */
  scopeOf(sessionId: string): Scope
  /** First session log position not yet written to memory. */
  recorded(sessionId: string): number
  markRecorded(sessionId: string, seq: number): void
  /** A conversation of hers started or finished a reply; background work waits while one is under way. */
  replying(sessionId: string, running: boolean): void
  /** Something new was said: the heartbeat looks again now rather than at its next minute. */
  nudge(): void
  /** Where the time of her replies goes, for her health page. */
  readonly timeline: Timeline
  /** When the owner last had her page open and in front (it asks for her state only then); 0 when not yet in this run. */
  seen(): number
  /** Memories and sources found deleted since she was shown them, and when: her lanes leave out the context blocks that rest on them. */
  readonly erased: ReadonlyMap<string, number>
  /** Core says these are deleted: kept with the moment it was learned, across restarts. */
  forgot(ids: readonly string[]): void
  /** What each summary of a conversation rests on and when its writing began (models.ts `summaries`). */
  readonly summaries: Map<string, { at: number; rests: Set<string> }>
}

/**
 * What KIN's feature modules (steward, contact, channels, health…) work with. Each module is a
 * `(host: Host) => void` listed in MODULES below; preset-side code that needs one provides its own service.
 */
export interface Host {
  readonly ctx: Context
  readonly config: Config
  readonly mind: Mind
  readonly heartbeat: Heartbeat
  /** Her own words, searchable: a cache over the session logs, rebuildable at any time. */
  readonly search: SearchIndex
  /** Her two model lanes; `last` says how each lane's latest call went. */
  readonly model: KinModel
  /** The loopback relay Core reaches the plugin through; `serve` adds a route beside its model calls. */
  readonly bridge: Bridge
  /** Settles once her mind is up; routes already wait for it. */
  readonly ready: Promise<void>
  /** Whether one of her conversations is in the middle of a reply. */
  replying(): boolean
  /** Where the time of her replies goes, for her health page. */
  readonly timeline: Timeline
  /** The DSH session of one of her conversations ('app', 'wechat:<chat>', …), opened on first use. */
  conversation(key: string, options: Omit<Conversation, 'sessionId'> & { title: string }): Promise<Conversation>
  /** Her conversations so far, by key. */
  conversations(): Readonly<Record<string, Conversation>>
  /**
   * A platform chat that is no longer whose it was (the owner changed that account or chat): it keeps its
   * session and what was said, and is a place to reach no one until someone the directory knows speaks there again.
   */
  leave(key: string): void
  /** Her persona as the model reads it; saving one applies from her next reply, Core's copy included. */
  persona(): string
  savePersona(text: string): Promise<void>
  /** The people and groups the owner set up (contact/): her persona names them, Core's copy included. */
  introduce(people: People): void
  route(path: string, handlers: Partial<Record<'GET' | 'POST', Handler>>): void
  body<T>(request: Request): Promise<Partial<T>>
  /** A path in her data directory. */
  file(name: string): string
  load<T>(name: string, empty: T): T
  save(name: string, value: unknown): void
  log(message: string): void
  /** One of the host's waits, in milliseconds, at the dev pace (Config `pace`, 1 in use). */
  ms(duration: number): number
}

export interface Conversation {
  sessionId: string
  /** `app`, or the platform it is on. */
  channel: string
  /** Core's name for the person or group it is with; the owner when unset. */
  recipient?: string
  /** The chat on that platform. */
  address?: Address
}

/** The conversation a mind call belongs to (Core's RECIPIENT_ACTIONS). */
export interface Scope {
  channel: string
  recipient_person_id: string
  conversation_key: string
}

type Handler = (request: Request) => Promise<unknown>

/** Her feature modules, each applied once with the host. */
const MODULES: ((host: Host) => void)[] = [channels, health, talk, steward, contact, calendar]

export interface Config {
  dataDir: string
  python: string
  coreSource: string
  tokenizerCache?: string
  /** The input window declared to DSH; DSH compacts at `PRESSURE_RATIO` of its own measurement of it. */
  inputBudget: number
  /** Dev only: every wait of the host's and Core's foreground lease pass this many times as long (1 in use). */
  pace: number
}

// Installed from this repository, the mind sits next to the plugin.
const repo = (path: string) => fileURLToPath(new URL('../../' + path, import.meta.url))

export const Config: z<Config> = z.object({
  dataDir: z.string().default(join(homedir(), '.kin')).description('KIN 的心智数据目录（记忆库、人设、会话表）'),
  python: z.string().default(repo('core/.venv/bin/python')).description('装好 kin-mind 的 Python 3.13'),
  coreSource: z.string().default(repo('core/src')).description('KIN 心智源码目录（core/src）'),
  tokenizerCache: z.string().description('tiktoken 的 cl100k_base 缓存目录；不填则按字节估算 token'),
  inputBudget: z.number().min(MIN_DECLARED_WINDOW).default(CONTEXT_WINDOW).description('声明给 DSH 的输入窗口；DSH 按自己测到的用量在 90% 处压缩，KIN 只保留物理上限'),
  pace: z.number().default(1).description('开发用：宿主的各种等待按这个倍数过（1 为正常）'),
})

export const name = 'kin'
export const inject = ['connection', 'llm', 'workspaceRegistry']

/** The inner-life switches the settings page offers; each is a Core memory setting. */
const FEATURES = ['dreams', 'diary_replies', 'sealed_entries', 'anniversaries', 'window_notes', 'recall_admission'] as const

/** The eight energy dials the settings page offers: what five kinds of action cost, and how fast she comes back. */
const ENERGY_COSTS = ['reply', 'explore', 'work', 'contact', 'play'] as const
const ENERGY_RECOVERY = ['recovery_per_hour', 'settling_recovery_per_hour', 'rest_recovery_per_hour'] as const
type EnergyCost = (typeof ENERGY_COSTS)[number]
type EnergyRecovery = (typeof ENERGY_RECOVERY)[number]

interface EnergyContext {
  enabled?: boolean
  value?: number
  tier?: 'low' | 'normal' | 'high'
  config_version?: number
  costs?: Partial<Record<EnergyCost, number>>
  recovery_per_hour?: number
  settling_recovery_per_hour?: number
  rest_recovery_per_hour?: number
}

/** The page only needs the dials and her current reading, not Core's whole projection. */
export function energyOf(context: EnergyContext) {
  return {
    enabled: context.enabled === true,
    value: context.value ?? 0,
    tier: context.tier ?? 'normal',
    config_version: context.config_version ?? 0,
    costs: Object.fromEntries(ENERGY_COSTS.map((key) => [key, context.costs?.[key] ?? 0])) as Record<EnergyCost, number>,
    recovery_per_hour: context.recovery_per_hour ?? 0,
    settling_recovery_per_hour: context.settling_recovery_per_hour ?? 0,
    rest_recovery_per_hour: context.rest_recovery_per_hour ?? 0,
  }
}

export function apply(ctx: Context, config: Config) {
  const log = (message: string) => ctx.logger('kin').info(message)
  mkdirSync(config.dataDir, { recursive: true })
  // One promised step nobody awaited must not stop the harness that shares this process with every other session.
  catchStrayRejections(ctx, config.dataDir)
  const mind = new Mind({ ...config, log })
  ctx.effect(() => () => mind.close(), 'kin mind process')

  const file = (name: string) => join(config.dataDir, name)
  // A state file that cannot be read is one lost file, not a page that will not open: keep the default and say so.
  /**
   * A file the way a power cut should find it: either the old one or the new one, never half of each. The rename is
   * atomic, and both the file and its directory are flushed, so the name cannot survive without the bytes.
   */
  const atomicWrite = (target: string, text: string) => {
    mkdirSync(dirname(target), { recursive: true })
    const tmp = `${target}.tmp.${process.pid}`
    const handle = openSync(tmp, 'w')
    try { writeSync(handle, text); fsyncSync(handle) } finally { closeSync(handle) }
    renameSync(tmp, target)
    try {
      const folder = openSync(dirname(target), 'r')
      try { fsyncSync(folder) } finally { closeSync(folder) }
    } catch { /* some filesystems refuse a directory handle; the rename is still atomic */ }
  }
  const load = <T>(name: string, empty: T): T => {
    if (!existsSync(file(name))) return empty
    try {
      return JSON.parse(readFileSync(file(name), 'utf8')) as T
    } catch (error) {
      try {
        ctx.logger('kin').warn('state file %s could not be read (%s); starting from the default', name, (error as Error).message)
        // Keep what could not be read: it is the only copy of what she knew, and a fresh save must not write over it.
        renameSync(file(name), `${file(name)}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`)
      } catch { /* a logger without exporters, or a read-only folder, must not stop the boot */ }
      return empty
    }
  }
  const save = (name: string, value: unknown) => atomicWrite(file(name), JSON.stringify(value, null, 2) + '\n')

  if (!existsSync(file('persona.md'))) writeFileSync(file('persona.md'), DEFAULT_PERSONA)
  let persona = readFileSync(file('persona.md'), 'utf8')
  // Her name is the owner's: `identity.json`, not the source. The persona writes `{{name}}` and the
  // host fills it at read time, so renaming her does not require editing the file.
  let identity = load<{ name?: string }>('identity.json', {})
  const nameOf = () => (typeof identity.name === 'string' ? identity.name.trim() : '') || 'KIN'
  const withName = (text: string) => personaText(text).replaceAll('{{name}}', nameOf())
  const sessions = load<Record<string, Conversation>>('sessions.json', {})
  const recorded = load<Record<string, number>>('recorded.json', {})
  const routes = load<Record<Lane, Route[]>>('models.json', { chat: [], task: [] })
  // Her own words, searchable. A cache over the session logs — the logs stay the source of truth, so this can be
  // rebuilt at any time — which is what lets compaction drop detail from the surface without losing it.
  const search = new SearchIndex(config.dataDir)
  ctx.effect(() => () => search.close(), 'kin search index')
  if (!search.backfilled) {
    void backfill(search, undefined, (message) => ctx.logger('kin').warn('%s', message))
      .then((count) => { search.markBackfilled(); log(`search index backfilled with ${count} messages`) })
      .catch((error: Error) => log('search backfill failed: ' + error.message))
  }

  // KIN's conversations ask for `kin/chat` (preset.ts) and her helpers for `kin/task` (cordis.patch.yml);
  // this is where each walks its own route list.
  const model = new KinModel(ctx, (lane) => routes[lane] ?? [], undefined, config.inputBudget)
  // Deletions learned in an earlier run still hold: when each was learned says which summaries were written before it.
  for (const [id, at] of Object.entries(load<Record<string, number>>('erased.json', {}))) model.erased.set(id, at)
  ctx.llm.registerAdapter([PROVIDER], model)

  // Core's own model calls (reviews, diary, dreams, memory work) come back to the task lane through here.
  const bridge = startBridge(ctx, log)
  ctx.effect(() => () => bridge.close(), 'kin model bridge')
  const replying = new Set<string>()
  const timeline = new Timeline()
  let seen = 0
  const heartbeat = new Heartbeat(mind, () => replying.size > 0, log, config.pace,
    async () => ctx.get('kinContact')?.reviewTargets() ?? {})
  ctx.effect(() => () => heartbeat.close(), 'kin heartbeat')

  // Who she knows goes with her persona, so each of her models -- her replies, her reviews -- reads the ids
  // her memories carry (who said it, in whose conversation) as the people they are.
  let people: People = EMPTY
  const knowing = () => withName(persona) + '\n\n' + rosterOf(people)

  // Core's reviews, diary pages and dreams are written in her voice: Core reads the persona from its own store.
  const syncPersona = async () => {
    const path = join(mind.root, 'persona-policy.json')
    const policy = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
    writeFileSync(path, JSON.stringify({ ...policy, scope: mind.scope,
      version: 'dsh-' + createHash('sha256').update(knowing()).digest('hex').slice(0, 12),
      core: knowing(), voice: '', maintenance: '', requires_owner_confirmation: false,
    }, null, 2) + '\n')
    await mind.call('persona-save', { text: knowing() })
  }

  // Each conversation has a long-lived DSH session in her KIN workspace.
  const opening = new Map<string, Promise<Conversation>>()
  const conversation: Host['conversation'] = (key, { title, ...entry }) => {
    if (sessions[key]) {
      // Whose chat it is follows the owner's directory, which may change; a chat that was left is one again once someone it knows speaks there.
      if (entry.recipient !== sessions[key].recipient || (entry.address && !sessions[key].address)) {
        sessions[key] = { ...sessions[key], ...entry }
        save('sessions.json', sessions)
      }
      return Promise.resolve(sessions[key])
    }
    if (!opening.has(key)) {
      opening.set(key, (async () => {
        const controller = ctx.get('sessionController')
        if (!controller) throw new Error('this DSH composition has no session controller')
        const home = file('KIN')
        mkdirSync(home, { recursive: true })
        const workspace = await ctx.workspaceRegistry.create(home, 'KIN')
        const { sessionId } = await controller.create({ workspaceId: workspace.id, agentPreset: 'kin' })
        // A title of its own: DSH would otherwise spend a model call naming the conversation.
        await controller.rename({ sessionId, title })
        sessions[key] = { sessionId, ...entry }
        save('sessions.json', sessions)
        return sessions[key]
      })().finally(() => opening.delete(key)))
    }
    return opening.get(key)!
  }

  const CATALOG_TTL_MS = 5 * 60_000
  let catalogCache: { value: Awaited<ReturnType<NonNullable<ReturnType<typeof ctx.get<'sessionController'>>>['modelCatalog']>> | null; at: number } | undefined
  let catalogPending: Promise<NonNullable<typeof catalogCache>['value']> | undefined
  const getCatalog = async (refresh = false) => {
    const fresh = !refresh && catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS
    if (fresh) return catalogCache!.value
    const controller = ctx.get('sessionController')
    if (!controller) return null
    const fetchNow = () => {
      if (catalogPending) return catalogPending
      catalogPending = controller.modelCatalog()
        .then((value) => { catalogCache = { value, at: Date.now() }; return value })
        .catch(() => catalogCache?.value ?? null)
        .finally(() => { catalogPending = undefined })
      return catalogPending
    }
    // Serve stale catalog immediately and refresh in the background so Settings never stalls on upstream model probes.
    if (!refresh && catalogCache?.value) {
      void fetchNow()
      return catalogCache.value
    }
    return fetchNow()
  }

  let dimensions: Record<string, Dimension> = {}
  const awaken = () => mind.gateInit(async () => {
    writeModelFile(mind.modelFile, await bridge.url, bridge.key)
    // A fresh mind's first memory is its own awakening, so it is true when recalled.
    await mind.call('ensure-initialized', { text: '我在这台电脑上醒来了。从今天起，我住在这里。' })
  })
  const ready = (async () => {
    // Waking is retried: one provider that is not reachable at boot used to reject this gate for the
    // life of the process, and every route — her page included — waited on it until a restart.
    for (let attempt = 1; ; attempt++) {
      try {
        await awaken()
        break
      } catch (error) {
        if (attempt >= 3) {
          log(`mind did not wake after ${attempt} tries: ${(error as Error).message}`)
          break
        }
        log(`mind did not wake (try ${attempt}): ${(error as Error).message}; trying again`)
        await new Promise((settle) => setTimeout(settle, attempt * 2_000))
      }
    }
    // Past the model config the rest only makes her richer, so none of it may shut her page.
    await syncPersona().catch((error: Error) => ctx.logger('kin').warn('persona sync failed: %s', error.message))
    // DSH compacts KIN's conversations itself and the preset tells Core when it does, so Core need
    // not ration recall over a conversation's whole life (its 12K-token cap would end recall for good).
    await mind.call('configure-memory', { native_window_context: true })
      .catch((error: Error) => ctx.logger('kin').warn('memory config failed: %s', error.message))
    // Restore the addresses of established chats before her first contact round; no old message is replayed.
    try {
      for (const [key, entry] of Object.entries(load<Record<string, Omit<Conversation, 'sessionId'> & { title: string }>>('conversation-import.json', {}))) {
        if (!sessions[key]) await conversation(key, entry)
      }
    } catch (error) {
      ctx.logger('kin').warn('conversation import failed: %s', (error as Error).message)
    }
    // What a previous run left half done is settled before her state is read and her minute starts.
    const loadDimensions = async () => {
      const { state } = await mind.call('read', { projection: 'page' })
      dimensions = Object.fromEntries(Object.entries(state.dimensions as Record<string, Dimension>)
        .map(([key, value]) => [key, { label: value.label, baseline: value.baseline }]))
    }
    // Her first state is read now rather than after recovery: a recovery pass takes seconds and used to
    // hold every route — her chat included — behind it after each restart. The minute starts when it is done.
    await loadDimensions().catch((error: Error) => ctx.logger('kin').warn('state read failed: %s', error.message))
    void heartbeat.start(loadDimensions).catch((error: Error) => ctx.logger('kin').warn('heartbeat did not start: %s', error.message))
    void getCatalog().catch(() => {})
  })()
  ready.catch((error) => ctx.logger('kin').warn('mind is not ready: %s', error.message))

  ctx.provide('kin', {
    mind,
    search,
    dataDir: config.dataDir,
    persona: knowing,
    nameOf: (id) => (id === KIN ? '你' : callOf(people, id)),
    intimacy: (channel, recipient) => blockFor(loadIntimacy(config.dataDir), { channel, recipient }),
    observe(said) {
      // A number that did not move must never cost a turn: any failure here leaves the file as it was.
      try {
        const before = loadIntimacy(config.dataDir)
        const after = noteIntimacy(before, said)
        if (JSON.stringify(after) !== JSON.stringify(before)) writeIntimacy(config.dataDir, after)
      } catch { /* the numbers can be rebuilt from the conversation; the turn cannot */ }
    },
    intimacySettings: () => loadIntimacy(config.dataDir),
    dimensions: () => dimensions,
    channelOf: (sessionId) => Object.values(sessions).find((entry) => entry.sessionId === sessionId)?.channel ?? 'app',
    scopeOf(sessionId) {
      const found = Object.entries(sessions).find(([, entry]) => entry.sessionId === sessionId)
      if (found) {
        const [key, entry] = found
        return { channel: entry.channel, recipient_person_id: entry.recipient ?? OWNER, conversation_key: key }
      }
      // A session KIN never opened (a plugin's review run, a chat started in the harness UI) is not one of her known
      // conversations: it keeps its own scope, so what it says is remembered without being read back as a talk with
      // the owner. Nothing disappears, and nothing is attributed to the wrong conversation.
      return { channel: 'app', recipient_person_id: OWNER, conversation_key: 'session:' + (sessionId || 'unknown') }
    },
    recorded: (sessionId) => recorded[sessionId] ?? 0,
    markRecorded(sessionId, seq) {
      recorded[sessionId] = seq
      save('recorded.json', recorded)
    },
    replying(sessionId, running) {
      if (running) replying.add(sessionId)
      else replying.delete(sessionId)
    },
    nudge: () => heartbeat.nudge(),
    timeline,
    seen: () => seen,
    erased: model.erased,
    forgot(ids) {
      if (!ids.length) return
      for (const id of ids) model.erased.set(id, Date.now())
      save('erased.json', Object.fromEntries(model.erased))
    },
    summaries: model.summaries,
    replyTargets: model.replyTargets,
  } satisfies Kin)

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8' },
  })
  const route = (path: string, handlers: Partial<Record<'GET' | 'POST', Handler>>) =>
    ctx.effect(() => ctx.connection.fetch.register({
      path, methods: Object.keys(handlers) as ('GET' | 'POST')[], requestBody: 'buffered',
      async fetch(request) {
        try {
          await ready
          const answer = await handlers[request.method as 'GET' | 'POST']!(request)
          return answer instanceof Response ? answer : json(answer)
        } catch (error) {
          return json({ error: (error as Error).message }, 500)
        }
      },
    }), 'kin route ' + path)
  const body = async <T>(request: Request) => (await request.json()) as Partial<T>

  // 此刻: how she is, what is on her mind, what she wants, and the conversation with her.
  route('/api/kin/home', {
    GET: async () => {
      // Her page asks only while it is open and in front (client/api.ts), so asking is the owner being there.
      seen = Date.now()
      const [overview, read, liveness] = await Promise.all([
        mind.call('state-overview', { query: '' }), mind.call('read', { projection: 'page' }), mind.call('liveness-facts'),
      ])
      return {
        overview, state: read.state, drives: read.drives, liveness, name: nameOf(),
        // When she means to think things over again: her own choice in her last review.
        heartbeat: heartbeat.beats, nextReview: read.memory?.review ?? null, chat: sessions['app'] ?? null,
      }
    },
  })

  // Her plans are the 小世界 tab's own read: tens of kilobytes the chat column never shows, so they stay out
  // of the state the page polls every minute.
  route('/api/kin/plans', {
    GET: async () => {
      const plans = await mind.call<{ plans: unknown[] }>('autonomous-plans', { status: 'active' })
      return { plans: plans.plans }
    },
  })

  // The desktop conversation with KIN, talked to in KIN's own chat box (decoupled from slow home state reads).
  route('/api/kin/chat', {
    GET: () => (sessions['app'] ? Promise.resolve(sessions['app']) : conversation('app', { channel: 'app', title: `和 ${nameOf()} 的聊天` })),
    POST: () => conversation('app', { channel: 'app', title: `和 ${nameOf()} 的聊天` }),
  })

  // Her inner world. Diary replies and sealed letters are the owner's own words, kept as such.
  route('/api/kin/diary', { GET: async (request) => {
    const cursor = Number(new URL(request.url).searchParams.get('cursor') ?? 0)
    if (!Number.isSafeInteger(cursor) || cursor < 0) return json({ error: 'Invalid diary cursor' }, 400)
    return mind.call('diary', { limit: 30, cursor })
  } })
  route('/api/kin/diary/reply', {
    POST: async (request) => {
      const { reflection_id, text } = await body<{ reflection_id: string; text: string }>(request)
      const answer = await mind.call('diary-reply', { reflection_id, text, command_id: randomUUID() })
      // What the owner wrote under her diary is hers to read now, not at the next minute.
      heartbeat.nudge()
      return answer
    },
  })
  route('/api/kin/dreams', { GET: () => mind.call('dreams', { limit: 30 }) })
  route('/api/kin/letters', {
    GET: () => mind.call('letters'),
    POST: async (request) => {
      const { text, unlock_at } = await body<{ text: string; unlock_at: string }>(request)
      return mind.call('seal-letter', { text, unlock_at, command_id: randomUUID() })
    },
  })
  route('/api/kin/letters/read', {
    POST: async (request) => {
      const { id } = await body<{ id: string }>(request)
      if (!id) throw new Error('没说要拆哪一封')
      return mind.call('letter-read', { id })
    },
  })
  route('/api/kin/explore', {
    GET: async () => {
      const [read, plans, explorations] = await Promise.all([
        mind.call('read', { projection: 'page', include_cadence: true, include_findings: true }), mind.call('autonomous-plans', { status: 'active' }), mind.call('explorations', { limit: 20 }),
      ])
      return {
        wishes: (read.state.desires as { kind?: string }[]).filter((wish) => wish.kind === 'explore'),
        explorations: explorations.activities, findings: read.findings, cadence: read.exploration_cadence, plans: plans.plans,
      }
    },
  })
  route('/api/kin/traits', { GET: () => mind.call('traits', { limit: 60 }) })
  route('/api/kin/traits/consolidate', {
    POST: () => mind.run('traits-consolidate', { force: true }),
  })
  route('/api/kin/traits/revoke', {
    POST: async (request) => {
      const { id, revision, text, reason } = await body<{ id: string; revision?: number; text?: string; reason?: string }>(request)
      if (!id) throw new Error('没说要改哪一条')
      const note = reason?.trim() || '我觉得这条不太像现在的我'
      const scope = { channel: 'app', recipient_person_id: OWNER, conversation_key: 'app' }
      const { source_id } = await mind.call('ingest', {
        id: 'trait-revoke:' + randomUUID(), text: `关于你记的自己「${(text ?? '').slice(0, 80)}」：${note}`, at: new Date().toISOString(),
        session: sessions['app']?.sessionId, speaker_person_id: OWNER, ...scope,
      })
      const answer = await mind.call('trait-revoke', {
        trait_id: id, ...(typeof revision === 'number' ? { expected_revision: revision } : {}), source_id, reason: note,
      })
      heartbeat.nudge()
      return answer
    },
  })
  route('/api/kin/creations', { GET: () => mind.call('creations', { limit: 24 }) })
  const CREATION_TYPES: Record<string, string> = {
    '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
    '.svg': 'image/svg+xml; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf', '.py': 'text/plain; charset=utf-8', '.js': 'text/plain; charset=utf-8',
  }
  route('/api/kin/creations/file', {
    GET: async (request) => {
      const rel = new URL(request.url).searchParams.get('path') ?? ''
      const creationRoot = load<{ creation_directory?: string }>('mind-config.json', {}).creation_directory || join(config.dataDir, 'KIN', 'creations')
      const base = realpathSync(creationRoot)
      const target = realpathSync(resolve(base, rel))
      if (!target.startsWith(base + sep)) throw new Error('not a creation file')
      const stat = statSync(target)
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('file unavailable')
      const ext = extname(target).toLowerCase()
      const headers: Record<string, string> = {
        'content-type': CREATION_TYPES[ext] ?? 'application/octet-stream',
        'x-content-type-options': 'nosniff',
      }
      if (ext === '.html' || ext === '.htm' || ext === '.svg') {
        headers['content-security-policy'] = "sandbox allow-scripts; default-src 'self' 'unsafe-inline' data: blob:"
      }
      return new Response(readFileSync(target), { headers })
    },
  })
  route('/api/kin/elsewhere', {
    GET: async () => {
      const memory = await mind.call('memory-context', {
        query: '', mode: 'light', purpose: 'chat', recipient_person_id: OWNER, conversation_key: 'app', recent_dialogue: 'other-conversations',
      })
      const turns = ((memory.recent_dialogue ?? []) as { role: string; text: string; occurred_at: string; channel?: string; kind?: string; state?: string; source_id: string }[])
        .filter((t) => t.text?.trim() && t.channel && t.channel !== 'app')
        .slice(-10)
        .map((t) => ({ id: t.source_id, role: t.role, text: t.text, at: t.occurred_at, channel: t.channel!, kind: t.kind, state: t.state }))
      return { turns }
    },
  })
  // Her memories as the owner reads them on her page: "你" is the owner, "她" is KIN.
  const forOwner = (id: string) => (id === OWNER ? '你' : id === KIN ? '她' : callOf(people, id))
  route('/api/kin/recall', {
    POST: async (request) => {
      const { query } = await body<{ query: string }>(request)
      if (!query?.trim()) return { memories: [] }
      return { memories: memoriesOf(await mind.call('memory-context', { query, ...RECALL }), forOwner) }
    },
  })
  // The owner's 记错了 on one of them: what the owner wrote joins her memory as the owner's own words, and the
  // memory carries it from now on (Core's correct_memory, the tool she uses herself).
  route('/api/kin/correct', {
    POST: async (request) => {
      const { id, text, memory } = await body<{ id: string; text: string; memory: string }>(request)
      if (!id || !text?.trim()) throw new Error('写一句哪里记错了')
      const scope = { channel: 'app', recipient_person_id: OWNER, conversation_key: 'app' }
      const { source_id } = await mind.call('ingest', {
        id: 'correction:' + randomUUID(), text: `更正你记的「${(memory ?? '').slice(0, 80)}」：${text.trim()}`, at: new Date().toISOString(),
        session: sessions['app']?.sessionId, speaker_person_id: OWNER, ...scope,
      })
      const answer = await mind.call('chat-tool', { name: 'correct_memory', arguments: { memory_id: id, correction: text.trim(), evidence_id: source_id }, ...scope })
      if (answer.isError) throw new Error(answer.content?.[0]?.text ?? '没改成')
      heartbeat.nudge()
      return { corrected: true }
    },
  })

  // Settings live on KIN's own page: who she is, which models she speaks with, which inner-life parts are on.
  // The owner's own words on intimacy: saved here, and shown only in the two private places he named.
  route('/api/kin/intimacy', {
    GET: async () => {
      const intimacy = loadIntimacy(config.dataDir)
      return { intimacy, values: intimacyValues(intimacy), acts: ACTS, parts: PARTS, forces: FORCES, tones: TONES }
    },
    POST: async (request) => {
      const next = await body<Intimacy>(request)
      const saved = saveIntimacy(config.dataDir, next ?? {})
      return { saved: true, intimacy: saved }
    },
  })
  // What she actually said, from the raw log: a search reaches what compaction has since shadowed.
  route('/api/kin/search', {
    GET: async (request) => {
      const url = new URL(request.url)
      const query = url.searchParams.get('q') ?? ''
      const session = url.searchParams.get('session') ?? undefined
      const limit = Number(url.searchParams.get('limit') ?? 20)
      return { query, count: search.size(session), hits: search.search(query, { session, limit }) }
    },
  })
  route('/api/kin/settings', {
    GET: async (request) => {
      const refresh = new URL(request.url).searchParams.get('refresh') === '1'
      const [read, catalog] = await Promise.all([
        mind.call('read', { projection: 'settings' }),
        getCatalog(refresh),
      ])
      const settings = (read.memory?.settings ?? {}) as Record<string, unknown>
      // What DSH actually prices: the window this adapter declares (route capacity narrowed to the budget) and
      // the point it compacts at — its own ratio, or what is left once the reservation and headroom are paid.
      const declared = await model.resolveModel(PROVIDER, 'chat').catch(() => undefined)
      const window = declared?.context?.contextWindow ?? config.inputBudget
      const reserve = declared?.defaultMaxTokens ?? OUTPUT_BUDGET
      return {
        // Raw, placeholder and all: the editor saves what it shows, and `{{name}}` must survive a save.
        persona: personaText(persona),
        name: nameOf(),
        features: Object.fromEntries(FEATURES.map((key) => [key, key === 'recall_admission' ? settings[key] === 'on' : settings[key] === true])),
        models: {
          budget: {
            inputWindow: window, compactAt: Math.max(0, Math.min(Math.floor(window * PRESSURE_RATIO), window - reserve - HEADROOM_TOKENS)),
            idleCompactAt: IDLE_COMPACT_TOKENS,
            outputBudget: OUTPUT_BUDGET, headroom: HEADROOM_TOKENS,
          },
          lanes: Object.fromEntries(LANES.map((lane) => [lane, {
            routes: routes[lane] ?? [], last: model.last[lane] ?? null, fallback: catalog?.default ?? null,
          }])),
          catalog: catalog?.groups.filter((group) => group.id !== PROVIDER) ?? [],
        },
        dataDir: config.dataDir,
        intimacy: loadIntimacy(config.dataDir),
        intimacyTopics: ACTS,
        bodyParts: PARTS,
      }
    },
  })
  // Persona edits apply from KIN's next reply: the prompt variable reads this value at render.
  const savePersona = async (text: string) => {
    persona = text.trim() + '\n'
    atomicWrite(file('persona.md'), persona)
    await syncPersona()
  }
  // Her name, kept beside the persona rather than inside it: renaming her rewrites one line of the
  // known roster, not the owner's text. Applies from her next reply.
  route('/api/kin/identity', {
    POST: async (request) => {
      const { name } = await body<{ name: string }>(request)
      const wanted = typeof name === 'string' ? name.trim() : ''
      if (!wanted || wanted.length > 24 || /[\r\n]/.test(wanted)) throw new Error('名字要在一到二十四个字之间')
      identity = { name: wanted }
      save('identity.json', identity)
      await syncPersona()
      return { name: nameOf() }
    },
  })
  route('/api/kin/persona', {
    POST: async (request) => {
      const { text } = await body<{ text: string }>(request)
      if (typeof text !== 'string' || !text.trim()) throw new Error('人设不能为空')
      await savePersona(text)
      return { saved: true }
    },
  })
  route('/api/kin/features', {
    POST: async (request) => {
      const changes = await body<Record<string, boolean>>(request)
      const allowed: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(changes)) {
        if (!(FEATURES as readonly string[]).includes(key) || typeof value !== 'boolean') continue
        if (key === 'recall_admission') {
          allowed.recall_admission = value ? 'on' : 'off'
          if (value) {
            allowed.recall_reranker = true
            allowed.recall_quiet_marks = true
            allowed.context_usage_hint = true
          }
        } else {
          allowed[key] = value
        }
      }
      await mind.call('configure-memory', allowed)
      return { saved: true }
    },
  })
  // 精力: the same eight dials Core reads from mind_energy_state before every reply, so saving here needs no restart.
  route('/api/kin/energy', {
    GET: async () => {
      const answer = await mind.call('energy-read')
      return { energy: energyOf(answer.energy_context) }
    },
    POST: async (request) => {
      const input = await body<{ costs?: Record<string, unknown> } & Partial<Record<EnergyRecovery, unknown>>>(request)
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('精力设置有认不出的项')
      const extra = Object.keys(input).filter((key) => key !== 'costs' && !(ENERGY_RECOVERY as readonly string[]).includes(key))
      if (extra.length) throw new Error('精力设置有认不出的项')
      if (!input.costs || typeof input.costs !== 'object' || Array.isArray(input.costs)) throw new Error('精力消耗要按类别填')
      const unknown = Object.keys(input.costs).filter((key) => !(ENERGY_COSTS as readonly string[]).includes(key))
      if (unknown.length) throw new Error('精力消耗里有不认识的类别')
      const costs = {} as Record<EnergyCost, number>
      for (const key of ENERGY_COSTS) {
        const value = input.costs[key]
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('精力消耗要填数字')
        if (value < 0.1 || value > 10) throw new Error('精力消耗要在 0.1 到 10 之间')
        costs[key] = value
      }
      const recovery = {} as Record<EnergyRecovery, number>
      for (const key of ENERGY_RECOVERY) {
        const value = input[key]
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('精力恢复要填数字')
        if (value < 0.1 || value > 30) throw new Error('精力恢复要在 0.1 到 30 之间')
        recovery[key] = value
      }
      const answer = await mind.call('energy-configure', { costs, ...recovery })
      return { saved: true, energy: energyOf(answer.energy_context) }
    },
  })
  route('/api/kin/models', {
    POST: async (request) => {
      const { lane, routes: next } = await body<{ lane: Lane; routes: Route[] }>(request)
      const valid = Array.isArray(next) && next.every((r) => typeof r?.provider === 'string' && typeof r?.model === 'string'
        && r.provider !== PROVIDER && (r.effort === undefined || typeof r.effort === 'string')
        && (r.toolInputLimit === undefined || (Number.isSafeInteger(r.toolInputLimit) && r.toolInputLimit > 8192))
        && (r.longInputWaitMs === undefined || (Number.isSafeInteger(r.longInputWaitMs) && r.longInputWaitMs >= 60000 && r.longInputWaitMs <= 300000)))
      if (!lane || !LANES.includes(lane) || !valid) throw new Error('模型路线格式不对')
      routes[lane] = next.map(({ provider, model, effort, toolInputLimit, longInputWaitMs }) => ({ provider, model, ...(effort ? { effort } : {}), ...(toolInputLimit ? { toolInputLimit } : {}), ...(longInputWaitMs ? { longInputWaitMs } : {}) }))
      save('models.json', routes)
      return { saved: true }
    },
  })

  const host: Host = {
    ctx, config, mind, heartbeat, model, bridge, ready, search, replying: () => replying.size > 0, timeline, conversation, conversations: () => sessions,
    leave(key) {
      if (!sessions[key]?.address) return
      const { address: _left, ...kept } = sessions[key]
      sessions[key] = kept
      save('sessions.json', sessions)
    },
    persona: () => personaText(persona), savePersona, route, body, file, load, save, log, ms: (duration) => duration * config.pace,
    introduce(next) {
      people = next
      void ready.then(syncPersona).catch((error: Error) => log('persona sync failed: ' + error.message))
    },
  }
  for (const module of MODULES) module(host)
  // Too little memory is not her problem to guess at: while the unit is near its ceiling her background lane is
  // lowered to one, and only then. Nothing else about her changes.
  pressureGovernor(host)

  log(`KIN is home at ${config.dataDir}`)
}
