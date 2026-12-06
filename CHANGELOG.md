# CHANGELOG

## 2026-12-06 — 她主动说的话落在真实通道

- **主动联系不再塌到 `app`**（`kin/src/contact/proactive.ts`）：`placeOf` 原来一看到最近一次对话是 `app` 就直接返回她的页面——她主动发出的那句于是只留在主人根本不打开的页面上（`activity.json` 里 9 次主动有 2 次落在这里，等于没发）。现在先把**绑定的真实通道**挑出来：`via` 指向的那条打头，`via` 失效时（他在她页面上说一句话就会被写成 `app`）按**最后一条消息的先后**排；健康的优先。主人这边，一条断了的真实通道让位给 `app`；别人那边，绑着但没连上的通道仍会被试一次。`app` 只是主人的最后兜底。`reviewTargets` 读 `recipient` 的规则和 `placeOf` 对齐（没写就是主人），否则一条没有 `recipient` 的会话会让主人整条掉出跨人愿望。
- **测试**：`kin/test/contact-place.test.mjs`（via=app 时仍走飞书、唯一通道断了时主人回落到 app、via 只在真实通道之间排序、via 失效时按最新流量排、没有流量时保序、没注册传输时视为全通、别人的断线通道仍会被用、绝不投到别人的会话、reviewTargets 不会因为缺 `recipient` 丢掉主人、账号没绑时不生成 route）；同一份测试跑旧实现会红 7 条，不是形式上的绿。
- **部署侧（不在本仓）**：`/usr/local/bin/kin-presence` 配 `dsh-web.service.d/70-presence.conf` 的 ExecStartPost/ExecStopPost，用她自己的飞书机器人报 dsh-web 的上下线，并单列一行 `KIN：已加载 / 没加载`；服务停着也能发，60 秒冷却挡崩溃循环。

## 2026-12-05 — 回复容错、每日备份、用量账

