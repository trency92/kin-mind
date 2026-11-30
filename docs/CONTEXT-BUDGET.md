# 上下文预算：谁定价、谁压缩

`2026-11-30` 之前的实现在这条会话上把一次 9.3 万 token 的普通回合判成了 60.6 万，直接拒绝生成，而兜底的自动压缩连续五次失败——两次都是 KIN 自己的账，DSH 侧没有做错。这份文档记下当时的数据、现在的分工和还没有解决的部分。

## 当时发生了什么

| 来源 | 数值 | 怎么来的 |
|---|---|---|
| provider 回报的 usage（turn 159，最后一次成功） | **93,423** | `assistant/message` 事件里的 `totalTokens` + `cacheReadTokens`，也就是真正上线的 prompt |
| KIN 预检（cl100k） | **605,679** | `estimateRequestTokens` 把整条 message 对象 `JSON.stringify` 后再数 |
| 预检门槛 | **583,200** | `min(648,000 × 0.9, window − output − headroom)`，前一项先命中 |

差额的去处，逐项量过：

- 整条 message 对象里的 `source` 占 **141,834**：`source.sections[].text` 是正文自己的副本（时间块、状态块每轮都这样），而 `dsh-llm-pi-ai` 只把 `content` 块序列化上线（`replay.ts`），`source` 根本不出进程。
- `toolHistory` 同样不上线（pi-ai 里没有任何引用），却照样计价。
- 剩下的差额是 cl100k 对中文的过计：同一批文本 provider 记 0.46 token/字符，cl100k 记 0.7 以上。

后果不是一条报错，而是一个死锁：预检拒绝时 DSH 会走 overflow 恢复，而恢复要压缩；压缩时摘要请求本身带着 62.8 万字符的历史，八段检查点校验不通过（当时的日志只有一句 `incomplete checkpoint structure`，原始输出没落盘），于是每回合都失败一次。实测证明模型能处理这份输入：同样的 62.8 万字符直接打 provider，279,519 prompt tokens，175 秒，八段齐全。

## 现在的分工

| 环节 | 谁决定 | 数字从哪来 |
|---|---|---|
| 声明窗口 | KIN → DSH | `min(各路线 contextWindow, inputBudget)`，`inputBudget` 默认 648,000 |
| 压力压缩 | DSH `BasicCompactionEngine` | `tokenMeter` 里的 provider 实测用量，阈值 `min(0.9 × window, window − maxTokens − headroom)` = 487,232 |
| 物理护栏 | KIN 预检 | 每条路线 `window − (output + headroom)`；超了就跳过这条路线，全部跳过才整轮拒绝 |
| 溢出兜底 | DSH 恢复 + KIN 摘要 | 折叠摘要（见下） |

关键点：**DSH 只在它自己测到 487,232 时压缩**，而 KIN 的护栏在 1M 窗口上是 887,808（估）。估算仍比 provider 高 3–4 倍，所以护栏实际会在实测约 22–25 万时先触发——触发后走的是同一条恢复路径，压缩现在能成功，回合重试后继续，不会再变成"每次都被顶回来"。

声明给 DSH 的这对数字必须自洽：`window - 预留输出 - 32768` 不仅要为正，还要高过压缩后保留的原文尾部（`retainTokens` 20,000），否则 `dsh-compaction-basic` 的 `resolveCompactSpec` 会抛 `TargetPressureConfigError`，那条 lane 就永远无法压缩。所以预留输出最多吃到 `声明窗口 - 32768 - 20,000 - 1`，`inputBudget` 本身也有下限 `MIN_DECLARED_WINDOW` = 180,769。

## 折叠摘要

`compaction.ts` 把要压缩的记录分成若干「部分」：每部分按 50 万字符减去已产出检查点后的余量来装，每部分把上一部分的检查点作为 `Checkpoint so far` 前置，最后一部分的输出就是新检查点。单条记录即便本身超限也会独占一部分（宁可一大，不可丢一条）。校验失败时：

1. 把模型的原话（前 2000 字符）和"问了多少字符、答了多少字符"写进部署日志（`/var/log/kin.log`，0600）；
2. 把被拒的那份输出作为一条记录一起带上，附上拒绝原因再问一次（`That reply was rejected: …`）；
3. 仍不合格才抛出，错误里写明缺了哪些小节。

## 还没解决的

- **估算与 provider 计数仍不同源**：现在用的是字符分类上界（CJK×2、ASCII 字母数字与空白 ÷3、标点每个 1 token）。同一份 66 万字符的真实负载给 453k，cl100k 给 352k，provider 报 279k——上界保守约 1.6 倍，方向正确（只在真装不下时拦），但不再是"精确"。base64 这类高密度内容可能低算约一半；靠 32,768 的 headroom 和 provider 自己的 400 → overflow 恢复兜底。
- **不再用 tokenizer 做决策**：`js-tiktoken` 已从运行时路径移除（只留在这套 dev 用例里做"上界 ≥ 真实值"的对照）。原因有两层——它对重复汉字是病态的慢（22 秒/4096 字符块，660k 字符 9.5 秒），而且对 DeepSeek 本来就不准。上界是 O(n)，600k 字符约 10 毫秒。
- **`SUMMARY_CHARS` 是按一次实测定的**（62.8 万字符 → 27.9 万 token）。换 relay 或换 tokenizer 后要重新标一次，否则单批可能又超物理上限。
- **护栏单位仍是估算**：它保证"不把明显装不下的请求发出去"，不保证"发出去的都会成功"。真正的兜底是 provider 报 `CONTEXT_WINDOW_EXCEEDED` → DSH overflow 恢复 → 折叠摘要。
- **`MIN_DECLARED_WINDOW`（180,769）处只剩 1 token 余量**高于保留尾部（20,000）：合规但几乎没有余量让检查点压到阈值以下。没人会把预算设到那里，真要设就该同时调小 `retainTokens`。
