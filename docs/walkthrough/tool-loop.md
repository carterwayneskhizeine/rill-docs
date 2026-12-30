---
title: 工具循环如何工作
---

源码基线：[`b67370d`](https://github.com/carterwayneskhizeine/rill-agent/tree/b67370d25725dce76c585180d86fcb83f6812efe)。

模型不会直接执行工具，它只返回带 `id`、`name`、`arguments` 的 `toolCall`。Pi Durable 的原生生成任务和工具任务负责调度循环、按顺序派发工具、把结果配对回模型并保存提交；Rill 在每回合安装的临时 extension 中决定哪些调用可以执行、工具离开后怎样终止整批，以及当模型、工具、MCP 或存储出错时怎样收尾。本页从 Durable 一次工具调用读到 Rill 的整批检查、`defineTool()` 包装、事件和失败规则；文件与 Bash 的限制见[工作区工具与权限隔离](./workspace-tools.md)，本地 MCP 的信任边界见[本地 MCP 工具](./mcp-tools.md)，保存任务的额外观测点见[保存的任务与崩溃恢复](./saved-tasks.md)，`delegate`/`task_status` 与工作线见[后台任务、工作线与委派](./background-tasks.md)。

## 1. 工具从哪来

工具只在当前回合实际授权时进入本轮工具表：

| 工具 | 来源与条件 |
|---|---|
| `echo` | [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/turn.ts#L33-L41) 内置，始终存在，用于验证模型—工具—模型往返。 |
| `read`/`write`/`edit`/`bash` | [packages/tools](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/index.ts) 在 `prepareWorkspace()` 后按 `--workspace`、`--allow-write`、`--allow-bash` 生成。 |
| `skill` | 发现至少一个 Skill 时由 `createSkillTool()` 加入。 |
| `history` | 进程设置 `RILL_HISTORY=1` 且恢复的会话已有摘要时加入；只搜索已有会话记录。 |
| `mcp__<name>` | 本次 `--mcp-config` 配置的本地服务器发现、且列在 `allowedTools` 中的工具。 |
| `delegate` | 只在通过运行时执行的保存对话回合中加入，用来发起后台任务；可带 `workline`、`readOnly`。 |
| `task_status` | 保存对话曾创建过任务（`SessionView.hasTasks`）后加入，读取当前会话或命名工作线最近 16 个任务的状态。 |

[`conversation.run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 把 `AgentTool<any>` 列表组装好后，用 `toToolDeclaration()` 写入请求中的工具声明和系统消息；同时用 `compile(tool.parameters)` 为每个工具创建 Rill 自己的参数校验器。工具名即使出现在旧历史中，只要本轮没有注册，就不会被允许执行。

## 2. Durable 的循环与 Rill 的钩子

`OpenConversations()` 在 `Durable.open()` 中设置 `toolExecution: "sequential"`、`afterFailedRun: "withdraw"`、`retry: { enabled: false }`、`stream: { maxRetries: 0 }`。模型返回 `toolUse` 后，Durable 按模型给出的顺序为每个调用创建工具任务，调用 Rill 注册的执行函数并关联 `callId`；结果送回模型后，Durable 决定是否再次生成。Rill 通过每回合的 [`defineExtension()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 挂接三个阶段：

```mermaid
sequenceDiagram
    participant D as Pi Durable
    participant G as GenerationTask 钩子
    participant T as ToolTask 钩子
    participant X as Rill 工具包装
    participant M as 模型
    M-->>D: assistant(toolUse, toolCalls[])
    D->>G: afterResponse(message)
    G->>G: 检查长度/ID/argumentsError/Schema/重复/上限
    G-->>D: 记录 block 或 halt
    loop 每个 toolCall（顺序）
        D->>T: beforeTool(call)
        alt block 或 halt 或前一个失败
            T-->>D: { block: 原因 }
        else 允许
            D->>X: defineTool.execute(args, api, context)
            X->>X: tool running 事件 → journal.beforeCall()
            X->>X: 执行原工具并捕获错误
            X->>X: completedTool() → journal.afterCall() → tool 结束事件
            X-->>D: { output, details, isError }
        end
    end
    D->>T: afterTool(call, result)
    T->>T: isError 时标记 batchFailed/failed 并发送 blocked 事件
    D->>D: 保存配对的 toolResult
    D->>M: 下一次生成请求包含所有 toolResult
```

### 整批检查：`GenerationTask.afterResponse`

Rill 的规则是“先检查整个助手消息，再决定是否执行任何一个工具”。[普通回合的 `afterResponse`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 依次检查：

- **截断的工具响应**：`stopReason === "length"` 且消息里有 `toolCall`。这可能是输出长度刚好截断在看似完整的 JSON 后面；Rill 设置 `halt = "Incomplete tool request."`，不派发任何工具（[事故 013](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/013-truncated-tool-request.md)）。这种情况 `stopReason !== "toolUse"`，Durable 本就不会进入工具阶段；halt 让最终报告为失败，并且历史投影会排除这个未执行的调用片段。
- **非 `toolUse` 响应**：直接返回，不重置本轮状态，模型正常停止或失败由后续 `finish` 判定。
- **整批基本结构**：`stopReason === "toolUse"` 时重置 `batchFailed` 和 `block`。没有 `toolCall` 或任一调用缺少 `id` → `Incomplete tool request.`；任一调用的参数带有 Pi 解析失败的 `argumentsError` → `Invalid tool arguments. Check the tool schema.`。这两种设置 `block` 和 `halt`，整批都不执行。
- **逐个调用**：
  - 工具名没有本轮校验器 → `Denied. Tool not enabled for this turn.`；
  - MCP 调用的 JSON 参数超过 16 KiB → `MCP arguments exceed 16 KiB.`；
  - 参数不能通过 Rill 的 `compile(parameters).check()` → `Invalid tool arguments. Check the tool schema.`；
  - 调用 ID 在本回合已经出现，或工具名与完整参数组合在本回合已请求过 → `Repeated tool request.` 并设置 `halt`。
  - 本回合出现 `write` 或 `edit` 调用后，`seen` 中只移除 `read` 和 `bash` 的旧记录。因此修改文件后，模型可以再次读取同一文件或重新运行同一个检查命令；其他工具和写入动作的相同请求仍会被视为重复。
- **可选的调用上限**：如果设置了 `RILL_MAX_CALLS`，累计请求的工具数 `offered > maxCalls` 或当前模型请求数 `>= maxCalls` → `Call limit reached.`。`streamSimple` 在每次发出模型请求前也检查 `modelCalls`，所以达到上限后不会再多发一次请求。默认没有固定上限。

`block` 是整批拒绝的文字，`halt` 是使回合一失败并拒绝后续生成的终止原因。`block` 非空但还没到 `halt` 时，仍会让 `beforeTool` 拒绝该批所有调用，并在 `afterTool` 把错误结果文本替换为固定 `block` 说明，去掉 Pi 原始诊断。

### 工具前后：`ToolTask` 钩子

[`ToolTask`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564)：

- `beforeTool()`：如果 `block`、`current.halt` 或 `batchFailed` 为真，返回 `{ block: ... }`。整批被拒绝、达到调用上限、MCP 结果未知、日记保存失败，或同批前一个调用已经失败，都会使剩余调用不再执行。
- `afterTool(call, result)`：只在 `result.isError` 时处理，设置 `batchFailed` 和 `failed`；如果执行函数还没有为这个调用发出事件，则用 `completedTool(..., durationMs: undefined)` 发一个状态为 `blocked` 的结束事件，并记录到报告的 `toolResults`。`block` 存在时返回替换后的结果，把模型的工具输出固定为 `block`，并清空 `diagnostics`。

`presented` 集合避免同一个调用既在 `execute()` 中发出 `error` 事件，又在 `afterTool()` 中重复发出 `blocked` 事件。

## 3. Rill 的工具包装：`defineTool()`

每个 `AgentTool` 被转换成 Durable 工具定义，参数 Schema 原样传入，`constrainedSampling` 保持工具原值（Rill 的工具通常显式设为 `false`，见[可选参数回归](./workspace-tools.md#7-可选参数回归严格采样与本地-schema-不一致)），`replay: "unsafe"` 表示重启后不自动重放未完成的工具调用，因为文件和 MCP 副作用不能当作安全重复。执行函数在 [conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564)：

1. 取 `api.callId`、工具名和已经由 Durable 解析出来的 `args`；把当前连接取消信号、Durable 工具取消信号与客户启动信号合并成 `toolSignal`，已取消就抛出。
2. 发出 `{ type: "tool", status: "running", args }` 事件。任务回合还会调用 `extra.journal.beforeCall({ id, name, args })`；保存意图失败会设置 `halt = "Could not save tool intent. Check the task before retrying."` 并抛错，阻止工具执行。
3. 如果 `beforeCall` 返回 `block`，抛出原因作为工具错误；否则调用原 `tool.execute(id, args, toolSignal)`。工具抛出的异常被捕获为带 `isError: true`、空 `details` 的文本结果，不会让整个进程崩溃。
4. 用 `commandFailed(details)`（退出码非零）、结果或 `details` 的 `isError` 判断错误。`completedTool()`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/turn.ts#L73-L88)）生成统一事件：成功为 `ok`；错误且有耗时为 `error`；没有执行耗时（例如被阻止）为 `blocked`。它还从工具结果提取 `diff`（成功的 `edit`）、`exitCode`（`bash`）、Skill/ MCP 详情，以及 MCP 的 `unknown` 标记；非 MCP 工具输出以 `Denied.` 开头时设置 `denied`。
5. 再次调用 `extra.journal.afterCall({ id, name, args }, event)`；保存失败会设置 `halt = "Could not save tool outcome. Check the task before retrying."` 并抛错，阻止结果进入下一轮模型请求。MCP 事件带 `unknown` 时设置 `halt = "An MCP call may have run without returning a result."`。
6. `status === "ok"` 才增加 `report.toolCalls`；把 `{name, status, exitCode, detail}` 记入 `report.toolResults`，发出完成事件，返回 Durable 需要的 `{ output: result.content, details, isError }`。

## 4. 失败、未知与整批停止规则

- **工具失败**：某次调用失败后，`afterTool` 把 `batchFailed` 和 `failed` 设为真，`beforeTool` 阻止同批剩余调用；下一次模型请求会收到失败结果，但 `finish` 的 reason 仍为 `error`，因为 `failed` 为真。模型即使读到错误后在后续请求中改对文件或声称成功，也不能把本次回合变成成功。
- **整批拒绝**：工具未启用、参数不合法、调用 ID 或工具名加参数重复、超过调用上限，或 MCP 参数过大时，整批调用被拒绝。未启用的工具不会因为历史中出现过而获得执行；`afterTool` 用固定原因替代模型可见的输出，避免把原始参数回显进错误诊断。
- **截断输出**：`stopReason === "length"` 时不会执行任何工具；即使最后一个 `toolCall` 的 JSON 看起来完整，Rill 也只报告不完整请求。历史投影会删除该助手消息中的未执行 `toolCall` 片段，同时保留数据库里的原始消息（[事故 013](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/013-truncated-tool-request.md)）。
- **取消**：客户端取消或 socket 断开时，`toolSignal` 和 Durable 工具上下文信号都会中止；正在执行的 Bash 会杀掉子进程，文件工具在边界检查信号。尚未开始的工具由 Durable 取消。对话适配器随后等待提交和空闲状态，`finish` 的 reason 为 `aborted`。
- **MCP 的未知结果**：超时、取消、协议错误或连接丢失可能发生在服务器已经执行之后。`mcp.ts` 把结果标成 `unknown`，工具事件带 `unknown: true`，包装函数设置 `halt` 停止后续生成和工具，报告原因为 `error`。Rill 不自动重试；恢复保存对话也不会重放旧调用。
- **持久化失败**：任务的 `beforeCall`/`afterCall` 或写入钩子提交证据失败会阻止副作用或阻止下一轮模型请求，而不是把失败当成记录成功。
- **旧工具调用不是授权**：恢复的对话历史中可能看得到之前的 `write`、`bash` 或 MCP 调用。模型再次请求时，`afterResponse` 按本轮校验器拒绝未注册的工具，回合一失败并配对错误结果。模型可能在拒绝前把权限说明写到 stdout，最终应以退出码、stderr JSON、工具行和实际文件为准，见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/003-historical-tool-permission.md)。

## 5. 与保存任务的日志连接

普通回合的 `extra.journal` 为空，不改变工具行为。保存任务把 `journal()` 生成的 `ToolJournal` 和 `WriteCallHooks` 传给对话适配器：`beforeCall` 在派发前提交 Bash/MCP 和写入调用意图，写入钩子在临时文件创建前、替换前和回读后提交效果证据，`afterCall` 在结果返回前提交状态。任务遇到未完成的写入或未知疑问会阻止后续工具，跨 attempt 拒绝重复成功操作。完整规则见[保存的任务与崩溃恢复](./saved-tasks.md)。

## 6. 测试与实验

- [packages/ai/test/model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/test/model.test.ts)：通过脚本化 fetch 验证正常 `echo`、`write → read → edit → read → bash`、截断写入、未授权 Bash 批次、失败 Bash 后的阻止和配对结果；它检查真实请求体中的工具声明和 `required` 字段。
- [packages/agent/test/durable.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/durable.test.ts)：验证新调用 ID 不能重复同一成功 MCP 操作，以及 Bash 意图、未知恢复与跨 attempt 重放阻止。
- [packages/cli/test/resources-cli.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/resources-cli.test.ts)：验证输出长度截断的工具片段不进入下一模型请求、被拒绝的权限升级不会执行，以及压缩不泄漏旧 Skill 正文。
- [packages/cli/test/mcp.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/mcp.test.ts)：验证工具声明预算、16 KiB 参数限制、超时/协议失败/丢失回复时不重试，以及聊天里只调度一次。
- [packages/cli/test/chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-work.test.ts)：在 tmux 中验证启动授权、失败检查的退出码、拒绝命令和取消不重放。

在源码仓库运行离线的模型与任务日记测试：

```bash
cd /root/Code/rill-agent
node --test packages/ai/test/model.test.ts packages/agent/test/durable.test.ts
```

思考题：

1. 为什么 Rill 要让 Durable 按顺序调度工具，同时又在 `GenerationTask.afterResponse` 做整批检查？如果改成“每个工具执行前才检查”，上一批中的第一个危险调用和第三个参数错误调用分别会怎样？
2. 修改文件后允许再次 `read` 或 `bash` 同一参数，但不允许再次 `write`/`edit` 或重复其他调用。结合 `seen` 的清理代码，说明这个规则防止了什么，又保留了哪些必要的迭代操作。
3. `completedTool()` 在没有耗时信息时把错误标为 `blocked`，有耗时时标为 `error`。这两种状态在聊天和 `toolResults` 中分别告诉读者什么？
4. 为什么 `toolSignal` 要合并客户端的启动信号、连接取消信号和 Durable 的工具取消信号？少合并其中一个，取消哪条路径会失效？
5. `replay: "unsafe"` 在运行时重启后意味着什么？对比“工具已返回结果但没有保存”和“工具调用尚未开始”两种情况。
6. 尝试构造一个包含两个调用的 `toolUse` 批次：第一个是未授权 `write`，第二个是 `echo`。阅读 `afterResponse` 和 `beforeTool`，预测两个结果的状态、文本和最终 `reason`。

继续阅读：[工作区工具与权限隔离](./workspace-tools.md)、[一次模型请求如何完成](./model-request.md)、[保存的任务与崩溃恢复](./saved-tasks.md)、[会话保存与恢复](./saved-sessions.md) 和 [本地 MCP 工具](./mcp-tools.md)。
