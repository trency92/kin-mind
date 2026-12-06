/**
 * Where a proactive line goes. `app` (her own page) must never win over a bound, healthy transport: the owner
 * reads Feishu on his phone, so a line left on her page goes unseen. Among real channels, what he last used
 * leads; `via` goes stale (it becomes `app` the moment he types on her page), so the chat with the newest
 * traffic is the next signal. `app` stays the owner's last resort, and `reviewTargets` reads `recipient` the
 * same way `placeOf` does — otherwise the owner silently drops out of cross-person wishes.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-place-'))
const outDir = join(tempRoot, 'dist')
let Reaching

before(async () => {
  await build({
    entryPoints: [join(kinRoot, 'src/contact/proactive.ts')],
    outdir: outDir, format: 'esm', platform: 'node', bundle: true, packages: 'external',
  })
  ;({ Reaching } = await import(pathToFileURL(join(outDir, 'proactive.js')).href))
})

after(() => {
  rmSync(tempRoot, { recursive: true, force: true })
})

const OWNER = 'person:person_a'
const GUEST = 'person:guest'
const FEISHU_KEY = 'feishu:oc_owner'
const WECHAT_KEY = 'wechat:wx_owner'
const appConversation = { sessionId: 's-app', channel: 'app' }
const feishuConversation = { sessionId: 's-feishu', channel: 'feishu', recipient: OWNER,
  address: { chat: 'oc_owner', kind: 'direct' } }
const wechatConversation = { sessionId: 's-wechat', channel: 'wechat', recipient: OWNER,
  address: { chat: 'wx_owner', kind: 'direct' } }
const guestConversation = { sessionId: 's-guest', channel: 'feishu', recipient: GUEST,
  address: { chat: 'oc_guest', kind: 'direct' } }

const RULES = { enabled: true, timeZone: 'Asia/Shanghai', quietStart: 22, quietEnd: 8,
  maxPerDay: 3, minGapMinutes: 60, waitForReply: true }

function reaching({ conversations, activity = {}, transports, deliveries = [], accounts = {} }) {
  const host = {
    ctx: { get: (name) => (name === 'kinTransports' ? transports : undefined) },
    conversations: () => conversations,
    log: () => {},
    mind: { run: async (_action, args) => ((globalThis.__routes = args?.routes ?? {}), {}) },
  }
  return new Reaching(
    host,
    () => ({ people: [{ id: OWNER, name: '主人', proactive: true, accounts }], groups: [] }),
    () => RULES,
    (id) => activity[id] ?? {},
    () => {},
    { list: () => deliveries },
    {},
  )
}

const running = (...channels) =>
  new Map(channels.map((channel) => [channel, { status: () => ({ state: 'running' }) }]))
const dead = (...channels) =>
  new Map(channels.map((channel) => [channel, { status: () => ({ state: 'stopped' }) }]))

describe('placeOf', () => {
  it('prefers the bound real channel even when he last spoke on her page', () => {
    const place = reaching({
      conversations: { app: appConversation, [FEISHU_KEY]: feishuConversation },
      activity: { [OWNER]: { via: 'app' } },
      transports: running('feishu'),
    }).placeOf(OWNER)
    assert.equal(place.channel, 'feishu')
    assert.equal(place.key, FEISHU_KEY)
    assert.equal(place.address.chat, 'oc_owner')
  })

  it('falls back to her page when no real channel is bound at all', () => {
    const place = reaching({ conversations: { app: appConversation },
      activity: { [OWNER]: { via: 'app' } }, transports: new Map() }).placeOf(OWNER)
    assert.equal(place.channel, 'app')
  })

  it('gives the owner her page when the only bound channel is dead', () => {
    const place = reaching({
      conversations: { app: appConversation, [FEISHU_KEY]: feishuConversation },
      activity: { [OWNER]: { via: FEISHU_KEY } },
      transports: dead('feishu'),
    }).placeOf(OWNER)
    assert.equal(place.channel, 'app')
  })

  it('keeps the channel he last used first among healthy ones', () => {
    const conversations = { app: appConversation, [FEISHU_KEY]: feishuConversation, [WECHAT_KEY]: wechatConversation }
    const transports = running('feishu', 'wechat')
    assert.equal(reaching({ conversations, activity: { [OWNER]: { via: FEISHU_KEY } }, transports })
      .placeOf(OWNER).channel, 'feishu')
    assert.equal(reaching({ conversations, activity: { [OWNER]: { via: WECHAT_KEY } }, transports })
      .placeOf(OWNER).channel, 'wechat')
  })

  it('uses the newest traffic when `via` went stale on her page', () => {
    const conversations = { app: appConversation, [WECHAT_KEY]: wechatConversation, [FEISHU_KEY]: feishuConversation }
    const transports = running('feishu', 'wechat')
    const newerFeishu = reaching({ conversations, activity: { [OWNER]: { via: 'app' } }, transports,
      deliveries: [{ key: WECHAT_KEY, at: '2026-12-01T08:00:00Z' }, { key: FEISHU_KEY, at: '2026-12-05T02:20:00Z' }] })
      .placeOf(OWNER)
    assert.equal(newerFeishu.channel, 'feishu')
    const newerWechat = reaching({ conversations, activity: { [OWNER]: { via: 'app' } }, transports,
      deliveries: [{ key: FEISHU_KEY, at: '2026-12-01T08:00:00Z' }, { key: WECHAT_KEY, at: '2026-12-05T02:20:00Z' }] })
      .placeOf(OWNER)
    assert.equal(newerWechat.channel, 'wechat')
  })

  it('keeps registration order when there is no traffic to compare', () => {
    const conversations = { app: appConversation, [WECHAT_KEY]: wechatConversation, [FEISHU_KEY]: feishuConversation }
    const place = reaching({ conversations, activity: { [OWNER]: { via: 'app' } },
      transports: running('feishu', 'wechat') }).placeOf(OWNER)
    assert.equal(place.channel, 'wechat')
  })

  it('treats a missing transport registry as "everything is connected"', () => {
    const place = reaching({ conversations: { app: appConversation, [FEISHU_KEY]: feishuConversation },
      activity: { [OWNER]: { via: 'app' } }, transports: undefined }).placeOf(OWNER)
    assert.equal(place.channel, 'feishu')
  })

  it('gives someone who is not the owner their bound but unconnected chat', () => {
    const place = reaching({
      conversations: { app: appConversation, 'feishu:oc_guest': guestConversation },
      transports: dead('feishu'),
    }).placeOf(GUEST)
    assert.equal(place.channel, 'feishu')
    assert.equal(place.address.chat, 'oc_guest')
  })

  it('never sends someone to a conversation that belongs to another person', () => {
    const place = reaching({
      conversations: { app: appConversation, [FEISHU_KEY]: feishuConversation },
      activity: { [GUEST]: { via: FEISHU_KEY } },
      transports: running('feishu'),
    }).placeOf(GUEST)
    assert.equal(place, undefined)
  })

  it('gives someone with no bound conversation nothing', () => {
    const place = reaching({ conversations: { app: appConversation }, transports: new Map() }).placeOf('person:nobody')
    assert.equal(place, undefined)
  })
})

describe('reviewTargets', () => {
  const capture = async (options) => {
    globalThis.__routes = undefined
    await reaching(options).reviewTargets()
    return globalThis.__routes ?? {}
  }

  it('keeps the owner when his real channel carries no `recipient`', async () => {
    const routes = await capture({
      conversations: { app: appConversation,
        [FEISHU_KEY]: { sessionId: 's-feishu', channel: 'feishu', address: { chat: 'oc_owner', kind: 'direct' } } },
      activity: { [OWNER]: { via: 'app' } },
      transports: running('feishu'),
      accounts: { feishu: 'ou_owner' },
    })
    assert.deepEqual(routes[OWNER], { person_id: OWNER, conversation_key: FEISHU_KEY, channel: 'feishu' })
  })

  it('drops the owner when his account is not bound on that channel', async () => {
    const routes = await capture({
      conversations: { app: appConversation, [FEISHU_KEY]: feishuConversation },
      activity: { [OWNER]: { via: 'app' } },
      transports: running('feishu'),
      accounts: {},
    })
    assert.deepEqual(routes, {})
  })
})
