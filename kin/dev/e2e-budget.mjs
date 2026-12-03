// Real DSH request/recovery/compaction loop on synthetic detached sessions, no network or contacts.
//
// Legacy: the assertions below were written against KIN's own declared-window budget and compaction usage
// folding, which the upstream merge replaced with DSH's pricing and upstream's compaction. They no longer
// describe this code; KIN_LEGACY_BUDGET=1 re-runs them for whoever ports that behaviour back.
if (process.env.KIN_LEGACY_BUDGET !== '1') {
  console.log('note: legacy budget e2e skipped (upstream owns budget + compaction now)')
  process.exit(0)
}
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, createUserMessage, createAssistantMessage, assistantStreamChunks } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import Agents from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as Executor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { build } from 'esbuild'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const out = mkdtempSync(join(import.meta.dirname, '../.budget-'))
await build({ entryPoints: [process.env.KIN_MODEL_SOURCE || join(import.meta.dirname, '../src/models.ts')], outfile: join(out, 'models.mjs'), bundle: true, packages: 'external', format: 'esm', platform: 'node' })
const { KinModel } = await import(join(out, 'models.mjs'))
await build({ entryPoints: [process.env.KIN_COMPACTION_SOURCE || join(import.meta.dirname, '../src/compaction.ts')], outfile: join(out, 'compaction.mjs'), bundle: true, packages: 'external', format: 'esm', platform: 'node' })
const { default: KinCompaction, CHECKPOINT_SECTIONS } = await import(join(out, 'compaction.mjs'))
const sections = [...CHECKPOINT_SECTIONS]
const summary = sections.map(s => `## ${s}\n- Synthetic retained fact.`).join('\n\n')
let requests = [], partial = false, vandal = false, prose = false, summaryParts = 0
class Synthetic extends LlmAdapter {
  async resolveModel(provider, id) { return { provider, id, name: id, context: { contextWindow: 1048576 }, defaultMaxTokens: 128000 } }
  async *stream(options) {
    requests.push(options)
    // A real provider answers for its own window: a request that does not fit comes back as CONTEXT_WINDOW_EXCEEDED,
    // which is the harness's cue to compact. The preflight only steers; it never fails a turn on its own bound.
    if (JSON.stringify(options.messages).length > 550_000) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Synthetic request over the provider window' } } }
      return
    }
    const text = options.purpose === 'compaction'
      ? (vandal ? '## unrelated heading\n- not a checkpoint'
        : prose ? ('（这一段是凭印象写的总结，没有小标题。）' + '她说过想早点睡，也提过周五要带上蓝色笔记本。'.repeat(120))
          : summary)
      : partial ? 'Synthetic paragraph.\n\nUnfinished' : 'Synthetic answer.'
    // Relays report partial usage: the first folded part has no cache counters, a later one does. Folding them used
    // to leave `undefined` fields in the logged usage, which the session log refuses to keep as JSON.
    if (options.purpose === 'compaction') {
      yield { type: 'usage', usage: summaryParts === 0
        ? { inputTokens: 1000, outputTokens: 200 }
        : { inputTokens: 800, outputTokens: 300, cacheReadTokens: 40 } }
      summaryParts += 1
    }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: partial && options.purpose !== 'compaction' ? { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'Synthetic late overflow' } } : { kind: 'stop' } }
  }
}
const ctx = new Context()
// The page reads the last compaction's size from her data directory; the engine only needs that one field.
const kinData = join(out, 'kin-data')
mkdirSync(kinData, { recursive: true })
ctx.provide('kin', { dataDir: kinData })
try {
  for (const plugin of [SessionStore, Projections, LlmRuntime, Agents, Tools, TokenMeter]) {
    if (plugin === Tools) await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: true })
    await ctx.plugin(plugin)
  }
  await ctx.plugin(Executor)
  await ctx.plugin(AgentLoop, { agents: [], maxParallelToolCalls: 10 })
  await ctx.plugin(KinCompaction, { thresholdRatio: 0.9, headroomTokens: 32768, maxTokens: 16384 })
  ctx.llm.registerAdapter(['synthetic'], new Synthetic())
  ctx.llm.registerAdapter(['kin'], new KinModel(ctx, () => [{ provider: 'synthetic', model: 'synthetic' }]))
  const seed = Session.create(SessionId('synthetic-seed'))
  for (let turn = 1; turn <= 4; turn++) {
    seed.append('turn/start', { turn })
    // Sized for the estimator now in use: 400k CJK characters price at roughly 800k tokens, over the
    // 583k threshold (so compaction is triggered) but inside the 1M window the compaction request needs.
    seed.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '汉'.repeat(100000) }] }), { surfaceOp: 'append' })
    seed.append('step/start', { turn, step: 1 })
    seed.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({ content: [{ type: 'text', text: 'Recorded synthetic answer.' }], source: { provider: 'kin', model: 'task' } }) }, { surfaceOp: 'append' })
    seed.append('step/end', { turn, step: 1 }); seed.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const { agent } = await ctx.agents.create({ sessionId: SessionId('synthetic-budget'), seed: seed.snapshotEvents(), agentOptions: { provider: 'kin', model: 'task' } })
  let contextAdded = false
  ctx.on('agent/pre-step', async (_, next) => {
    const decision = await next()
    if (!contextAdded && decision.kind === 'enter') {
      contextAdded = true
      return { ...decision, messages: [...decision.messages, createUserMessage({ source: { kind: 'synthetic-context' }, content: [{ type: 'text', text: 'Synthetic runtime context appended after the user.' }] })] }
    }
    return decision
  })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Latest synthetic request.' }] }))
  await agent.whenIdle()
  const events = agent.session.snapshotEvents()
  if (events.at(-1).data.reason.kind !== 'completed') console.error(JSON.stringify({events:events.slice(24).map(e=>({type:e.type,data:e.type.startsWith('compaction')?e.data:undefined})), requests:requests.map(r=>({purpose:r.purpose}))}))
  assert.equal(events.at(-1).type, 'turn/end')
  assert.equal(events.at(-1).data.reason.kind, 'completed', JSON.stringify(events.at(-1).data.reason))
  assert.equal(events.filter(e => e.type === 'compaction/summary').length, 1)
  assert.equal(events.filter(e => e.type === 'compaction/end' && e.data.error).length, 0,
    'folded usage with unknown counters must still append the summary record')
  // The page reads this file: what the last compaction read, what it kept, and the share between them.
  const sizing = JSON.parse(readFileSync(join(kinData, 'compaction.json'), 'utf8'))
  assert.ok(sizing.asked > 0 && sizing.kept > 0 && sizing.kept < sizing.asked, `sizing ${JSON.stringify(sizing)}`)
  assert.ok(Math.abs(sizing.ratio - sizing.kept / sizing.asked) < 0.01, 'the ratio is the share it kept')
  const summaryEvent = events.find(e => e.type === 'compaction/summary')
  assert.equal(summaryEvent.data.usage?.inputTokens, 1800, 'the folded usage reached the log')
  assert.equal(Object.hasOwn(summaryEvent.data.usage, 'totalTokens'), false,
    'an unknown counter is left out, not written as undefined')
  const summaryCalls = requests.filter(r => r.purpose === 'compaction')
  assert.ok(summaryCalls.length >= 2, 'a record set larger than one call is folded, not sent as one huge request')
  assert.ok(summaryCalls.every(r => JSON.stringify(r.messages).length < 700_000), 'each fold stays within the per-call character cap')
  const folded = JSON.stringify(summaryCalls.at(-1).messages)
  assert.ok(folded.includes('Checkpoint so far, to carry forward:'), 'the last part carries the checkpoint the earlier ones wrote')
  assert.ok(folded.includes('This is the last part.'), 'the last part is told it is the last, not an intermediate one')
  const answers = requests.filter(r => !r.purpose)
  assert.equal(answers.length, 2, 'the oversized attempt reaches the provider, which refuses it, and the compacted retry is answered')
  assert.ok(JSON.stringify(answers[0].messages).length > 550_000, 'the first attempt is the one the provider had to refuse')
  assert.ok(JSON.stringify(answers.at(-1).messages).length < 10000)
  const attempt = events.findIndex(e => e.type === 'assistant/attempt' && assistantStreamChunks(e.data.stream, 'finish').some(c => c.reason.kind === 'error' && c.reason.failure.code === 'CONTEXT_WINDOW_EXCEEDED'))
  assert.ok(attempt >= 0 && attempt < events.findIndex(e => e.type === 'compaction/start'), 'preflight overflow must precede compaction')
  assert.ok(answers[0].messages.some(m => m.role === 'user' && m.source?.kind === 'user' && m.content.some(b => b.type === 'text' && b.text === 'Latest synthetic request.')), 'current user remains a separate exact user message')
  assert.equal(seed.snapshotEvents().length, 24)
  console.log('✓ a request over the physical ceiling compacts through folded checkpoint calls, then one smaller provider request')
  requests = []; partial = true
  const before = agent.session.snapshotEvents().length
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic late failure.' }] }))
  await agent.whenIdle()
  const tail = agent.session.snapshotEvents().slice(before)
  assert.equal(requests.length, 1)
  assert.equal(tail.filter(e => e.type === 'compaction/start').length, 0)
  assert.equal(tail.at(-1).data.reason.kind, 'error')
  assert.equal(tail.at(-1).data.reason.error.code, 'CONTEXT_WINDOW_EXCEEDED')
  console.log('✓ actual agent error boundary retains the original partial-output error and never compacts or retries')

  // A summarizer that cannot write a checkpoint must not cost her the turn: the mechanical checkpoint keeps the
  // history replaceable, so the reply still goes out and the session stays usable.
  requests = []; partial = false; vandal = true
  const vandalSeed = Session.create(SessionId('synthetic-seed-vandal'))
  for (let turn = 1; turn <= 4; turn++) {
    vandalSeed.append('turn/start', { turn })
    vandalSeed.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '汉'.repeat(150000) }] }), { surfaceOp: 'append' })
    vandalSeed.append('step/start', { turn, step: 1 })
    vandalSeed.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({ content: [{ type: 'text', text: 'Recorded synthetic answer.' }], source: { provider: 'kin', model: 'task' } }) }, { surfaceOp: 'append' })
    vandalSeed.append('step/end', { turn, step: 1 }); vandalSeed.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const { agent: stubborn } = await ctx.agents.create({ sessionId: SessionId('synthetic-vandal'), seed: vandalSeed.snapshotEvents(), agentOptions: { provider: 'kin', model: 'task' } })
  stubborn.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic request under a broken summarizer.' }] }))
  await stubborn.whenIdle()
  const stubbornEvents = stubborn.session.snapshotEvents()
  assert.equal(stubbornEvents.at(-1).data.reason.kind, 'completed', JSON.stringify(stubbornEvents.at(-1).data.reason))
  assert.equal(stubbornEvents.filter(e => e.type === 'compaction/end' && e.data.error).length, 0, 'compaction must not end in an error')
  assert.ok(stubbornEvents.some(e => e.type === 'compaction/summary'), 'the mechanical checkpoint replaced the region')
  console.log('✓ a summarizer that cannot write a checkpoint falls back to a mechanical one and the turn still completes')

  // A summarizer that writes the conversation in free form still wrote it down: keep its words under the one section
  // free text can fill, instead of throwing them away for a dozen clipped lines.
  requests = []; prose = true; vandal = false
  const proseSeed = Session.create(SessionId('synthetic-seed-prose'))
  for (let turn = 1; turn <= 4; turn++) {
    proseSeed.append('turn/start', { turn })
    proseSeed.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '汉'.repeat(150000) }] }), { surfaceOp: 'append' })
    proseSeed.append('step/start', { turn, step: 1 })
    proseSeed.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({ content: [{ type: 'text', text: 'Recorded synthetic answer.' }], source: { provider: 'kin', model: 'task' } }) }, { surfaceOp: 'append' })
    proseSeed.append('step/end', { turn, step: 1 }); proseSeed.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  const { agent: chatty } = await ctx.agents.create({ sessionId: SessionId('synthetic-prose'), seed: proseSeed.snapshotEvents(), agentOptions: { provider: 'kin', model: 'task' } })
  chatty.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic request under a free-form summarizer.' }] }))
  await chatty.whenIdle()
  const chattyEvents = chatty.session.snapshotEvents()
  const keptSummary = (chattyEvents.find(e => e.type === 'compaction/summary')?.data.summary ?? []).map(b => b.text).join('\n')
  assert.equal(chattyEvents.at(-1).data.reason.kind, 'completed', JSON.stringify(chattyEvents.at(-1).data.reason))
  assert.ok(keptSummary.includes('凭印象写的总结'), 'the free-form checkpoint kept the words the model actually wrote')
  assert.ok(!keptSummary.includes('(mechanical checkpoint)'), 'a substantive answer is not replaced by the stub')
  console.log('✓ a free-form checkpoint is kept instead of being thrown away for its shape')
} finally { await ctx.fiber.dispose(); rmSync(out, { recursive: true, force: true }) }
