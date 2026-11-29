# 交接：稳定性现状、故障分类与下一步

> 写于一次深度读代码之后（core + dsh-kin，DSH 0.2.2-rc.5 基座）。目的不是列愿望清单，
> 而是把**已经查清的事实**、**这次改了什么**、**下一步按什么顺序改**留给人接手。
> 指标本身的机制见 [METRICS.md](METRICS.md)。

## 1. 现在这台机器在跑什么（事实）

| 项 | 值 |
|---|---|
| DSH | 0.2.2-rc.5（`engines.dsh` 要求 `>=0.2.2-rc.5 <0.3.0`） |
| 插件 | `dsh-kin`，以 `link:` 方式挂进 profile，源码直装，不是 npm 包 |
| 前端 / 构建 | `kin/lib` 与 `kin/src` 时间戳一致，构建产物与源码同步 |
| Python | 3.13 venv，装 `vector`（lancedb / numpy / pyarrow）与 `graph`（igraph） |
| 未装 | `local-embedding`（无 sentence-transformers）、`media`（无 docling） |
| 心智库 | 单文件 SQLite，约 190 MB，139 张表；`vectors/` 约 47 MB LanceDB |
| 内容量 | records 1259、graph nodes 1413、appraisals 667 complete、attempts 1616 |

`attempts` 的分布本身就说明了问题出在哪：**committed 349 / failed 1224 / quarantined 38 /
abandoned 5**。1224 这个数字看起来像"评估成功率只有 22%"，实际不是——见下。

## 2. 失败分类（有证据，不猜）

| 类别 | 证据（attempts 账本） | 判定 |
|---|---|---|
| **未计费的等待** | 203 个行，`outcome=failed`、`charged=false`、`calls=[]`，`waiting_reason` 是 `deepseek-foreground-priority` 或 `deepseek-background-capacity` | **不是失败**。没有任何模型调用，行仍在队列里等下一次。问题在**上报**，不在调度。 |
| **供应商 502** | 508 条 attempt 记录，集中在两天（363 / 99），另有 56 个受影响的行 | 按设计走 transient 通道：不计费、60 s 起指数退避到 30 min、最多 8 次（约 2 小时），仍不行才搁置；供应商恢复后 `resume_after_provider` 把只因这次断供搁置的行放回队列。**已处理**，成本只是延迟。 |
| **运行时冲突** | `event-target-changed` 13 行、`event-thread-changed` 10、`duplicate-keys` 7、`mind-revision-changed` 5、`appraisal-inputs-changed` 2 | 前四类在 `conflicts.py` 里登记为 `runtime` + `handling=reuse`：重试**复用已存提案**、不重新问模型，冲突签名带上新的 `actual` 版本，所以不会误判成"同一个错误两次"。**按设计收敛**。`duplicate-keys` 是 `semantic` + `block`，那是模型输出本身的缺陷（一次评估里给了重复的 key），不是竞态。 |
| **证据消失** | `Missing` 16 行、`evidence-source-unavailable` 3 行 | 来源被删除或换了版本，终态或重判；属于删除语义的正确反应。 |
| **schema 漂移** | 1 行 `memory.graph.links=extra_forbidden` | 模型多给了一个 schema 不允许的字段。一次性，不是模式。 |
| **搁置（quarantine）** | 当前 1 行，原因 `charged-attempts-exhausted:4` | 真实需要人处理；`appraisal-triage` 是入口。 |

结论：**没有"评估系统大面积坏掉"这件事**。真正存在的问题只有两个：

1. **上报口径把等待算成了失败**——每日检查只在 `deepseek-foreground-priority` 时把
   `failed` 改记成 `waiting`，`deepseek-background-capacity` 等其余等待原因照旧算失败。
   于是"这一天她一次评估也没做成"会在**只是排队等后台容量**的日子里触发，
   看页面的人会去查一个并不存在的模型故障。
2. **一次评估失败 = 整轮状态不动**（架构性，见 §4）。它不制造错误数据，只让她的情绪、
   日记、梦在这段时间里停住；这是为什么"做事线的可用性"值得当成一线指标。

## 3. 这次提交改了什么

`kin/src/health/checks.ts`（`daily`）：把"未计费、带等待原因"的尝试一律记为 `waiting`，
不再只认 `deepseek-foreground-priority`。

- 判据收紧到**未计费**（`charged !== true`）且**有等待原因**（`waiting_reason` 存在，
  或错误码就是前台让路），所以计费的失败（真的调了模型、真的出错）仍算失败，
  被搁置的行仍算搁置。
- 效果：`reviews.waiting` 反映真实排队，`failed` 只剩真的失败，
  "一次评估也没做成"的告警重新变得可信。
- 回归用例加在 `kin/dev/e2e-review-health.mjs`：后台容量等待 7 条、计费失败 1 条，
  断言前者归 waiting、后者归 failed 且仍触发告警。

**没有做**的事，以及为什么：
- 没有给账本新增 `waiting` 这个 outcome——`attempts.OUTCOMES` 是跨模块契约，
  改它要同时动 `recovery.py`、`operational_status.py` 和若干断言，收益只是措辞更准；
  上报层改一行就能拿到同样的真相。**等真有第二个消费者需要它再改。**