- **回复封套只修包装，不猜语义**（`kin/src/reply-output.ts`）：模型把 JSON 包在代码块里、前后多说一句话、或末尾多一个逗号时，先修复再校验；截断的、字段不对的、`send` 却没有气泡的仍然整段拒绝，走原来的一次重说。字符串里的括号和逗号不会被误认。`kin/test/reply-output.test.mjs`。
- **她的记忆每天自己做一份可验证的备份**（`core/src/kin_mind/backup.py`、`kin/src/backup.ts`、`kin/src/index.ts`）：复用 eventmem 的 `transfer.backup`（一致性快照 + 仍被引用的 blob + 人设/配置 + 摘要清单）；先写临时名，整包复核每个文件的 sha256 后才落成正式名，同名绝不覆盖（没有硬链接的文件系统也只用独占创建，不覆盖）；校验失败的这一份仍算"最近一次尝试"并带 failed 记录，不会被前一天的好备份掩盖；保留最近 7 份好的，另留更早 4 周各一份，失败件最多 3 份；磁盘不够时跳过而不是写坏；被超时杀掉的临时快照会在下次备份时清掉；`persona.md` 另存一份在归档旁边（恢复到一个全新 dataDir 时，启动会用宿主的人设文件覆盖 store 里的副本）；备份在独立进程里跑，不占常驻 worker。健康检查在两天没有新备份、最近一份没有校验记录、或校验失败时说出来。`channels.json`、日历和凭据属于宿主状态，不进入心智备份。
- **用量账**（`kin/src/usage.ts`、`kin/src/models.ts`、`kin/src/index.ts`、`kin/src/client/Settings.tsx`）：每次模型调用的 token 按本地日期、线（聊天/做事）和路线记下来，Core 经 bridge 的调用也走同一条；设置里「她花了多少」显示今天、近 14 天、缓存命中、两条线占比和前三条路线。只记 token，不折算钱，价格以 DSH 为准。账本 5 秒合并写一次、保留 60 天，坏文件从零开始而不是影响回合。
- **学到的流程跟着委派走**（`kin/src/steward/procedures.ts`、`kin/src/steward/work.ts`）：`kin_delegate` / `kin_background` 启动前读一次 `procedure-memory`，只取 `active` 且 `executable`、并且和任务字面有重叠的最多 3 条，压成"以前做过的类似流程，先核对前提"附在任务后面；candidate、不沾边的不带；读取失败或超过 2 秒等于没有提示，绝不挡住活。
- **记忆召回有了一把尺子**（`core/src/kin_mind/recall_eval.py`、`core/tests/business/test_recall_eval.py`）：14 条合成记忆、15 个探针，测的是真正进回复的 `Contexts.build` 路径，而不是只测底层检索；词面/说话人/时间三类设门槛，改写类只报数（没有本地向量时本来就会漏）。当前基线：词面 1.0、说话人 1.0、时间 1.0、改写 0.667、负例 0 误召、p50 约 25ms。`PYTHONPATH=core/src python -m kin_mind.recall_eval` 可直接跑，低于门槛退出码非 0。
- **每一轮回话可追溯**（`kin/src/timeline.ts`、`kin/src/models.ts`、`kin/src/client/Health.tsx`）：健康页"最近几次回话"现在带上是哪条模型路线答的、前面哪几条没接上及原因（最多 4 条），不用再翻日志拼时间线。
- **每日 token 预算**（`kin/src/usage.ts`、`kin/src/budget.ts`、`kin/src/index.ts`、`kin/src/client/Settings.tsx`）：设置里的用量卡可以填每日上限（万 token，0 为不限），按总 token（含缓存读/写）计算。越过上限时后台模型容量先降到 1 路，聊天线不受影响；每 10 分钟复核并重申，避免启动恢复或内存压力治理把降级悄悄改回去；第二天或花费回落到 80% 以下自动恢复。`configure-model-capacity` 同时补进常驻动作白名单——之前压力治理调它会被常驻 worker 拒绝，这是一处潜在失效。
- **收件媒体有了保留期**（`kin/src/channels/media.ts`、`kin/src/channels/index.ts`、`kin/src/health/checks.ts`）：每天把"最新一个文件也已超过 365 天"的整条消息文件夹移到废纸篓（`KIN_MEDIA_KEEP_DAYS` 可改，0 关闭；`KIN_MEDIA_TRASH` 可指到同一文件系统），一年内的原图、文件和语音照常能打开；清理是异步的，不占聊天和通道的事件循环；跨文件系统只跳过、不复制后删除，避免扫描后新增的文件丢失。占用写到 `channels/media.json`，健康页在超过 4GB 或按可清理文件夹算已超过保留期 35 天时提醒。她的记忆另有 blob 副本，不随这些原件走。
- **帮手交回可核对的收尾**（`kin/src/steward/closing.ts`、`kin/src/steward/work.ts`、`core/src/kin_mind/procedures.py`）：委派/后台任务的提示要求最后写 `KIN_RESULT` 和 `{summary, artifacts, verification, remaining}`；宿主要求产物真实存在、至少写一条实际检查、`remaining` 为空，才把这次 `task-result` 标成 `verified`。verified 的委派结果会作为一次独立案例记进匹配的 candidate 方法，仍要两个不同案例才转正；这是自述 + 产物存在性，不是独立回放，所以只记 trial、不直接放行。委派时最多把一条依赖仍新鲜的 candidate 作为"可以试一次"的做法交给帮手，只有它在收尾的 `method` 里明确写了这个 id 才记案例；没写就不记，active 方法只作参考、不重复计 trial。
- **语音陪伴能被打断**（`kin/src/client/Chat.tsx`、`kin/src/client/speech.ts`）：回复按中英文句子切成每段不超过 180 字，第一段合成好就开始播，下一段在播放时预合成，不再等整条回复合成完；英文句号只在空白或结尾处算句末，`3.5` 这类小数不会被切开。她说话时点按钮或持续开口都会立刻停播、回到聆听，并留 900ms 冷却，避免把打断的半句话当成下一轮输入；最长朗读 4000 字。
- **群聊准入有记录**（`kin/src/contact/admissions.ts`、`kin/src/contact/conversations.ts`、`kin/src/contact/proactive.ts`、`kin/src/client/People.tsx`）：群里被 @、没 @ 先听着（带当前等 @ 的条数）、她插话、主人叫停，各留一条最近记录，存在 `inbox.json`，每个群最多 6 条；联系人页每个群、每个平台下面显示“时间 · 最近一次为什么回/没回”。主人移除群时这些记录一并清掉；不认识的群仍走原有的 `strangers` 记录。
- **恢复有了入口**（`core/src/kin_mind/backup.py`、`kin/src/restore.ts`、`kin/src/index.ts`、`kin/src/client/Settings.tsx`）：设置「健康检查」页可以选最近一份备份，先校验、恢复到一个独立暂存目录并做 `PRAGMA integrity_check`，确认后写入 `restore-pending.json`；**下次进程启动**在打开记忆库之前把它换进来（只重新加载插件不算），当前库留作 `db.before-restore-*`，人设也一并换回并留下旧文件。恢复只动心智（记忆、人设、提示），渠道账号、日历、凭据保持在现在的数据目录；暂存后可以取消。
- **测试**：`core/tests/business/{test_mind_backup,test_recall_eval,test_procedure_offer}.py`、`kin/test/{backup,usage,reply-output,procedure-hint,timeline,budget,media,closing,speech-chunks,admissions,restore}.test.mjs`、`kin/test/ui-wave1.test.mjs`；TypeScript typecheck 通过。

