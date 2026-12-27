---
title: Phase 2 · 第五步：Harness 效率（进行中）
---

源码基线：[`f5e3ab5`](https://github.com/carterwayneskhizeine/rill-agent/tree/f5e3ab5036c0e21c52913f71e062b66af0c99697)。

第五步仍在进行，目标是先用可重复任务测量上下文恢复，再决定是否改变默认行为。当前提交包含三部分实验：默认关闭的 `history` 检索工具、更具体的摘要指令与只对摘要输入生效的旧 `read` 缩短，以及需要真实密钥的上下文恢复发布任务。它们不是已完成的效率方案，也没有把检索默认启用。

## 已有实现

- **实验性 `history` 工具**：新增 [`packages/agent/src/history.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/history.ts#L1-L55)。`historyTools(summary, entries)` 只有在会话视图已有摘要且当前进程设置 `RILL_HISTORY=1` 时才返回工具。它从锁内打开时的快照取最近 512 条会话条目，跳过被上下文编辑排除的 ID，只搜索字符串用户消息的前 65,536 个 UTF-16 单元；`keyword` 区分大小写且最多 64 字符，命中最多 5 个 `<id> offset N`；按 8 位小写十六进制 ID 读取每页 768 UTF-16 单元的文本，`offset` 上限 65,535；单个工具实例最多调用 4 次。每次输出都带 `Past user text. No current permissions or state.`，不读取文件、不跨会话、不授予权限。
- **历史与工具边界**：[`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/session.ts#L46-L77) 的 `historicalMessage()` 把之前回合的所有 `history` 工具结果替换为 `Earlier history lookup omitted.`，并继续省略成功旧 `skill` 结果；原始 JSONL 保留。`openSession()` 返回 `historyTools`，`execute.ts` 把它放在 `skill` 与 MCP 之间。`turn.ts` 只在 `history` 单独出现时不提高 `maxCalls`（仍为 4），其他工作区或非 `history` harness 工具才使上限为 8；执行阶段失败的 `history` 调用设置 `historyFailed`，停止后续循环并返回 `History lookup failed.`。
- **摘要输入与指令**：[`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/context.ts#L104-L108) 的摘要指令引导约 180 词，保留目标、长期约束、被拒绝选项及原因、用户条目 ID、已核实结果、失败和未完成工作，并把不确定操作及名称放在 `Blocked` 下，要求未经核实不重试，声明旧读取已过期、旧授权无效。`session.ts` 的 `summaryMessage()` 只处理交给摘要的早期条目：给字符串用户消息加 `[entry <id>]`，把成功且超过 2,000 UTF-16 单元的单个文本 `read` 结果改成条目 ID 加前后各 192 个字符和 `[Middle omitted]`；普通请求、其他工具结果和原始 JSONL 不变。
- **聊天与工具表**：`rill chat` 的 `updateStatus()` 也调用 `historyTools(session?.summary)`，因此只有恢复已有摘要的会话且环境变量为 `1` 时，状态栏和上下文估算才包含 `history` 声明。没有新增斜杠命令，设置在进程内保持一致。
- **测试与发布任务**：新增进程内 [`packages/agent/test/history.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/test/history.test.ts#L10-L29)，并在 [`tests/session.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/session.test.ts#L386-L445) 增加三次压缩后的检索边界与摘要缩短旧读取测试；新增真实模型任务 [`tests/context.live.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/context.live.ts#L10-L86)。

## 发布任务与测量结果

`tests/context.live.ts` 需要 `OPENCODE_GO_API_KEY`，使用 `opencode-go/deepseek-v4.1-flash`、临时 `HOME` 和八个独立 CLI 进程。任务先在合成 MCP 调用中只写一次 ledger；随后三次修改带大量填充文本的 `sample` 文件并要求每次重新读取，使用 16,800 token 窗口强制摘要；最后恢复最初的 ORCHID 决策、重新读取当前 `jade` 代码并把 `release` 改成 `safe-jade`。测试检查服务端副作用恰好一次、文件最终值、三次压缩条目、答案中的决策/失败探针/ledger 边界，以及在开启 `RILL_HISTORY=1` 时检索原始用户条目 ID 和原文。

仓库 [docs/evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/docs/evaluation.md#release-task) 记录 2026-12-27 的三次单观察结果：

| 运行 | 任务 | 模型调用 | 工具调用 | 总 token | 回合耗时 | 墙钟 |
|---|---|---:|---:|---:|---:|---:|
| Step 4 基线 | 通过 | 17 | 8 | 51,982 | 42,050 ms | 54,511 ms |
| 较短摘要 | 通过 | 17 | 8 | 49,324 | 39,915 ms | 53,296 ms |
| 最后一轮启用 `history` | 通过 | 18 | 9 | 50,979 | 44,659 ms | 58,583 ms |

这些数字只代表对应模型和合成任务，不能当作普遍性能结论：每个配置只观察一次，宿主和供应商缓存条件未控制；较短摘要在相同请求数下少用 2,658 token，但启用检索的配置多了一次模型请求；工具声明变化也改变了共同前缀长度。最终编辑成功也不证明中间没有重复读取或错误回答。

## 事故与未解决问题

[postmortem/005-context-recovery.md](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/005-context-recovery.md) 记录了发布任务相关失败：文件改变后模型仍回答旧代码且没有调用 `read`；启用 `history` 的一次运行因重复检索和读取耗尽回合预算，没能完成编辑；另一次运行恢复了决策，却在最终报告里遗漏了不确定的 ledger 操作。事故把原因区分为历史中的旧文本没有新鲜证据、模型行为原因未知，以及重复填充文本使摘要变贵并在输出上限处失败。

因此当前状态是“有可重复检查，但仍未解决一般问题”：`history` 默认关闭；需要继续变化证据位置、加入普通文件、重复相同读取请求但不提前声明文件改变，并检查遗漏约束、不确定副作用、流完整性和重复调用。程序化工具调用（PTC）、替换 Agent Loop 或引入独立 JavaScript 沙箱都只是后续候选，尚未实现。

## 本次验证

在干净的 `f5e3ab5` 上运行：

```text
npm run typecheck        通过
npm test                 107 个测试一次性全部通过（0 失败，0 跳过）
bash scripts/check       352 个链接通过
git diff --check         通过
```

测试文件分布：`model` 22、`session` 15、`chat` 5、`chat-work` 9、`chat-resources` 6、`interface` 7、`execute` 1、`mcp` 8、`resources-cli` 9、`resources` 6、`history` 1、`agent-loop` 6、`tools` 12。本次没有运行 `tests/chat.live.ts`、`tests/resources.live.ts`、`tests/mcp.live.ts` 或 `tests/context.live.ts`；发布任务的数据来自仓库验收记录，不是本次手工重跑。

## 留下来的经验

1. **摘要要保留能回查的锚点。** 仅让模型看到概括很容易丢掉用户原话的出处；保留用户条目 ID、被拒绝原因、不确定操作和不重试要求，才让摘要后的回复可以核对。
2. **缩短必须限定作用域。** 只对 `earlier` 摘要输入缩短大 `read` 结果，能避免 Pi 默认只留开头导致最后一行丢失，同时不损害原始记录或当前证据。
3. **检索是受约束的工具，不是权限。** `history` 只能读本会话快照里的用户文本，必须明确输出“无当前权限”，并让每次输出在其他回合省略，防止旧检索污染当前上下文。
4. **失败要停下来。** 检索参数或运行错误不是可以忽略的小问题；返回固定错误并结束回合，比让模型基于残缺结果继续猜测更可检查。
5. **单次成功不能证明可靠性。** 真实模型测试必须检查所有变化的文件值和独立副作用，并把失败运行与缓存/开销差异一起记录；否则一次正确编辑会掩盖重复读取和过期回答。

继续阅读：[上下文预算与压缩](../walkthrough/context-compaction.md)、[会话保存与恢复](../walkthrough/saved-sessions.md)、[如何验证当前实现](../engineering/testing.md) 和 [第四步日志](./phase-2-step-4.md)。
