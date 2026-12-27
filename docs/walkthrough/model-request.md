---
title: 一次模型请求如何完成
---

源码基线：[`a512927`](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a)。

从命令 `./rill model 'Hello'` 开始，不需要运行真实模型就能读完整条路径。即使模型只回复文本，当前代码也会经过工具循环框架，只是没有工具调用时一次模型请求就会结束。

## 1. 启动器与参数校验

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/rill) 只识别第一个参数为 `model` 的分支；其他参数打印用法并以 2 退出。它用 `exec node` 执行 `packages/cli/src/terminal.ts`，所以后续进程直接由 Node 运行 TypeScript。

[`main()`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/cli/src/terminal.ts#L18-L79) 依次做这些检查：

1. 用 `parseArgs` 解析 `--model`、`--list`、`--help`、`--workspace`、`--allow-write` 和可重复的 `--allow-bash`。
2. 创建 `piAdapter()`，取得模型目录；`--list` 直接把目录打印到 stdout。
3. 决定模型：`--model` 优先于 `RILL_MODEL`，最后回退到 `deepseek/deepseek-flash`。模型必须在目录中，否则返回 2。
4. 校验权限组合：没有 `--workspace` 却给了 `--allow-write` 或 `--allow-bash`、空工作区路径、空命令都会在联系模型之前返回 2。
5. 从第一个位置参数或 stdin 读取提示词；不能为空，也不允许多个位置参数。
6. 有 `--workspace` 时调用 `openWorkspace(workspace)`，失败则返回 2。
7. 生成本回合的 UUID，创建计时器和 `AbortController`，把 `SIGINT` 连接到 `controller.abort()`。

随后调用 `runTurn(adapter, request, onText, tools)`。`onText` 把模型文本增量写到 stdout；没有工作区时第三个参数传入空数组，因此只有内置 `echo` 工具。

## 2. 供应商适配与密钥绑定

[`piAdapter()`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/pi-model.ts#L4-L27) 把 Rill 的 [`ModelAdapter`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/model.ts#L25-L31) 建在 `@earendil-works/pi-ai` 上：

- `list()` 返回排序后的 `provider/id` 列表。
- `open(request)` 解析 `provider/id`，用 `builtinModels().getModel()` 找到模型。
- 根据 provider 计算环境变量名：大写、连字符替换为下划线，再加 `_API_KEY`；只读取这一个变量，缺少时返回错误。
- 返回 `{ selected, stream }`。`stream(context)` 在闭包里使用已经绑定的 `apiKey` 和 `selected`，调用 `models.streamSimple(selected, context, { apiKey, sessionId, signal, maxRetries: 0, identity: { client: "rill" } })`。

这里有两个值得注意的取舍：密钥在回合开始时绑定，整个回合不能换成另一个供应商；`maxRetries: 0` 关闭 Pi AI 的自动重试，目前的重试策略由上层保留为空，避免重复发起可能产生费用的请求。

## 3. 回合与 Agent Loop

[`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts#L22-L130) 先定义本轮工具列表：`echo` 始终存在，`workspaceTools` 追加在后面。它调用 `adapter.open(request)`；出错就直接返回错误结果。

然后调用 [`runAgentLoop`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts#L105-L129)，传入：

- 初始消息：一条 `{ role: "user", content: prompt }`；
- 上下文：`{ messages: [], tools }`；
- 配置：`model: connection.selected`、恒等转换 `convertToLlm`、`toolExecution: "sequential"`；
- 回调：`message_update` 中的 `text_delta` 转发给 `onText`，`message_end` 累计用量并在有工具调用时执行 `checkBatch`；
- 流函数：每次请求前检查取消信号、把 `counts.modelCalls` 加一，然后调用 `connection.stream(context)`。

[`streamAssistantResponse`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts#L384-L473) 把上下文规范化后调用流函数，监听 `start`、文本和工具调用增量事件以及 `done`/`error`，最后发出 `message_start`、`message_update`、`message_end`。没有工具调用时，`runLoop` 看到 `hasMoreToolCalls` 为 false，发出 `turn_end` 和 `agent_end` 后结束。

## 4. 输出、统计与退出码

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as terminal.ts
    participant A as pi-model.ts
    participant R as runTurn
    participant L as agent-loop.ts
    participant P as Pi AI
    participant M as 模型 API
    U->>T: ./rill model "Hello"
    T->>T: 解析参数、打开工作区、创建 AbortController
    T->>R: runTurn(adapter, request, onText, tools)
    R->>A: open(request)
    A-->>R: { selected, stream }
    R->>L: runAgentLoop(初始消息, tools)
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

- `0`：`reason === "stop"`；
- `130`：`reason === "aborted"`（Ctrl+C 取消）；
- `1`：其他原因，例如供应商错误、工具失败、无效请求；
- `2`：参数无效、模型不存在、工作区无法打开等，在模型请求前后由 `terminal.ts` 直接返回。

`runTurn` 的 `catch` 不会把供应商异常原样输出，因为异常可能带请求正文和凭据；它根据取消信号返回 `aborted` 或通用错误说明。

## 5. 自己阅读与思考

- [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/cli/src/terminal.ts#L40-L76)：对照参数校验、`runTurn` 调用和退出码。
- [pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/pi-model.ts#L8-L24)：看 `open()` 如何把模型和密钥绑定到 `stream`。
- [model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/model.ts#L3-L31)：比较 `ModelRequest` 和 `ModelResult` 的字段。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts#L76-L129)：看错误如何被包装成通用信息。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/tests/model.test.ts#L47-L110)：脚本化 provider 如何验证文本流、取消、错误脱敏和第二个供应商。

思考：如果模型返回工具调用，这次请求会在哪一行从“文本路径”转入工具执行？如果模型返回工具调用时又命中输出长度限制，Rill 会怎样处理，还会继续下一轮请求吗？答案在 [工具循环导读](./tool-loop.md) 的 `checkBatch` 和 `stopReason` 规则里。