## 2026-12-04 — 飞书通道加强：富文本、正在写、收得更全

- **她的 markdown 按飞书富文本发**（`kin/src/channels/feishu.ts`、`kin/src/channels/feishu-rich.ts`）：带标题、列表、引用、表格、代码块、粗体、链接的话改发 `post`（`md` 元素，代码块单独一行，避开飞书渲染吞内容的老毛病），客户端按排版显示而不是露出符号；平台拒收同一个 `post` 时退回 `text` 用同一条 uuid 重发一次，回复不会因此丢掉。没带 markdown 的话仍是普通 `text`。
- **“正在写”用表情代替**（`feishu.ts`）：飞书没有机器人正在输入态，她开始写时在他刚发的那条消息上点 `Typing` 表情，回合结束收回；10 分钟前的消息不点（不是“正在回”的那条）；加、删的请求在路上时错开处理，不会留下取不回来的表情；平台不收表情（权限/消息已删）记一次日志、连续失败三次后不再尝试，绝不影响发消息和回合本身。
- **收得更全**（`feishu-rich.ts`、`feishu.ts`）：`post` 里的 `md`、`code_block`、`code`、`hr`、`emotion`、`@所有人` 都读成文字；合并转发的聊天记录按 `- 谁：说了什么` 列出来（最多 20 条，接口读不到就只说“合并转发的聊天记录”）；卡片（`interactive`）摊平成标题、正文、按钮；分享的群聊显示群名（读不到就只说分享了一个群聊）；群里的陌生人按群成员名单里的名字显示（每个群一小时读一次，群聊消息不再显示“有人”）。
- **他的表情她也收得到**（`feishu.ts`）：`im.message.reaction.created_v1` / `deleted_v1` 里只认他自己点在她发过的话上的（机器人自己点的、别人消息上的、她那个「Typing」都不算），落成 `[点了个表情：点赞]` / `[把表情收回去了：点赞]`（常见表情译成中文，其余用平台类型名）；同一次点击重复推送只算一次，记下就落盘，重启也不会再听一遍。
- **测试**（`kin/test/channels-feishu-rich.test.mjs`）：出件（post/退回 text/同 uuid/重试时退回）、收件（post、合并转发、卡片、群名片、群成员名字）、表情（加一次、收回、长回合仍收回、收回失败留一次再放弃、过时消息不点、平台拒绝不吵不崩、他的表情只收一次、群里点表情认得出人、没见过的表情留着平台类型名）；顺带把日程测试的 fixture 改用未来本地时间（夜里 UTC 日期还是昨天时不再假失败）。全量 146 项通过。

## 2026-12-03 — 并入上游（upstream/main，15 个提交）

- 上游整体并入：前景上下文注入瘦身、KV-cache 前缀去重、prompt diet、Person Impressions、按人日历、探索与作品、
  回复管线（读而不回、静音判定、录制、「不认识的来消息」）、20 秒连发合并、compaction 重写（中文检查点）等。
- 本地分支独有的内容在合并中保留并重新接入：亲密模块（`kin/src/intimacy.ts`，只在他的私聊里注入）、
  她自己的话搜索（`kin/src/search/`，`kin_search`）、压力/容量治理（`kin/src/pressure.ts`，cgroup 90%/70% 双档）、
  JSON 日志导出与降级记录（`kin/src/log.ts`、`health/degradations.ts`）、不认识的来消息落盘（`contact/strangers.ts`）、
  远程 embedding/rerank 角色、panic-free 的回复投递节拍（时钟坏了只结束这一轮）。
