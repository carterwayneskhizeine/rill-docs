---
title: 工具循环如何工作
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。

一次文本请求不需要循环，但模型一旦返回 `toolCall`，Harness 就要执行工具、把结果按调用 ID 配对写回，再发起下一轮请求。Rill 调用 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop`；Rill 的 `runTurn` 留在外层，负责本轮工具、系统消息、整批检查、可选调用上限、上下文预算、结果过滤、事件输出和失败判定。本页从 `runTurn` 读到 Pi 公开接口的实际行为，再对照测试；预算计算和摘要流程见 [上下文预算与压缩](./context-compaction.md)，两个客户端如何消费事件见 [交互式终端 `rill chat`](./interactive-chat.md)。

## 1. 本轮的组成

`runTurn` 位于 [packages/agent/src/turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381)。它接收 `adapter`、`request`、`emit` 和可选的只读 `workspaceTools`、`harnessTools`。`request` 是由 `ModelRequest` 和 `ContextOptions` 组成的 `TurnRequest`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L12-L23)），可带 `maxCalls`、`systemPrompt`、`session`、`windowLimit`、保存用的 `onMessage` 和可选的 `toolJournal`。`rill model` 与 `rill chat` 不传 `toolJournal`，行为与之前相同；`rill task` 用它在工具调用前后写任务证据并检查写锁与取消，见[保存的任务与崩溃恢复](./saved-tasks.md)。

- 初始消息总是两条：`{ role: "system", content: systemPrompt }` 和 `{ role: "user", content: prompt }`。`systemPrompt` 缺省为空字符串；实际客户端会传入 `buildTurnSystemPrompt()` 生成的包含 Rill 身份、模型 ID（仅在用户询问时提及）、工作区与资源的提示词，见 [项目指令与 Skills](./project-instructions-and-skills.md)。它不会自动授予工具权限。已保存会话的历史不在这两条初始消息里，而是在 `convertToLlm` 中由 `budget.prepare` 插到系统消息之后。
- 内置工具 `echo`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L69-L75)）始终在列表中，参数 Schema 为 `{ value: string }`，执行时原样返回 `value`。`turnTools()`、`turnToolDeclarations()` 和 `toolNames()` 供状态栏、测试和 `execute.ts` 复用同一份工具列表，参数顺序是 `echo`、工作区工具、harness 工具。
- 如果传入了工作区工具，它们排在 `echo` 后面；`harnessTools` 是 `execute.ts` 组装的 `skill` 工具（发现至少一个 Skill 时）、实验性 `history` 工具（会话已有摘要且进程设置 `RILL_HISTORY=1` 时，放在 `skill` 后）和 MCP 工具（连接并验证通过后），排在最后，见 [项目指令与 Skills](./project-instructions-and-skills.md)、[会话保存与恢复](./saved-sessions.md) 和 [本地 MCP 工具](./mcp-tools.md)。
- `maxCalls = request.maxCalls ?? Infinity`：默认没有固定上限，一次回合可以按模型需要持续调用工具。只有 `execute.ts` 读到环境变量 `RILL_MAX_CALLS` 时才把它作为正整数传入；不合法的值会在打开模型连接之前让回合返回 `reason: "error"` 和 `RILL_MAX_CALLS must be a positive integer.`。同一个上限分别限制本回合累计的模型请求数（`counts.modelCalls`）和调用 ID 总数（`ids.size` 加本批调用数），超过时返回 `Call limit reached.`。压缩摘要请求也计入 `modelCalls`，并占用一次上限额度。
- `counts = { modelCalls: 0, toolCalls: 0 }`，`toolResults` 记录每个工具结果的名字、状态、Bash 退出码，以及可选的 `detail`（`skill` 的 Skill 名/资源路径或 MCP 的 `server/tool` 标签）。状态类型 `ToolOutcome` 是 `"ok" | "error" | "blocked"`；`completedTool()`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L106-L121)）从 Pi 的执行结果生成聊天事件所需的输出文本、diff、`exitCode`、`denied` 和 `unknown` 等字段。
- `ids` 保存已经见过的工具调用 ID；`previous` 保存之前的工具调用，用于识别重复调用；`refusals` 按 `toolCallId` 保存 Rill 的拒绝说明，用于脱敏工具结果。历史消息里的调用 ID 不加入 `ids` 和 `previous`，所以不影响本回合的预算、重复检查和拒绝说明。
- `session.history` 是 `openSession()` 投影出的历史，可能已经由上一份摘要替换掉更早的回合，且之前回合的 `history` 工具结果和成功的 `skill` 工具结果已经由 `historicalMessage()` 替换为省略提示；`context.ts` 在每次请求前把它与当前消息、当前系统和工具声明一起估算并检查输入预算。`history` 工具只在本次会话已有摘要且当前进程设置 `RILL_HISTORY=1` 时出现在工具表中，它自身每次工具实例最多调用 4 次，只搜索最近 512 条快照里的用户字符串文本，分页和错误规则见 [上下文预算与压缩](./context-compaction.md#51-实验性-history-工具)。

`emit` 接收 `TurnProgress`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L61-L67)）：

```ts
type TurnProgress =
  | { type: "text" | "thinking"; delta: string; message: AssistantMessage }
  | { type: "thinking_end" }
  | { type: "reply_end"; message: AssistantMessage }
  | ToolProgress
  | { type: "usage"; usage: TokenUsage }
  | { type: "compaction"; status: CompactionStatus; report: CompactionReport };
