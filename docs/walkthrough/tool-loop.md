---
title: 工具循环如何工作
---

源码基线：[`a512927`](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a)。

一次文本请求不需要循环，但模型一旦返回 `toolCall`，Harness 就要执行工具、把结果按调用 ID 配对写回，再发起下一轮请求。Rill 在适配的 Pi agent-core 循环外增加了一层 `runTurn`，负责本轮工具、整批检查、次数上限和失败判定。本页从 `runTurn` 一路读到 `runAgentLoop` 和测试。

## 1. 本轮的组成

`runTurn` 位于 [packages/agent/src/turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts#L22-L130)。它接收 `adapter`、`request`、`onText` 和可选的 `workspaceTools`：

- 内置工具 `echo` 始终在列表中，参数 Schema 为 `{ value: string }`，执行时原样返回 `value`。
- 如果传入了工作区工具，它们排在 `echo` 后面。
- `maxCalls = workspaceTools.length ? 8 : 4`。没有工作区工具时最多 4 次模型请求，有工作区工具时最多 8 次；同一上限也用于限制已累计的工具调用数。
- `counts = { modelCalls: 0, toolCalls: 0 }`，`toolResults` 记录每个工具结果的名字和状态。
- `ids` 保存已经见过的工具调用 ID；`previous` 保存之前的工具调用，用于识别重复调用。

`validators` 用 `@earendil-works/pi-schema` 的 `compile(tool.parameters)` 为每个工具生成参数校验器。这里不只是依赖 Pi 的校验，Rill 会在执行前用 `validator.check(call.arguments)` 检查模型给出的原始 JSON。

## 2. 整批检查：`checkBatch`

模型每次结束一条助手消息，`runTurn` 的 `message_end` 回调都会调用 [`checkBatch`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts#L48-L72)。这一步发生在 Pi 的 `executeToolCalls` 之前，目标是“整批要么可解释地继续，要么根本不要开始”。

```mermaid
flowchart TD
    A["message_end: assistant 消息"] --> B{"有 toolCall 且 stopReason 是 toolUse?"}
    B -->|"否，且无工具调用"| Z["按文本回答处理"]
    B -->|"否，但有工具调用或无 toolCall 的 toolUse"| E1["Incomplete tool request"]
    B -->|"是"| C{"modelCalls 或累计工具数超过上限?"}
    C -->|"是"| E2["Call limit reached"]
    C -->|"否"| D["逐个检查调用: id、重复、Schema、是否启用、是否重复调用"]
    D -->|"任一检查返回错误"| E3["抛错结束回合"]
    D -->|"有不可用或参数错误"| E4["记录 blocked 原因, 整批阻断"]
    D -->|"全部通过"| F["Agent Loop 顺序执行"]
```

具体规则：

1. **不完整或截断的请求。** 消息没有工具调用且 `stopReason !== "toolUse"`，视为普通回答。反过来，没有调用却声明了 `toolUse`，或者有调用但 `stopReason` 不是 `toolUse`（例如输出长度达到限制），返回 `Incomplete tool request.`。这防止把被截断的参数当成完整请求执行。
2. **次数上限。** `counts.modelCalls >= maxCalls` 或 `ids.size + calls.length > maxCalls` 返回 `Call limit reached.`。上限也让最后一次模型请求只能用于回答，避免无限循环。
3. **调用 ID。** 没有 `id` 或 Pi 标记了 `argumentsError`，返回 `Invalid tool request.`；ID 已出现过，返回 `Repeated tool request.`。
4. **工具是否启用与参数校验。** 找不到对应工具时把 `blocked` 设为 `Denied. Tool not enabled for this turn.`；原始参数不满足 Schema 时设为 `Invalid tool arguments. Check the tool schema.`。这些错误不会立刻结束回合，而是交由 `beforeToolCall` 阻断整个批次，让每个调用都得到配对的错误结果。
5. **重复调用。** 用 `pi-schema` 的 `equal(name, arguments)` 检查本轮之前的相同调用；模型重复同一个工具和参数会返回 `Repeated tool request.`。但如果调用名是 `write` 或 `edit`，它会先把 `previous` 中的 `read` 和 `bash` 记录清除，因为文件已经被修改，之前读到的内容或检查结果不再证明当前状态；随后才把本次修改加入 `previous`。这样“修改 → 重新读取 → 再检查”是允许的。
6. **阻止标志的生命周期。** `blocked` 在每次 `checkBatch` 开头重置。执行阶段某个工具失败时，事件回调会把 `blocked` 设为 `Skipped because a previous tool in this batch failed.`，使同一批后续调用在 `beforeToolCall` 中被阻止。

`beforeToolCall` 配置为 `async () => blocked ? { block: true, reason: blocked } : undefined`。Pi 的循环在 `beforeToolCall` 返回 `block` 时不调用工具的 `execute()`，而是生成一个 `isError: true` 的工具结果消息。

## 3. 顺序执行与结果配对

[`runAgentLoop`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts#L105-L129) 调用 [`runLoop`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts#L166-L324)。Rill 配置了 `toolExecution: "sequential"`，因此 [`executeToolCallsSequential`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts#L534-L584) 按模型给出的顺序逐个处理调用：

- 对每个调用发出 `tool_execution_start`；
- `prepareToolCall` 查找工具、验证参数、执行 `beforeToolCall`；
- 允许执行的调用进入 `executePreparedToolCall`，捕获异常并测量 `durationMs`；
- 发出 `tool_execution_end`，用同一个 `toolCallId` 生成 `ToolResultMessage`，再发出 `message_start` / `message_end`；
- 工具结果消息追加到上下文，下一轮模型请求会收到调用与结果的配对。

`runTurn` 在事件回调里记录每个 `tool_execution_end`：

```ts
const status = !event.isError ? "ok" : event.durationMs === undefined ? "blocked" : "error";
```

`durationMs === undefined` 表示工具根本没有执行（例如被 `beforeToolCall` 阻断或参数校验失败），所以归为 `blocked`；执行过但抛出错误、超时或非零退出的归为 `error`。`toolCalls` 只统计状态为 `ok` 的工具。Bash 工具的结果还会把 `details.exitCode` 记入 `toolResults`。

## 4. 失败、取消与结束条件

- **执行失败后跳过同批剩余调用。** 第一个工具失败后，`blocked` 被设置，同一批后续调用不会被实际执行，而是得到 `Skipped because a previous tool in this batch failed.` 的结果。模型仍会收到这些结果，并且回合会继续把结果送回模型，但 `runTurn` 在 [结束判定](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts#L126-L128) 中规定：只要存在状态不是 `ok` 的工具结果，即使模型最后给出正常的 `stop`，也返回 `reason: "error"` 和 `A tool failed or been denied. Check the tool results.`。之前的写入可能已经生效，调用者应检查实际文件。
- **截断消息。** 除了 `runTurn` 的 `checkBatch`，适配后的 Agent Loop 自己也有保护：[`failToolCallsFromTruncatedMessage`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts#L482-L507) 在 `stopReason === "length"` 时把每个工具调用标记为错误、不执行任何调用，让模型有机会重新发出完整请求。在 Rill 的有界回合中，`checkBatch` 会更早把截断请求判为 `Incomplete tool request.`。
- **取消。** Ctrl+C 触发 `AbortSignal`。事件回调第一行就检查 `signal.throwIfAborted()`；`runTurn` 捕获到取消后返回 `aborted`，退出码 130。Agent Loop 的顺序批次测试还验证了：如果第一个工具执行中发生取消，批次内剩余调用仍会收到 `Operation aborted` 的结果消息，而不是从事件流里消失。
- **模型请求次数。** 每次请求流函数前 `counts.modelCalls++`，并在请求前再次检查取消信号。模型请求本身失败会返回脱敏后的错误，不泄露供应商响应正文。

## 5. 自己阅读与实验

- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts#L33-L72)：看 `echo` 定义、`validators` 和 `checkBatch`。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts#L80-L129)：看事件回调如何把 `tool_execution_end` 变成统计和阻断规则。
- [agent-loop.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts#L512-L584)：对照工具调度的入口和顺序执行实现。
- [agent-loop.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/test/agent-loop.test.ts)：阅读从 Pi 适配的三个测试：工具结果与用法覆盖、截断消息不执行、顺序批次中途取消仍回答每个调用。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/tests/model.test.ts#L86-L157)：用脚本化 provider 运行 `echo`、`repeat`、`limit`、`truncated`、`invalid`、`interrupt` 和失败批次场景。

可以运行：

```bash
cd /root/Code/rill-agent
npm test
```

思考题：

1. 一个批次包含两个调用：第一个合法，第二个参数少了一个必填字段。两个调用的 `status` 分别是什么？工具函数会被调用吗？提示：看 `blocked` 在 `checkBatch` 中是“立即返回错误”还是“记录阻断原因”，以及 `beforeToolCall` 检查的是整个变量的当前值。
2. 为什么写入或编辑文件后，`previous` 要清除旧 `read` 和 `bash` 记录，而 `echo` 的记录不需要清除？
3. 如果模型先调用一次失败的 `bash`，然后在同一批里请求 `write`，会发生什么？如果它下一轮重新请求 `write` 呢？
4. 为什么最终退出码不能只看模型最后回复的 `stopReason`？在什么情况下“模型说成功但回合失败”是正确结果？
