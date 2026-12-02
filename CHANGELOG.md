## 2026-12-02 — QQ, the official bot channel, where her voice is a voice bubble

- `src/channels/qq.ts`: the official bot API — `AppID`/`AppSecret` for a two-hour token, the WebSocket gateway with heartbeat and resume, inbound `C2C_MESSAGE_CREATE` (text, images, files, and voice: QQ hands over a WAV and its own transcript), and outbound messages. What she says answers the message that came in for as long as the platform allows (60 minutes, four replies); outside that window it goes as an active message, which the person can switch off in QQ.
- Her voice goes up as the platform's own 语音 (`file_type` 3) and out as rich media (`msg_type` 7): the client draws a voice bubble, not a file. Five megabytes go inline; a bigger file is refused with its size rather than silently dropped.
- `Transport.combine`: four passive replies per message is the whole budget, so a batch of her bubbles is joined into one message. Only what is written in one batch is joined — a part already sent stays as it was sent.
- `src/channels/index.ts`: a `qq` account from `channels.json` or `KIN_QQ_APP_ID`/`KIN_QQ_APP_SECRET`, opened at boot beside WeChat and Feishu, with `POST /api/kin/channels/qq` and its own row in the channel view (no secret on the page).
- `dev/fake-platforms.mjs` gains `fakeQQ` (token, gateway, uploads, sends) and `dev/e2e-channels.mjs` five checks: the intent and token of the connection, a text and a voice arriving once with their transcript and WAV, the reply sequence per incoming message, the voice uploaded as type 3 and sent as rich media, and a file nobody asked for refused.

## 2026-12-02 — Her voice reaches WeChat as a file the phone will play