```

`ToolProgress` 除 `id`、`name`、`status` 外，还可带 `args`、`output`、`diff`、`durationMs`、`unknown`、`exitCode`、`denied` 和 `detail`。`message_update` 中的 `thinking_delta` 只有在对应块不是 `redacted` 时才转成 `thinking` 事件；`thinking_end` 通知界面结束当前思考块；`text` 和 `reply_end` 携带当次完整消息供 Pi 的 `AssistantMessageComponent` 渲染。

`validators` 用 `@earendil-works/pi-schema` 的 `compile(tool.parameters)` 为每个工具生成参数校验器。这里不只是依赖 Pi 的校验，Rill 会在工具派发前用 `validator.check(call.arguments)` 检查模型给出的原始 JSON。

## 2. 整批检查：`checkBatch`

模型每次结束一条助手消息，`runTurn` 的 `message_end` 回调都会调用 [`checkBatch`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L194-L231)。`runAgentLoop` 在收到完整的助手消息后才执行工具，所以这次检查发生在任何工具启动之前，目标是“整批要么可解释地继续，要么根本不要开始”。

```mermaid
flowchart TD
    A["message_end: assistant 消息"] --> B{"有 toolCall 且 stopReason 是 toolUse?"}
    B -->|"否，且无工具调用"| Z["按文本回答处理"]
    B -->|"否，但有工具调用或无 toolCall 的 toolUse"| E1["Incomplete tool request"]
    B -->|"是"| C{"已有调用数超过 maxCalls?"}
    C -->|"是"| E2["Call limit reached"]
    C -->|"否"| D["逐个检查调用: id、重复、Schema、是否启用、是否重复调用"]
    D -->|"任一检查返回错误"| E3["抛错结束回合"]
    D -->|"有不可用或参数错误"| E4["记录 blocked 原因, 整批阻断"]
    D -->|"全部通过"| F["runAgentLoop 顺序执行"]