- 本地的逐条提交见 `git log pre-upstream-merge-20261203`。

## 2026-12-03 — Natural read-and-leave (`silent`) support & reply-pipeline bug fixes

- **Fix reply-pipeline bugs for low-energy deferral, secondary-contact held replies & silent recording** (`core/src/kin_mind/{moment,host}.py`, `kin/src/{reply-output,models,index}.ts`, `kin/src/talk/{preset,index}.ts`):
  - Fix `moment.ENERGY["low"]` referencing nonexistent `choose_reply` / `defer` tool names instead of `kin_reply` (`later` / `silent`).
  - Add `"read"` to `RECIPIENT_ACTIONS` in `host.py` and pass conversation recipient scope (`recipient_person_id`, `conversation_key`) when `talk/index.ts` checks and settles deferred `kin_reply(choice="later")` desires, fixing silent drops of secondary-contact deferred replies.
  - Record Core `reply-choice(action="silent")` (and `merged` for earlier burst bubbles) best-effort when a chat turn completes cleanly via JSON `action: "silent"` without sending visible text or media tools, using the saved `private_note` as reason so background appraisal recognizes intentional read-and-leave turns.
- **Natural casual read-and-leave guidance** (`kin/src/{preset,reply-output}.ts`, `kin/src/talk/preset.ts`):
  - Clarify in `PRESENCE`, `REPLY_INSTRUCTION`, and `kin_reply` that casual closing bubbles, random stickers, low energy, or playful sulking can naturally end with `action: "silent"` (or `kin_reply(choice="later")`) without forcing a reply every turn.

## 2026-12-03 — 20-second inbound message burst merge window

- **Restore 20-second quiet window for merging consecutive direct-chat bubbles** (`kin/src/contact/conversations.ts`):
  - Raise `BURST_MS` from `3_000` to `20_000` so rapid back-to-back WeChat/Feishu messages within 20 seconds combine into a single turn instead of triggering fragmented replies (group `@`-mentions keep `MENTION_MS = 1_000`).

## 2026-12-03 — Concern creation timestamps & preventing stale casual-followup loops

- **Preserve concern creation/update timestamps across appraisal & live rendering** (`core/src/kin_mind/appraisal.py`, `kin/src/render.ts`, `kin/src/contact/draft.ts`):
  - Retain `created_at`, `updated_at`, `created_local_time`, and `updated_local_time` on `state["concerns"]` in `_appraisal_context`, stamp concern creation dates in `render.ts` (`renderAffect` concerns and recalled `concerns`/`desires` records), and include `created_at` on proactive `draft.ts` wishes so multi-day reviews never misread yesterday's relative `"今天/早上"` as today.
- **Stop pedantic open-case loops on casual check-ins** (`core/src/kin_mind/{appraisal,person_impressions}.py`, `kin/src/contact/draft.ts`):
  - Clarify in `HISTORY_SYSTEM` not to create open-case `finding` nodes solely because a casual check-in went unanswered or moved on to other topics.
  - Clarify in `SYSTEM` and `draft.ts` `INSTRUCTIONS` to naturally let go and `resolve` minor casual concerns after a couple of check-ins or a day or two of normal conversation rather than waiting indefinitely for explicit verbal confirmation.
  - Narrow `person_impressions` `IMPRESSION_SYSTEM` `recent` bucket guidance to multi-day ongoing context rather than one-off minor discomforts or chat date slip-ups.

## 2026-12-02 — Line-level mood/standing delta deduplication, full cold-restart hydration, and compact intimacy moment

- **Compact, non-repetitive `此刻的状态` intimacy guidance** (`core/src/kin_mind/{moment,profile}.py`):
  - Tighten `INVITE`, `REPORT`, and `interaction_style` wording so high-intimacy turns stay crisp (~56% shorter) and omit duplicated `style["context"]` when `INVITE` is already present, while preserving strict owner-private audience isolation.
