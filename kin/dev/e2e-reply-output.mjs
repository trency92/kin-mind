// Explicit synthetic envelopes through the real KIN output boundary. No API credentials or business tools.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
const dir = mkdtempSync(resolve('.reply-regression-'))
await build({ stdin: { contents: "export * from './reply-output.ts'; export * from './models.ts'", resolveDir: resolve('src') }, outfile: join(dir, 'bundle.mjs'), bundle: true, packages: 'external', format: 'esm', platform: 'node' })
const { parseReply, replyOutput, replyWithCorrection, KinModel } = await import(join(dir, 'bundle.mjs'))
let failed = 0
const check = async (name, test) => { try { await test(); console.log('✓ ' + name) } catch (e) { failed++; console.error('✗ ' + name + '\n' + e.stack) } }
const envelope = (note = '我有点想笑，先把这份开心留着。', texts = ['来啦。', '一起看看。']) => JSON.stringify({ private_note: note, action: texts.length ? 'send' : 'silent', bubbles: texts.map(text => ({ text })) })
const text = value => [{ type: 'text-delta', index: 0, text: value }, { type: 'block-end', index: 0, block: { type: 'text', text: value } }]
const tool = (id = 'call_test', index = 1) => [{ type: 'block-end', index, block: { type: 'tool-call', id, name: 'lookup', arguments: '{"query":"synthetic"}' } }]
const replyTool = (args, id = 'reply_test', index = 0) => [{ type: 'block-end', index, block: { type: 'tool-call', id, name: 'kin_reply', arguments: JSON.stringify(args) } }]
const stop = { type: 'finish', reason: { kind: 'stop' } }
const toolStop = { type: 'finish', reason: { kind: 'tool-calls' } }
const source = async function* (chunks) { yield* chunks }
async function collect(chunks, options = {}) {
  const output = [], notes = []; let empty
  for await (const c of replyOutput(source(chunks), { save: async (...args) => notes.push(args), accepted: value => { empty = value }, ...options })) output.push(c)
  const a = new BlockAssembler(); for (const c of output) a.push(c)
  return { output, notes, empty, blocks: a.blocks(), replay: a.replayState, finish: a.finish }
}
try {
  await check('strict objects reject missing fields, strings and extra bubble fields', async () => {
    assert.equal(parseReply(envelope()).bubbles[0].text, '来啦。')
    for (const value of [envelope(''), '{}', '{"action":"send","bubbles":[{"text":"公开"}]}',
      '{"private_note":"","action":"send","bubbles":["公开"]}',
      '{"private_note":"","action":"send","bubbles":[{"text":"公开","note":"私密"}]}',
      '{"private_note":"","action":"silent","bubbles":[{"text":"公开"}]}',
      '{"private_note":"","action":"send","bubbles":[]}',
      '{"private_note":"","action":"send","bubbles":[{"text":"  "}]}',
      envelope().replace('"private_note":', '"unexpected":')]) assert.throws(() => parseReply(value), e => e.code === 'INVALID_REPLY_ENVELOPE')
  })
  await check('a unique valid envelope survives one fence layer or narration; prose without one does not', async () => {
    const good = envelope()
    for (const value of ['```json\n' + good + '\n```', '```\n' + good + '\n```', '我先解释一下。\n' + good + '\n说完了。']) {
      assert.deepEqual(parseReply(value), JSON.parse(good))
    }
    const fenced = await collect([...text('```json\n' + good + '\n```'), stop])
    assert.equal(fenced.blocks[0].text, '来啦。\n\n一起看看。'); assert.equal(fenced.notes.length, 1)
    for (const value of ['```json\n' + envelope('') + '\n```', '我先解释一下。\n' + envelope(''),
      'Thinking Process\n这只是旁白，没有封套。', '```json\n{"private_note":"","action":"send","bubbles":[]}\n```'])
      assert.throws(() => parseReply(value), e => e.code === 'INVALID_REPLY_ENVELOPE')
  })
  await check('multiple text blocks: one valid block is recovered; two different valid envelopes stay ambiguous', async () => {
    const good = envelope('一块就够了。', ['从这一块来。'])
    const one = await collect([{ type: 'block-end', index: 0, block: { type: 'text', text: '我先看看。' } },
      { type: 'block-end', index: 1, block: { type: 'text', text: good } }, stop])
    assert.equal(one.blocks.length, 1); assert.equal(one.blocks[0].text, '从这一块来。'); assert.equal(one.notes.length, 1)
    // JSON split across blocks still assembles through the joined text, as before.
    const split = await collect([{ type: 'block-end', index: 0, block: { type: 'text', text: good.slice(0, 12) } },
      { type: 'block-end', index: 1, block: { type: 'text', text: good.slice(12) } }, stop])
    assert.equal(split.blocks[0].text, '从这一块来。')
    // Two different valid envelopes are ambiguous and expose nothing.
    const other = envelope('另一份札记。', ['从另一块来。'])
    const diagnostics = []; let saves = 0, visible = 0
    await assert.rejects(async () => {
      for await (const chunk of replyOutput(source([{ type: 'block-end', index: 0, block: { type: 'text', text: good } },
        { type: 'block-end', index: 1, block: { type: 'text', text: other } }, stop]),
      { save: async () => { saves++ }, accepted() {}, diagnose: line => diagnostics.push(line) })) { visible++; void chunk }
    }, e => e.code === 'INVALID_REPLY_ENVELOPE')
    assert.equal(saves, 0); assert.equal(visible, 0); assert.equal(diagnostics.length, 1)
    assert.match(diagnostics[0], /blocks=2/); assert.match(diagnostics[0], /candidates=2/); assert.match(diagnostics[0], /finish=stop/)
    assert.throws(() => parseReply(good + '\n' + other), e => e.code === 'INVALID_REPLY_ENVELOPE')
  })
  await check('a rejected payload logs only its shape, never the private text', async () => {
    const secret = '这一段私密心情不能进日志。'
    const schema = []; const badSchema = JSON.stringify({ private_note: secret, action: 'send', bubbles: [] })
    assert.throws(() => parseReply(badSchema, { diagnose: line => schema.push(line) }), e => e.code === 'INVALID_REPLY_ENVELOPE')
    assert.equal(schema.length, 1); assert.match(schema[0], /category=schema/); assert.match(schema[0], /head="\{"/); assert.match(schema[0], /tail="\}"/); assert.match(schema[0], /blocks=1/); assert.match(schema[0], /finish=unknown/)
    const syntax = []; const truncated = JSON.stringify({ private_note: secret, action: 'send' }).slice(0, -1)
    assert.throws(() => parseReply(truncated, { blocks: 2, diagnose: line => syntax.push(line) }), e => e.code === 'INVALID_REPLY_ENVELOPE')
    assert.equal(syntax.length, 1); assert.match(syntax[0], /category=expected-token/); assert.match(syntax[0], /position=\d+/); assert.match(syntax[0], /head="\{"/); assert.match(syntax[0], /blocks=2/)
    const fenced = []; const badFence = '```json\n' + JSON.stringify({ private_note: secret, action: 'send', bubbles: [] }) + '\n```'
    assert.throws(() => parseReply(badFence, { diagnose: line => fenced.push(line) }), e => e.code === 'INVALID_REPLY_ENVELOPE')
    assert.equal(fenced.length, 1); assert.match(fenced[0], /category=unexpected-token/); assert.match(fenced[0], /head="`"/); assert.match(fenced[0], /tail="`"/)
    for (const line of [...schema, ...syntax, ...fenced]) { assert.ok(!line.includes(secret)); assert.ok(!line.includes('私密心情')) }
  })
  await check('each bubble validates independently while newlines, quotes and emoji survive projection', async () => {
    const bubbles = ['第一行\n\n第二行「引号」🧠', '她说："好呀" 💭\n再见。']
    const result = await collect([...text(envelope('我有点舍不得。', bubbles)), stop])
    assert.equal(result.blocks[0].text, bubbles.join('\n\n'))
    const bad = JSON.parse(envelope()); bad.bubbles.push({ text: '公开', private_note: '不能绕过' })
    await assert.rejects(collect([...text(JSON.stringify(bad)), stop]), e => e.code === 'INVALID_REPLY_ENVELOPE')
  })
  await check('nothing is exposed until complete validation and confirmed note persistence', async () => {
    let terminal = false, saved = false, outputs = 0
    const body = envelope()
    async function* chunks() {
      for (const c of body) { assert.equal(outputs, 0); yield { type: 'text-delta', index: 0, text: c } }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: body } }
      terminal = true; yield stop
    }
    const seen = []
    for await (const c of replyOutput(chunks(), { save: async (note, reply) => { assert.ok(terminal); assert.equal(outputs, 0); assert.equal(note, JSON.parse(body).private_note); assert.equal(reply, '来啦。\n\n一起看看。'); saved = true }, accepted() {} })) {
      assert.ok(saved); outputs++; seen.push(c)
    }
    assert.ok(!JSON.stringify(seen).includes('private_note')); assert.ok(!JSON.stringify(seen).includes('先把这份开心'))
    assert.deepEqual(seen.filter(c => c.type === 'text-delta').map(c => c.text), ['来啦。\n\n一起看看。'])
  })
  await check('truncation, terminal error, missing finish and late chunks expose no text or tool', async () => {
    for (const chunks of [[...text(envelope()), ...tool(), { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'synthetic error' } } }],
      [...text(envelope()), { type: 'finish', reason: { kind: 'max-tokens' } }], [...text(envelope())], [...text(envelope()), stop, ...tool()],
      [...text(envelope().slice(0, -1)), stop]]) {
      const visible = []; let saves = 0
      try { for await (const c of replyOutput(source(chunks), { save: async () => { saves++ }, accepted() {} })) visible.push(c) } catch (e) { assert.equal(e.code, 'INVALID_REPLY_ENVELOPE') }
      assert.ok(visible.every(c => c.type === 'finish')); assert.equal(saves, 0)
    }
  })
  await check('pure and parallel tools remain unchanged; narration needs the same envelope', async () => {
    const pure = await collect([...tool('one', 0), ...tool('two', 1), toolStop])
    assert.deepEqual(pure.blocks.map(b => b.id), ['one', 'two']); assert.equal(pure.notes.length, 0)
    const mixed = await collect([...text(envelope('我有点好奇。', ['我去查一下。'])), ...tool(), toolStop])
    assert.equal(mixed.blocks[0].text, '我去查一下。'); assert.equal(mixed.blocks[1].arguments, '{"query":"synthetic"}')
    await assert.rejects(collect([...text('我要分析并调用工具。'), ...tool(), toolStop]), e => e.code === 'INVALID_REPLY_ENVELOPE')
    await assert.rejects(collect([...tool('duplicate', 0), ...tool('duplicate', 1), toolStop]), e => e.code === 'INVALID_REPLY_ENVELOPE')
  })
  await check('genuine reasoning and native tool signatures stay aligned; private JSON text signatures do not', async () => {
    const chunks = [{ type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Synthetic native reasoning.' } },
      { type: 'block-end', index: 1, block: { type: 'text', text: envelope('我有点开心。', ['公开答复']) } }, ...tool('signed', 2),
      { ...toolStop, replayState: { response: { kind: 'pi-ai', version: 2, api: 'anthropic-messages', provider: 'test', model: 'test', stopReason: 'toolUse' },
        blocks: [{ type: 'reasoning', thinkingSignature: 'genuine-test-signature' }, { type: 'text', textSignature: 'signature-of-private-json' }, { type: 'tool-call', thoughtSignature: 'genuine-tool-signature' }] } }]
    const result = await collect(chunks)
    assert.deepEqual(result.blocks.map(b => b.type), ['reasoning', 'text', 'tool-call'])
    assert.deepEqual(result.replay.blocks, [chunks.at(-1).replayState.blocks[0], { type: 'text' }, chunks.at(-1).replayState.blocks[2]])
    assert.equal(result.notes.length, 1); assert.equal(result.notes[0][0], '我有点开心。', 'reasoning is never stored as a mood note')
  })
  await check('silent is an explicit success; cancellation or storage failure releases nothing', async () => {
    const silent = await collect([...text(envelope('心里暖暖的。', [])), stop]); assert.equal(silent.empty, true); assert.equal(silent.blocks.length, 0); assert.equal(silent.notes.length, 1)
    for (const cancel of [false, true]) {
      const controller = new AbortController(); const out = []
      await assert.rejects(async () => {
        for await (const c of replyOutput(source([...text(envelope()), ...tool(), toolStop]), { signal: controller.signal, accepted() {}, save: async () => { if (cancel) controller.abort(); else throw Error('synthetic store failure') } })) out.push(c)
      }, e => e.code === (cancel ? 'ABORTED' : 'REPLY_NOTE_SAVE_FAILED'))
      assert.equal(out.length, 0)
    }
  })
  await check('a reply whose only bubble is tool-call markup becomes silent', async () => {
    const result = await collect([...text(envelope('壳子不算话。', ['</｜DSML｜ invoke>\n</｜DSML｜ calls>'])), stop])
    assert.equal(result.empty, true); assert.equal(result.blocks.length, 0)
    assert.equal(result.notes.length, 1); assert.equal(result.notes[0][1], '')
    assert.ok(!JSON.stringify(result.output).includes('DSML'))
  })
  await check('stray tool markup is removed from mixed prose and the prose survives', async () => {
    const body = '这句要留着。\n<｜DSML｜ parameter name="text" string="true">\n</｜ DSML ｜ invoke >\n<|DSML|calls>\n这句也要留着。'
    const result = await collect([...text(envelope('札记。', [body])), stop])
    assert.equal(result.blocks[0].text, '这句要留着。\n这句也要留着。')
    assert.equal(result.notes.length, 1); assert.equal(result.notes[0][1], '这句要留着。\n这句也要留着。')
    assert.ok(!JSON.stringify(result.output).includes('DSML'))
  })
  await check('a bubble stripped to nothing is silent and never degrades to plain text', async () => {
    const diagnostics = []
    const result = await collect([...text(envelope('札记还在。', ['<｜DSML｜ invoke>'])), stop],
      { plainTextFallback: true, fallbackAttempt: 2, diagnose: line => diagnostics.push(line) })
    assert.equal(result.empty, true); assert.equal(result.blocks.length, 0)
    assert.equal(result.notes.length, 1); assert.equal(result.notes[0][1], '')
    assert.ok(diagnostics.some(line => /tool markup/.test(line)))
    assert.ok(!diagnostics.some(line => /plain text/.test(line)))
  })
  await check('one same-route repair sends validation feedback, keeps completed tools and never replays rejected calls', async () => {
    const requests = [], notes = []
    const completed = { role: 'tool', toolCallId: 'already-done', name: 'lookup', content: [{ type: 'text', text: 'Synthetic prior result' }] }
    const ctx = { kin: { scopeOf: () => ({}), mind: { call: async (_action, data) => { notes.push(data); return { state: 'saved' } } } }, llm: {
      resolveModelInfo: async (provider, id) => ({ provider, id }), async *stream(request) {
        requests.push(request)
        if (requests.length === 1) { yield* text('Synthetic invalid prose'); yield* tool('must-not-execute'); yield toolStop }
        else { yield* text(envelope()); yield stop }
      },
    } }
    const model = new KinModel(ctx, () => [{ provider: 'test', model: 'first', effort: 'off' }, { provider: 'test', model: 'fallback', effort: 'off' }])
    model.replyTargets.set('synthetic', { id: 'note:repair:1:2', sessionId: 'synthetic' })
    const output = []
    for await (const chunk of model.stream({ provider: 'kin', model: 'chat', sessionId: 'synthetic', messages: [completed] })) output.push(chunk)
    assert.equal(requests.length, 2); assert.ok(requests.every(r => r.model === 'first'))
    assert.deepEqual(requests[1].messages[0], completed)
    assert.match(requests[1].messages.at(-1).content[0].text, /必须是完整 JSON/)
    assert.match(requests[1].messages.at(-1).content[0].text, /不要重做历史中已经完成的工具/)
    assert.ok(!JSON.stringify(requests[1]).includes('Synthetic invalid prose'))
    assert.ok(!JSON.stringify(output).includes('must-not-execute')); assert.equal(notes.length, 1)
    assert.equal(model.last.chat.failed.length, 1); assert.match(model.last.chat.failed[0].reason, /INVALID_REPLY_ENVELOPE/)
  })
  await check('raw control characters and trailing commas are repaired without relaxing schema or swallowing a later envelope', async () => {
    const raw = '{"private_note":"第一行\n第二行","action":"send","bubbles":[{"text":"公开。"},],}'
    const parsed = parseReply(raw)
    assert.equal(parsed.private_note, '第一行\n第二行'); assert.equal(parsed.bubbles[0].text, '公开。')
    assert.throws(() => parseReply('{"private_note":"x","action":"send","bubbles":[],}'), e => e.code === 'INVALID_REPLY_ENVELOPE')
    const good = envelope('后面的封套。', ['成功。'])
    assert.equal(parseReply('前文 { 没闭合\n' + good, { blocks: 2 }).bubbles[0].text, '成功。')
  })
  await check('a structural retry recovers a malformed first attempt and saves the repaired note once', async () => {
    const feedbacks = [], notes = []
    const retrySource = feedback => {
      feedbacks.push(feedback)
      return source(feedback === undefined
        ? [...text('先解释一下，这不是 JSON。'), stop]
        : [...text(envelope('改好后的札记。', ['改好了。'])), stop])
    }
    const out = []
    for await (const c of replyWithCorrection(retrySource, { rejected() {}, save: async (...args) => { notes.push(args) }, accepted() {} })) out.push(c)
    assert.equal(feedbacks.length, 2); assert.equal(feedbacks[0], undefined)
    assert.match(feedbacks[1], /category=unexpected-token/); assert.match(feedbacks[1], /必须是完整 JSON/)
    assert.equal(notes.length, 1); assert.equal(notes[0][0], '改好后的札记。')
    const a = new BlockAssembler(); for (const c of out) a.push(c)
    assert.equal(a.blocks()[0].text, '改好了。')
  })
  await check('two failed repairs reach the cap, still INVALID_REPLY_ENVELOPE, and log attempts=2', async () => {
    let calls = 0; const feedbacks = [], diagnostics = [], rejected = []
    // The field name makes this look like a broken private envelope, so it must never be degraded.
    const retrySource = feedback => { feedbacks.push(feedback); calls++; return source([...text('坏掉的第 ' + calls + ' 次 private_note'), stop]) }
    await assert.rejects(async () => {
      for await (const _ of replyWithCorrection(retrySource, {
        rejected: reason => rejected.push(reason), diagnose: line => diagnostics.push(line), save: async () => { throw Error('must not save') }, accepted() {},
      })) { void _ }
    }, e => e.code === 'INVALID_REPLY_ENVELOPE')
    assert.equal(calls, 3); assert.equal(feedbacks.length, 3); assert.equal(rejected.length, 3)
    assert.ok(diagnostics.some(line => /attempts=2/.test(line)))
    assert.ok(diagnostics.some(line => /categories=unexpected-token,unexpected-token,unexpected-token/.test(line)))
  })
  await check('short retry fails; the final structural repair still delivers', async () => {
    let calls = 0
    const feedbacks = [], notes = [], rejected = [], out = []
    for await (const chunk of replyWithCorrection(feedback => {
      feedbacks.push(feedback); calls++
      const value = calls === 1 ? '第一次是可降级的散文。'
        : calls === 2 ? '第二次坏掉了 {'
        : envelope('改好了。', ['第三次成功。'])
      return source([...text(value), stop])
    }, { rejected: reason => rejected.push(reason), save: async (...args) => { notes.push(args) }, accepted() {} })) out.push(chunk)
    assert.equal(calls, 3); assert.equal(feedbacks.length, 3)
    assert.equal(feedbacks[0], undefined); assert.match(feedbacks[1], /裸 JSON/)
    assert.match(feedbacks[2], /category=unexpected-token/); assert.equal(notes.length, 1)
    assert.equal(rejected.length, 2)
    const assembled = new BlockAssembler(); for (const chunk of out) assembled.push(chunk)
    assert.equal(assembled.blocks()[0].text, '第三次成功。')
  })
  await check('short retry fails; clean prose from the final attempt is delivered', async () => {
    let calls = 0
    const feedbacks = [], notes = [], out = []
    for await (const chunk of replyWithCorrection(feedback => {
      feedbacks.push(feedback); calls++
      const value = calls === 1 ? '第一次是可降级的散文。'
        : calls === 2 ? '第二次坏掉了 {'
        : '第三次是干净的正文。'
      return source([...text(value), stop])
    }, { rejected() {}, save: async (...args) => { notes.push(args) }, accepted() {} })) out.push(chunk)
    assert.equal(calls, 3); assert.equal(feedbacks.length, 3)
    assert.match(feedbacks[2], /category=unexpected-token/); assert.equal(notes.length, 0)
    const assembled = new BlockAssembler(); for (const chunk of out) assembled.push(chunk)
    assert.equal(assembled.blocks()[0].text, '第三次是干净的正文。')
  })
  await check('plain prose without an envelope is delivered after one short repair', async () => {
    const prose = '今晚有点累，但我还是想和你说一声晚安。'
    const feedbacks = [], notes = [], rejected = [], out = []
    for await (const chunk of replyWithCorrection(feedback => {
      feedbacks.push(feedback)
      return source([...text(prose), stop])
    }, { rejected: reason => rejected.push(reason), save: async (...args) => { notes.push(args) }, accepted() {} })) out.push(chunk)
    assert.equal(feedbacks.length, 2); assert.equal(rejected.length, 1)
    assert.match(feedbacks[1], /裸 JSON/); assert.ok(!feedbacks[1].includes(prose))
    assert.equal(notes.length, 0)
    const assembled = new BlockAssembler(); for (const chunk of out) assembled.push(chunk)
    assert.equal(assembled.blocks()[0].text, prose)
  })
  await check('prose that looks like a broken private envelope is never delivered', async () => {
    const secret = 'SYNTHETIC_SECRET_不能公开'
    const body = '我想说 ' + secret + '，但 private_note 这一段不能发出去。'
    let calls = 0, notes = 0; const out = []
    await assert.rejects(async () => {
      for await (const chunk of replyWithCorrection(() => {
        calls++
        return source([...text(body), stop])
      }, { rejected() {}, save: async () => { notes++ }, accepted() {} })) out.push(chunk)
    }, e => e.code === 'INVALID_REPLY_ENVELOPE')
    assert.equal(calls, 3); assert.equal(notes, 0); assert.equal(out.length, 0)
  })
  await check('thinking-only text becomes silent instead of public', async () => {
    let calls = 0, empty, notes = 0
    const out = []
    for await (const chunk of replyWithCorrection(() => {
      calls++
      return source([...text('Thinking Process: synthetic private reasoning'), stop])
    }, { rejected() {}, save: async () => { notes++ }, accepted: value => { empty = value } })) out.push(chunk)
    assert.equal(calls, 2); assert.equal(empty, true); assert.equal(notes, 0)
    assert.equal(out.filter(chunk => chunk.type === 'text-delta').length, 0)
  })
  await check('repair feedback never echoes the rejected private body', async () => {
    const secret = 'SYNTHETIC_SECRET_这一段不能回灌'
    const feedbacks = []; let notes = 0
    const retrySource = feedback => {
      feedbacks.push(feedback)
      return source(feedback === undefined
        ? [...text(JSON.stringify({ private_note: secret, action: 'send', bubbles: [] })), stop]
        : [...text(envelope('重写好了。', ['重写好了。'])), stop])
    }
    for await (const _ of replyWithCorrection(retrySource, { rejected() {}, save: async () => { notes++ }, accepted() {} })) { void _ }
    assert.equal(feedbacks.length, 2); assert.match(feedbacks[1], /category=schema/)
    assert.ok(!feedbacks[1].includes(secret)); assert.ok(!feedbacks[1].includes('SYNTHETIC_SECRET'))
    assert.equal(notes, 1)
  })
  await check('a kin_reply tool call delivers the reply and saves its note without text', async () => {
    const result = await collect([...replyTool(JSON.parse(envelope('工具札记。', ['工具正文。']))), toolStop])
    assert.equal(result.blocks.length, 1); assert.equal(result.blocks[0].text, '工具正文。')
    assert.equal(result.notes.length, 1); assert.equal(result.notes[0][0], '工具札记。')
    assert.equal(result.finish.kind, 'stop'); assert.ok(!JSON.stringify(result.output).includes('private_note'))
  })
  await check('a kin_reply tool call wins over a simultaneous text envelope', async () => {
    const result = await collect([...text(envelope('文本札记。', ['文本正文。'])),
      ...replyTool(JSON.parse(envelope('工具札记。', ['工具正文。'])), 'reply_tool', 1), toolStop])
    assert.equal(result.blocks.length, 1); assert.equal(result.blocks[0].text, '工具正文。')
    assert.equal(result.notes.length, 1); assert.equal(result.notes[0][0], '工具札记。')
  })
  await check('two kin_reply calls are rejected before anything is exposed', async () => {
    let notes = 0; const out = []
    await assert.rejects(async () => {
      for await (const chunk of replyOutput(source([...replyTool(JSON.parse(envelope()), 'reply_a', 0),
        ...replyTool(JSON.parse(envelope()), 'reply_b', 1), toolStop]), { save: async () => { notes++ }, accepted() {} })) out.push(chunk)
    }, e => e.code === 'INVALID_REPLY_ENVELOPE')
    assert.equal(notes, 0); assert.equal(out.length, 0)
  })
  await check('a route that rejects tools retries once without kin_reply and still delivers text', async () => {
    const requests = []; let notes = 0
    const ctx = { kin: { scopeOf: () => ({}), mind: { call: async () => { notes++; return { state: 'saved' } } } }, llm: {
      resolveModelInfo: async (provider, id) => ({ provider, id }), async *stream(request) {
        requests.push(request)
        if (requests.length === 1) { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_TOOL', message: 'tools are not supported by this relay' } } } }
        else { yield* text(envelope('回落成功。', ['回落正文。'])); yield stop }
      },
    } }
    const model = new KinModel(ctx, () => [{ provider: 'test', model: 'no-tools', effort: 'off' }])
    model.replyTargets.set('synthetic', { id: 'note:no-tools:1:1', sessionId: 'synthetic' })
    const out = []
    for await (const chunk of model.stream({ provider: 'kin', model: 'chat', sessionId: 'synthetic', messages: [] })) out.push(chunk)
    assert.equal(requests.length, 2); assert.equal(notes, 1)
    assert.ok(requests[0].tools.some(tool => tool.name === 'kin_reply'))
    assert.ok(!(requests[1].tools ?? []).some(tool => tool.name === 'kin_reply'))
    assert.ok(JSON.stringify(out).includes('回落正文。'))
  })
  await check('a route that rejects every tool retries with the caller tools, then no tools', async () => {
    const requests = []; let notes = 0
    const other = { name: 'other', description: 'another tool', parameters: { type: 'object', properties: {} } }
    const ctx = { kin: { scopeOf: () => ({}), mind: { call: async () => { notes++; return { state: 'saved' } } } }, llm: {
      resolveModelInfo: async (provider, id) => ({ provider, id }), async *stream(request) {
        requests.push(request)
        if (requests.length === 1) { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_TOOL', message: 'tools are not supported by this relay' } } } }
        else if (requests.length === 2) { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TOOLS_NOT_SUPPORTED', message: 'function calling unsupported' } } } }
        else { yield* text(envelope('全回落成功。', ['全回落正文。'])); yield stop }
      },
    } }
    const model = new KinModel(ctx, () => [{ provider: 'test', model: 'no-tools', effort: 'off' }])
    model.replyTargets.set('synthetic', { id: 'note:no-tools:2:1', sessionId: 'synthetic' })
    const out = []
    for await (const chunk of model.stream({ provider: 'kin', model: 'chat', sessionId: 'synthetic', messages: [], tools: [other] })) out.push(chunk)
    assert.equal(requests.length, 3); assert.equal(notes, 1)
    assert.ok(requests[0].tools.some(tool => tool.name === 'kin_reply') && requests[0].tools.some(tool => tool.name === 'other'))
    assert.ok(!(requests[1].tools ?? []).some(tool => tool.name === 'kin_reply') && requests[1].tools.some(tool => tool.name === 'other'))
    assert.deepEqual(requests[2].tools, [])
    assert.ok(JSON.stringify(out).includes('全回落正文。'))
  })
  await check('KIN fails over invalid output before exposure but never regenerates after a storage failure', async () => {
    for (const failSave of [false, true]) {
      const calls = [], saved = new Map(); let writes = 0
      const ambiguous = envelope('合成第一份。', ['合成一。']) + '\n' + envelope('合成第二份。', ['合成二。'])
      const ctx = { kin: { scopeOf: () => ({ channel: 'app', conversation_key: 'synthetic', recipient_person_id: 'synthetic' }), mind: { call: async (action, data) => {
        assert.equal(action, 'private-note-save'); if (failSave) throw Error('storage offline')
        if (!saved.has(data.id)) { saved.set(data.id, data); writes++ } else assert.equal(saved.get(data.id).text, data.text)
        return { state: 'saved' }
      } } }, llm: { resolveModelInfo: async (provider, id) => ({ provider, id }), async *stream(request) {
        calls.push(request.model)
        yield* text(!failSave && request.model === 'bad' ? ambiguous : envelope()); yield stop
      } } }
      const model = new KinModel(ctx, () => [{ provider: 'test', model: failSave ? 'first' : 'bad', effort: 'off' }, { provider: 'test', model: 'good', effort: 'off' }])
      model.replyTargets.set('synthetic', { id: 'note:synthetic:1:1', sessionId: 'synthetic', inputId: 'input-one' })
      const request = { provider: 'kin', model: 'chat', sessionId: 'synthetic', messages: [] }
      const out = []
      if (failSave) {
        await assert.rejects(async () => { for await (const c of model.stream(request)) out.push(c) }, e => e.code === 'REPLY_NOTE_SAVE_FAILED')
        assert.equal(calls.length, 1); assert.equal(out.length, 0); assert.equal(model.last.chat.answered, null)
      } else {
        for await (const c of model.stream(request)) out.push(c)
        assert.deepEqual(calls, ['bad', 'bad', 'bad', 'good']); assert.equal(model.last.chat.answered.model, 'good')
        assert.ok(!JSON.stringify(out).includes('合成第一份'))
        for await (const _ of model.stream(request)) {}
        assert.equal(writes, 1); assert.equal(saved.get('note:synthetic:1:1').input_id, 'input-one')
      }
    }
  })
} finally { rmSync(dir, { recursive: true, force: true }) }
if (failed) process.exitCode = 1