```

具体规则：

1. **不完整或截断的请求。** 消息没有工具调用且 `stopReason !== "toolUse"`，视为普通回答。反过来，没有调用却声明了 `toolUse`，或者有调用但 `stopReason` 不是 `toolUse`（例如输出长度达到限制），返回 `Incomplete tool request.`。这防止把被截断的参数当成完整请求执行。
2. **可选次数上限。** `counts.modelCalls >= maxCalls` 或 `ids.size + calls.length > maxCalls` 返回 `Call limit reached.`。默认 `maxCalls` 为 `Infinity`，所以普通回合不触发；设置 `RILL_MAX_CALLS` 后，上限也让最后一次模型请求只能用于回答，避免继续循环。
3. **调用 ID。** 没有 `id` 或 Pi 标记了 `argumentsError`，返回 `Invalid tool request.`；ID 已出现过，返回 `Repeated tool request.`。
4. **工具是否启用与参数校验。** 找不到对应工具时把 `blocked` 设为 `Denied. Tool not enabled for this turn.`；MCP 工具（名字以 `mcp__` 开头）的原始参数序列化后超过 16 KiB 时设为 `MCP arguments exceed 16 KiB.`；原始参数不满足 Schema 时设为 `Invalid tool arguments. Check the tool schema.`（`history` 的 `id`、`keyword`、`offset` 也在这里检查）。这些错误不会立刻结束回合，而是交由 `beforeToolCall` 阻断整个批次，让每个调用都得到配对的错误结果。恢复的会话可能让模型看到历史中的 `write`、`bash` 或 MCP 调用，但这不代表本轮仍然授权；模型若请求当前工具表之外的调用，整批会被阻止，工具事件统计把没有对应校验器的名字记为 `unknown`、状态为 `blocked`。模型可能在收到拒绝前就向 stdout 写出错误说法，见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/003-historical-tool-permission.md) 和 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)。
5. **重复调用。** 用 `pi-schema` 的 `equal(name, arguments)` 检查本轮之前的相同调用；模型重复同一个工具和参数会返回 `Repeated tool request.`。但如果调用名是 `write` 或 `edit`，它会先把 `previous` 中的 `read` 和 `bash` 记录清除，因为文件已经被修改，之前读到的内容或检查结果不能证明当前状态；随后才把本次修改加入 `previous`。这样“修改 → 重新读取 → 再检查”是允许的。
6. **阻止标志的生命周期。** `blocked` 在每次 `checkBatch` 开头重置。执行阶段某个工具失败时，事件回调会把 `blocked` 设为 `Skipped because a previous tool in this batch failed.`，使同一批后续调用在 `beforeToolCall` 中被阻止。

- `turn.ts` 导出 `batchRefusalErrors`（`Incomplete tool request.`、`Call limit reached.`、`Invalid tool request.`、`Repeated tool request.`）、`isBatchRefusal()` 和 `toolFailureError`（`A tool failed or was denied. Check the tool results.`）。`rill task` 用 `isBatchRefusal()` 区分“Rill 在工具运行前拒绝了模型请求”（attempt 记 `failed`）和普通工具失败（由任务检查决定结果）。

`beforeToolCall` 先检查 `blocked`；批次检查通过后，如果传入 `toolJournal.beforeCall`，再让任务 runner 检查数据库写锁的 inode 未被替换且没有取消标记、记录调用或拒绝执行；任务证据已经写入失败（`journalFailed`）时拒绝剩余调用并结束回合并以错误返回。Pi 在 `beforeToolCall` 返回 `block` 时不调用工具的 `execute()`，而是生成一个 `isError: true` 的工具结果消息；同一批后续调用也会因为 `blocked` 被跳过。

## 3. 顺序执行、事件与结果配对

Rill 把初始消息、上下文 `{ messages: [], tools: executingTools }`、配置和事件回调传给 `@earendil-works/pi-agent-core` 的 `runAgentLoop`。`executingTools`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L160-L168)）包住了每个工具的 `execute()`，在真正执行前发出 `tool` 的 `running` 事件；MCP 工具在这里额外附带 `detail: tool.label`。Rill 配置了 `toolExecution: "sequential"`，Pi 按模型给出的顺序逐个处理调用：

- 对每个调用发出 `tool_execution_start`，Rill 转成带工具名和 `args` 的 `tool` `checking` 事件；
- 查找工具、验证参数、执行 `beforeToolCall`；被阻止时发出 `blocked` 状态，不会调用工具；
- 允许执行的调用进入 `execute()`，先由包装发出 `running`，捕获异常并测量 `durationMs`；
- 发出 `tool_execution_end`，Rill 用 `completedTool()` 计算 `ok` / `blocked` / `error` 并生成 `output`、`diff`、`exitCode`、`denied`、`unknown` 和 `detail` 等字段，发出完整 `ToolProgress` 事件。对于被阻止的调用，输出文本改为 `Operation aborted` 或 `blocked` 原因，并记录到 `refusals`。`skill` 的 `detail` 来自 `skillToolDetail()`（Skill 名、来源或 `skill/resource`），MCP 工具来自服务器适配器的 `details.mcp`；如果失败的调用是 `history`，事件回调会设置 `historyFailed`，让本轮最终以错误结束。Pi 用同一个 `toolCallId` 生成 `ToolResultMessage`；
- 工具结果消息追加到上下文，下一轮模型请求会收到调用与结果的配对。传入 `toolJournal.afterCall` 时，它在 `noteToolEnd()` 发出进度事件和结果送回模型之前运行一次（包括被拒绝和失败的调用）；其中抛错会设置 `journalFailed`，让 `finishTurn` 补齐当前批次后停止下一次模型请求，并让回合以 `Could not update the task record. Check the task file and workspace.` 失败。写入工具在执行前还会通过 [`WriteHooks`](./workspace-tools.md#4-write先校验再原子替换最后回读) 报告旧内容哈希和预期内容哈希，在回读后报告 `saved`。

`denied` 判断来自结果文本是否包含 `\bDenied\.`，且明确排除 `mcp__` 开头的工具，让聊天终端能把 Rill 的工具拒绝显示为 `Denied`，区别于真正执行后失败并带退出码的 `Failed`。MCP 服务器返回的错误文本可能碰巧包含 `Denied.`，因此不能据此改变状态；MCP 的 `isError` 仍按 `error` 统计。另一个特殊标记是 MCP 适配器在超时、断线、取消或协议失败时返回的 `details.unknown: true`：`runTurn` 会记下 `unknownOutcome`，阻止重试并让回合以错误结束，详细原因和恢复规则见 [本地 MCP 工具](./mcp-tools.md)。

Rill 的外层包装补充了几个 Pi 默认行为之外的约束：

- `convertToLlm` 只允许 `system`、`user`、`assistant`、`toolResult` 消息发给模型，过滤 `pi-coding-agent` 可能声明的 CLI 专用消息，对当前工具结果做拒绝文本脱敏，然后调用 `budget.prepare(current, maxCalls - counts.modelCalls)`。`prepare` 把会话历史和可能的旧摘要插在当前系统消息之后、当前消息之前，并检查输入预算；历史中的工具调用与结果已经在上次保存时脱敏，旧 `history` 和 Skill 结果已经由 `session.ts` 的 `historicalMessage()` 分别替换为省略提示，旧调用 ID 不参与当前回合的重复检查或工具预算。摘要请求另由 `summaryMessage()` 给用户消息加条目 ID，并仅对成功的大 `read` 结果保留首尾；该处理不影响普通工具请求。
- 如果某个当前工具在 Pi 内部 Schema 校验阶段就失败、还没有进入 `beforeToolCall`，Pi 的错误文本可能包含模型原始参数。Rill 根据 `tool_execution_end` 得知该 `toolCallId` 被阻断并记下 `blocked` 原因；在后续 `convertToLlm` 以及保存到会话时，都把这条 `toolResult` 的文本替换成 Rill 的固定拒绝说明。
- 输入预算不够时，`budget.prepare` 会在发送回复请求前决定压缩、停止或报告错误。当前回合（包括刚执行的工具结果）不会被截断；如果需要压缩，它只处理会话投影中的早期历史，详细条件见 [上下文预算与压缩](./context-compaction.md)。
- `missingToolError` 固定返回 `Denied. Tool not enabled for this turn.`，避免把内部错误细节发给模型。
- `finishTurn` 在取消信号触发时、MCP 结果不确定时、`history` 执行失败时或任务证据写入失败时返回 `{ action: "end" }`，让 Pi 先把批次里剩余的调用补成取消结果，再结束循环，而不是让同一个批次半途失去配对。

`runTurn` 在事件回调里记录每个 `tool_execution_end`：

```ts
const progress = completedTool(event.toolName, event.toolCallId, event.isError, event.durationMs, event.result);
```

`durationMs === undefined` 表示工具根本没有执行（例如被 `beforeToolCall` 阻断或参数校验失败），所以归为 `blocked`；执行过但抛出错误、超时或非零退出的归为 `error`。`toolCalls` 只统计状态为 `ok` 的工具。Bash 工具的结果还会把 `details.exitCode` 记入 `toolResults`。事件回调在记录结果后检查 `signal.aborted`，取消时不转发文本增量和思考增量；模型请求前也会再次检查取消。

同一个事件回调还在 `message_end` 时保存会话消息（只有传入 `session` 或 `onMessage` 时才会写入）：

- 用户消息直接追加；第一次追加用户消息时，如果当前模型与会话保存的模型不同，会话还会追加一条模型变更记录。
- 工具结果经过上面的 `toolResult()` 脱敏后追加。
- 助手消息只在 `stopReason` 为 `stop` 或 `toolUse` 时追加，并去掉 `diagnostics` 和 `errorMessage`，避免把诊断信息或失败细节写入对话记录；同时发出 `usage` 和带完整消息的 `reply_end` 事件，让聊天视图结束当前 Markdown 回复块。
- 保存函数优先调用 `request.session?.append`，测试可以传 `onMessage`；追加失败会抛出固定的 `Could not save the session.`，`runTurn` 不会用通用错误掩盖它，`executeTurn()` 会向客户端发出固定提示并以退出码 1 结束。

`runAgentLoop` 配置中的 `model` 和 `reasoning` 分别来自 `connection.selected` 与 `connection.reasoning`，因此显式选择的推理档位会同时传给 Pi AI 请求和 Pi 记录到助手消息的 `thinkingLevel`（[事故 006](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/006-thinking-level.md)）。负责发起模型请求的流函数先调用 `stream(transcript, { maxTokens: budget.report.outputLimit })`；`stream` 包装检查取消并增加 `modelCalls`，再调用适配器。摘要请求也走同一个包装，并使用较短的 `summaryLimit` 和 `cacheRetention: "none"`；摘要 usage 更新后也会发出 `usage` 事件。

## 4. 失败、取消与结束条件

- **执行失败后跳过同批剩余调用。** 第一个工具失败后，`blocked` 被设置，同一批后续调用不会被实际执行，而是得到 `Skipped because a previous tool in this batch failed.` 的结果。模型仍会收到这些结果，并且回合会继续把结果送回模型，但 `runTurn` 在 [结束判定](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L373-L380) 中规定：只要存在状态不是 `ok` 的工具结果，即使模型最后给出正常的 `stop`，也返回 `reason: "error"` 和 `A tool failed or was denied. Check the tool results.`。之前的写入可能已经生效，调用者应检查实际文件。已成功执行的写入调用与结果也会成对保存在会话中；后续请求失败或进程中断后，重启不会自动重放它，但文件可能已被其他操作改变。MCP 工具返回 `details.unknown` 时会额外记录 `unknownOutcome`，即使模型随后给出正常回复也返回错误，并阻止 `finishTurn` 继续下一轮自动重试；错误文本来自适配器的 `Outcome unknown. Check the effect before retrying.`。
- **截断消息。** Pi 的 `runAgentLoop` 自己也会保护长度截断的消息：公开测试 [agent-loop.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/agent-loop.test.ts) 验证 `stopReason === "length"` 时其中的工具调用不会执行，循环会给模型机会重发完整请求。在 Rill 的回合中，`checkBatch` 会更早把截断请求判为 `Incomplete tool request.`，并且 `packages/ai/test/model.test.ts` 的 `partialWrite` 场景检查了“参数 JSON 看起来完整也不能写”。
- **取消。** Ctrl+C 触发 `AbortSignal`（聊天终端还接受 Esc）。事件回调收到 `tool_execution_end` 后若发现已取消会停止转发文本；`finishTurn` 让 Pi 补齐批次内其余调用的错误结果；`runTurn` 在 `catch` 和正常返回后都检查取消信号并返回 `reason: "aborted"`，`rill model` 退出码 130。助手消息自身的 `stopReason === "aborted"` 也会显式记录为 `aborted`。
- **模型请求次数。** 每次流函数经包装请求前增加 `counts.modelCalls`，并在请求前再次检查取消信号。默认没有次数上限；设置 `RILL_MAX_CALLS` 后，压缩摘要也占用一次模型请求并计入 `usage`；恢复会话时，历史中的调用和结果不占本回合的调用预算，只有本回合新发生的模型请求（包括摘要）和工具调用计数。模型请求本身失败会返回脱敏后的错误，不泄露供应商响应正文；`ContextError` 的预算消息会保留在结果中。
- **`history` 检索失败。** `history` 的 Schema 错误会在 `checkBatch` 中按普通参数规则阻断整批；如果调用进入执行阶段后抛错（例如 ID 不属于本会话、请求同时带搜索与读取、offset 越界或超过 4 次限额），事件回调设置 `historyFailed`，`finishTurn` 在补齐当前批次配对后停止继续请求，`runTurn` 返回 `reason: "error"` 和 `error: "History lookup failed."`。这防止模型把空检索或计数错误后的猜测当成已验证事实；`history` 不能授予任何权限，过去回合的返回文本也在下一次投影中省略。
- **回合结果。** 使用会话时，`executeTurn()` 在 `runTurn()` 返回后调用 `session.finish(turn, result.reason, result.compaction, result.usage, metrics)`：如果最后一条用户消息没有得到回答，会话用 Pi 的上下文编辑把它从后续模型请求中排除，但保留原始记录；然后追加一条不进入模型上下文的自定义 `rill.turn` 条目，记录本回合 ID、停止原因、压缩报告、用量和指标。恢复时会检查最后一条正是这个结果记录。
- **Rill 自己的整批终止规则。** `packages/agent/test/agent-loop.test.ts` 末尾的参数化测试使用 `runTurn` 验证：在取消、重复 ID 或超过工具预算时，Rill 最多只发起一次模型请求；取消时只执行第一个工具并为其余调用返回 `blocked`，重复 ID 和超预算时一个工具都不执行，并且错误信息里不会出现工具抛出的私有文本。测试也检查 `onMessage` 记录的消息：取消场景保存用户消息、助手请求和三个配对工具结果，而重复 ID/超预算场景只保存用户消息。

## 5. 自己阅读与实验

- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L55-L231)：看 `TurnProgress`、`ToolProgress`、`echoTool`、`completedTool()`、`validators`、`refusals` 和 `checkBatch`。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381)：看 `stream` 包装、`toolResult()`、`createContext`、`runAgentLoop` 的初始消息与 `reasoning`、`convertToLlm` 过滤和预算调用，以及事件如何转成思考、工具和回复进度。
- [context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/context.ts#L23-L149)：看预算公式、每条消息的估算、摘要指令和压缩状态回调如何与工具循环衔接。
- [history.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/history.ts#L1-L55) 与 [history.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/history.test.ts)：看实验性 `history` 工具为什么必须有摘要和 `RILL_HISTORY=1`，以及怎样限制快照、命中数、分页和调用次数。
- [agent-loop.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/agent-loop.test.ts)：前三个测试直接使用 Pi 的公开 `agentLoop` 验证工具结果、截断保护和顺序批次取消；后面使用真实 `runTurn` 验证 Rill 的停止规则、`onMessage` 保存内容，以及没有默认调用上限时可以完成十次不同文件检查。
- [session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/session.test.ts)：重启启动器，检查三次压缩后的 `history` 边界、失败检索如何结束回合、摘要输入怎样保留大 `read` 的首尾，以及显式 `RILL_MAX_CALLS` 下的第二次压缩。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/test/model.test.ts)：用脚本化 provider 运行 `echo`、`repeat`、`limit`、`truncated`、`invalid`、`interrupt`、截断写入、完整工作区链路和失败批次场景。
- [execute.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/execute.test.ts)：看共享入口如何把工具 `checking → running → ok`、文本和用量事件按顺序发出去；另外三个测试覆盖任务证据钩子、证据写失败后的配对结果、会话写入前检查与拒绝原因。
- [task.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/task.test.ts)：看真实任务中工具批次被拒绝、失败后跳过、MCP 超时/中断时任务证据与回合如何配对。
- [mcp.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/mcp.test.ts)：看 MCP 参数大小、不可用工具、超时/断线后的 `unknown` 结果如何阻断重试。

可以运行：

```bash
cd /root/Code/rill-agent
npm test
```

当前提交 `265a373` 上，`npm test` 的 171 个测试全部通过，0 跳过；这些测试使用脚本化响应和本地 MCP 测试服务器，没有发起付费模型请求。第五步的上下文恢复发布任务需要真实密钥，另行记录在 [Phase 2 第五步日志](../journal/phase-2-step-5.md)；终端身份、推理事件与密钥管理的验证记录见 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)。

思考题：

1. 一个批次包含两个调用：第一个合法，第二个参数少了一个必填字段。两个调用的 `status` 分别是什么？工具函数会被调用吗？提示：看 `blocked` 在 `checkBatch` 中是“立即返回错误”还是“记录阻断原因”，以及 `beforeToolCall` 检查的是整个变量的当前值。
2. 为什么写入或编辑文件后，`previous` 要清除旧 `read` 和 `bash` 记录，而 `echo` 的记录不需要清除？
3. 如果模型先调用一次失败的 `bash`，然后在同一批里请求 `write`，会发生什么？如果它下一轮重新请求 `write` 呢？
4. 为什么 Rill 要在 `convertToLlm` 中按 `toolCallId` 替换被阻断调用的结果文本？如果直接发送 Pi 的错误，模型请求中可能多出什么信息？
5. 为什么最终退出码不能只看模型最后回复的 `stopReason`？在什么情况下“模型说成功但回合失败”是正确结果？
6. 工具读到一个很大的结果后，下一轮请求超出输入预算。Rill 为什么可以摘要更早的会话历史，却不能直接截掉当前工具结果？如果摘要请求也失败，`session.finish()` 会怎样处理本回合？
7. 同样是失败的工具结果，为什么 `denied` 事件要和 `error` 区分，并且只在结果文本匹配 `Denied.` 时设置？为什么要排除 `mcp__` 工具？这对聊天界面显示有什么风险，测试用哪种结果固定了它？
8. 为什么 MCP 调用结果带有 `details.unknown` 时必须结束回合并拒绝自动重试？如果继续让模型收到“失败”文本并再次调用同一工具，可能在服务端发生什么？
9. `history` 工具的参数错误和运行时错误分别在哪一步处理？为什么执行阶段抛错后要设置 `historyFailed` 并返回 `History lookup failed.`，而不是把错误文本交回模型继续循环？
10. 默认不限制调用次数。如果为了防止失控而设置 `RILL_MAX_CALLS=4`，一次带压缩的回合在什么情况下会在摘要前就报 `Call limit leaves no room for compaction and a reply.`？为什么要求给回答至少留一次请求？