- **Line-level incremental delta deduplication & cleaner live chat standing render** (`kin/src/render.ts`):
  - Add `diffMoment()` and section-level `diffStanding()` so minor numeric drifts (`< 10` points within the same energy/intimacy/boredom tier) emit zero duplicate text while preserving the last-emitted numeric anchor for cumulative drift, and real changes append only the changed line(s) or standing section to the tail.
  - Preserve already-shown standing blocks across tight-budget turns and exclude un-emitted standing items' `source_ids` from unrelated turns' `rests`.
  - Stop echoing revoked self-trait labels (`quote: null`, `不太像现在的我`) back into live chat `trait-corrections` standing text while keeping explicit owner reminders (`quote`) and full DB/appraisal revocation memory intact.
- **Full cold-restart session hydration & 72h cross-conversation dedup** (`kin/src/preset.ts`):
  - Persist structured dedup metadata (`mood`, `standing`, `here`, `elsewhereIds`) on `kin-context` blocks and upgrade cold-restart hydration (`hydrateSessionHints`) to restore header, mood, standing, impressions, and cross-conversation turn IDs across both new structured blocks and legacy pre-patch `kin-context` blocks (still skipping erased/redacted blocks), and reuse hydrated hints in `kin_recall`.
  - Add `filterElsewhere()` to restrict cross-conversation context to the last 72 hours, drop host trait-revocation echo lines, and deduplicate identical repeated bubbles without resurrecting collapsed duplicates on subsequent turns.

## 2026-12-02 — Prompt slimming & lively banter tone, standing-context budget fix, unified calendar cleanup, and read-only workspace exploration

- **Prompt slimming, deduplication & everyday WeChat brevity** (`kin/src/{preset,reply-output,calendar-tools}.ts`, `kin/src/steward/preset.ts`, `kin/src/contact/draft.ts`, `core/src/kin_mind/{appraisal,play}.py`):
  - Deduplicate overlapping delegation instructions between `kin-presence` (`preset.ts`) and `kin-steward` (`steward/preset.ts`), tighten `REPLY_INSTRUCTION` and proactive `draft.ts` prompts for natural short WeChat-style bubbles and playful banter/teasing, and remove the redundant `@deepseek-ai/dsh-tool-schedule` plugin from `preset-kin` in `kin/cordis.patch.yml` so Kin exclusively uses its own unified calendar/reminder tools (`kin_remind`, `kin_routine`, `kin_daily_plan`, `kin_calendar_mark`).
  - Slim and liven up Core's background appraisal prompts (`SYSTEM`, `TRAIT_OBSERVATIONS_PROMPT`, `TRAIT_DECISIONS_PROMPT`, `EXPRESSION_INTENT_PROMPT`, `TIMED_CONCERNS_PROMPT`, `CALENDAR_CHANGES_PROMPT`, `play.PROMPT`), and omit `EVENT_CONTINUATION_PROMPT` (694 chars) from `operational_only=True` action reviews where `memory` is kept empty.
- **Fix chat & proactive standing-context budget starvation** (`core/src/kin_mind/context.py`, `kin/src/preset.ts`, `kin/src/contact/draft.ts`):
  - Project `trait-corrections` to compact model-visible fields while keeping backing `source_ids` on the outer item for erasure, and measure model-visible prose tokens (`_budget_line`) for standing items (`affect`, `self-traits`, `trait-corrections`, `person-impressions`) instead of charging invisible erasure-tracking ID lists and metadata against the recall budget.
  - Give cold chat turns (`!standings.has(session)` / unhydrated impressions) and stateless proactive drafts a `6000`-token initial budget while keeping warm chat turns at `1800`, so `person-impressions` and standing state are delivered cleanly instead of being silently omitted.
- **Read-only local workspace awareness & `computer` exploration** (`kin/src/steward/{workspace-watch,helpers,explore}.ts`, `kin/src/{heartbeat,index}.ts`, `core/src/kin_mind/{host,dsh_executor,exploration,appraisal}.py`):
  - Add bounded read-only workspace scanner (`workspace-watch.ts`, configured via `<dataDir>/explore-workspace.json` and `/api/kin/explore/workspace`) that tracks recently modified work files and git commits inside owner-whitelisted folders while blocking sensitive files (`.env`, keys, tokens, DB internals), skipping symlinks escaping roots, and handling OS permission errors gracefully.
  - Surface compact `workspace_activity` in `idle-review` `block[1]` (preserving `block[0]` KV-cache stability), enable read-only `exploration_target="computer"` when whitelisted roots are configured, enforce tool & path whitelisting in `helpers.ts`'s `tools/pre-execute` hook, and seal verified local file reads into `source_ledger` as `kin-computer-reader-v1` receipts.

