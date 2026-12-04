/**
 * Feishu's richer surface: her markdown goes out as a rich-text post (and falls back to text if the platform
 * refuses it), "typing" is a reaction on his message, and what a post, a card or a forwarded conversation says
 * still reaches her as words. The fake server below speaks just enough of the open API for those paths.
 */
import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const kinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempRoot = mkdtempSync(join(kinRoot, '.test-feishu-rich-'))
const outDir = join(tempRoot, 'dist')

let feishuMod

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)

before(async () => {
  await build({
    entryPoints: [join(kinRoot, 'src/channels/feishu.ts'), join(kinRoot, 'src/channels/feishu-rich.ts')],
    outdir: outDir,
    format: 'esm',
    platform: 'node',
    bundle: true,
    packages: 'external',
  })
  feishuMod = await import(pathToFileURL(join(outDir, 'feishu.js')).href)
})

after(() => rmSync(tempRoot, { recursive: true, force: true }))

/** A stand-in for open.feishu.cn: it records what was asked and answers as the real platform would. */
async function fake({ refusePost = false, refuseReactions = false, failDelete = false, withMembers = true } = {}) {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const url = new URL(req.url, 'http://fake')
    const path = url.pathname
    const json = (value) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    requests.push({ method: req.method, path, url: req.url, body })

    if (path === '/open-apis/auth/v3/tenant_access_token/internal') {
      return json({ code: 0, tenant_access_token: 'tok', expire: 7200 })
    }
    if (path === '/open-apis/im/v1/messages' && req.method === 'POST') {
      const sent = JSON.parse(body)
      if (refusePost && sent.msg_type === 'post') return json({ code: 230001, msg: 'invalid post' })
      return json({ code: 0, data: { message_id: 'om_sent_' + requests.length } })
    }
    if (/^\/open-apis\/im\/v1\/messages\/[^/]+\/reactions/.test(path)) {
      if (refuseReactions) return json({ code: 231001, msg: 'reaction type is invalid' })
      if (req.method === 'POST') return json({ code: 0, data: { reaction_id: 'rx_1' } })
      if (failDelete) return json({ code: 231003, msg: 'message not found' })
      return json({ code: 0, data: {} })
    }
    if (path === '/open-apis/im/v1/messages/om_merged' && req.method === 'GET') {
      return json({
        code: 0,
        data: {
          items: [
            { message_id: 'om_merged', msg_type: 'merge_forward', body: { content: JSON.stringify({ content: 'Merged and Forwarded Message' }) }, sender: { id: 'ou_sender' } },
            { message_id: 'om_a', msg_type: 'text', body: { content: JSON.stringify({ text: '明天见' }) }, sender: { name: '张三' } },
            { msg_id: 'om_b', msg_type: 'post', body: { content: JSON.stringify({ title: '通知', content: [[{ tag: 'text', text: '九点开会' }]] }) }, sender_name: '李四' },
            { message_id: 'om_c', msg_type: 'text', body: { content: JSON.stringify({ text: '不带名字的一条' }) }, sender: { id: 'ou_unknown' } },
          ],
        },
      })
    }
    if (path === '/open-apis/im/v1/messages/om_post/resources/img_1') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(PNG_1X1)
    }
    if (path.endsWith('/members')) {
      return json({ code: 0, data: { has_more: false, items: withMembers ? [{ member_id: 'ou_u2', name: '张三' }] : [] } })
    }
    if (path.startsWith('/open-apis/im/v1/chats/')) return json({ code: 0, data: { name: '项目群' } })
    if (path === '/open-apis/bot/v3/info') return json({ code: 0, data: { bot: { open_id: 'ou_bot' } } })
    return json({ code: 404, msg: 'unexpected ' + path })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { server, requests, domain: `http://127.0.0.1:${server.address().port}` }
}

