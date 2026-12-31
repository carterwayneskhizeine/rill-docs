---
title: 建议下一条消息如何生成
---

源码基线：[`a360db5`](https://github.com/carterwayneskhizeine/rill-agent/tree/a360db5911399266869808a2f39030b27398fb3c)。

在交互式终端里，模型回答结束后，Rill 可以用同一个模型再做一次**受限的小请求**，猜一条用户可能接下来要发的消息，显示在空编辑器里等待按 `Tab` 接受。它不是新的 Agent Loop，也不是会话历史的一部分：它只读最近几轮的用户和助手文本，不携带工具或系统提示，结果不自动发送，也不会被写进保存对话。

实现分布在两个模块：[packages/agent/src/suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/suggestion.ts) 负责构造请求、限制长度、清洗答案；[packages/cli/src/chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts) 和 [chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat-view.ts) 负责触发时机、作用域失效和显示。页脚显示工作区、分支、权限、模型、上下文和运行任务数；`/session` 中的 `Suggestions: on|off` 和 `/suggestions status` 给出建议开关与独立用量。

## 1. 什么时候发起

建议默认开启，可以用 `--no-suggestions` 或 `/suggestions off` 关闭。触发条件集中在 `chat()` 的 `send()` 收到 `finish` 事件时：

1. `event.report.reason === "stop"`：正常结束。失败、取消或被拒绝的回合不生成建议；
2. `suggestionsEnabled` 为真；
3. `event.session` 存在，也就是本轮确实写入了用户消息并保存了结果；
4. 回合没有失败或被拒绝的工具。Durable 工具钩子会让存在非 `ok` 工具结果的回合以 `error` 结束，因此这里只看 `stop` 就够了。

满足条件后，`finish` 把 `{ sessionId, turnId, model, messages }` 存进 `suggestionSeed`。真正的启动发生在 `perform()` 的 `finally` 中：[`send()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L497-L579) 的运行时 `turn` 请求已经返回，编辑器已经恢复可输入状态，`pending` 和 `controller` 也已清理；只有此时才取出 seed 并调用 `startSuggestion()`。

因此建议请求不会阻塞打字，也不会占住聊天当前回合并发或运行时里的对话 busy 状态。测试在建议请求等待期间用另一个 `rill model --session` 进程成功写入了同一会话——建议只调用客户端自己的 `piAdapter()`，不通过运行时，也不写数据库。

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as chat.ts
    participant R as 本地运行时
    participant D as Durable conversation
    participant A as suggestion.ts
    participant M as 模型 API
    U->>C: Enter 发送
    C->>R: turn 操作（socket）
    R->>D: conversations.run()：提交并等待
    D->>M: 正常模型请求与工具
    D-->>R: finish(report, session view)
    R-->>C: finish 事件
    C->>C: 保存 suggestionSeed
    C->>A: perform 结束后 startSuggestion(seed)
    A->>M: 一次无工具、无 system 的请求
    M-->>A: 文本 + usage
    A->>A: 清洗、限长、校验 stopReason / output / scope
    A-->>C: 结果（若作用域仍有效）
    C->>U: 空编辑器中显示建议，等待 Tab
```

## 2. 构造输入：`suggestionPrompt()`

[`suggestionPrompt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/suggestion.ts#L68-L88) 只保留对话中的文本并逐层裁剪：

- `recentTurns()` 遍历 `SessionView.messages`，只认 `user` 和 `assistant` 两种角色，每轮由用户文本和随后的助手文本组成；`toolResult`、工具调用参数和其他角色直接忽略。恢复会话时 `SessionView.messages` 已经是不含压缩头、过滤系统消息的活跃历史。
- 最多取最近 3 轮。
- 每条消息裁剪到 2,000 字符：前 1,400 字符加 `…` 加后 550 字符。
- 先按 6,000 字符限制整段对话记录，从更早轮次开始丢弃；只剩一轮仍超长时保留末尾 6,000 字符。
- 再用 `pi-ai/utils/estimate` 的 `estimateTextTokens()` 估算完整提示词，要求不超过 1,800 token（`SUGGESTION_MAX_INPUT_TOKENS`）；超出时继续丢弃更早轮次；只剩一轮仍超限时按每 token 约 3.5 字符估算可用空间，从末尾截断对话文本。
- 提示词由固定英文指令和 `Conversation:` 记录组成。指令要求用与用户最新消息相同的语言，只写一条简洁、具体、自然的下一句，最多 120 字符、单行，不加引号、标签或 Markdown；没有明确下一步时返回空答案，不调用工具。

这些限制保证建议请求只看到近期对话文字，不会把工具输出、文件内容、项目指令、Skill 正文或系统提示再次发给供应商。它仍会把所选用户和助手消息发给当前模型供应商，因此输入限制也是隐私边界的一部分。

## 3. 一次受限的模型调用：`suggestNextMessage()`

[`suggestNextMessage()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/suggestion.ts#L122-L167) 通过聊天客户端的 `piAdapter()` 打开连接，不新建适配器，也不切换供应商：

| 约束 | 实际值或行为 |
|---|---|
| 模型 | 触发回合的 `report.model`，也就是该回合选中的模型 |
| 会话标识 | `${sessionId}:suggestion:${turnId}`，与主回合的 `ProviderDoc.sessionId` 分开 |
| 请求内容 | `normalizeContext()` 包装的单条 `user` 消息，内容就是上方提示词；没有 `system` 消息，没有工具声明 |
| 输出上限 | `maxTokens: Math.min(maxOutputTokens ?? 1024, 1024)` |
| 缓存 | `cacheRetention: "none"`，不尝试复用主回合提示缓存 |
| 超时 | 默认 6 秒（`SUGGESTION_TIMEOUT_MS`）；`RILL_SUGGESTION_TIMEOUT_MS` 可设为正安全整数，最大 60 秒 |
| 取消 | 组合调用方传入的 `signal` 和内部超时计时器；任一方触发都会中止流并立即返回 |
| 停止条件 | 必须 `stopReason === "stop"`，且 `response.usage.output` 不超过本次 `outputLimit` |

`adapter.open()` 返回错误时不发请求。流用 `stream.result()` 等待完整结果，并用 `Promise.race` 与取消 Promise 竞争，避免供应商挂起时一直等待。任何异常、超时、取消、非 `stop` 停止原因或输出超限都只返回 `elapsedMs`（可能带已发生的 `usage`），不返回文本，也不在界面报错。

## 4. 清洗与接受

模型返回的文本还要通过 [`sanitizeSuggestion()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/suggestion.ts#L94-L103)：

1. 删除 OSC、CSI、字符集切换等常见 ANSI 控制序列；
2. 把其余控制字符替换为空格并合并连续空白；
3. 空字符串或按 Unicode 字符计数超过 120 个字符直接丢弃；
4. 如果结果与最近一条用户消息相同也丢弃，避免建议用户重复自己。

通过清洗的文本保存在 `ChatView.suggestion`。`ComposerEditor` 只在以下条件同时满足时绘制建议：

- 编辑器当前文本为空；
- 没有处于选择框模式；
- 当前不在等待回合；
- 有一个通过校验的 `suggestion`。

此时输入框上方显示 `Suggested next message · Tab accept`，空行占位文字换成建议内容。按 `Tab` 时，`chat.ts` 的输入监听器检查 `view.canAcceptSuggestion()`；如果可以接受就调用 `view.acceptSuggestion()`，把建议文本填入编辑器但不提交。随后用户可以修改或清空它。输入任意字符会让编辑器非空并隐藏建议；清空后建议重新出现。斜杠命令补全和选择框获得 `Tab` 时，建议让位给它们。输入新提示词或执行 `/new`、`/resume`、`/model`、`/thinking` 等会话/模型变化时，`invalidateSuggestion()` 清除当前建议。

建议不会改变保存对话或数据库条目。只有用户按 `Enter` 发送后，它才作为普通用户消息进入主回合并随该回合保存。

## 5. 作用域失效：拒绝迟到的回答

建议是异步的，可能在下一回合、切换会话或模型之后才返回。`chat.ts` 用三层检查丢弃过期结果：

- **`invalidateSuggestion()`**：在提交新提示词、切换会话、切换模型、`/new`、`/suggestions off` 和退出时调用；清空 `suggestionScope`、`latestTurnId`、`suggestionSeed`，中止 `suggestionController` 并清除界面建议。
- **作用域对象 `scope = { sessionId, turnId, model }`**：`startSuggestion()` 为每个请求创建独立对象；返回后先比较 `suggestionScope === scope` 并检查 `suggestionAbort.signal.aborted`。
- **当前状态复核**：再检查 `session?.id === scope.sessionId` 和 `latestTurnId === scope.turnId`；任一不匹配就不显示结果。

测试用“延迟释放”的脚本化响应验证三种竞态：新回合开始后旧建议不显示；`/new` 之后不显示；`/model` 切换后也不显示。测试还确认建议文本没有写进会话，后台建议请求等待时会话仍可被其他进程写入。

## 6. 独立用量与开关

建议请求的 `usage` 不并入回合的 `usage`，也不写进对话条目。`chat.ts` 用独立 `suggestionStats` 统计请求次数、总/输入/输出 token 和最后一次耗时，`/suggestions status` 显示：

```text
Suggestions: on · requests 2 · tokens 50 (in 40, out 10) · last 120ms · tracked separately, never saved unless you send them.
```

这些统计只在当前聊天进程内有效，重启聊天后从零开始；侧边栏和 `/session` 只显示开关状态。`/suggestions off` 和 `--no-suggestions` 都会停止后续请求并取消当前请求；`/suggestions on` 只打开后续请求，不会为上一回合补发。`/suggestions` 不接受其他参数，多于一个参数或未知动作会显示用法提示。

推理模型可能把 1,024 token 输出额度用于内部思考，导致没有可见文本或超过 6 秒超时。此时请求仍计数、耗时仍更新，但没有建议出现。`piAdapter(thinking)` 的所选推理档位会进入建议流请求，因此模型支持且开启推理时，思考也会影响建议的输出额度；这个限制与“失败保持静默”的设计一致。

## 7. 测试与实验

```bash
cd /root/Code/rill-agent
node --test --test-name-pattern='suggestion|Suggestions' packages/agent/test/interface.test.ts packages/cli/test/chat-work.test.ts
```

- [packages/agent/test/interface.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/interface.test.ts#L104-L217)：用模拟适配器检查输入裁剪、输出上限 1,024、独立会话 ID、ANSI 清洗，以及超长、重复、工具调用、错误、超时、取消的静默行为。
- [packages/cli/test/chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-work.test.ts)：在真实 tmux 终端检查 `Tab` 只填充不发送、输入和选择框让位、关闭开关、超时、失败、工具式回答和迟到结果。
- [packages/cli/test/chat-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-fetch.ts)：用 `suggestionMode` 文件控制脚本化响应（默认、`error`、`hang`、`late`、`tool`、`garbage`、`long`、`custom`），并检查所有建议请求的 `tools` 为空。

自己动手：在一次性工作区启动 `./rill chat --workspace "$demo"`，发送触发正常回答的消息，观察建议出现后按 `Tab`、修改文字、再清空编辑器；用 `/suggestions status` 查看独立用量，然后 `./rill runtime stop` 后用 SQLite 只读查看 `entries`，确认只有真正发送的文本进入了会话。

## 8. 自己阅读与思考

- [suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/suggestion.ts#L7-L167)：从常量、`recentTurns()`、`suggestionPrompt()`、`sanitizeSuggestion()` 读到 `suggestNextMessage()`，对照每条上限的来源。
- [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L92-L117) 与 [startSuggestion()/send()](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L497-L579)：看 `invalidateSuggestion()`、`perform()`、`startSuggestion()`、`send()` 中的 seed 和作用域检查如何配合。
- [chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat-view.ts#L102-L141)：看 `ComposerEditor` 如何在空编辑器上叠加建议显示，同时不改变 `Editor` 原有输入和补全逻辑。
- [interface.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/interface.test.ts#L122-L217)：看模拟适配器怎样覆盖成功、错误、挂起、超长、重复和工具调用响应。

思考题：

1. 为什么建议请求要在运行时 `turn` 请求返回、编辑器恢复输入之后才发起？如果放在 `finish` 回调或回合内部，会阻塞什么？建议本身会占用当前对话的 Durable 提交吗？
2. 建议只发送最近三轮的用户和助手文本，仍需要输入 token 上限。哪一层最容易被忽略——单条消息、整段对话还是系统指令？`suggestionPrompt()` 怎么逐层处理？
3. 为什么接受建议用 `setText()` 而不是直接 `submit()`？如果直接提交，用量和会话记录会怎样变化，用户又失去什么控制？
4. `invalidateSuggestion()` 已经中止请求，为什么还需要比较 `scope`、`session.id` 和 `latestTurnId`？只靠 `AbortController` 可能漏掉哪一类迟到结果？
5. 如果希望建议附带当前文件名，需要修改哪些函数？这会破坏哪些隐私和长度约束？

继续阅读：[交互式终端 `rill chat`](./interactive-chat.md)、[上下文预算与压缩](./context-compaction.md)、[会话保存与恢复](./saved-sessions.md) 和 [Phase 2 第二步日志](../journal/phase-2-step-2.md)。
