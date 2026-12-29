---
title: 一次模型请求如何完成
---

源码基线：[`6c0a677`](https://github.com/carterwayneskhizeine/rill-agent/tree/6c0a677f8f3d461b69a3492ab121d3548d594ca5)。

从命令 `./rill model 'Hello'` 开始，不需要真实模型就能读完整条路径。无论是未保存的内存回合还是保存对话，都由同一个 [`conversations.run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/src/conversation.ts#L300-L623) 适配器把输入提交给 Pi Durable，Durable 负责生成、工具调度和保存；Rill 在模型流周围施加预算、密钥、事件和错误脱敏。未保存回合不连接常驻运行时，也不留下对话记录；带 `--new-session` 或 `--session ID` 时才经过共享运行时的 `turn` 操作，见[会话保存与恢复](./saved-sessions.md)。上下文超限时的处理见[上下文预算与压缩](./context-compaction.md)，工具批处理见[工具循环如何工作](./tool-loop.md)，资源与 MCP 分别见[项目指令与 Skills](./project-instructions-and-skills.md) 和[本地 MCP 工具](./mcp-tools.md)。

## 1. 启动器与参数校验

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/rill#L1-L28) 识别第一个参数：

- `model`：执行 `packages/cli/src/terminal.ts`；
- `chat`：清除 `PI_TUI_WRITE_LOG`、`PI_TUI_DEBUG`、`PI_TUI_DEBUG_REDRAW` 后执行 `packages/cli/src/chat.ts`；
- `task`：执行 `packages/cli/src/task.ts`；
- `runtime`：无参数时执行 `runtime-server.ts`，`stop` 时通过 `runtime-client.ts` 发送停止请求；
- 其他参数打印用法并以 2 退出。

[`main()`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/cli/src/terminal.ts#L25-L120) 依次做这些检查：

1. 用 `parseArgs` 解析 `--model`、`--thinking`、`--list`、`--help`、`--new-session`、`--session`、`--list-sessions`、`--workspace`、`--allow-write`、可重复的 `--allow-bash`、`--mcp-config`、`--trust-project` 和 `--skill`。`--new-session` 与 `--session` 不能同时使用；`--list` 或 `--list-sessions` 不能和位置参数或其他选项混用。
2. 如果传入 `--list-sessions`，通过 `call("list", [{ cwd: process.cwd() }])` 获取当前目录的会话清单并打印到 stdout。这一步发生在创建 `piAdapter()` 之前，不需要 API 密钥，也不发模型请求。
3. 创建 `piAdapter(thinking)`；`--list` 直接把模型目录打印到 stdout 并退出。
4. 校验权限和资源组合：没有 `--workspace` 却给了 `--allow-write`、`--allow-bash` 或 `--trust-project`、空工作区路径、空命令或空 Skill 名都会返回 2。
5. 从第一个位置参数或 stdin 读取提示词；空提示词或多个位置参数返回 2。
6. 调用 `readMcpConfig()` 校验 `--mcp-config`，并调用 `contextWindowLimit()` 校验 `RILL_CONTEXT_WINDOW`；非法值错误输出到 stderr 并返回 2。
7. 有 `--workspace` 时调用 [`prepareWorkspace()`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/src/execute.ts#L53-L65)：打开目录描述符、拒绝包含 `~/.rill` 的工作区，并动态导入工具组装；失败时返回 2。
8. 注册 `SIGINT` 监听器中止 `AbortController`（配置了 MCP 时也处理 `SIGTERM`），调用 `runTurn()`，根据事件更新 stdout、stderr 和退出码，最后关闭工作区句柄。

`--skill` 只在本次解析选中 Skill；`--thinking` 传给 `piAdapter()` 和本轮请求。普通 `rill model` 没有 `delegate` 工具；保存对话的 `turn` 操作会注入它，见[后台任务、工作线与委派](./background-tasks.md)。

## 2. 客户端选择内存路径还是运行时

[`runTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/cli/src/runtime-client.ts#L93-L118) 根据 `saved` 参数（`!!newSession || sessionID !== undefined`）选择：

- **保存路径**：收集本进程设置得到 `LaunchSettings`（`keys` 来自各供应商环境变量、`maxCalls`、`model`、`systemPrompt`、`skillDirs`、`history`），调用 `call("turn", [request], { signal, emit })`。它连接 `~/.rill/runtime.sock`，必要时按需启动分离的运行时（清除可能来自环境的密钥变量），见[会话保存与恢复](./saved-sessions.md)。
- **未保存路径**：导入 `MemoryStorage` 和 `openConversations()`，在客户端进程里打开内存 Harness；打开 `open(request, false)` 会话，调用 `runtime.run()` 并转发事件。`finish` 事件里的 `sessionId` 被剥掉，因为内存对话没有可供下次打开的 ID；`start` 只保留 `model`。结束时关闭 Harness。

两条路径的异常都转成 `{ type: "rejected", error, exitCode: 2 }`。`terminal.ts` 收到 `rejected` 时把错误写到 stderr，退出码取 `signal.aborted ? 130 : event.exitCode`；收到 `finish` 时把 JSON 报告写到 stderr，并根据 `reason` 决定退出码：`stop` 为 0，`aborted` 为 130，其余为 1。

运行时的 [`operations.turn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/cli/src/runtime-server.ts#L61-L67) 用请求中的 `id` 调用 `find()`，或用 `fresh` 调用 `open()`，然后执行 `conversations.run()`，并把 `delegate` 回调和 `tasks.coordination(conversation)` 传给对话适配器，使保存回合可以委派后台任务、查询 `task_status` 并读取当前后台报告。

## 3. 回合准备与 Durable 提交

[`openConversations()`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/src/conversation.ts#L114-L626) 打开一个共享 `Harness` 时，会先包住 `builtinModels()` 的 `streamSimple` 和 `completeSimple`，再在 `OpenConversations().run()` 中准备一次回合：

```mermaid
sequenceDiagram
    participant C as terminal.ts / runtime-server
    participant R as conversations.run()
    participant D as Pi Durable
    participant AI as pi-ai streamSimple
    participant M as 模型供应商
    C->>R: TurnOptions + emit + signal
    R->>R: 检查 busy、expectedProvider、模型与 thinking
    R->>R: 读取密钥、打开工作区、加载资源、连接 MCP
    R->>R: 组装 echo / 工作区 / skill / history / MCP / delegate 工具
    R->>R: 系统提示词 + 最近后台报告，预检上下文预算
    R->>R: 安装 rill-turn-<turn> extension 与工具钩子
    R->>D: configure(model, thinkingLevel, extensions, compaction)
    R->>D: submit({type:"input", content:prompt, requestId:turn})
    D->>AI: 取当前会话的 streamSimple（Rill 包装）
    AI->>R: 按 sessionId 找 Active，估算消息与预算
    AI->>M: 请求模型（key、maxTokens、reasoning、signal）
    M-->>AI: 文本/思考/工具/用量/错误事件
    AI-->>R: 转发事件，累计用量，脱敏错误
    D->>D: 执行工具任务、配对结果、必要时压缩
    D-->>R: submission.wait() + waitForIdle()
    R->>R: 排除未回答输入、保存 SummaryUsage、关闭 MCP
    R-->>C: finish(report, session view)
```

准备阶段的关键选择：

- **会话占用与模型**：`busy` 集合防止同一会话并发回合。普通回合按 `request.model ?? savedModel ?? settings.model ?? "deepseek/deepseek-flash"` 选择；任务传入 `extra`，不读取 `savedModel`，改用 `request.model`。供应商、模型和推理档位必须有效，且所选供应商配置了密钥；缺少密钥或思考档位不支持时直接返回 `setupFailure()` 的 `finish` 报告（`modelCalls: 0`）。
- **权限与资源**：工作区可以复用任务阶段已经打开并带写入钩子的 `extra.access`；普通回合在这里调用 `prepareWorkspace()`；只读后台 worker 的写入、命令和 MCP 在 `startTask()` 已被清空。随后 `loadTurnResources()` 每次读取当前项目指令和 Skills，选中的 Skill 在此加载正文。MCP 仅在本次请求带有配置时连接；连接失败且未取消时返回 `setupFailure()`。
- **工具表**：`echo` 总是存在；按授权加入工作区工具；发现 Skill 时加入 `skill`；`history` 只在 `settings.history` 且恢复历史已有摘要时加入；MCP 工具来自本轮连接；`delegate` 只在保存对话的 `run()` 提供回调时加入，该会话曾创建任务（`previous.hasTasks`）时再加入 `task_status`。工具名进入发给模型的声明，权限仍由可执行工具本身决定。后台报告的最近摘录也只在保存对话的 `coordination` 回调存在时注入，并标明是数据。
- **预检上下文**：用 `createInitialSystemMessage(current.systemPrompt, declarations)` 加当前用户消息估算一次；如果 `outputLimit < 1` 或估算超过 `inputLimit`，立即关闭 MCP 并返回带 `context` 和 `resources` 的结构化错误报告，不提交输入也不调用模型。压缩的强制触发与前后投影见[上下文预算与压缩](./context-compaction.md)。
- **持久化配置**：`conversation.commit()` 配置 `model: { provider, modelId }`、`thinkingLevel: thinking ?? "off"`、`extensions: [installed]`、`instructions: null`，以及 `compaction` 参数；返回的 `ProviderDoc.sessionId` 被放入 `active` 映射。随后把 `historicalMessage()` 需要改写的旧条目写成 `rill.context` 编辑，再提交输入。

## 4. 模型流包装：策略在 Rill，循环在 Durable

Pi Durable 根据 `ProviderDoc.sessionId` 调用全局的 `builtinModels().streamSimple`。Rill 在 [`openConversations()`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/src/conversation.ts#L119-L200) 中替换这个方法：

1. 用 `options?.sessionId` 找当前 `Active`。没有当前 launch 或 `signal.aborted` 时抛出 `This request needs current launch permissions.`，所以数据库里的会话不能在没有新授权时自行运行模型。旧的原生提交在重启后会被运行时中止。
2. 检查 `current.halt` 和 `maxCalls`：调用数达到上限时写入 `Call limit reached.` 并拒绝继续。
3. 从 `request.messages` 中的工具声明和当前系统提示词构造用于估算的上下文，调用 `contextSnapshot(messages, model.contextWindow, model.maxTokens, current.limit)`。第一次记录 `context.limits` 和估算值；若本轮已有压缩且尚未记录压缩后数值，把此次估算写入 `compaction.tokensAfter` 并发出压缩完成事件。
4. 如果 `outputLimit < 1` 或估算超过 `inputLimit`，设置 `halt = "The conversation exceeds the configured context window."` 并抛错，模型不会被请求。
5. 用原始 `stream` 函数请求 Pi AI，但覆盖 `messages` 为清理过历史（`safeHistory` / `modelContext`）的版本，传入 `maxTokens: limits.outputLimit`、`apiKey: current.key` 和 `maxRetries: 0`；`modelCalls` 加一。
6. 包装返回的 `AssistantMessageEventStream`：`result()` 若模型以 `error` 停止就返回经 `safeError()` 处理的固定消息，去掉原始诊断和错误正文；异步迭代器转发 `text_delta` 为 `text`、`thinking_delta` 为 `thinking`、`thinking_end`，在 `done`/`error` 时记录 `lastReason`、把 token 用量累加到报告并发出 `usage`，再发出 `reply_end`。`reply_end` 的消息使用 `thinkingLevel: options?.reasoning ?? message.thinkingLevel`，保证终端显示的是本次请求的推理档位，而不是消息上可能漏写的值（[事故 006](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/postmortem/006-thinking-level.md)）。

`completeSimple` 是单独的摘要路径：它只在 `current.beforeCompaction !== undefined` 时允许，检查同一调用预算，对历史做 `safeHistory(..., false)` 后估算摘要输入是否放得下，记录 `compaction` 报告的 `tokensBefore`、摘要预算、模型调用数和用量，使用**原始** `stream` 而不是 `streamSimple`，因此摘要文本不会作为聊天的流式文本出现。摘要调用也计入 `modelCalls` 和 `usage`。系统提示词、项目指令、Skill 正文和 MCP 工具声明在 `completeSimple` 中不进入摘要请求。

工具执行期间的事件同样由 Rill 发出：`conversation.run()` 把每个 `AgentTool` 包装成 Durable `defineTool({ replay: "unsafe" })`，在执行函数中发出 `tool running`，调用 `journal.beforeCall()`，执行工具，计算状态和 diff，调用 `journal.afterCall()`，向报告累加 `toolCalls` 和 `toolResults`，再向客户端发出完成事件。整批检查和停止规则在 extension 钩子里，详见[工具循环如何工作](./tool-loop.md)。

## 5. 提交结果、输出与退出码

提交完成后，`run()` 等待取消和 `waitForIdle()`，处理未回答输入和摘要用量，读取 `view()`，最后发出 `finish`。报告包含 `turn`、`model`、`elapsedMs`、`reason`、`modelCalls`、`toolCalls`、`toolResults`、`usage`、`context`、`compaction`、可选 `resources`/`mcp`，以及有会话时的 `sessionId`。`reason` 的判定是：

```text
signal.aborted 或提交结果为 aborted     → "aborted"
提交 done 且没有失败工具、没有 halt      → 模型最后 stopReason 为 length 时 "length"，否则 "stop"
其他                                    → "error"
```

模型文本可能已经流到 stdout，但最终成功与否以退出码、stderr JSON、工具行和实际文件为准。缺少密钥、无效模型、无效参数、无法打开工作区等未开始回合的情况退出 2；回合内失败或输出长度退出 1；Ctrl+C 取消退出 130。

## 6. 自己阅读与实验

- 从 [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/cli/src/terminal.ts#L25-L120) 对照 `runTurn()` 和事件分支，确认每个退出码由哪个事件决定。
- 读 [runtime-client.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/cli/src/runtime-client.ts#L21-L118) 的请求、自动启动、事件转发和内存路径。
- 读 [conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/src/conversation.ts#L119-L200) 的模型流包装，以及 `run()` 的预检、提交和 `finish`。
- 对照 [packages/agent/test/execute.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/test/execute.test.ts) 与 [packages/ai/test/model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/ai/test/model.test.ts)，看原生生成流的事件顺序、保存时机、取消和供应商错误脱敏。

自己跑一个不需要真实模型的进程内检查：

```bash
cd /root/Code/rill-agent
node --test packages/agent/test/execute.test.ts packages/agent/test/session.test.ts
```

思考题：

1. 为什么 Rill 要替换 `builtinModels().streamSimple`，而不是在 Durable 外面再包一层模型客户端？`sessionId` 在把请求和当前 launch 的密钥对应起来时起什么作用？
2. 未保存回合和保存回合都调用 `conversations.run()`，但一个用 `MemoryStorage`、一个通过 socket 用 SQLite。哪些功能只在保存路径上出现，哪些两边共享？
3. `finish` 中的 `reason` 为什么同时看 Durable 提交状态、`signal`、失败工具和 `halt`？如果只看模型 `stopReason`，工具失败或上下文拒绝会被怎样误判？
4. 摘要为什么走原始 `stream` 而不是被包装的 `streamSimple`？如果让摘要经过普通事件转发，聊天界面和不保存的历史会出现什么？
5. 运行一个不存在的模型或缺少密钥，比较 `rejected` 事件与 `finish` 事件中的 `reason: "error"` 分别在哪一步产生，退出码为什么不同或相同。

继续阅读：[工具循环如何工作](./tool-loop.md)、[会话保存与恢复](./saved-sessions.md)、[上下文预算与压缩](./context-compaction.md)、[后台任务、工作线与委派](./background-tasks.md) 和 [交互式终端 `rill chat`](./interactive-chat.md)。
