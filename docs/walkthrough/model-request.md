---
title: 一次模型请求如何完成
---

源码基线：[`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/tree/23b6c69b0e853c29d20278d4e88ccbc48d747e40)。

从命令 `./rill model 'Hello'` 开始，不需要运行真实模型就能读完整条路径。即使模型只回复文本，当前代码也会经过工具循环框架，只是没有工具调用时一次模型请求就会结束。

## 1. 启动器与参数校验

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/rill) 只识别第一个参数为 `model` 的分支；其他参数打印用法并以 2 退出。它用 `exec node` 执行 `packages/cli/src/terminal.ts`，所以后续进程直接由 Node 运行 TypeScript。

[`main()`](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/cli/src/terminal.ts#L19-L79) 依次做这些检查：

1. 用 `parseArgs` 解析 `--model`、`--list`、`--help`、`--workspace`、`--allow-write` 和可重复的 `--allow-bash`。
2. 创建 `piAdapter()`，取得模型目录；`--list` 直接把目录打印到 stdout。
3. 决定模型：`--model` 优先于 `RILL_MODEL`，最后回退到 `deepseek/deepseek-flash`。模型必须在目录中，否则返回 2。
4. 校验权限组合：没有 `--workspace` 却给了 `--allow-write` 或 `--allow-bash`、空工作区路径、空命令都会在联系模型之前返回 2。
5. 从第一个位置参数或 stdin 读取提示词；不能为空，也不允许多个位置参数。
6. 有 `--workspace` 时调用 `openWorkspace(workspace)`，失败则返回 2。
7. 生成本回合的 UUID，创建计时器和 `AbortController`，把 `SIGINT` 连接到 `controller.abort()`。
8. 读取环境变量 `RILL_SYSTEM_PROMPT` 作为本回合的系统指令；未设置时传给 `runTurn` 的是 `undefined`，由 `runTurn` 默认为空字符串。

随后调用 `runTurn(adapter, request, onText, tools)`。`onText` 把模型文本增量写到 stdout；没有工作区时第四个参数是空数组，因此只有内置 `echo` 工具。只有提供了 `--workspace` 时，终端才会动态导入 `packages/tools/src/index.ts` 并组装工作区工具。

## 2. 供应商适配与密钥绑定

[`piAdapter()`](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/ai/src/pi-model.ts#L4-L27) 把 Rill 的 [`ModelAdapter`](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/ai/src/model.ts#L25-L31) 建在 `@earendil-works/pi-ai` 上：

- `list()` 返回排序后的 `provider/id` 列表。
- `open(request)` 解析 `provider/id`，用 `builtinModels().getModel()` 找到模型。
- 根据 provider 计算环境变量名：大写、连字符替换为下划线，再加 `_API_KEY`；只读取这一个变量，缺少或只有空白时返回错误，不会回退到另一个供应商的密钥。
- 返回 `{ selected, stream }`。`stream(context)` 在闭包里使用已经绑定的 `apiKey` 和 `selected`，调用 `models.streamSimple(selected, context, { apiKey, sessionId, signal, maxRetries: 0, identity: { client: "rill" } })`。

这里有两个值得注意的取舍：密钥在回合开始时绑定，整个回合不能换成另一个供应商；`maxRetries: 0` 关闭 Pi AI 的自动重试，目前的重试策略由上层保留为空，避免重复发起可能产生费用的请求。适配器不负责拼装系统提示词或历史消息：它接收的 `TranscriptContext` 由调用方（这里是 Pi agent-core 的循环）提供，并把其中的系统消息、历史消息和工具声明完整传给供应商。

[`tests/model.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/tests/model.test.ts#L11-L41) 用脚本化 `fetch` 验证了这条边界：`open()` 时绑定的密钥即使在打开后环境变量被改写也不变；调用方传入的 `systemPrompt`、两条历史和工具声明都会进入实际发往供应商的请求体。

## 3. 回合与 Agent Loop

[`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/agent/src/turn.ts#L21-L153) 先定义本轮工具列表：`echo` 始终存在，`workspaceTools` 追加在后面。它调用 `adapter.open(request)`；出错就直接返回错误结果。

然后调用 `@earendil-works/pi-agent-core` 的公开 [`runAgentLoop`](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/agent/src/turn.ts#L81-L142)，传入：

- 初始消息：`[{ role: "system", content: systemPrompt }, { role: "user", content: prompt }]`；
- 上下文：`{ messages: [], tools }`；
- 配置：`model: connection.selected`、过滤并脱敏后的 `convertToLlm`、`identity: { client: "rill" }`、`sessionId`、`toolExecution: "sequential"`、`missingToolError`、`finishTurn` 和 `beforeToolCall`；
- 事件回调：记录 `tool_execution_end`；转发 `message_update` 中的文本增量；在助手消息结束时累计用量、检查取消并调用 `checkBatch`；
- 流函数：每次请求前检查取消信号、把 `counts.modelCalls` 加一，然后调用 `connection.stream(context)`。

`convertToLlm` 做两件事。第一，只保留 `system`、`user`、`assistant`、`toolResult` 四类消息，过滤 `pi-coding-agent` 可能声明的 CLI 专用消息，确保它们永远不会发给供应商。第二，如果某个 `toolResult` 的 `toolCallId` 在 Rill 的 `refusals` 里记录了拒绝原因，就把内容替换成 Rill 自己的固定说明，避免 Pi 在 Schema 校验失败时回显模型原始参数。拒绝记录来自事件回调：当 `tool_execution_end` 的 `isError` 为真且没有 `durationMs`（工具未执行）时，`runTurn` 将其归为 `blocked` 并记录对应原因。

`beforeToolCall` 只在 `blocked` 有值时返回 `{ block: true, reason: blocked }`。`finishTurn` 在取消信号触发时返回 `{ action: "end" }`，让 Pi 先把当前批次中剩余调用的配对结果补齐，再停止下一次模型请求。

没有工具调用时，Agent Loop 在一次模型请求后结束；有工具调用时，它执行工具并把 `toolResult` 追加到上下文，再把更新后的上下文传给流函数。当前 Rill 不允许并行工具，因此一批中的调用顺序执行。

## 4. 输出、统计与退出码

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as terminal.ts
    participant A as pi-model.ts
    participant R as runTurn
    participant L as pi-agent-core runAgentLoop
    participant P as Pi AI
    participant M as 模型 API
    U->>T: ./rill model "Hello"
    T->>T: 解析参数、打开工作区、读取 RILL_SYSTEM_PROMPT、创建 AbortController
    T->>R: runTurn(adapter, request, onText, tools)
    R->>A: open(request)
    A-->>R: { selected, stream }
    R->>L: runAgentLoop([system, user], tools, config)
    loop text_delta
        L->>P: stream(context)
        P->>M: 发起请求
        M-->>P: 流式数据
        P-->>L: 事件
        L-->>R: message_update
        R-->>T: onText(delta)
        T-->>U: stdout
    end
    L-->>R: message_end / turn_end
    R-->>T: counts、toolResults、usage、reason
    T-->>U: stderr JSON 与退出码
```

结束时 `terminal.ts` 把 `{ turn, model, elapsedMs, ...result }` 序列化成单行 JSON 写入 stderr。`result` 包含 `modelCalls`、`toolCalls`、`toolResults`、`usage`、`reason`，失败时还有 `error`。

退出码规则：

- `0`：`reason === "stop"` 且没有失败或被阻止的工具；
- `130`：`reason === "aborted"`（Ctrl+C 取消）；
- `1`：其他原因，例如供应商错误、工具失败、无效请求；
- `2`：参数无效、模型不存在、工作区无法打开等，在模型请求前后由 `terminal.ts` 直接返回。

`runTurn` 的 `catch` 不会把供应商异常原样输出，因为异常可能带请求正文和凭据；它根据取消信号返回 `aborted` 或通用错误说明。助手消息的 `stopReason` 为 `aborted` 时也会显式记录 `aborted`，不依赖异常路径。

系统提示词贯穿整个工具回合：[`tests/model.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/tests/model.test.ts#L126-L134) 的 `echo` 回合两次请求都要求系统消息位于请求开头，内容与 `RILL_SYSTEM_PROMPT` 一致，同时检查了两轮用量累计、`modelCalls: 2` 和 `toolCalls: 1`。

## 5. 自己阅读与思考

- [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/cli/src/terminal.ts#L19-L79)：对照参数校验、`RILL_SYSTEM_PROMPT`、`runTurn` 调用和退出码。
- [pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/ai/src/pi-model.ts#L4-L27)：看 `open()` 如何把模型和密钥绑定到 `stream`。
- [model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/ai/src/model.ts#L3-L31)：比较 `ModelRequest` 和 `ModelResult` 的字段，并注意 `TranscriptContext` 直接来自 `@earendil-works/pi-ai`。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/agent/src/turn.ts#L75-L152)：看初始消息、`runAgentLoop` 配置和错误如何被包装成通用信息。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/tests/model.test.ts#L11-L41)：脚本化 `fetch` 如何验证绑定密钥、系统提示词、历史消息和工具声明。

思考：如果模型返回工具调用，这次请求会在哪一行从“文本路径”转入工具执行？如果模型返回工具调用时又命中输出长度限制，Rill 会怎样处理，还会继续下一轮请求吗？答案在 [工具循环导读](./tool-loop.md) 的 `checkBatch` 和 `stopReason` 规则里。
