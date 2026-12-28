---
title: 建议下一条消息如何生成
---

源码基线：[`b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/tree/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2)。

在交互式终端里，模型回答结束后，Rill 可以用同一个模型再做一次**受限的小请求**，猜一条用户可能接下来要发的消息，显示在空编辑器里等待按 `Tab` 接受。它不是新的 Agent Loop，也不是会话历史的一部分：它只读最近几轮的用户和助手文本，不携带工具或系统提示，结果不自动发送，也不会被写进保存的会话。

实现分布在两个模块：[packages/agent/src/suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/suggestion.ts) 负责构造请求、限制长度、清洗答案；[packages/cli/src/chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L296-L338) 和 [chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat-view.ts#L99-L147) 负责触发时机、作用域失效和显示。当前聊天页脚只显示工作区、分支、权限、模型和上下文；`/status` 中的 `Suggestions: on|off` 和 `/suggestions status` 给出建议开关状态与独立用量。

## 1. 什么时候发起

建议默认开启，可以用启动参数 `--no-suggestions` 或命令 `/suggestions off` 关闭。触发条件都集中在一个地方：`chat()` 的 `send()` 在收到 `finish` 事件时（[chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L370-L397)）：

1. `event.report.reason === "stop"`：正常结束。失败、取消或被拒绝的回合不生成建议；
2. `suggestionsEnabled` 为真；
3. `event.session` 存在，也就是本轮确实写入了用户消息并保存了结果；
4. 回合没有失败或被拒绝的工具。`runTurn()` 在存在非 `ok` 工具结果时会把最终 `reason` 变成 `error`，因此这里只看 `stop` 就够了。

满足条件后，`finish` 把 `{ sessionId, turnId, model, messages }` 存进 `suggestionSeed`。真正的启动发生在 `perform()` 的 `finally` 中（[chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L175-L190)）：

- `executeTurn()` 已经返回，会话锁在 `execute()` 的 `finally` 中释放；
- 编辑器已经恢复可输入状态；
- 只有此时才取出 seed 并调用 `startSuggestion()`。

因此建议请求不会阻塞打字，也不会在持有会话锁时发起；测试里甚至在建议请求等待期间用另一个 `rill model --session` 进程成功写入了同一会话。

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as chat.ts
    participant E as executeTurn
    participant S as session.ts
    participant A as suggestion.ts
    participant M as 模型 API
    U->>C: Enter 发送
    C->>E: executeTurn(prompt)
    E->>S: openSession + 锁
    E->>M: 正常回合请求
    E->>S: finish(): 写入 rill.turn 并返回 view
    S-->>E: 释放锁
    E-->>C: finish 事件
    C->>C: 保存 suggestionSeed
    C->>A: startSuggestion(seed)（锁已释放）
    A->>M: 一次无工具、无 system 的请求
    M-->>A: 文本 + usage
    A->>A: 清洗、限长、校验 stopReason / output
    A-->>C: 结果（若作用域仍有效）
    C->>U: 空编辑器中显示建议，等待 Tab
```

## 2. 构造输入：`suggestionPrompt()`

`suggestionPrompt()`（[suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/suggestion.ts#L68-L88)）只保留对话中的文本，并逐层裁剪：

- `recentTurns()` 遍历消息，只认 `user` 和 `assistant` 两种角色，每轮由用户文本和随后的助手文本组成；`toolResult`、工具调用参数和其他角色直接忽略。
- 最多取最近 3 轮（`recentTurnLimit`）。
- 每条消息裁剪到 2,000 字符：前 1,400 字符加 `…` 加后 550 字符。
- 先按 6,000 字符限制整段对话记录（`transcriptCharLimit`），从更早的轮次开始丢弃；只剩一轮仍超长时保留末尾 6,000 字符。
- 再用 `pi-ai/utils/estimate` 的 `estimateTextTokens()` 估算完整提示词，要求不超过 1,800 token（`SUGGESTION_MAX_INPUT_TOKENS`）。超出时继续丢弃更早的轮次；只剩一轮仍超限时，按每 token 约 3.5 字符估算可用空间，从末尾截断对话文本。
- 提示词由一段固定英文指令和 `Conversation:` 记录组成。指令要求用与用户最新消息相同的语言，只写一条简洁、具体、自然的下一句，最多 120 字符、单行，不加引号、标签或 Markdown；没有明确下一步时返回空答案，不调用工具。

这些限制保证建议请求只看到近期对话的文字摘要，不会把工具输出、文件内容、项目指令、Skill 正文或系统提示再次发送给供应商。它仍然会把所选用户和助手消息发给当前模型供应商，因此输入限制是隐私边界的一部分。

## 3. 一次受限的模型调用：`suggestNextMessage()`

`suggestNextMessage()`（[suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/suggestion.ts#L122-L167)）通过已有的 `ModelAdapter` 打开连接，不新建适配器，也不切换供应商：

| 约束 | 实际值或行为 |
|---|---|
| 模型 | 触发回合的 `report.model`，也就是最终保存的模型 |
| 会话标识 | `${sessionId}:suggestion:${turnId}`，与主回合的 `session` 头分开 |
| 请求内容 | `normalizeContext()` 包装的单条 `user` 消息，内容就是上面的提示词；没有 `system` 消息，没有工具声明 |
| 输出上限 | `maxTokens: Math.min(maxOutputTokens ?? 1024, 1024)` |
| 缓存 | `cacheRetention: "none"`，不尝试复用主回合的提示缓存 |
| 超时 | 默认 6 秒（`SUGGESTION_TIMEOUT_MS`）；环境变量 `RILL_SUGGESTION_TIMEOUT_MS` 可设为正的安全整数，最大 60 秒 |
| 取消 | 组合调用方传入的 `signal` 和内部超时计时器；任何一方触发都会中止流并立即返回 |
| 停止条件 | 必须 `stopReason === "stop"`，且 `response.usage.output` 不超过本次 `outputLimit` |

`adapter.open()` 返回错误时不发请求。流用 `stream.result()` 等待完整结果，并用 `Promise.race` 与取消 Promise 竞争，避免供应商挂起时一直等待。任何异常、超时、取消、非 `stop` 停止原因或输出超限都只返回 `elapsedMs`（可能带已发生的 `usage`），不返回文本，也不在界面上报错。

## 4. 清洗与接受

模型返回的文本还要通过 `sanitizeSuggestion()`（[suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/suggestion.ts#L94-L103)）：

1. 删除 OSC、CSI、字符集切换等常见 ANSI 控制序列；
2. 把其余控制字符替换为空格并合并连续空白；
3. 空字符串，或按 Unicode 字符计数超过 120 个字符，直接丢弃；
4. 如果结果与最近一条用户消息相同，也丢弃，避免建议用户重复自己。

通过清洗的文本保存在 `ChatView.suggestion`。`ComposerEditor` 只在以下条件同时满足时绘制建议：

- 编辑器当前文本为空；
- 没有处于选择框模式（`choosing` 为 false）；
- 当前不在等待回合（`submitting` 为 true）；
- 有一个通过校验的 `suggestion`。

此时输入框上方显示 `Suggested next message · Tab accept`，空行中的占位文字换成建议内容。按 `Tab` 时，`chat.ts` 的输入监听器检查 `view.canAcceptSuggestion()`；如果可以接受就调用 `view.acceptSuggestion()`，把建议文本填入编辑器（`editor.setText()`）但不提交。随后用户可以像自己输入的文字一样修改或清空它。输入任何字符都会让编辑器文本非空，建议隐藏；清空编辑器后建议重新出现（测试用 `C-u` 验证）。斜杠命令补全和选择框获得 `Tab` 时，建议让位给它们。

建议不会改变会话文件。只有用户按 `Enter` 发送后，它才作为普通用户消息进入主回合并随回合保存。

## 5. 作用域失效：拒绝迟到的回答

建议是异步的，可能在用户已经开始下一回合、切换会话或模型之后才返回。`chat.ts` 用三层检查丢弃过期结果：

- **`invalidateSuggestion()`**：在提交新提示词、切换会话、切换模型、`/new`、`/suggestions off` 和退出时调用。它清空 `suggestionScope`、`latestTurnId`、`suggestionSeed`，中止 `suggestionController` 并清除界面上的建议。
- **作用域对象 `scope = { sessionId, turnId, model }`**：`startSuggestion()` 为每个请求创建独立对象。请求返回后先比较 `suggestionScope === scope`，并检查 `suggestionAbort.signal.aborted`。
- **当前状态复核**：再检查 `session?.id === scope.sessionId` 和 `latestTurnId === scope.turnId`。任何一个不匹配就不显示结果。

测试用“延迟释放”的脚本化响应验证了三种竞态：新回合开始后旧的迟到建议不显示；`/new` 之后不显示；`/model` 切换后也不显示。测试还确认 `sessionId` 没有把建议文本写进会话，后台请求进行时会话锁仍然空闲。

## 6. 独立用量与开关

建议请求产生的 `usage` 不并入回合的 `usage`，也不写进 `rill.turn` 条目。`chat.ts` 用独立的 `suggestionStats` 统计请求次数、总/输入/输出 token 和最后一次耗时，`/suggestions status` 显示：

```text
Suggestions: on · requests 2 · tokens 50 (in 40, out 10) · last 120ms · tracked separately, never saved unless you send them.
```

`/suggestions off` 和 `--no-suggestions` 都会停止后续请求并取消当前请求；`/suggestions on` 只打开后续请求，不会为上一回合补发。`/suggestions` 不接受其他参数，多于一个参数或未知动作会显示用法提示。

推理模型可能把 1,024 token 的输出额度用于内部思考，导致没有可见文本或超过 6 秒超时。此时建议请求仍然计数、耗时仍会更新，但没有建议出现。当前 `piAdapter(thinking)` 的所选推理档位通过共享连接进入建议流请求，因此模型支持且开启推理时，这部分思考也会影响建议的输出额度；这个限制与“失败保持静默”的设计一致，建议只是可选提示，不能干扰主回合或泄露错误。

## 7. 测试与实验

不用真实模型即可验证建议模块的核心规则：

```bash
cd /root/Code/rill-agent
node --test --test-name-pattern='suggestion|Suggestions' packages/agent/test/interface.test.ts packages/cli/test/chat-work.test.ts
```

- [packages/agent/test/interface.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/interface.test.ts#L104-L217) 用模拟适配器检查输入裁剪、输出上限 1,024、独立会话 ID、ANSI 清洗、超长/重复/工具调用/错误/超时/取消的静默行为。
- [packages/cli/test/chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-work.test.ts#L196-L384) 在真实 tmux 终端里检查 `Tab` 只填充不发送、输入和选择框让位、关闭开关、超时、失败、工具式回答和迟到结果。
- [packages/cli/test/chat-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-fetch.ts#L85-L107) 用 `suggestionMode` 文件控制脚本化响应（默认、`error`、`hang`、`late`、`tool`、`garbage`、`long`、`custom`），并检查所有建议请求的 `tools` 为空。

自己动手：在一次性工作区启动 `./rill chat --workspace "$demo"`，发送一条会触发正常回答的消息，观察建议出现后按 `Tab`、修改文字、再清空编辑器；然后用 `/suggestions status` 查看独立用量，并对比发送建议前后的会话 JSONL，确认只有你真正发送的文本被保存。

## 8. 自己阅读与思考

- [suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/suggestion.ts#L7-L167)：从常量、`recentTurns()`、`suggestionPrompt()`、`sanitizeSuggestion()` 读到 `suggestNextMessage()`，对照每一条上限的来源。
- [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L149-L190)：看 `invalidateSuggestion()`、`perform()`、`startSuggestion()` 和作用域检查如何配合（启动建议见 `#L296-L338`）。
- [chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat-view.ts#L99-L147)：看 `ComposerEditor` 如何在空编辑器上叠加建议显示，同时不改变 `Editor` 原有的输入和补全逻辑。
- [interface.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/interface.test.ts#L122-L217)：看模拟适配器怎样覆盖成功、错误、挂起、超长、重复和工具调用响应。

思考题：

1. 为什么建议请求要在 `executeTurn()` 返回、会话锁释放之后才发起？如果放在 `runTurn()` 的 `finish` 回调里，会发生什么并发问题？
2. 建议只发送最近三轮的用户和助手文本，但仍然需要输入 token 上限。哪一层最容易被忽略——单条消息、整段对话还是系统指令？`suggestionPrompt()` 是怎么逐层处理的？
3. 为什么接受建议用 `setText()` 而不是直接调用 `submit()`？如果直接提交，用量和会话记录会怎样变化，用户又失去了什么控制？
4. `invalidateSuggestion()` 已经中止了请求，为什么还需要比较 `scope`、`session.id` 和 `latestTurnId`？只靠 `AbortController` 可能漏掉哪一类迟到结果？
5. 如果希望给建议增加“在建议中附带当前文件名”的能力，需要修改哪些函数？这会破坏哪些现有隐私和长度约束？