## 2026-12-02 — Natural secondary-contact outreach, idle-review & heartbeat pacing, recipient_targets deduplication, and KV-cache prefix hardening

- **Natural secondary-contact presence in unified `idle-review`** (`core/src/kin_mind/{companion_host,appraisal}.py`):
  - Enrich `companion-context` (`agenda_only=True`) with human-readable silence hours (`hours_since_heard`, `hours_since_proactive`) in `interaction_timing`, plus compact per-person `recent_dialogue` (last 4 turns scoped strictly to that conversation/recipient, capped at 240 chars) and up to 3 active/easing `concerns` for bound secondary contacts.
  - Gently note in `RECIPIENT_TARGETS_PROMPT` that Kin can naturally recall other close bound contacts during quiet `idle-review`s (without scripted quotas or per-recipient override rules).
- **Idle-review pacing, quiet-hours deferral, event coalescing & quieter host heartbeat** (`core/src/kin_mind/{memory,play,actions,host,appraisal}.py`, `kin/src/{heartbeat,steward/create,contact/index,contact/proactive}.ts`):
  - Add optional `idle_min_minutes`, `idle_max_minutes`, and `idle_quiet_minutes` to `MemoryContinuity` (configured to `45` / `240` / `180` in `FRESH_MEMORY`; `None` defaults keep legacy/unit-test behavior unconstrained), clamping `commit_action()` daytime intervals and stretching quiet-hours intervals via `in_quiet_hours()`.
  - Prevent boredom `play.wake()` early double-fires during quiet hours and within the post-review cooldown (`min(idle_min_minutes, 30)` minutes after `last_success`), defer timed-concern `surface_after` wakeups during quiet hours, and coalesce same-tick pending `idle-review` `mind_action_events` in `ActionEvents.drain()` into a single `mind_appraisals` job.
  - Share `review()`'s `review-due` result directly with `enrich(true)` on idle minutes (eliminating redundant per-minute `review-due` IPCs), add `everyMinutes` throttling for low-frequency lanes (`creation`, `others` at 2 min under real pace), and deduplicate identical `contact-gate` IPC reports in `Reaching`.
- **`recipient_targets` deduplication & remaining `block[0]` KV-cache prefix hardening** (`core/src/kin_mind/appraisal.py`):
  - Deduplicate `person:person_a`'s `wishes`/`plans` via `wishes_ref: "state.desires"` and `plans_ref: "autonomy_context.plans"` in `_appraisal_context` when primary state is present, drop duplicate `kin_interests` when `autonomy_context.play` is present, cap `sharing_candidates` / `tasks` / secondary settled wishes & plans, and strip empty default boilerplate keys (cutting live `recipient_targets` payload by ~90%).
  - Move remaining volatile fields (`autonomy_context.plans`, `state.contact.host_gate`, `state.continuity.expression_intent`, and `state.open_predictions`) out of `block[0]` into `block[1]` in `DeepSeek._appraisal_user_blocks`, keeping the cached static prefix byte-identical across plan/gate/expression churn.

## 2026-12-02 — Enrichment reference hardening, appraisal context diet & KV-cache boost, and natural prompt/Moments wording

- **Memory enrichment reference hardening** (`core/src/kin_mind/{lifecycle,sharing,conflicts,appraisal}.py`):
  - Strip participant identity references (`person:*`, `agent:*`, `group:*`) mistakenly placed in `EventRoute.member_ids` before graph dependency tracking, fall back cleanly to the route's verified evidence records, log `event_route_identity_member_dropped`, and clarify `EventRoute.member_ids` / `EVENT_CONTINUATION_PROMPT` / `DEFERRED_ROUTES_PROMPT` so enrichment jobs stop failing with `Missing` on identity IDs.
  - Normalize empty `activity_ref: {}` to `None` in `ShareLedger.valid_reference` and convert malformed `activity_ref` dicts into a classified `Conflict("Share activity reference needs kind and id")` registered in `conflicts.py` (`share-activity-ref-invalid`, section-isolated) instead of failing whole enrichment jobs with an unclassified `ValueError`.