- 没有调 `MAX_TRANSIENT_FAILURES` / 退避曲线。2 小时的重试窗口对现在的供应商够用，
  拉长只会让"断供"更难被看见。
- 没有动 `appraisal.py`。

## 4. 欠账清单（按"改完能少掉哪一类故障"排序）

### P1：值得做，改动小，有明确验收

1. **把"状态停更"变成可观测量。** 现在没有任何指标回答"她的分数多久没动过"。
   提议：宿主在每次回复前记录 `mind_state.revision`，若连续 N 轮（比如 12 轮）
   或连续 M 小时（比如 6 小时）没有新 revision，就在健康页给一条 warn，
   文案指向"做事线是否在排队"。**不做**：不要因此自动重跑评估——那会把
   一次排队放大成一阵风暴。
2. **区分 429 与 5xx。** 两者现在走同一个 `TRANSIENT_PATTERN` 和同一条退避曲线。
   429 是"慢一点"，不是"坏了"；把 429 的首次退避从 60 s 降到 15–20 s，
   5xx 保持原样，能省掉一部分没必要的搁置。改动点在 `appraisal._transient_failure`
   的 delay 计算，一个分支。
3. **搁置行的一键处理。** `appraisal-triage` 已经是 host 的 operator action，
   但页面只给了一条"去终端跑"的提示。把当前搁置行连同 `repair_reason` 显示出来、
   给"放回 / 结束"两个动作，是把运维成本从"读代码"降到"点一下"的最小改动。

### P2：结构欠账，要等有稳定窗口再做

4. **`appraisal.py` 拆分**（4302 行）。**不要按行数切**，按已有的职责边界切：
   证据准备（压缩/冻结/预算）、提交各 section（memory / graph / plans / habits /
   continuity）、失败分类与队列状态机。失败分类这一块已经是独立模块（`conflicts.py` /
   `attempts.py`），说明这种切法在这个代码库里走得通。
5. **Python ↔ TS 的 JSON 契约没有共享类型。** `host.py` 的 action 分发有 1000 行 if/elif，
   宿主侧对应的类型是手写的。最小做法不是上代码生成，而是**把 action 名和载荷版本
   收敛到一张表**（两端都读），让新增 action 时必须两边同时改。这件事的价值不在类型安全，
   在于"改名不会静默坏掉"。
6. **`operational_status` 与健康页的重复口径。** 现在"失败/等待/搁置"在三个地方各算一遍
   （账本、`operational_status`、`health/checks.ts`）。这次只修了最外面一层；
   收敛成"账本出事实、上层只做展示"是更彻底的做法。

### 明确不做

- **不**把 Core 搬进插件进程。双进程是刻意的隔离：Core 崩了不影响普通编码会话，
  插件的模型线也不被 Python 拖住。
- **不**做按收件人的记忆分区。`AGENTS.md` 写得很清楚：一份记忆、由她自己判断说多少，
  这不是遗漏而是产品立场；要改先改那份文档。
- **不**把 `vector` / `local-embedding` 变成默认依赖。两个 extra 互斥，
  装错一次就是一次起不来的故障。
- **不**给所有维度加短期动机。两个维度（`initiative` / `curiosity`）够用，
  扩到七个只会让状态块变长、行为更难解释。

## 5. 怎么验证

```bash
cd core && uv run python -m pytest -q            # 全量，改动前后各一次
cd kin && npm run typecheck && npm run build
node dev/e2e-review-health.mjs                   # 本次改动的回归
node dev/e2e-health.mjs                          # 健康路由 / 冻结 / 看护
npm run e2e:all                                  # 17 套，发布前必跑
```

只改上报口径时，`pytest` 与 `e2e:all` 的结论应当逐项不变；唯一允许的变化是
`reviews` 里 `waiting` 变多、`failed` 变少。

## 6. 还没答案的问题（留给下一个人）

1. **502 到底是谁的**？账本里存了 `http_status` 与 `provider`，但没按路由聚合。
   如果集中在某一条 relay 路线上，回退顺序比重试次数更值得调。
2. **本地嵌入为什么没装？** `vectors/` 有 47 MB 数据，说明向量确实在写；
   但 venv 里没有 `sentence-transformers`，`recall_observations` 里也普遍是
   `score: null`。要么走的是远程 `embedding` 角色，要么召回实际只剩 FTS5。
   这决定了"换一种说法找同一件事"到底能不能用，值得一次定向确认。
3. **`energy.enabled` 的默认值是 `false`，靠插件打开。** 如果有人在别的 profile
   里直接跑 Core，精力是关的而界面看不出来。要不要让 Core 在初始化时显式记录一次
   "由谁打开"，是个小决定。
4. **`profile_reviews` 没有周期性体检。** `baseline` 每次最多 ±2 分，
   一年可以漂很远，目前只有手动撤销。要不要一年一次的"底色回看"，取决于主人对人设漂移的容忍度。
