# 内部鲁棒性：一道故障能走多远

这份文档回答一个问题：KIN 内部某处坏了（模型、心智、信道、压缩、状态文件），最远会影响到谁。每条都对应代码里的一处降级，`dev/` 里有对应的用例。

## 故障会停在哪一层

| 坏的东西 | 停在哪 | 谁还在工作 | 依据 |
|---|---|---|---|
| 摘要模型（压缩） | 压缩这一轮 | 回合照常回复 | `compaction.ts`：两次不达标或流报错就改用**机械检查点**（把最近 12 条记录原文压进 `Critical Context`），历史仍被替换、请求变小后重试 |
| 所有模型路线都装不下请求 | 这一次请求 | 下一轮（DSH 压缩后） | `models.ts`：物理上限拒绝 `CONTEXT_WINDOW_EXCEEDED` → DSH overflow 恢复 → 压缩（现在必然成功）→ 重试 |
| 回复边界未就绪 | 回复封套 | 回复本身 | `models.ts`：无 target 时按纯文本来，不再抛 `REPLY_CONTEXT_MISSING` |
| Core（Python 心智） | 依赖它的那一步 | 回合继续、页面继续 | `mind.ts` 每次 `mind.call` 默认 45 秒超时；`preset.ts` 每处心智交互都有 `.catch`（recall skipped / not recorded yet） |
| KIN 的 HTTP 路由 | 那一个路由 | 其它路由与 DSH | `index.ts` 的 `route()` 统一 try/catch → 500 + 错误消息；`await ready` 也在 try 里 |
| 心智启动 | 启动那一段 | 插件装载、其它插件 | `index.ts`：唤醒有界重试，失败只 `ready.catch(log)`，不阻断装载 |
| 状态文件（JSON） | 那一个文件 | 启动与页面 | `load()`：解析失败记一条 warn、用默认值 |
| 某个通道（微信/飞书）起不来 | 该通道 | 其它通道与对话 | `channels/index.ts`：`open()` 的拒绝被 catch 并记日志 |
| 任何没人 await 的 Promise | 那一条 Promise | 整个 dsh-web 进程 | `log.ts` `catchStrayRejections`：写进部署日志，不让 Node 因 unhandledRejection 退出 |

## 没有隔离的那一层

dsh-kin 是**在 dsh-web 进程内**的插件（Core 是独立 Python 进程，插件不是）。所以：

- **同步 CPU 占用会卡住所有人**：事件循环被占满时，其它会话和页面一起停。这也是把 token 估算从 cl100k（66 万字符 9.5 秒、重复汉字 22 秒/4k）换成 O(n) 字符上界（毫秒）的原因。
- **未捕获异常仍然是致命的**：`uncaughtException` 不接管（进程状态未知），由 systemd `Restart=always` 拉起，代价是所有会话断一次。
- 真要彻底隔离，只能把插件也拆成独立进程走 IPC——那是架构变更，现在不做。

## 内存：只拦真正的失控

systemd 给 `dsh-web` 设了硬上限（`MemoryMax=1.8G` / `MemoryHigh=1.2G` / `TasksMax=512`，3 GB 主机），那是属于主人的闸。她的部分由插件自己做，不依赖她判断：

- `src/pressure.ts` 每分钟读本进程自己的 cgroup（v2 `memory.current|max`，回退 v1）；
- **占用 ≥ 90%** → 把 Core 的后台模型容量降到 1（`configure-model-capacity`）、记一条 `pressure-throttle` 降级；
- **占用 ≤ 70%** → 恢复到 `mind-config.json` 里的值；
- 中间带不回弹（回差），所以不会在阈值附近抖动；
- 读不到 cgroup 就什么都不做——不会因为读不到而误伤。

也就是说：压力下她会**少干后台活**（少联系、少探索），但不会变迟钝、不会被 OOM 杀掉。用例 `dev/e2e-pressure.mjs` 用合成 cgroup 覆盖 50%/95%/80%/50% 四步。

## 怎么查

```bash
sudo journalctl -u dsh-web.service --since '-1h' | grep -iE 'kin|compaction'
sudo grep -a '"event":"stray"' /var/log/kin.log | tail        # 被接住的 unhandledRejection
sudo grep -a 'compaction' /var/log/kin.log | tail            # 检查点被拒/退化为机械检查点
sudo grep -a 'request trimmed' /var/log/kin.log              # 不应出现：预留的裁剪路径
```

日志是 JSON 行，`level=warn` 的那几条就是降级发生的位置。

## 已知的、故意不作为错误上报的降级

- 机械检查点比模型写的检查点信息少；它保证"能继续"，不保证"记得全"。
- 心智没醒来时，人设与回忆块缺失，回复仍会发；页面顶部会写"她的心智还没醒来"。
- 通道起不来时，那条通道的入站消息不会到，其它通道照常。