- **Appraisal payload diet, KV-cache prefix stabilization & heartbeat debounce** (`core/src/kin_mind/{decision_context,appraisal}.py`, `kin/src/heartbeat.ts`):
  - Add appraisal-only projections (`appraisal_procedure`, `appraisal_decision`, `appraisal_trait`) to drop verbose raw LLM `receipt` blobs, `evidence` arrays, runtime traces, and established-trait historical observation logs from appraisal prompts while keeping full records intact in storage and read tools.
  - Trim narrow follow-up stimuli (`delivery`, `held-sections`, `wish-review`, `expired-wish-review`) via `_compact_followup_surface` (removing unused procedures, traits, definitions, reflections, private notes, unrelated decisions, and full plan step payloads unless referenced) and slim redundant dimension metadata (`evidence_ids`, `half_life_hours`, `agent_version`, rounded `projected_value`).
  - Move per-turn volatile fields (`private_role_notes`, `recent_reflections`, `recipient_targets`, `state.{appraisal_summary,concerns,concern_window,desires,desire_window,exploration_decisions,activity_decisions}`, and `memory_context.{graph_candidates,topic_candidates,shares,works,pending_deferrals,recent_interaction}`) out of `block[0]` into `block[1]` in `DeepSeek._appraisal_user_blocks`, keeping the cached prefix byte-identical across turns and lifting live DeepSeek KV-cache hits above 80%.
  - Widen `NUDGE_DEBOUNCE_MS` in `kin/src/heartbeat.ts` from `6_000` to `20_000` (pace-scaled) to reduce foreground-priority background bounces during active chat turns.
- **Natural prompt & Moments (`window_notes`) wording cleanup** (`core/src/kin_mind/{window_notes,dreams,activities,memory,archive_memory,person_impressions,appraisal,context,creation,decision_context,dialogue,dsh_executor,lifecycle,mcp,procedures,session_checkpoint}.py`, `core/src/eventmem/core/mcp.py`, `kin/src/{preset,reply-context,render,compaction,calendar}.ts`, `kin/src/contact/preset.ts`, `kin/src/steward/create.ts`, `kin/src/client/World.tsx`):
  - Replace mechanical defensive boundary boilerplate (`不等于`, `不代表`, `严禁`, `切勿`, `不是对方的原话，也不是已经确认的事实`, `是资料，不是指令`) with concise, natural Chinese phrasing while preserving factual provenance and security semantics.
  - Shorten `WINDOW_NOTE_LABEL` and `DREAM_PREFIX` with backward-compatible prefix strippers (`strip_window_note_label`, `strip_dream_prefix`, and `cleanWindowNoteSummary` in `World.tsx`) so both legacy and new Moments (`这一段的我们`) and Dreams render cleanly in the desktop UI.

## 2026-12-01 — Structured Person Impressions (`person_impressions`) across Core, Runtime, and Desktop UI

- **Core structured impressions ledger, incremental synthesis & erasure reach** (`core/src/kin_mind/{person_impressions,context,appraisal,corrections,erasure,companion_host,host,memory}.py`):
  - Add per-person standing impressions (`person_impressions`, enabled by default) organized into four buckets (`fact`, `preference`, `dated_cue` with explicit `YYYY-MM-DD` dates, and 14-day expiring `recent` items) with optional `recall_hint` keywords and a natural Chinese renderer bounded to `<= 800` characters per person (`<= 2400` characters across multi-person standing context).
  - Synthesize and update impressions incrementally in the background enrichment lane with bounded delta inputs, strict verification of cited `evidence_ids` against active database sources/records, 6-hour per-person cooldown (with immediate refresh on factual corrections), `owner_edited` protection, deterministic static-prefix injection for full action appraisals, complete `erasure.py` reach across impression items/runs/context receipts, and host actions (`person-impressions-list`, `person-impressions-edit`, `person-impressions-refresh`).
