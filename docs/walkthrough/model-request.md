---
title: 一次模型请求如何完成
---

源码基线：[`12a61d9`](https://github.com/carterwayneskhizeine/rill-agent/tree/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45)。

从命令 `./rill model 'Hello'` 开始，不需要运行真实模型就能读完整条路径。即使模型只回复文本，当前代码也会经过工具循环框架，只是没有工具调用时一次模型请求就会结束。会话是可选路径：默认不读写任何会话文件；带 `--new-session` 或 `--session ID` 时才经过 [会话保存与恢复](./saved-sessions.md) 的代码，并在请求前检查上下文预算，超限时按 [上下文预算与压缩](./context-compaction.md) 处理。

## 1. 启动器与参数校验

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/rill) 只识别第一个参数为 `model` 的分支；其他参数打印用法并以 2 退出。它用 `exec node` 执行 `packages/cli/src/terminal.ts`，所以后续进程直接由 Node 运行 TypeScript。

[`main()`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/cli/src/terminal.ts#L25-L130) 依次做这些检查：

1. 用 `parseArgs` 解析 `--model`、`--list`、`--help`、`--new-session`、`--session`、`--list-sessions`、`--workspace`、`--allow-write` 和可重复的 `--allow-bash`。`--new-session` 与 `--session` 不能同时使用；`--list` 或 `--list-sessions` 不能和位置参数或其他选项混用。
2. 如果传入 `--list-sessions`，动态导入 `session.ts` 的 `listSessions()`，把会话清单打印到 stdout 后返回；这一步发生在创建 `piAdapter()` 之前，因此不需要 API 密钥。
3. 创建 `piAdapter()`，取得模型目录；`--list` 直接把目录打印到 stdout。
4. 校验权限组合：没有 `--workspace` 却给了 `--allow-write` 或 `--allow-bash`、空工作区路径、空命令都会在联系模型之前返回 2。
5. 从第一个位置参数或 stdin 读取提示词；不能为空，也不允许多个位置参数。
6. 校验环境变量 `RILL_CONTEXT_WINDOW`：如果设置，必须是正的安全整数；不合法时输出 `Set RILL_CONTEXT_WINDOW to a positive integer.` 并返回 2。
7. 有 `--workspace` 时调用 `openWorkspace(workspace)`，失败则返回 2。
8. 生成本回合的 UUID，创建计时器和 `AbortController`，把 `SIGINT` 连接到 `controller.abort()`。
9. 传入 `--new-session` 或 `--session ID` 时，动态导入 `session.ts` 并调用 `openSession()`。会话目录、文件权限或锁定失败会以退出码 2 结束；`SessionError` 输出具体原因，文件被锁时提示 `Session is busy`，其他错误输出通用提示。会话打开失败发生在模型请求之前。
10. 决定模型：`--model` 优先，其次会话保存的模型，然后是 `RILL_MODEL`，最后回退到 `deepseek/deepseek-flash`。模型必须在目录中，否则返回 2。
11. 读取环境变量 `RILL_SYSTEM_PROMPT` 作为本回合的系统指令；未设置时传给 `runTurn` 的是 `undefined`，由 `runTurn` 默认为空字符串。

随后调用 `runTurn(adapter, request, onText, tools)`。请求中的 `sessionId` 在保存或恢复会话时取会话 ID，否则取本回合 UUID；使用会话时，`session` 对象提供投影历史、`append` 和 `planCompaction`，`windowLimit` 是校验后的 `RILL_CONTEXT_WINDOW`（没有设置时为 `undefined`）。`onText` 把模型文本增量写到 stdout；没有工作区时第四个参数是空数组，因此只有内置 `echo` 工具。只有提供了 `--workspace` 时，终端才会动态导入 `packages/tools/src/index.ts` 并组装工作区工具。回合结束后调用 `session?.finish(turn, result.reason, result.compaction)` 记录结果和压缩报告，最后在 `finally` 中关闭工作区与会话锁。

## 2. 供应商适配与密钥绑定

[`piAdapter()`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/ai/src/pi-model.ts#L4-L27) 把 Rill 的 [`ModelAdapter`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/ai/src/model.ts#L25-L36) 建在 `@earendil-works/pi-ai` 上：

- `list()` 返回排序后的 `provider/id` 列表。
- `open(request)` 解析 `provider/id`，用 `builtinModels().getModel()` 找到模型。
- 根据 provider 计算环境变量名：大写、连字符替换为下划线，再加 `_API_KEY`；只读取这一个变量，缺少或只有空白时返回错误，不会回退到另一个供应商的密钥。
- 返回 `{ selected, stream }`。`stream(context, options)` 在闭包里使用已经绑定的 `apiKey` 和 `selected`，调用 `models.streamSimple(selected, context, { ...options, apiKey, sessionId, signal, maxRetries: 0, identity: { client: "rill" } })`。`options` 可以带 `maxTokens` 和 `cacheRetention`，正常回复和压缩摘要共用这条路。

这里有两个值得注意的取舍：密钥在回合开始时绑定，整个回合不能换成另一个供应商；`maxRetries: 0` 关闭 Pi AI 的自动重试，目前的重试策略由上层保留为空，避免重复发起可能产生费用的请求。适配器不负责拼装系统提示词、历史消息或压缩逻辑：它接收的 `TranscriptContext` 由调用方（这里是 Pi agent-core 的循环和 `context.ts`）提供，并把其中的系统消息、历史消息、工具声明和输出选项完整传给供应商。

[`tests/model.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/tests/model.test.ts#L11-L41) 用脚本化 `fetch` 验证了这条边界：`open()` 时绑定的密钥即使在打开后环境变量被改写也不变；调用方传入的 `systemPrompt`、两条历史和工具声明都会进入实际发往供应商的请求体。

## 3. 回合、预算与 Agent Loop

[`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/turn.ts#L28-L191) 先定义本轮工具列表：`echo` 始终存在，`workspaceTools` 追加在后面。它调用 `adapter.open(request)`；出错就直接返回错误结果。然后创建带计数和取消检查的 `stream` 包装，并调用 [`createContext()`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/turn.ts#L97-L106)：

- 每次流请求前检查取消信号并增加 `counts.modelCalls`，然后调用 `connection.stream(transcript, options)`；
- 传给 `createContext` 的连接使用同一 `selected` 模型和这层 `stream`；
- 摘要 usage 回调同时累加到整回合 `usage` 和返回给报告的 `TokenUsage`；
- `runTurn` 把 `budget.report` 和 `budget.compaction` 放进最终结果。

接着调用 `@earendil-works/pi-agent-core` 的公开 [`runAgentLoop`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/turn.ts#L114-L179)，传入：

- 初始消息：`[{ role: "system", content: systemPrompt }, { role: "user", content: prompt }]`；
- 上下文：`{ messages: [], tools }`；
- 配置：`model: connection.selected`、过滤并脱敏当前消息的 `convertToLlm`、`identity: { client: "rill" }`、`sessionId`、`toolExecution: "sequential"`、`missingToolError`、`finishTurn` 和 `beforeToolCall`；
- 事件回调：记录 `tool_execution_end`；在 `message_end` 时保存用户消息、脱敏后的工具结果和正常完成的助手回复；转发 `message_update` 中的文本增量；在助手消息结束时累计用量、检查取消并调用 `checkBatch`；
- 流函数：设置错误结果后调用 `stream(transcript, { maxTokens: budget.report.outputLimit })`。

`convertToLlm` 做四件事。第一，只保留 `system`、`user`、`assistant`、`toolResult` 四类当前消息，过滤 `pi-coding-agent` 可能声明的 CLI 专用消息，确保它们永远不会发给供应商。第二，如果当前某个 `toolResult` 的 `toolCallId` 在 Rill 的 `refusals` 里记录了拒绝原因，就把内容替换成 Rill 的固定说明，避免 Pi 在 Schema 校验失败时回显模型原始参数；同一个 `toolResult()` 辅助函数也用于保存到会话，因此文件里不会留下原始敏感参数。拒绝记录来自事件回调：当 `tool_execution_end` 的 `isError` 为真且没有 `durationMs`（工具未执行）时，`runTurn` 将其归为 `blocked` 并记录对应原因。第三，调用 `budget.prepare(current, maxCalls - counts.modelCalls)`，把恢复历史或上一份摘要插在本次系统消息之后、本轮消息之前，并检查输入预算；历史中的工具调用 ID 不会参与本回合的拒绝和预算检查。第四，`prepare` 需要压缩时，通过同一个 `stream` 发起不带工具的摘要请求，检查摘要和压缩后的预算，再返回精简后的消息；完整步骤见 [上下文预算与压缩](./context-compaction.md)。

事件回调在 `message_end` 时保存用户消息和工具结果，在助手消息 `stopReason` 为 `stop` 或 `toolUse` 时去掉 `diagnostics`、`errorMessage` 后保存回复。保存函数 `save()` 优先调用 `request.session?.append`，没有会话时使用 `request.onMessage`；它捕获追加失败并抛出固定的 `Could not save the session.`，`runTurn` 的 `catch` 不会把这条错误改写成通用模型错误，而是继续抛出，交给终端报告会话中断。

`beforeToolCall` 只在 `blocked` 有值时返回 `{ block: true, reason: blocked }`。`finishTurn` 在取消信号触发时返回 `{ action: "end" }`，让 Pi 先把当前批次中剩余调用的配对结果补齐，再停止下一次模型请求。

没有工具调用时，Agent Loop 在一次模型请求后结束；有工具调用时，它执行工具并把 `toolResult` 追加到上下文，再把更新后的上下文传给流函数。当前 Rill 不允许并行工具，因此一批中的调用顺序执行。

## 4. 输出、统计与退出码

带会话参数时的调用顺序如下图；参与者 `S` 是 `session.ts`，`CX` 是 `context.ts`，`S` 和 `CX` 只在需要会话历史、压缩或预算时参与。`budget.prepare` 对每次即将发出的请求都会运行，包括工具批次之后的下一次请求：

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as terminal.ts
    participant S as session.ts
    participant CX as context.ts
    participant R as runTurn
    participant L as pi-agent-core runAgentLoop
    participant P as Pi AI
    participant M as 模型 API
    U->>T: ./rill model "Hello"
    T->>T: 解析参数、校验 RILL_CONTEXT_WINDOW、读取 RILL_SYSTEM_PROMPT
    opt 带会话参数
        T->>S: openSession(id, workspace)
        S-->>T: session（锁、投影历史、savedModel、append、planCompaction）
    end
    T->>R: runTurn(adapter, request{session, windowLimit}, onText, tools)
    R->>R: open(adapter) 并创建 stream 包装 / createContext
    R->>L: runAgentLoop([system, user], tools, config)
    loop 每次模型请求
        L->>R: convertToLlm(当前消息)
        R->>CX: budget.prepare(current, callsLeft)
        opt 保存会话超出输入预算
            CX->>M: 摘要请求（无工具，summaryLimit）
            M-->>CX: 摘要文本与 usage
            CX->>S: plan.save(): appendCompaction
        end
        CX-->>R: 组装后的消息
        R->>P: stream(context, { maxTokens: outputLimit })
        P->>M: 发起请求（含 sessionId）
        M-->>P: 流式数据
        P-->>L: 事件
        L-->>R: message_update / message_end
        R-->>T: onText(delta)
        T-->>U: stdout
        R->>S: message_end: append(message, model)
    end
    L-->>R: message_end / turn_end
    R-->>T: counts、toolResults、usage、context、compaction、reason
    T->>S: finish(turn, reason, compaction)
    T->>S: close() 释放锁
    T-->>U: stderr JSON 与退出码
```

结束时 `terminal.ts` 把 `{ turn, sessionId?, model, elapsedMs, ...result }` 序列化成单行 JSON 写入 stderr。使用保存会话且本回合实际发起了模型请求时才有 `sessionId`；摘要和正常回复都会增加 `modelCalls`，所以有一次摘要但没有成功回复的回合也可能带 `sessionId`。`turn` 每次调用都是新的 UUID。`result` 包含 `modelCalls`、`toolCalls`、`toolResults`、`usage`、`reason`，失败时还有 `error`，并带有：

- `context`：`{ window, inputLimit, outputLimit, estimates }`，其中 `estimates` 是按顺序记录的正常回复请求输入估算；如果发生压缩，压缩后的估算也会进入该列表。
- `compaction`：发生压缩尝试时出现，包含 `tokensBefore`、`tokensAfter?`、`modelCalls`、`inputTokens?`、`outputLimit`、`usage?` 和 `error?`。没有压缩尝试时省略。

退出码规则：

- `0`：`reason === "stop"` 且没有失败或被阻止的工具；
- `130`：`reason === "aborted"`（Ctrl+C 取消，也包括取消摘要）；
- `1`：其他原因，例如供应商错误、工具失败、无效请求、上下文超限、会话保存失败；
- `2`：参数无效、模型不存在、工作区或会话无法打开、`RILL_CONTEXT_WINDOW` 非法等，在模型请求前后由 `terminal.ts` 直接返回。

真实模型验收还覆盖了同一保存会话在 `deepseek/deepseek-flash` 与 `opencode-go/deepseek-v4.1-flash` 之间的切换、回复首字节后取消以及重启恢复，见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)。

`runTurn` 的 `catch` 不会把供应商异常原样输出，因为异常可能带请求正文和凭据；它根据取消信号返回 `aborted` 或通用错误说明。`ContextError` 是例外：预算和摘要错误的消息会放进结果的 `error`，方便调用者区分上下文限制。保存失败也是例外：它保留固定的 `Could not save the session.` 并向上抛出，终端捕获后不输出原始异常细节，只提示检查会话和工作区并以退出码 1 结束。

系统提示词贯穿整个工具回合：[`tests/model.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/tests/model.test.ts#L126-L134) 的 `echo` 回合两次请求都要求系统消息位于请求开头，内容与 `RILL_SYSTEM_PROMPT` 一致，同时检查了两轮用量累计、`modelCalls: 2` 和 `toolCalls: 1`。

## 5. 自己阅读与思考

- [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/cli/src/terminal.ts#L25-L130)：对照参数校验、`RILL_CONTEXT_WINDOW`、`RILL_SYSTEM_PROMPT`、会话打开与关闭、`runTurn` 调用和退出码。
- [pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/ai/src/pi-model.ts#L4-L27)：看 `open()` 如何把模型和密钥绑定到 `stream`，以及输出选项如何透传。
- [model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/ai/src/model.ts#L3-L36)：比较 `ModelRequest`、`ModelConnection` 和 `ModelResult` 的字段，并注意 `TranscriptContext` 直接来自 `@earendil-works/pi-ai`。
- [context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/context.ts#L21-L109)：看输入预算、消息估算、摘要调用和压缩保存条件如何决定每次请求的消息。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/turn.ts#L97-L179)：看初始消息、`runAgentLoop` 配置、预算调用和错误如何被包装成结果。
- [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/session.ts#L85-L159)：看会话打开、投影历史和压缩计划如何接到 `runTurn` 的 `session`。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/tests/model.test.ts#L11-L41)：脚本化 `fetch` 如何验证绑定密钥、系统提示词、历史消息和工具声明。

思考：如果模型返回工具调用，这次请求会在哪一行从“文本路径”转入工具执行？如果模型返回工具调用时又命中输出长度限制，Rill 会怎样处理，还会继续下一轮请求吗？答案在 [工具循环导读](./tool-loop.md) 的 `checkBatch` 和 `stopReason` 规则里。会话的历史怎样插在系统消息与本轮用户消息之间，以及超限时摘要和压缩检查点怎样产生，见 [会话保存与恢复导读](./saved-sessions.md) 和 [上下文预算与压缩](./context-compaction.md)。