describe('Feishu rich text: what goes out', () => {
  it('sends markdown as a post and keeps plain words as text', async () => {
    const { server, requests, domain } = await fake()
    const dir = mkdtempSync(join(tempRoot, 'out-'))
    try {
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = () => {}
      const markdown = '**结论**\n\n- 一\n- 二\n\n```js\nconst a = 1\n```\n\n之后'
      const sent = await feishu.send({ chat: 'oc_1', kind: 'direct' }, { text: markdown }, 'd-1')
      assert.equal(sent.state, 'accepted')
      const post = requests.find((one) => one.path === '/open-apis/im/v1/messages')
      const body = JSON.parse(post.body)
      assert.equal(body.msg_type, 'post')
      assert.equal(body.receive_id, 'oc_1')
      const content = JSON.parse(body.content)
      assert.deepEqual(content.zh_cn.content[0], [{ tag: 'md', text: '**结论**\n\n- 一\n- 二' }])
      assert.deepEqual(content.zh_cn.content[1], [{ tag: 'md', text: '```js\nconst a = 1\n```' }])
      assert.deepEqual(content.zh_cn.content[2], [{ tag: 'md', text: '之后' }])

      await feishu.send({ chat: 'oc_1', kind: 'direct' }, { text: '在的，刚看到' }, 'd-2')
      const plain = requests.filter((one) => one.path === '/open-apis/im/v1/messages').at(-1)
      assert.equal(JSON.parse(plain.body).msg_type, 'text')
      await feishu.close()
    } finally {
      server.close()
    }
  })

  it('falls back to text under the same uuid when the platform refuses a post', async () => {
    const { server, requests, domain } = await fake({ refusePost: true })
    const dir = mkdtempSync(join(tempRoot, 'fallback-'))
    try {
      const logged = []
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, (line) => logged.push(line))
      feishu.inbound = () => {}
      const sent = await feishu.send({ chat: 'oc_1', kind: 'direct' }, { text: '## 标题\n正文' }, 'd-3')
      assert.equal(sent.state, 'accepted')
      const attempts = requests.filter((one) => one.path === '/open-apis/im/v1/messages').map((one) => JSON.parse(one.body))
      assert.equal(attempts.length, 2)
      assert.equal(attempts[0].msg_type, 'post')
      assert.equal(attempts[1].msg_type, 'text')
      assert.equal(attempts[1].content, JSON.stringify({ text: '## 标题\n正文' }))
      assert.equal(attempts[0].uuid, attempts[1].uuid)
      assert.equal(feishu.store.value.sent['d-3'].request.msg_type, 'text')
      assert.ok(logged.some((line) => line.includes('sent as text')))
      await feishu.close()
    } finally {
      server.close()
    }
  })

  it('falls back to text when a stored post is retried and refused', async () => {
    const { server, requests, domain } = await fake({ refusePost: true })
    const dir = mkdtempSync(join(tempRoot, 'retry-post-'))
    try {
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = () => {}
      feishu.store.value.sent['d-r'] = {
        chat: 'oc_1', at: Date.now() - 60_000, state: 'unknown', reason: 'timeout',
        request: {
          receive_id: 'oc_1', msg_type: 'post', uuid: 'u-fixed',
          content: JSON.stringify({ zh_cn: { content: [[{ tag: 'md', text: '## 标题' }]] } }),
        },
      }
      const sent = await feishu.send({ chat: 'oc_1', kind: 'direct' }, { text: '## 标题' }, 'd-r', true)
      assert.equal(sent.state, 'accepted')
      const attempts = requests.filter((one) => one.path === '/open-apis/im/v1/messages').map((one) => JSON.parse(one.body))
      assert.equal(attempts.length, 2)
      assert.equal(attempts[0].uuid, 'u-fixed')
      assert.equal(attempts[1].msg_type, 'text')
      assert.equal(attempts[1].uuid, 'u-fixed')
      assert.equal(feishu.store.value.sent['d-r'].request.msg_type, 'text')
      await feishu.close()
    } finally {
      server.close()
    }
  })
})