- `src/channels/wechat.ts` sends a voice part as an MP3 named for the day (`语音-1206-1715.mp3`) through `mp3Of` in `src/channels/voice.ts`. A native voice item is accepted by iLink and then never shown on the other side (Tencent/openclaw-weixin#215, reproduced on the owner's own account with `media_type=4`, `encode_type=6`, SILK, 24 kHz), so one is never sent; if ffmpeg cannot convert, the original file goes as before and the reason lands in the deployment log.
- `src/channels/index.ts` unpacks a SILK voice with `silk-wasm` into WAV before hearing. WeChat's own voice is SILK, which no ffmpeg decoder reads, so the ASR fallback could only ever fail; a voice WeChat did not transcribe is now heard. The wasm is loaded only when such a voice arrives.
- e2e asserts the sent voice is a file item (never a voice item) and that `isSilk` tells a SILK header from Ogg and PNG.

## 2026-12-01 — A missed review costs minutes, not twelve

- `dev/scenario-contact.mjs` sends every `until()` budget through one `budget()`: at most two real minutes, never longer than the wait it replaces. The review that decides she reaches out runs on Core's clock, which takes no `pace`, so those waits were pure wall-clock headroom — four and eight minutes of it, and a missed review burned all twelve.
- Nothing uncertain is not something to wait for: when no unknown delivery was seen, the reconciliation wait is skipped rather than spent on an id that never existed.
- `dev/e2e-contact.mjs` passes its `PACE` to the scenario and bounds its own deadline the same way. A run that misses the friend's review now ends in about three minutes instead of fourteen; the happy path takes two.

## 2026-12-01 — Her bubbles land one after another

- `src/contact/deliveries.ts` sends a delivery's text parts with a 700 ms breath between them, so a reply she wrote as several bubbles reaches the other person as several messages instead of one burst of notifications in the same second. Her own page (`transport: 'app'`) is not paced.
- The rhythm belongs to the delivery, not to one `run()`: the streaming path extends a finished paragraph and sends it on its own run, and the breath is measured from when her last words actually went out — so a paragraph that already took the writing a while waits for nothing, and one that arrives hot on the heels of the previous still does.
- Waiting is shared out over the parts still to go and capped at 3 s of waiting per delivery (send time not counted), so a long message keeps an even ~500 ms rhythm instead of four breaths and a burst at the end.
- The wait goes through `host.ms`, so a dev host can compress it; the e2e suites run at her real pace and are a few seconds slower. A delivery withdrawn during a breath closes with what already went; a conversation that says stop leaves the rest for the next minute; a breath that cannot be taken is logged and ends this round rather than surfacing as an error.
- `dev/check-stop.mjs` covers the gap, the cross-run shape (one paragraph per run), the bound and its even sharing, the unpaced page, the withdrawal, the stop, a breath that cannot be taken, and a restart that does not wait again; its host stub gains the `file`/`config` fields the current `Conversations` reads (the check had stopped running).

## 2026-11-30 — Only a real runaway is throttled

- `src/pressure.ts` reads the unit's own cgroup every minute and lowers her background model capacity to one lane at 90% of the ceiling, restoring the value from `mind-config.json` at 70%. The bands sit that far apart so a busy afternoon is not mistaken for a leak, and a cgroup that cannot be read changes nothing.
- A throttle is recorded as a `pressure-throttle` degradation, so her page says why her background work slowed instead of leaving it to be guessed.
- `dev/e2e-pressure.mjs` drives a synthetic cgroup through 50 / 95 / 80 / 50% and checks the lane count, the hysteresis between the bands and the recorded row.

## 2026-11-30 — A compaction failure cannot cost her a turn

- Compaction falls back to a mechanical checkpoint built from the records themselves when the summarizer answers twice without a usable checkpoint or its stream errors: the region is still replaced, the retried request goes out, and the reason stays in the deployment log instead of the conversation.
- Keep the physical-ceiling refusal as the signal that asks the host to compact — trimming the transcript instead would answer from silently shortened history and stop compaction from ever firing — now that compaction always lands, the turn is retried on a smaller history and the owner sees a reply.
- A chat turn whose reply boundary is not ready answers as plain text instead of throwing `REPLY_CONTEXT_MISSING`.
- `catchStrayRejections` writes an unhandled rejection to the deployment log rather than letting Node end the process every other session shares; a state file that cannot be parsed starts from its default with a warning; a channel that fails to open is logged instead of left as a stray promise.
- Cover the broken-summarizer path in `dev/e2e-budget.mjs`: the turn completes and the compaction ends without an error.

## 2026-11-30 — Bound a request's cost instead of tokenizing it

- Replace the cl100k count with a character-class upper bound (two tokens per CJK character, one per three ASCII letters/digits/whitespace, one per punctuation or other character, plus per-message and per-image allowances). The guard only needs a bound, and the bound is O(n): the same 660k-character request now costs milliseconds instead of 9.5 seconds, and repeated characters — which cost js-tiktoken 22 seconds per 4096-character chunk — cost nothing extra.
- `js-tiktoken` leaves the runtime path (it stays in `dev/e2e-models.mjs` as the reference the bound is asserted against): on this install it was slow *and* three times off the provider's own count.
- Cover the bound with a case that asserts it is never below a real cl100k count on Chinese, English, code and mixed samples, and that 600k characters stay under 2 seconds.

## 2026-11-30 — Price the window DSH can actually compact, and poll her page less

- Clamp the declared reservation to `declaredWindow - HEADROOM_TOKENS - RETAIN_TOKENS - 1` and give `inputBudget` a floor (`MIN_DECLARED_WINDOW`, 180,769): `dsh-compaction-basic` refuses a target whose window minus reservation minus headroom is not above the retained tail, and a refused target can never compact — with the old clamp every window from 160,768 to 180,768 sat in that dead band.
- Skip only routes that are known to be too small: a route whose facts cannot be resolved is still tried and its reason still shows (covered by `dev/e2e-world.mjs`), each route's ceiling uses the output its own adapter would actually send, and a refused turn records the route and its input room in `last` so her page can say why.
- Report the window DSH really uses on the settings page — the declared window and `min(0.9 × window, window − reserve − headroom)` — instead of the raw configured number.
- Size each folded summarize part by `SUMMARY_CHARS` minus the checkpoint carried into it, count the usage of a rejected attempt too, include the rejected output in the repair turn, tell the last part of a fold that it is the last, and fail loudly on an empty record set.
- Take `plans` (37 KB of her autonomous plans) off the state the page polls: `/api/kin/plans` serves the 小世界 tab; `home` and `Work` poll every 60s, and `useApi` answers one refresh for the focus/visibility pair that lands together — only when the read actually landed for that route.

## 2026-11-30 — Let DSH price the context; fold a checkpoint instead of losing the turn

- Declare the deployment's input budget to DSH (`inputBudget`, default 648,000; a smaller physical window still wins) and let DSH's token meter — provider-reported usage, not a local BPE count — trigger compaction at its own ratio; the adapter's preflight drops to a physical floor that skips only the routes that cannot hold the request. KIN no longer asks for a compression DSH has decided is not due.
- Count only what an adapter puts on the wire in `estimateRequestTokens`: content blocks, the system prompt and the tool schemas. Message `source` (which carries its own copy of a snapshot's text under `sections`) and `toolHistory` never leave this process, and pricing them turned a measured 93k-token turn into a 605,679-token refusal.
- Fold a checkpoint: records are batched at 500k characters and each batch carries the checkpoint so far, so a long history still compacts in one summary; a rejected checkpoint leaves the model's own words in the deployment log and gets one repair turn before recovery gives up.
- Update the budget case in `kin/dev/e2e-models.mjs` (declared window, provenance ignored, physical ceiling) and the fold assertions in `kin/dev/e2e-budget.mjs`.

## 2026-11-30 — Keep her name beside the persona

- Read her name from `<dataDir>/identity.json` (default `KIN`) and fill `{{name}}` in the persona at read time, so renaming her leaves the owner's text untouched; `POST /api/kin/identity` validates one to twenty-four characters and resyncs Core's copy at once.
- Show the name in the page header, the composer's placeholder and labels, desktop notifications, and a new desktop conversation's title; the settings page gets a "她叫什么" card above the persona editor, which keeps the raw text so `{{name}}` survives a save.
- Cover the route, the filled home payload and the raw editor text in `kin/dev/e2e-page.mjs` (14 checks).

## 2026-11-29 — Count every uncharged wait as a wait in the daily review

- Treat any attempt that ended `failed` uncharged and named a `waiting_reason` as `waiting` in the twice-daily review count, not only the foreground-yield code: a queue parked on background capacity, a pending compression or a preparation conflict spent no model call. The "this day she did not finish one review" alarm now needs a charged failure or a quarantine.
- Extend `kin/dev/e2e-review-health.mjs` with seven background-capacity waits beside a charged failure: the waits stay waiting, the failure still raises the alarm.
- Add `docs/METRICS.md` (how the 28 dimensions, drives, energy and rhythm are written and read) and `docs/HANDOFF.md` (failure taxonomy, what this release changed, what is next, and what is deliberately not being done).

## 2026-11-29 — Strip stray tool-call markup from reply text

- Remove leaked `<｜DSML｜ invoke>` / `calls` / `parameter` shell fragments from every bubble before projection; full/half-width bars, stray spaces and marker-only lines are handled, while prose beside a marker stays.
- Drop a bubble that is only markup; if no bubble remains, treat the reply as silent instead of the plain-text fallback, and log `event=tool-markup-stripped` with length and count only.
- Cover whole-shell silence, inline-marker prose, and the no-fallback path in `kin/dev/e2e-reply-output.mjs`.

## 2026-11-29 — Rebase the three energy presets on heavy use

- Retune 轻度 / 中等 / 耐熬 to 1.0/3.2/4.8/1.6/1.6/1.5/3.0/12.0, 0.6/2.0/3.0/1.0/1.0/2.0/4.0/16.0 and 0.25/1.0/1.5/0.5/0.5/3.0/6.0/24.0 (reply / explore / work / contact / play / recovery / settling / rest).
- Space consumption by multiplier instead of decimal points: 轻度 ÷1.25, 中等 ÷2, 耐熬 ÷4; 说话 drops further (1.5 ÷1.5 / ÷2.5 / ÷6 = 1.0 / 0.6 / 0.25) because chatting is the home ground and work should cost. A full 100 is about 400 replies on 耐熬 and 166 on 中等 — enough for the out-of-conversation-budget case.
- Move the three tables to literal values in one place, use a 0.05 input step that still accommodates 0.25, and update the three preset assertions in `kin/dev/e2e-energy.mjs`.

## 2026-11-29 — Give energy eight dials on the settings page

- Add `GET/POST /api/kin/energy`: read the five action costs, three recovery rates, `config_version` and her current energy; validate each dial on write (costs 0.1–10, recovery 0.1–30), write through `energy-configure` into `mind_energy_state` with `config_version` moving only on a real change, and return the resulting values.
- Add an Energy card under 她自己 with 轻度 / 中等 / 耐熬 presets scaled from the original defaults (轻度 −20%/+20%, 中等 −45%/+70%, 耐熬 −60%/+100%), eight number inputs (0.005 step so 0.825 stays exact), and an in-place 已生效 after save; reuse the existing card, switch-row, button, hint and error styles, and show the current value only once.
- Add `kin/dev/e2e-energy.mjs` for defaults, the three exact preset tables, round-trip, version stability, and rejected invalid, missing or unknown dials.

## 2026-11-29 — Give a failed short reply repair its final structural attempt

- After a deliverable plain-prose first attempt and a still-undeliverable short retry, run the bounded final structural repair instead of throwing `INVALID_REPLY_ENVELOPE`; allow clean prose from that third attempt to degrade like the second, so a transient model miss no longer loses the turn.
- Cover both third-attempt success and third-attempt prose fallback in `kin/dev/e2e-reply-output.mjs`.

## 2026-11-29 — Embed a record in windows the model accepts, and report a parked queue

- Cut a record longer than the embedding window into overlapping 4,800-character windows (sentence-end preferred, 24-window cap), send at most eight inputs / 16k characters per request, and pool a record's window vectors into its single vector-table row so `merge_insert`/purge keep working per record.
- When the endpoint refuses a batch, retry its inputs one at a time; a still-refused window is skipped and counted (`embedding_chunk_failed`, `embedding_truncated`, `embedding_batch_split`, `embedding_inputs_cut`) while the rest of the record still gets a vector. A query is cut to 1,000 characters, never pooled. Provider HTTP errors keep the endpoint's response text in the job error, and a remote embedding gets one retry on 429/5xx or a dropped connection.
- Count `waiting_config` embed jobs and their age in `operational_status.liveness`; `embeddings-stalled` now errors on a backlog older than half an hour only when no job completed in the last hour, or when jobs are parked on missing configuration/dependencies, and its detail names the backlog, the parked count, the last success and the 24-hour failures.
- Lower the recall-admission embedding batch from 16 to 8, add `core/tests/business/test_embedding_windows.py` and `kin/dev/e2e-embed-health.mjs`, and install the `vector` extra (`lancedb`, `numpy`, `pyarrow`) in the core venv.

## 2026-11-29 — Deliver replies through a `kin_reply` tool call with text-envelope fallback

- Offer a `kin_reply` tool (`private_note`, `action`, `bubbles`) on reply turns; a valid tool call wins over simultaneous text, is validated with the same strict budget/schema checks, and is removed from projected output so it cannot surface as a tool result.
- Keep the existing text-envelope parser and bounded repair as the fallback when no tool call arrives; two `kin_reply` calls reject before exposing anything, and `action=silent` still saves the note without sending.
- Probe provider tool support on the first rejection: retry once without `kin_reply` (keeping caller tools), then once as plain text with no tool definitions; `KIN_REPLY_TOOL=0` disables the tool from the start. Cover the tool, text-precedence, duplicate-call, single- and all-tools fallback paths in `kin/dev/e2e-reply-output.mjs`.
- Add the optional `hy4-flash-free` OpenCode Go entry (1M context, 65k output, `reasoning` wire field, zero cost) in the DSH profile and cover its `x-opencode-session` route in `kin/dev/e2e-models.mjs`.

## 2026-11-28 — Let recall admission use a remote OpenAI-compatible embedding and reranker

- Allow `recall_admission` to embed and rerank through a remote `embedding` role (`local_embedding: false`): the reply-path gates no longer refuse a non-local role, query/document instructions stay a local-service contract, and a remote reranker names its model with the new `ModelRole.rerank_model`.
- Add `ModelRole.api_key_file` and read the bearer from that file on every request (validated when the role resolves), so a rotatable key file can hold the credential instead of a process environment variable.
- Retry a remote embedding once on 429/5xx and dropped connections (idempotent, still bounded by the recall deadline); other remote roles keep their single attempt and job-level backoff.
- Cover a configured remote role being asked, a missing credential file and a remote reranker model/key file in `core/tests/business/test_recall_admission.py`.

## 2026-11-28 — Recover a unique reply envelope from fences, narration and split text blocks

- Parse a reply envelope strictly first, then accept exactly one distinct schema-valid envelope recovered from a single code fence, a balanced `{...}` object, or one of multiple text blocks; two different valid envelopes still reject as `INVALID_REPLY_ENVELOPE`.
- Log a body-free failure shape (syntax category and position when V8 provides it, text length, first/last character, text block count and candidate count) through the existing `kin` plugin log in `kin/src/reply-output.ts` and `kin/src/models.ts`.
- Keep all field, bubble and `action` checks unchanged; add regression cases for fenced/narrated/split-block recovery, multi-block ambiguity and shape-only logging in `kin/dev/e2e-reply-output.mjs`.

## 2026-11-20 — Fast read projections, background task handoff, idle compaction, DeepSeek voice, and desktop UI upgrade

- Add lightweight `settings` and `page` `read` projections in `core/src/kin_mind/host.py`, LRU caching (`maxsize=2048`) around `jieba` search tokenization in `eventmem.core.db`, and dual resident Core IPC pipes (`mainPipe` + `fastPipe`, 45 s default deadline, `gateInit` startup synchronization, and pre-worker dimension loading in `kin/src/mind.ts`, `kin/src/heartbeat.ts`, `kin/src/index.ts`, and `kin/src/steward/work.ts`).
- Cache DSH `modelCatalog()` with a 5-minute stale-while-revalidate window and startup warm-up, cache gathered calendar snapshots briefly, decouple desktop session creation into `GET/POST /api/kin/chat`, add client SWR caching (`useApi`) with shimmer skeletons, and replace SVG `feTurbulence` atmosphere filters with GPU-composited radial gradients.
- Offload non-folder multi-step research, web, and synthesis work from foreground `kin/chat` turns to isolated background `kin/task` runs via `kin_background` (`kin/src/steward/work.ts` + `steward/preset.ts`), concluding the foreground turn immediately when visible reply bubbles accompany a background/delegated handoff and delivering completion follow-ups automatically; lower channel burst coalescing wait (`BURST_MS`) to 3 s.
- Preserve the 648,000-token active input budget while adding automatic idle background compaction on `kin/task` after 1 hour of session inactivity above 256,000 tokens (`kin/src/compaction.ts`, `model-budget.ts`, `cordis.patch.yml`); fix canonical `CHAT_TOOLS` ordering in `core/src/kin_mind/chat_tools.py` and deduplicate unchanged per-session `here`/`elsewhere`/standing/mood snapshots in `kin/src/preset.ts` and `kin/src/render.ts`.
- Tighten `core/src/kin_mind/appraisal.py` so background reviews evaluate new partner evidence rather than self-auditing Kin's already-sent replies/deliveries for missing citations or generating unsolicited retraction desires/concerns.
- Integrate DeepSeek Cloud TTS (`/v1/tools/tts`) and ASR (`/v1/tools/asr`) in `kin/src/channels/voice.ts` and `kin/src/channels/index.ts` (with `ffmpeg` transcoding and `POST /api/kin/speak`), plus channel voice selection/preview and hands-free bidirectional voice companion mode in Chat.
- Upgrade the desktop UI and companion views: Markdown `<RichText />` bubbles, custom sakura `<VoiceBubble />` audio player, collapsible tool-step cards, hover timestamps, scroll-to-bottom pill, interactive mood gauges with baseline deltas and `"和她说说"` prompts, active vs collapsible easing concerns, 4-tab segmented Settings with `"她眼中的自己"` (`GET /api/kin/traits`, `POST /api/kin/traits/revoke`), `"她的手作匣"` (`GET /api/kin/creations`, `/api/kin/creations/file`), unlocked letter re-reading (`POST /api/kin/letters/read`), and cross-channel `GET /api/kin/elsewhere` recaps.
- Add periodic and manual self-portrait trait consolidation (`traits-consolidate` in `core/src/kin_mind/traits.py` and `host.py` with owner-instruction protection, erasure-lineage union, `POST /api/kin/traits/consolidate`, and collapsible `"她眼中的自己"` UI in `kin/src/client/Settings.tsx`), trigger immediate proactive contact delivery right after Wander/review integration (`kin/src/heartbeat.ts`), add `"和她聊聊"` Wander buttons (`kin/src/client/World.tsx`), sync `kin/package-lock.json`, and update `README.md` / `kin/README.md`.
- Upgrade recall to a two-stage local hybrid pipeline: add batched query-instructed embedding (`batch_size=16`, `QUERY_INSTRUCTION`) plus local `Qwen/Qwen3-Reranker-0.6B` cross-encoder reranking (`POST /v1/rerank`) in `eventmem.core.local_embedding`, wire `light`-mode vector+FTS5 hybrid search and Stage-2 precision gating (`recall_reranker`, `recall_admission` / `"记忆精准把关"` UI switch) into `core/src/kin_mind/recall_admission.py` and `context.py` while keeping standing affect/traits ahead of recalled items, stabilize per-item `concern`/`desire`/`self-traits` revisions and de-crowd unpinned `ContinuityManifest`/`activities` entries, add phatic-turn recall skip + 2-turn follow-up query expansion + bounded chat/proactive budgets (`1800`/`2200`) in `kin/src/preset.ts` and `contact/draft.ts`, and auto-build LanceDB `IVF_HNSW_SQ` indexes in `eventmem.core.vectors.optimize_all`.

## 2026-11-20 — Adapt `dsh-kin` to DeepSeek Harness `0.2.2-rc.5`

- Bump `@deepseek-ai/dsh*` peer/dev dependencies and baseline docs from `0.2.2-rc.1` to `0.2.2-rc.5`, and add `@deepseek-ai/dsh-agent-team`, `@deepseek-ai/dsh-session-projection`, and `@deepseek-ai/dsh-subagent` declarations.
- Replace legacy `LlmError` three-argument calls with `LlmError.fromFailure` in `kin/src/compaction.ts`, `kin/src/models.ts`, and `kin/src/reply-output.ts`.
- Update `kin/src/steward/helpers.ts` to pass flattened `SubagentActivationSpec` options to `ctx.subagents.startActivation`.
- Migrate `kin/src/steward/work.ts` and `kin/cordis.patch.yml` from `@deepseek-ai/dsh-experimental-agent-team` / `-tool-agent-team` to graduated `@deepseek-ai/dsh-agent-team` / `@deepseek-ai/dsh-tool-agent-team`, enabling teams explicitly with `setEnabled(agent, true)` and reading team rosters from the Lead session's `subagentCatalog` projection.
- Update the scripted E2E mock helpers in `kin/dev/scenario-contact.mjs` and `kin/dev/scenario-memory.mjs` to skip `<system-reminder>` runtime-context messages introduced in `0.2.2-rc.5`.

## 2026-11-19 — Soften self-auditing prompts, surface owner intimacy style and relax outreach cooldowns

- Soften background appraisal, trait, private-note, diary, dream and creation review prompts in Core so empathetic associations and playful reflections are no longer self-interrogated as factual fabrications unless an explicit factual correction arrives; prevent defensive self-censorship lessons from being saved as recurring traits.
- Surface explicit `affectionate-direct` `interaction_style` guidance and bolder intimacy wording exclusively in `小光` private `moment.current()` and `contact/draft.ts` owner-private prompts while keeping all non-owner and group contexts free of intimacy cues.
- Decouple the proactive `minGapMinutes` cooldown from ordinary chat replies (keeping a capped 5-minute buffer after normal replies while retaining the full gap between outreach sends), widen `People.tsx` outreach presets (`maxPerDay` up to 20, `minGapMinutes` from 15m), relax `private_note` wording, and remove the offline restriction from autonomous `create` briefs.

## 2026-11-19 — Require workspace files for creation steps and report empty artifacts clearly

- Clarify in `PlanStep`, play guidance and the creator brief/schema that `create` steps always write at least one non-empty file inside their isolated workspace, even for plain-text sketches or notes.
- Report `empty-artifacts` instead of a generic `invalid-result-shape` when a completed creator run returns an empty `artifacts` list.

## 2026-11-18 — Audit fixes across memory, channels, health and prompt tone

- Chunk SQLite `IN` queries in `reinforcement.strengths()` so daily temperature runs scale past 32,766 records; surface `last_temperature_run` and unrecovered background job failures in lifecycle health checks.
- Verify speaker identity in `owner_statement()`, propagate source metadata across trait citations, strip adult-intimacy fields outside `owner_private()` in `read_affective_state`, scope `choose_reply` / `defer` to the active companion, and keep uncoded `Missing` targets visible to repair turns while dropping classified block items.
- Link memory corrections for forward deletion cascade, reject tombstoned inputs and hide internal provenance in private notes, normalize `owner` / `person:person_a` in `ShareLedger` coverage, scope reservation cancellation by recipient, re-arm updated `needs-review` action events, and lock `prompts.json` writes.
- Make plugin JSON state writes atomic, apply `modelOutput` filtering and chunk-idle deadlines on native streams, retain completed foreign tool exchanges across reasoning blocks, bound small-window compaction reserves, reject malformed non-empty tool JSON, dedupe same-day proactive openings across all accepted deliveries, preserve `unknown` delivery state on pre-send retry errors, isolate helper steward sessions and block `dataDir` overlap in `delegate()`, and restore failed chat drafts in the desktop UI.
- Naturalize internal Chinese system/section prompts and tool descriptions (`小光` / `Kin`) while preserving existing behavioral contracts and owner-authored persona files.

## 2026-11-18 — Continue a conversation across channels and report attachment delivery accurately

- Bring the same person's other-channel public dialogue, dated proactive receipts and their source references into a chat turn. Proactive drafts read the recipient’s recent dialogue across channels and skip an already accepted opening on a new draft before the next reply that day.
- Carry file paths and delivery results into conversation lookup, including native tool attachments. A file can be sent to a bound contact and channel. Detect extensionless image files from their bytes.
- Return attachment refusals as tool errors and identify the failed attachment in the owner notice. On macOS, a specific WeChat CDN interruption can fall back to a labeled JPEG preview. Explicit original requests retain their original bytes.

## 2026-11-16 — Summarize saved experiences without mandatory evidence

- When usable record links are absent, keep the saved event description or title as its digest instead of failing or excluding the event. No evidence IDs are invented and ordinary sourced summaries are unchanged.
- Recover the seven historical digest failures from their existing event content.

## 2026-11-12 — Give short chat requests a full minute to start

- Increase chat routes with a fallback from 30 to 60 seconds for their first real token. Thinking still counts as progress; empty stream headers do not. Keep the task/single-route timeout, configured 300-second long-input patience, cancellation and fallback order unchanged.
- Cover the 59,999/60,000 ms boundary, reasoning progress, explicit errors and fallback using the actual KIN adapter with a controlled clock.
- Isolate the heartbeat appraisal fixture from concurrent backfill consuming the same sources first; retain the mood-change and committed-appraisal assertions without changing runtime scheduling.

## 2026-11-12 — Separate private mood notes from public replies

- Restore the explicit conversation envelope: `private_note`, `action`, and object-valued `bubbles`. Every public reply requires a first-person mood note; only validated bubble text reaches public streaming, history and channels.
- Buffer the complete model step through successful termination and confirmed private-note persistence. Reject malformed, partial or failed responses before releasing text or tools. Preserve native reasoning and tool replay separately; keep pure tool turns and parallel/multi-step tools intact.
- Feed a safe validation error back to the same route once before fallback, without exposing rejected text or replaying completed tools. Storage failures and cancellation do not regenerate output. Use stable note identities for idempotent persistence.
- Append each saved mood note to the next model step once as private role context, retaining original text and native conversation prefixes. Durable note ids prevent duplicate injection after restart or compaction, and source deletion removes the derived context.
- Validate all Core bridge tool arguments against their declared JSON Schema before dispatch, including mixed unions and nested constraints, without coercion or changing open-object contracts. Existing native tool result/error and media handling remain in place.
- This is a local validation boundary. The current DSH adapter does not enable server-side JSON-schema generation. Historical data and persona are not rewritten.
- Wait for the host outing page to publish completion in the steward integration check; Core committing a result does not imply the asynchronous host has finished. Preserve the business assertions and cover the race with an optional delayed result fixture.
- Stabilize the heartbeat integration fixture by freezing background review during foreground setup, then thawing through the real API and waiting for a committed interaction appraisal. Keep the mood-decrease assertion and expose transaction diagnostics; cover slow completion with optional synthetic model latency.

## 2026-11-11 — Native relay migration and long-input patience

- Use the replacement relay's supported protocols: native Anthropic Messages for Claude and Chat Completions for Gemini. Preserve completed prior-protocol history and native tool replay; no local proxy or fabricated signatures are required.
- Allow a configured route to wait up to five minutes for its first token when the complete request estimate reaches 128,000 tokens. Short requests retain their existing deadlines; cancellation and failure recovery remain unchanged. Persist and display the route setting.
- Keep the 648,000-token KIN input budget and 583,200-token compaction threshold. Retire the former relay's tool-input restriction only on the replacement route after independent long-input/tool-result checks.

## 2026-11-11 — Complete request budgets and safe error recovery

- Set KIN's input budget to 648,000 tokens with a 90% preflight threshold, separately reserving actual output capacity. Count complete requests with a bounded BPE estimate, including tool schemas, results and expanded files; preserve per-route output reservations.
- Preserve the current turn verbatim during overflow compaction. Never compact or regenerate after visible output or a completed tool call, including delivery receipts still in flight. Keep terminal failures visible.
- Require useful text and a successful terminal event for model connectivity checks. Normalize nullable Gemini unions without dropping valid alternatives.
- Support explicitly configured relay limits for tool-bearing input. Skip incompatible long requests before generation and show the limitation in settings; other routes retain their own capacities.
- Added regressions through the real agent/compaction loop, persisted channel receipts, settings and provider wire adapters. The previously reported Gemini schema rejection was not reproduced by current live probes; both original and normalized schemas completed the tool call.

## 2026-11-11 — Model replay and background health recovery

- Chat fallback waits 30 seconds for the first real token, including reasoning and hidden relay reasoning; empty stream headers do not count. Explicit errors remain distinguishable from a first-token timeout.
- Claude requests project full dialogue and tool results without incompatible Responses replay state, including state returned by the same Claude relay. Stored history and native replay for other routes remain intact.
- Resident Core requests receive an execution deadline only when dispatched, avoiding queue-induced timeout cascades; uncertain or interrupted writes are never replayed automatically.
- Successful idle polls clear stale background failure streaks, while per-contact review outcomes reach heartbeat health instead of being discarded.

# Changelog


## 2026-11-11

- A shared timed concern now wakes one durable appraisal across recipient checks instead of creating a separate event per recipient.
- Appraisals validate operational state at commit and rebuild their judgment after shared wishes or concerns change. Direct subjective feelings remain freely editable.
- KIN compaction uses an isolated cumulative-summary task, with no executable conversation or tools, and rejects conversational, incomplete, empty or truncated output before replacing context.
- Added regression coverage for cross-recipient timer identity, concurrent stale proposals, retry behavior, checkpoint validation and retained history.

## 2026-11-10 — Repair contact limits, diary browsing and model fallback

- Show the actual daily contact cap and per-recipient host availability in reviews and linked plan execution. Pre-draft holds persist as host facts, not fabricated delivery attempts or Kin decisions; clearing a hold leaves her plan intact.
- Distinguish diary loading, errors and an empty diary, report the full count, and load older pages with retry and duplicate-click protection. Keep technical outing reports and file locations behind an expandable detail view.
- Adapt nullable Gemini relay schemas and pair Claude relay tool-call/result IDs at the request boundary. Preserve native replay metadata; completed foreign tool-only exchanges remain explicit historical records when DeepSeek thinking cannot replay them directly. Do not fabricate thinking, change effort, or edit durable history.
- Verification: Core coverage 1418 passed / 1 skipped; 10 Node checks; 124 integration checks across ten suites; rendered browser regressions, type checking, build and targeted scripts passed. Synthetic real-provider tool round trips passed for Gemini, Claude and DeepSeek. No test messages were sent to real contacts.

## 2026-11-10 — Validate and release the reviewed runtime

- Keep the channel integration checks aligned with per-conversation ordering while retaining exact message counts, uniqueness and attachment checks. Supply the optional service lookup in the review-health host fixture.
- Release validation: Core 1415 passed / 1 skipped, 10 Node checks, 113 integration checks across nine suites, 11 targeted checks, type checking and build passed. Four Core checks blocked by the local sandbox passed when rerun with loopback access; two integration fixtures were corrected and their suites rerun.
- An isolated snapshot of the running installation's actual memory, persona and model configuration passed native recall/chat checks and structured tool calls through all four configured model routes. Private data and credentials remain outside version control. No test messages were sent to contacts.
- Preserve the installation's existing provider definitions and runtime data; clean-export placeholder endpoints are not deployment configuration. A 32K context with 16K output and 16K compaction headroom still needs a smaller output reservation or a different chat model.

## 2026-11-10 — Fixes from an independent review

- A helper's approval answered in chat is the one the owner was told about, by its number: one already decided or stopped is never answered as another.
- A platform arrival is kept as it came until her mind has taken it in, and tried again each minute for a day: a failed intake no longer loses a message the platform will not send twice.
- Paragraphs sent as she wrote: a message written again takes back whatever of the old attempt had not gone, so nothing of it follows the final reply; only words a platform accepted are told to her as said; after a restart, a half that went out is told to her once.
- Taking back a wait someone asked for releases the relays held for it at the next minute: the wait is read when a relay might go, not stored on it.
- A held reply goes back to its conversation before its wish is settled, and stays held while the conversation cannot be reached.
- Messages held to be answered with the next one are kept per conversation.
- A resident Core process that exits answers only the requests asked of it; a timed-out request restarts only the process it was asked of.
- Recall receipts are completed: a block of memories is taken up with Core before it is shown and acknowledged once the session has kept it, so the same memory is no longer offered every turn.
- Frozen by the owner, her routines rest in DSH and resume on the thaw, and a turn of her own passes nothing on; a conversation still does.
- Her heartbeat tries a failed start-up recovery again (a minute later, then up to ten apart) and a failed day's review after fifteen minutes; a review that finished while she began replying starts no further round.
- Feishu: a connection closed while its address was being asked for is not opened afterwards; a cut or endless protobuf frame is refused instead of read for ever; each chat is taken in its own order, so one chat's download holds up no other.
- A voice request that timed out lets go of its worker at once: the next request starts its own and is answered only by it.
- Recall as she reads it: her standing state besides her mood is shown (the owner's habits with her, her traits, the owner's corrections), said once like her mood and again when it changes; an item of a shape not read here gives its words instead of nothing; a dream is marked as one; when Core could not fit everything related she is told this is not all of it.
- Deletion reaches the recall blocks already in her conversations: each block records the memories and sources it rests on, Core is asked as a turn starts which of them are gone, and her lanes leave such a block out of every request, summaries included.
- A finished compaction is told to Core at once and the next recall waits for it; a recall receipt is given again in log order when the turn settles, so one that failed is not lost.
- Her lanes report the output their routes reserve, and her presets set compaction's headroom to 16,384 tokens, so a 32K or 64K model can compact instead of being refused.
- Her page: the chat box keeps what was typed until a message is actually taken; a slower earlier request no longer overwrites a newer page; each form submits once at a time and clears only the draft it sent (reminders, marked days, diary replies, sealing a letter, memory corrections); a saved persona becomes the baseline to compare against; a reply already committed is not drawn again from its live rows while a tool runs.
- Edges of the fixes above: when the owner changes someone's account or a group's chat, the conversation held under the old one keeps its history and is a place to send nothing (a reply, a reminder, a relay, a contact), what waited to go there is cancelled and settled, and it is a place again once someone the directory knows speaks there; a burst her mind has is tried again each minute until her session takes it, and a burst or held reply her session took is given to her once however often keeping it on disk fails; her routines follow the freeze as it stands, one change at a time, so a thaw close behind a freeze leaves them running; closing the plugin ends the heartbeat's start retry and the conversations' retries; of words sent mid-writing that never became a message, only those a platform accepted join her memory as said, and an unsure one is told to her as unsure.
- A later pass of the same review: a summary DSH wrote of a conversation rests on what the recall blocks it replaced did (read from the session log), and one written before a deletion among them was learned of is no longer sent to a model, while one written afterwards is; what was learned deleted, and when, is kept in `erased.json`, and Core is asked before a step's compaction rather than after it. Her standing state counts as shown once the session has kept its block, so a turn stopped early shows it again. A closed Feishu or WeChat connection hands over and writes nothing more, and Feishu marks a message seen when it is handed over rather than when its download starts. A helper's ending that could not reach her memory or the conversation that asked stays owed on the work and is tried again each minute, for a day. A chat message turned down after newer words were typed comes back above them. An incomplete recall says so even when none of it was shown, and stopping no longer waits on a model's facts that never come.
- Verification: type checking, the plugin build and the three targeted regression scripts (11 checks: stray words and restart recovery joined the paragraph check, kept arrivals are new) passed. Each of the 43 reviewed cases was exercised on the real sources with synthetic platforms, processes and timers; the recall receipts against a real Core. Core is unchanged in this entry. The DSH end-to-end suites were not run.

## 2026-11-10 — Dated wakes, days and routines on her calendar, approvals in chat, paragraph sends, a wait when asked

- Core: a sealed letter or diary that opened, a concern whose time to come up again arrived, and a day that is an anniversary of a shared moment each wake her idle review once, only with their settings on; whether to say anything stays hers. Add the read-only resident action `anniversaries` for a range of days.
- Her calendar: a stretch of days can be marked by the owner on the page or by her with `kin_calendar_mark` (a trip, an exam week), lies across its days, and is told to her at the start of each turn while it lasts; `kin_routine` gives her repeating things of her own, run in her own conversation; anniversaries show on their dates; any item can be taken into the chat box.
- A helper's waiting approval can be answered by the owner in the conversation in his own words: she answers for him with `kin_work_answer`, only on a turn whose latest words are the owner's, one approval at a time, the one she was told about; DSH's prompt still works and whichever answers first withdraws the other.
- `kin_quiet`: someone who asks her to leave them be until a time hears nothing she starts or passes on until then; replies go as usual, and a reminder still starts its turn with that fact in view. The owner can take the wait back on her page.
- On WeChat and Feishu a reply goes out paragraph by paragraph as she writes it, still one delivery per message; a message written again after a broken attempt sends only what differs, and words that went out without becoming a message are told to her as said.
- Receipts and retries of what she already sent run every minute even while she is replying, each behind whatever waits to go in its conversation.
- Desktop chat box: voice input through her local transcription (`/api/kin/hear`), pictures open large, and the calendar can prefill a line.
- Verification: type checking, the plugin build and the three targeted regression scripts (10 checks, one new for paragraph sends) passed. Core: the 4 new tests passed; the one full run gave 1395 passed, 1 skipped and 20 failed, all 20 in compression and token-budget tests that need the token encoding in the test cache and fail the same on the unchanged source in the borrowed environment. The DSH end-to-end suites were not run for this entry.

## 2026-11-10 — Mid-turn messages, her calendar, chat attachments and helper teams

- Deliver what is said while Kin is busy at her next step instead of after the whole turn: channel bursts and the desktop chat box use DSH steering, as the old host did, and recall and intake follow such a step. The owner's 20-second burst wait is unchanged.
- Queue platform arrivals per chat, so one voice transcription no longer holds up other chats; run another person's review in a lane of its own, so receipts and retries do not wait behind it.
- Give a chat route that has a fallback 20 seconds to start answering; a route that just failed waits five minutes behind the others and stays shown as failed.
- Add a reply timeline to her health card: burst wait, wait for her turn, recall, first word and platform arrival of her latest replies.
- Add her calendar page and the `kin_calendar` tool over one gathering: reminders, held replies, quiet-hour deliveries, letters, timed plan steps, open plans, wishes, helper work and agreed things, and what past days held. A reminder the owner leaves on the page joins her memory as the owner's words; her reviews see the next two days of it.
- Let the desktop chat box send pictures and files, and name them in her memory.
- Tell her when a helper has waited for the owner's approval; brief her on handed-out work as each turn starts; add `kin_delegate` `team` over DSH Agent Teams. The `kin-crew` preset ships disabled until tried on a running DSH.
- For a turn nobody started (a reminder, word of her helpers), tell her when and where the person last spoke and whether her page is open; `kin_tell` may name the place (`via`), and no longer waits on its own turn when aimed at the conversation she is in.
- Stop model routes jittering while dragged; nudge her review after a diary reply; name platforms in Chinese in her context.
- Verification: type checking, the plugin build and the three targeted regression scripts (9 checks) passed. Core is unchanged. Core tests and the DSH end-to-end suites were not run for this entry.

## 2026-11-09 — Complete per-person review targets

- Give per-person reviews the same validated recipient routes and agendas as the main heartbeat, while retaining the original person and conversation.
- Allow a friend-origin review to create a wish or create/update a plan for another bound recipient; continue rejecting unbound targets.
- Keep one shared memory, original queue ownership, owner-only intimacy context and existing delivery controls unchanged.
- Add red/green real-host regressions for both review entry points, cross-recipient wishes and plans, refusal boundaries and follow-up ownership.
- Verification: 1411 Core tests (1 skipped), 10 Node checks, 113 integration checks across nine suites, typechecking and all three targeted regression scripts passed.

## 2026-11-09 — Preserve judgments and complete review evidence

- Let a concern reinterpret its existing valid evidence without requiring a new source; keep new-outcome and owner-participation checks, true no-op detection, and freely changing subjective concerns.
- Keep every source edge of a recalled aggregate through assessment and revalidation, while continuing to reject unseen or stale evidence.
- Repair only invalid structured fields and retain valid judgment text, values and actions. Keep technical follow-up reasons in diagnostics rather than the public thought or dimension reasons.
- Pass bound people and group agendas through the main heartbeat's supported host entry point without changing other-person review scope.
- Observe an uncertain delivery before waiting for an unrelated contact in the integration scenario, so a slow runner does not turn the receipt-confirmation case into a retry case. Keep the strict single-send assertion and separate bounded-retry coverage.
- Explain missing-evidence and exhausted-retry digest failures accurately; count uncharged foreground-priority deferrals as waiting rather than failed assessments.
- Add synthetic boundary, two-round isolation, real-host routing and audited reason-only recovery regressions. Recovery never rewrites historical events or restores outdated intentions.
- Verification: 1411 Core tests (1 skipped), 10 Node checks, 113 integration checks across nine suites, typechecking and all three targeted regression scripts passed.

## 2026-11-08 — Isolate contact receipt recovery

- Keep each delivery's result-recording failure separate, so one unavailable conversation does not block other proactive contacts.
- Count confirmed contacts once by delivery id and retain their original receipt time across retries and restarts; never resend accepted messages to repair their records.
- Expose pending result-recording errors in health checks and retain the actual session recovery error message.
- Defer background receipt notices until a native system head exists, preventing late-system-head logs that DSH cannot reopen.
- Retry persistence without appending another receipt after a failed flush, including retries beyond the recent-event window.
- Add synthetic regressions for failure isolation, restart-safe counting, concurrent settlement, accepted-send preservation, and strict session restoration.
- Verification: 1385 Core tests (1 skipped), 10 Node checks, 108 integration checks, typechecking and all three targeted regression scripts passed.

## 2026-11-07 — Relay thought-paragraph privacy fix

- Decode the relay’s `💭 ` thought paragraph before streaming, delivery, memory ingestion, or assistant-history replay, alongside the existing brain/razor envelope.
- Keep incomplete private paragraphs hidden and preserve ordinary inline emoji and tool blocks.
- Add synthetic regressions for every stream split, one-character chunks, unfinished envelopes, and reused block indices.

## 2026-11-05 — Kin on DSH 0.2.2-rc.1

- Move the active product to `core/` and the `kin/` DSH bundle; retire the prior standalone host/UI layout from the working tree (history remains in Git).
- Restore original persona and migration settings, source-aware recall, direct persona edits, ordered model fallback, and active-only plan context.
- Fix diary/dream text layout, pause unfocused animations and polling, retain worker result scope, and stop only the originating conversation’s workers.
- Adapt model selection and subagent composition to DSH 0.2.2-rc.1; refresh dependency lock and illustrated README.
- Wait for already-arrived messages to finish ingestion before flushing a burst; ignore superseded timers.
- Decode explicit relay thought/answer envelopes before streaming or remembering replies; clean older assistant excerpts on read.
- Check unknown receipts before up to three same-ID retries; notify only after retry exhaustion.
- Include queued output and pending platform receipts in health activity; retain unknown delivery IDs across restarts.
- Wait for silent group arrivals and their graph nodes before checking multi-person memory ownership.
- Restore the playful first-person README and illustrate the current DSH/plugin/Core architecture.
- Keep the cross-session fixture within the recent-message window on slower CI runners.
- Run pytest through Python so repository scripts resolve on clean CI runners.
- Verification: 106 integration checks, 1385 Core tests (1 skipped), and 10 Node checks passed.


## 0.1.106

- Share one operational notification receipt across inputs in the same failed native turn, including restored inputs and emoji messages. Keep actual reply settlement tied to explicit coverage or handoff evidence.
- Route operational notices privately to the owner with the original conversation name for context. Keep successful release reports and inactive runtime candidate status in maintenance logs; preserve failure and rollback notifications.

## 0.1.105

- Apply the owner-approved factual-correction contract to live understanding, concern content and topics, and unfinished wishes in the same assessment. Name the existing concern and wish `action` fields explicitly.
- Cover the effective assessment request, durable state, foreground and background projections, and the next contact candidate with a synthetic correction regression.

## 0.1.104

- Kin's own creations start while 小光 is chatting instead of being skipped; a creation held back before it starts is retried up to three times without using the day's allowance.
- ParallelTasks keeps one ledger of Kin's own long runs (creation now; exploration next): one creation at a time, Kin learns the outcome at its next review, and runs left over from a restart are blocked.
- Daily limits for self-initiated activity are hard caps: six explorations or plays and three creations a day; work 小光 hands over or defers is neither counted nor capped.
- When the main session runs on K3/Kimi, exploration and creation forks run on DeepSeek, which also lets creation receipts pass verification again.
- Interests also grow from topics Kin wants to keep talking about; the "moment" block is present when the memory context is off; delivery facts told once stay told across restarts.
- A family member's turn is timed by that person's previous message; memes collected from deleted WeChat messages retire; nameless tool prompts are stored under the tool's own name, with a one-time migration of an edited copy; health shows real quarantine reason codes.

## 0.1.103

- Shared-mode turns record Kin's array reply again for the classifier and task results; trailing text after a completed reply array is held as a format failure; inputs settle only through messages to their own speaker; files can name the recipient within the turn.
- Background parallel tasks close after failure, blocking or cancellation; their finals follow the task's own execution epoch.
- Deletion reaches group batches, relayed text, collected memes and contact notes; meme trash no longer counts against the caps; long voice replies fall back to text; old audio and exploration workdirs move to the Trash.
- Exploration drops unsourced citations instead of failing the run, with a token ceiling for main-session runs.
- Model-visible identities carry person ids and conversation kind only; companion sharing classification is removed; family-group membership changes become context; the family directory and install paths live in the host.
- Prompt versions record their source input and external reads, with history, restore and owner notices; edited prompts are never overwritten by code defaults and are marked stale when the default moves; persona approval is removed.
- Paid web search and fetch have per-turn, per-day and per-site budgets, are marked untrusted and are counted per purpose.
- Assessments are paced, isolated runs use DeepSeek through the host gateway, recoverable quarantines requeue automatically, and rejected maintenance advice settles deterministically; idle contact decisions default to "not now", drafts use a lean snapshot with one alternate-model retry, and auto chat compacts around 120K tokens.
- Energy recovers after quiet time and has low, normal and high tiers that shape replies, waits and retries; a tired Kin may defer a reply and is reminded once after recovering.
- New drives: boredom rises while idle and falls with engaging activity; intimacy (with 小光 only) rises over time and falls after a satisfying private moment. Every reply and draft context opens with a "moment" block of energy, boredom and up to three emotional leanings; negative feelings last longer.
- Kin keeps its own evolving interests and, when bored and rested, may wake its idle review to explore, play, create, chat or rest, within daily limits.
- Release tooling re-reads the full-suite CI receipt, asks for a reason for partial or fourth-in-a-day releases, keeps failure notices on, and writes one usage ledger read by health and the daily review.

## 0.1.102

- Keep plan ownership and task completion correct across shared conversations; preserve wish ownership while shared readiness settles, and classify plan errors.
- Keep appraisal repair proposals on the original wire contract.
- Let the host describe its memory tool entry workflow.

## 0.1.101

- Accept a missing outer array closer only after native reply completion confirms intact message objects; keep intermediate stream parsing strict.

## 0.1.100

- Accept omitted optional reply metadata and settle handed-off inputs against actual delivery receipts, with accurate partial and delayed-failure notices.
- Refresh registered persona and native compaction prompts without replacing base instructions or ordinary conversation history; preserve fuller conversational meaning and avoid repeated source context.
- Pass supported local speech sampling settings through the real worker and report their effective values.
- Include companion conversations in activity windows and use one authoritative rhythm phase.
- Project shared energy from activity receipts, elapsed wake/rest time and local night-time tiredness; retain logical activity deduplication and execution recovery.

## 0.1.99

- Isolate enrichment deadlines by recipient and retain assessment failure details.
- Preserve tool discovery across provider handoff.

## 0.1.98

- Fix shared companion execution and the editable prompt lifecycle.

## 0.1.97

- Accept model selections interpreted in the authenticated owner turn.

## 0.1.96

- Carry memory link guidance with reference repair feedback.

## 0.1.95

- Explain memory references and keep actionable repair feedback.

## 0.1.94

- Avoid repeated ancestry traversal in companion memory reads.

## 0.1.93

- Preserve the latest companion context and deliver each recipient lane independently.

## 0.1.92

- Support current Kimi coding models, including K3.1 Pro.

## 0.1.91

- Simplify shared component loading, memory projection and editable project prompts.

## 0.1.90

- Align maintenance findings with the dialogue actually reviewed.

## 0.1.89

- Keep maintenance pending when required advice is rejected; cover maintenance-only schemas and editable prompt defaults.

## 0.1.88

- Fix the maintenance contract and live editable prompt defaults.

## 0.1.87

- Simplify companion decisions and unify memory and recipient execution.

## 0.1.86

- Reduce unified assessment agendas and preserve cache prefixes.

## 0.1.85

- Index terminal plans in appraisals and attest detached context.

## 0.1.84

- Correct relay continuation.

## 0.1.83

- Correct the runtime build source.

## 0.1.82

- Decouple self-contained background assessments from the main chat model.

## 0.1.81

- Validate cross-contact requests.

## 0.1.80

- Require explicit session advice for maintenance appraisals.

## 0.1.79

- Bind unified reviews to the host.

## 0.1.78

- Fix the DeepSeek assessment schema and protected contact claim recovery.

## 0.1.77

- Support explicit companion voice delivery modes.
- Fix native timeout defaults and recipient-owned startup recovery.

## 0.1.76

- Isolate internal execution and handle addressed interjections.

## 0.1.75

- Require session advice before settling a merged maintenance review, and complete its receipt.

## 0.1.74

- Reuse sourced checkpoint segments and coalesce state reviews.

## 0.1.73

- Use native recovery headroom and report checkpoint preparation state; exercise a metadata-heavy restore budget.

## 0.1.72

- Measure the complete restore payload before choosing original history.

## 0.1.71

- Reserve provenance and summary space when preparing recovery checkpoints.

## 0.1.70

- Allow background checkpoint summaries to complete shared-session recovery.

## 0.1.69

- Unify idle decisions and retain capacity pressure with bounded continuity.

## 0.1.68

- Stop an invalid contact JSON scan at the beginning of input.

## 0.1.67

- Keep companion autonomy and reviews in one native session.

## 0.1.66

- Inherit the primary model choice in companion routing without interrupting active replies.
- Keep recipient wishes and schedules independent within one Kin state.

## 0.1.64

- Preserve fresh companion sessions through gateway setup and support selective companion group chat.
- Distinguish observed companion speech from direct mentions; classify recipient and protected sharing conflicts.
- Complete companion provenance projection and generated API contracts.

## 0.1.63

- Preserve native companion sessions, source attribution and companion routing.
- Add sourced companion identities and recipient-aware shared memory.

## 0.1.62

- Keep rejected MEME items as durable unsent delivery feedback and fix MEME steering delivery.

## 0.1.61

- Keep the main conversation responsive while one owned task worker continues, with event-backed progress, revision/cancellation fences, and separately acknowledged public items and final results.
- Allow optional public text, voice, and inspected MEME expressions through the existing transport queue; preserve private-note boundaries.
- Reduce repeated automatic note context while preserving original records, provenance, correction links, and full retrieval.

## 0.1.58

- Apply owner-authored chat, contact and background expression prompt updates without changing reply schemas or voice delivery.

## 0.1.57

- Allow background drafts from a model-handoff thread whose native turn history is confirmed empty, without creating a synthetic main-conversation turn.
- Retain native error, reason and invocation stage in contact failure records.

## 0.1.55

- Choose text or voice before composing each public bubble in the same model response.
- Write spoken replies as natural speech without emoji, kaomoji, parenthetical actions, or stage directions; keep natural text chat and the selected synthetic voice.

## 0.1.54

- Anchor the local voice to an owner-selected synthetic recording using the existing Qwen3-TTS Base model.
- Let Kin choose text or voice without repeating the same content; both remains available when explicitly requested.
- Carry optional per-bubble forms through existing reply and proactive contact delivery.

## 0.1.53

- Add local Qwen3-TTS public replies in text, voice, or both, with a fixed configurable voice and style instructions.
- Carry speech through existing reply/contact receipts; retain partial text and expose synthesis failures.
- Support Feishu native audio and ordinary WeChat audio file attachments; keep current channel routing.
- Favor short natural chat exchanges while allowing detailed work replies.

## 0.1.44
- Keep a private role note before every owner-facing reply; send only public bubbles across chat and work.
- Recall notes by message, time, and local semantic search, separate from public diary and factual memory.
- Preserve delivery uncertainty, restart recall, and source erasure for private notes.

## 0.1.39
- Preserve unread desktop messages and concurrent cursor updates; reject ambiguous file-name grants.
- Back off temporary model handoff failures and distinguish exhausted input retries in notices.

## 0.1.38
- Protect deleted history across model handoffs and retry temporary switch failures.
- Verify authorized file bytes and creator outputs; preserve activity originals and sharing revisions.
- Deduplicate unchanged habits and refresh graph context after summary or coverage changes.

## 0.1.37
- Support authorized desktop Markdown conversations through the native session.

## 0.1.36
- Fix main turn admission and durable failure receipts.

## 0.1.35 — 2026-10-13

- Preserve a chosen settling phase beside its awake base and when owner input takes attention. Quiet and rhythm reviews can offer optional dream material during rest, settling or drowsiness; a rhythm review can also remember a recent dream.
- Keep redacted provider validation reasons in the owner's private diagnostics, separate from public usage and ACP output.
- Clarify that activity pointers refer to existing dreams or explorations; a new research wish names its source in the brief.
- Companion integration fixes DeepSeek's rejection of nullable array types in contact drafts and records failed native drafts with their actual outcome. Empty wish arrays retain their existing meaning of all offered wishes.
- Assessment forks can read dream originals with their imagination labels. The scoped read-only memory server advertises its actual read-only tools, so native `writes` approval mode permits those reads under `never` without granting writes or other servers.
- A contact can finish its remaining bubbles after an accepted prefix. Source-only previews continue checking the original activity; transport receipts still govern reconciliation and repeat sends.
- Contact drafts receive each wish's current status and distinguish its desired completion condition from an actual delivery or owner response.
- Finished or abandoned activity contact wishes remain historical without blocking a new present sharing intent; duplicate live intents still coalesce.

## 0.1.34 — 2026-10-12

- Bind public dialogue checkpoints to the original messages. Later self-knowledge or other interpretations citing those messages no longer block model handoff; selected semantic memories retain their own dependencies.
- Keep original-message deletion, read-purpose restrictions and selected-memory corrections effective during checkpoint validation.

## 0.1.33 — 2026-10-12

- Recall exploration and dream originals by stable source references, topic and time. Turning dream generation off preserves access to earlier dreams; explicit source deletion remains effective.
- Let subjective sharing, mood and self preferences change without requiring a reason or new evidence. Keep facts, tasks, owner instructions and permissions reliable.
- Preserve the current activity and rhythm while new input takes attention. Release only the matching input's attention when its task finishes or is cancelled.
- Connect accepted replies and every platform message fragment to their activity references so quoted follow-ups can resolve within the same channel and conversation.
- Replace content hash gates in normal activity, memory, sharing, history and answer caching with existing IDs, revisions and actual receipts. Keep separate authentication, configuration and explicit file verification uses.
- Cover deleted sources, late receipts, overlapping retries and malformed archive records with regression checks.

New blob and native binding records require compatible readers. Verify rollback compatibility before downgrading after new data has been written; preserve memories and accepted or uncertain delivery receipts.