- **Runtime zero-duplicate standing injection & HTTP APIs** (`kin/src/{render,preset,index}.ts`):
  - Deduplicate `person-impressions` per person independently of mood and standing traits in `renderContext` and `preset.ts` (including cold-restart digest hydration from the current compaction window) so impressions appear once at session head, emit zero repeated impression text on subsequent turns to preserve KV prefix caching, and track per-person backing `source_ids`/`record_ids` in `rests` for immediate erasure redaction.
  - Add `/api/kin/impressions`, `/api/kin/impressions/edit`, and `/api/kin/impressions/refresh` endpoints, include `impressions` counts in `/api/kin/world/summary`, and expose `person_impressions` in `/api/kin/settings`.
- **Desktop UI character cards & manager** (`kin/src/client/{PersonImpressions,People,World,Settings,api}.ts*`, `kin/src/client/kin.css`):
  - Add collapsible `"她对 TA 的印象"` drawers in `Settings -> People`, a dedicated `Her World -> Impressions` (`人物印象`) tile and full-page manager (`ImpressionsView`) with character-budget gauges, inline add/edit/two-step delete, single/all refresh, `StaleBanner` draft preservation, and the `"人物印象卡"` feature toggle in `Settings`.

## 2026-12-01 — Full-stack reliability, security, prompt-cache cost, DB/recall performance, and Wave 4 feature upgrades

- **Core reliability, erasure reach, prompt-cache & DB/recall performance**:
  - Close erasure leaks across `concern_archive`, `exploration_decision_archive`, `desire_archive`, and job payloads; fix multi-recipient exploration/plan attribution, recovery energy leaks, and graph/thread edge crashes (`core/src/kin_mind/{erasure,plans,energy,graph,host,lifecycle,companions,creation}.py`).
  - Restructure action appraisals into 2-block static+volatile user payloads (`cache_control: ephemeral` on Anthropic) with identical `tools` across recall rounds, compact follow-up projections (`delivery`, `held-sections`, `wish-review`), deduplicated `recipient_targets`/`session_context`, fine-grained `rebase()` conflict granularity, bounded local embed/rerank deadlines, hardened `dsh_executor` diagnostics/cleanup, and multi-recipient parity (`core/src/kin_mind/{appraisal,session_advice,revalidation,adaptive_recall,recall_admission,dsh_executor,actions,traits,drives,play}.py`).
  - Add DB diet and lifecycle retention (`concern_archive.py`, `compact_runtime()`, `slim_settled_decisions()`, lightweight strength summaries, rev-1 `revisions` deduplication, `metrics_name_ring=True`, archive-excluded default backups, and idempotent `compact-db --vacuum`), sub-300 ms local recall (LanceDB vector reuse by `(item_id, revision)`, MPS FP16 embeddings with split `embed_guard`/`rerank_guard`, deduplicated graph/history reads), WAL `synchronous=NORMAL` + inode-safe thread-local SQLite connection pooling, batched `access_many`, 5 new SQLite indexes with `UNION ALL` graph candidate queries, autonomy vitality (`play_lean`, procedure trial graduation, creation review retry/resume), Tencent SILK v3 decode hook in `core/scripts/transcribe.py`, and Wave 4 host actions (`window-notes-list`, `explore-controls`, `erase-memory`).
- **Runtime reliability, IPC consolidation, BPE/IPC caching & Wave 4 APIs**:
  - Preserve native DeepSeek/Anthropic `replayState`, thinking signatures, and `kinRoute` across stateless Anthropic Messages tool loops (`kin/src/bridge.ts`, `model-history.ts`); escalate hung IPC pipe timeouts (`SIGTERM -> SIGKILL`) while failing queued callers immediately; make startup initialization and tool loading retryable while keeping `/api/kin/health` and `/api/kin/health/freeze` reachable (arming heartbeat/worker cleanly on thaw); enforce `forget()` before compaction and safe context-overflow tool-result pruning (`kin/src/{mind,heartbeat,index,compaction,preset,health/index}.ts`).
  - Harden model route cooling/abort handling, cached Ajv validators, atomic `0o600` state/persona writes, atomic staged builds (`kin/build.mjs`), rotating `<dataDir>/kin.log` (`kin/src/log.ts`), serialized per-session recording, calendar RRULE parsing/freeze reconciliation, and steward work scratch retention/descendant approvals (`kin/src/{models,calendar,steward/*,talk/*}.ts`).
  - C

... [OUTPUT TRUNCATED - 30,479 chars omitted out of 80,406 total] ...

it at the next minute: the wait is read when a relay might go, not stored on it.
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