describe('Feishu rich text: what comes in', () => {
  it('reads a post\u2019s markdown, code block and picture, a forwarded conversation, a card and a shared chat', async () => {
    const { server, domain } = await fake()
    const dir = mkdtempSync(join(tempRoot, 'in-'))
    try {
      const seen = []
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = (message) => seen.push(message)

      const post = {
        title: '周报',
        content: [
          [{ tag: 'text', text: '**重点**' }],
          [{ tag: 'img', image_key: 'img_1' }],
          [{ tag: 'code_block', language: 'js', text: 'const a = 1' }],
          [{ tag: 'hr' }],
          [{ tag: 'at', user_id: '@_all' }, { tag: 'text', text: ' 都看下' }],
        ],
      }
      await feishu.take({
        id: 'om_post', chat: 'oc_1', kind: 'direct', type: 'post', content: JSON.stringify(post),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      const read = seen.find((message) => message.id === 'om_post')
      assert.match(read.text, /\*\*重点\*\*/)
      assert.match(read.text, /```js\nconst a = 1\n```/)
      assert.match(read.text, /---/)
      assert.match(read.text, /@所有人/)
      assert.equal(read.files.length, 1)
      assert.equal(read.files[0].kind, 'image')

      await feishu.take({
        id: 'om_merged', chat: 'oc_1', kind: 'direct', type: 'merge_forward',
        content: JSON.stringify({ content: 'Merged and Forwarded Message' }),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      const merged = seen.find((message) => message.id === 'om_merged')
      assert.match(merged.text, /\[合并转发的聊天记录\]/)
      assert.match(merged.text, /- 张三：明天见/)
      assert.match(merged.text, /- 李四：通知 九点开会/)
      assert.match(merged.text, /- 不带名字的一条/)
      assert.equal((merged.text.match(/合并转发的聊天记录/g) ?? []).length, 1, 'the forward itself is not one of its own entries')
      assert.doesNotMatch(merged.text, /ou_/, 'platform ids never reach her')

      const card = {
        card: {
          header: { title: { tag: 'plain_text', content: '请假审批' } },
          elements: [
            { tag: 'div', text: { tag: 'lark_md', content: '小光请假一天' } },
            { tag: 'action', actions: [{ tag: 'button', text: { tag: 'plain_text', content: '同意' } }] },
          ],
        },
      }
      await feishu.take({
        id: 'om_card', chat: 'oc_1', kind: 'direct', type: 'interactive', content: JSON.stringify(card),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      const cardRead = seen.find((message) => message.id === 'om_card')
      assert.equal(cardRead.text, '请假审批\n小光请假一天\n同意')

      await feishu.take({
        id: 'om_share', chat: 'oc_1', kind: 'direct', type: 'share_chat', content: JSON.stringify({ chat_id: 'oc_shared' }),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      assert.equal(seen.find((message) => message.id === 'om_share').text, '[分享的群聊：项目群]')
      await feishu.close()
    } finally {
      server.close()
    }
  })

  it('names a group speaker once, and survives the platform not telling', async () => {
    const first = await fake()
    const dir = mkdtempSync(join(tempRoot, 'names-'))
    try {
      const seen = []
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain: first.domain }, dir, () => {})
      feishu.inbound = (message) => seen.push(message)
      for (const id of ['om_g1', 'om_g2']) {
        await feishu.take({
          id, chat: 'oc_group', kind: 'group', type: 'text', content: JSON.stringify({ text: '在吗' }),
          sender: 'ou_u2', fromBot: false, mentions: [], at: Date.now(),
        })
      }
      assert.equal(seen[0].senderName, '张三')
      assert.equal(seen[1].senderName, '张三')
      const lookups = first.requests.filter((one) => one.path.endsWith('/members'))
      assert.equal(lookups.length, 1, 'the group is asked about once, not once per message')
      await feishu.close()
    } finally {
      first.server.close()
    }

    const second = await fake({ withMembers: false })
    const quiet = mkdtempSync(join(tempRoot, 'names-off-'))
    try {
      const seen = []
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain: second.domain }, quiet, () => {})
      feishu.inbound = (message) => seen.push(message)
      await feishu.take({
        id: 'om_g3', chat: 'oc_group', kind: 'group', type: 'text', content: JSON.stringify({ text: '在吗' }),
        sender: 'ou_u3', fromBot: false, mentions: [], at: Date.now(),
      })
      assert.equal(seen[0].senderName, undefined)
      assert.equal(seen[0].text, '在吗')
      await feishu.close()
    } finally {
      second.server.close()
    }
  })
})

describe('Feishu rich text: a tap on her words', () => {
  const wait = () => new Promise((done) => setTimeout(done, 60))

  it('hears an emoji on a message she sent, once, and not others', async () => {
    const { server, domain } = await fake()
    const dir = mkdtempSync(join(tempRoot, 'react-'))
    try {
      const seen = []
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = (message) => seen.push(message)
      await feishu.send({ chat: 'oc_1', kind: 'direct' }, { text: '晚安' }, 'd-said')
      const platformId = feishu.store.value.sent['d-said'].platformId
      const tap = {
        header: { event_type: 'im.message.reaction.created_v1' },
        event: { message_id: platformId, operator_type: 'user', user_id: { open_id: 'ou_u1' }, reaction_type: { emoji_type: 'THUMBSUP' }, action_time: '1700000000000' },
      }
      await feishu.pushed(tap)
      await wait()
      assert.equal(seen.length, 1)
      assert.equal(seen[0].text, '[点了个表情：点赞]')
      assert.equal(seen[0].chat, 'oc_1')
      assert.equal(seen[0].kind, 'direct')
      assert.equal(seen[0].at, new Date(1_700_000_000_000).toISOString())

      // The same tap delivered twice is one thing heard.
      await feishu.pushed(tap)
      await wait()
      assert.equal(seen.length, 1)

      // The bot's own mark, and a tap on anybody else's message, are not hers to hear.
      await feishu.pushed({ ...tap, event: { ...tap.event, operator_type: 'app', action_time: '1700000002000' } })
      await feishu.pushed({ ...tap, event: { ...tap.event, message_id: 'om_not_hers', action_time: '1700000003000' } })
      await feishu.pushed({ ...tap, event: { ...tap.event, reaction_type: { emoji_type: 'Typing' }, action_time: '1700000004000' } })
      await wait()
      assert.equal(seen.length, 1)

      await feishu.pushed({
        header: { event_type: 'im.message.reaction.deleted_v1' },
        event: { ...tap.event, action_time: '1700000001000' },
      })
      await wait()
      assert.equal(seen.length, 2)
      assert.equal(seen[1].text, '[把表情收回去了：点赞]')
      await feishu.close()
    } finally {
      server.close()
    }
  })

  it('names who tapped in a group, and keeps an unknown emoji as its type', async () => {
    const { server, domain } = await fake()
    const dir = mkdtempSync(join(tempRoot, 'react-group-'))
    try {
      const seen = []
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = (message) => seen.push(message)
      await feishu.send({ chat: 'oc_group', kind: 'group' }, { text: '九点见' }, 'd-group')
      const platformId = feishu.store.value.sent['d-group'].platformId
      const tap = {
        header: { event_type: 'im.message.reaction.created_v1' },
        event: { message_id: platformId, operator_type: 'user', user_id: { open_id: 'ou_u2' }, reaction_type: { emoji_type: 'SMILE' }, action_time: '1700000005000' },
      }
      await feishu.pushed(tap)
      await feishu.pushed({ ...tap, event: { ...tap.event, reaction_type: { emoji_type: 'PARTY' }, action_time: '1700000006000' } })
      await wait()
      assert.equal(seen.length, 2)
      assert.equal(seen[0].kind, 'group')
      assert.equal(seen[0].senderName, '张三')
      assert.equal(seen[0].text, '[点了个表情：微笑]')
      assert.equal(seen[1].text, '[点了个表情：PARTY]')
      await feishu.close()
    } finally {
      server.close()
    }
  })
})

describe('Feishu rich text: "typing" as a reaction', () => {
  it('puts the reaction on the message she is answering and takes it back, once', async () => {
    const { server, requests, domain } = await fake()
    const dir = mkdtempSync(join(tempRoot, 'typing-'))
    try {
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = () => {}
      await feishu.take({
        id: 'om_his', chat: 'oc_dm', kind: 'direct', type: 'text', content: JSON.stringify({ text: '在吗' }),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      const reactionCalls = () => requests.filter((one) => one.path.includes('/reactions'))

      await feishu.typing({ chat: 'oc_dm', kind: 'direct' }, true)
      await feishu.typing({ chat: 'oc_dm', kind: 'direct' }, true)
      assert.equal(reactionCalls().length, 1, 'one reaction stands while she writes')
      assert.equal(reactionCalls()[0].path, '/open-apis/im/v1/messages/om_his/reactions')
      assert.deepEqual(JSON.parse(reactionCalls()[0].body), { reaction_type: { emoji_type: 'Typing' } })

      await feishu.typing({ chat: 'oc_dm', kind: 'direct' }, false)
      const removal = reactionCalls().at(-1)
      assert.equal(removal.method, 'DELETE')
      assert.equal(removal.path, '/open-apis/im/v1/messages/om_his/reactions/rx_1')

      // A message from an hour ago is not "being answered": no reaction goes on it.
      await feishu.take({
        id: 'om_old', chat: 'oc_old', kind: 'direct', type: 'text', content: JSON.stringify({ text: '早' }),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now() - 3_600_000,
      })
      await feishu.typing({ chat: 'oc_old', kind: 'direct' }, true)
      assert.equal(reactionCalls().some((one) => one.path.includes('om_old')), false)
      await feishu.close()
    } finally {
      server.close()
    }
  })

  it('takes the mark back even when the turn outlasts the freshness window', async () => {
    const { server, requests, domain } = await fake()
    const dir = mkdtempSync(join(tempRoot, 'typing-long-'))
    try {
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = () => {}
      await feishu.take({
        id: 'om_long', chat: 'oc_long', kind: 'direct', type: 'text', content: JSON.stringify({ text: '慢慢写' }),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      await feishu.typing({ chat: 'oc_long', kind: 'direct' }, true)
      // The turn runs longer than ten minutes; the mark still must come off.
      feishu.heard.set('oc_long', { id: 'om_long', at: Date.now() - 20 * 60_000 })
      await feishu.typing({ chat: 'oc_long', kind: 'direct' }, false)
      const calls = requests.filter((one) => one.path.includes('/reactions'))
      assert.equal(calls.at(-1).method, 'DELETE')
      assert.ok(calls.at(-1).path.endsWith('/reactions/rx_1'))
      await feishu.close()
    } finally {
      server.close()
    }
  })

  it('keeps the reaction id when the platform will not take the mark back, then retires it', async () => {
    const { server, requests, domain } = await fake({ failDelete: true })
    const dir = mkdtempSync(join(tempRoot, 'typing-keep-'))
    try {
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, () => {})
      feishu.inbound = () => {}
      await feishu.take({
        id: 'om_keep', chat: 'oc_keep', kind: 'direct', type: 'text', content: JSON.stringify({ text: '在吗' }),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      const calls = () => requests.filter((one) => one.path.includes('/reactions'))
      await feishu.typing({ chat: 'oc_keep', kind: 'direct' }, true)
      await feishu.typing({ chat: 'oc_keep', kind: 'direct' }, false)
      assert.equal(calls().filter((one) => one.method === 'DELETE').length, 1)
      // The id is kept, so the mark is not stacked twice; the next turn-end tries again.
      await feishu.typing({ chat: 'oc_keep', kind: 'direct' }, true)
      assert.equal(calls().filter((one) => one.method === 'POST').length, 1)
      await feishu.typing({ chat: 'oc_keep', kind: 'direct' }, false)
      await feishu.typing({ chat: 'oc_keep', kind: 'direct' }, false)
      assert.equal(calls().filter((one) => one.method === 'DELETE').length, 2, 'given up after two tries, not retried for ever')
      await feishu.close()
    } finally {
      server.close()
    }
  })

  it('drops reactions the platform will not have, quietly', async () => {
    const { server, requests, domain } = await fake({ refuseReactions: true })
    const dir = mkdtempSync(join(tempRoot, 'typing-off-'))
    try {
      const logged = []
      const feishu = new feishuMod.Feishu({ appId: 'cli_a', appSecret: 'sec_a', domain }, dir, (line) => logged.push(line))
      feishu.inbound = () => {}
      await feishu.take({
        id: 'om_his2', chat: 'oc_dm2', kind: 'direct', type: 'text', content: JSON.stringify({ text: '在吗' }),
        sender: 'ou_u1', fromBot: false, mentions: [], at: Date.now(),
      })
      for (let round = 0; round < 5; round++) await feishu.typing({ chat: 'oc_dm2', kind: 'direct' }, true)
      const said = logged.filter((line) => line.includes('reactions unavailable'))
      assert.equal(said.length, 1, 'said once, not every turn')
      const attempts = requests.filter((one) => one.path.includes('/reactions') && one.method === 'POST')
      assert.equal(attempts.length, 3, 'after three refusals the platform is not asked again')
      const sent = await feishu.send({ chat: 'oc_dm2', kind: 'direct' }, { text: '嗯我在' }, 'd-9')
      assert.equal(sent.state, 'accepted', 'a refusal of the reaction never fails a send')
      await feishu.close()
    } finally {
      server.close()
    }
  })
})
