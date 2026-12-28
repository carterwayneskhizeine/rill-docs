---
title: 一次模型请求如何完成
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。

从命令 `./rill model 'Hello'` 开始，不需要运行真实模型就能读完整条路径。即使模型只回复文本，当前代码也会经过工具循环框架，只是没有工具调用时一次模型请求就会结束。会话是可选路径：默认不读写任何会话文件；带 `--new-session` 或 `--session ID` 时才经过 [会话保存与恢复](./saved-sessions.md) 的代码，并在请求前检查上下文预算，超限时按 [上下文预算与压缩](./context-compaction.md) 处理。可选的项目指令、Skills 和本地 MCP 工具分别在 [项目指令与 Skills](./project-instructions-and-skills.md) 和 [本地 MCP 工具](./mcp-tools.md) 中详述；另一个客户端 `rill chat` 使用同一个回合入口，见 [交互式终端 `rill chat`](./interactive-chat.md)。模型密钥可以来自 `~/.rill/auth.json` 或环境变量，设置项 `--thinking` 选择模型支持的推理档位。

## 1. 启动器与参数校验

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/rill#L1-L19) 识别第一个参数为 `model`、`chat` 或 `task` 的子命令：`model` 分支用 `exec node` 执行 `packages/cli/src/terminal.ts`（后续进程直接由 Node 运行 TypeScript），`chat` 分支执行 `chat.ts` 并清理论相关调试变量，`task` 分支执行 `packages/cli/src/task.ts`，其他参数打印用法并以 2 退出。本页只跟踪 `rill model`；保存任务的入口和恢复流程见[保存的任务与崩溃恢复](./saved-tasks.md)。

[`main()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/terminal.ts#L26-L120) 依次做这些检查：

1. 用 `parseArgs` 解析 `--model`、`--list`、`--help`、`--new-session`、`--session`、`--list-sessions`、`--workspace`、`--allow-write`、可重复的 `--allow-bash`、`--mcp-config`、`--trust-project`、`--skill` 和 `--thinking`。`--new-session` 与 `--session` 不能同时使用；`--list` 或 `--list-sessions` 不能和位置参数或其他选项混用。
2. 如果传入 `--list-sessions`，动态导入 `session.ts` 的 `listSessions()`，把会话清单打印到 stdout 后返回；这一步发生在创建 `piAdapter()` 之前，因此不需要 API 密钥。
3. 创建 `piAdapter(thinking)`，取得模型目录和当前思考档位；`--list` 直接把目录打印到 stdout。
4. 校验权限和资源组合：没有 `--workspace` 却给了 `--allow-write`、`--allow-bash` 或 `--trust-project`、空工作区路径、空命令或空 Skill 名都会在联系模型之前返回 2。
5. 从第一个位置参数或 stdin 读取提示词；不能为空，也不允许多个位置参数。
6. 调用 `readMcpConfig()` 校验 `--mcp-config`（绝对路径、单个本地 stdio 服务器等，见 [本地 MCP 工具](./mcp-tools.md)），并调用 [`contextWindowLimit()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L85-L92) 校验环境变量 `RILL_CONTEXT_WINDOW`：如果设置，必须是正的安全整数；不合法时输出对应错误并返回 2。
7. 有 `--workspace` 时调用 [`prepareWorkspace()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L98-L109)：它打开工作区根目录，调用 `checkWorkspace()` 拒绝等于或包含 `~/.rill` 的路径，再在成功时动态导入 `packages/tools/src/index.ts` 组装本轮工具；失败则返回 2。
8. 创建本回合的 `AbortController` 并把 `SIGINT` 连接到 `controller.abort()`；配置了 MCP 时还把 `SIGTERM` 连接到同一个信号，以便终止子进程。
9. 调用共享入口 [`executeTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L230-L235)，传入 `{ model, prompt, signal, windowLimit, workspace: access, mcp, trustProject, selectedSkill, session }`。
10. 消费共享事件：`text` 写到 stdout；`mcp` 更新状态但不打印；`rejected` 把 `event.error` 写到 stderr 并把 `event.exitCode` 作为退出码；`finish` 把 `event.report` 序列化成一行 JSON 写到 stderr，并按 `reason` 决定退出码（`stop` 为 0，`aborted` 为 130，其余为 1）。
11. `finally` 中移除信号监听并关闭工作区根目录描述符。

## 2. 共享回合入口：`executeTurn()`

[packages/agent/src/execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L111-L234) 把一次回合的公共流程放在两个客户端之外：

```mermaid
sequenceDiagram
    participant C as terminal.ts / chat.ts
    participant E as executeTurn
    participant S as session.ts
    participant R as resources.ts
    participant SP as system-prompt.ts
    participant X as mcp.ts
    participant M as piAdapter
    participant T as runTurn
    C->>E: executeTurn(adapter, request, emit)
    E->>E: 生成 turn UUID、开始计时
    opt request.session 存在
        E->>S: openSession(id, {cwd, workspace})
        alt 打开失败
            E-->>C: rejected(error, exitCode 2)
        end
        opt expectedProvider 与保存的提供方不同
            E-->>C: rejected("The saved session changed provider...", 2)
        end
    end
    E->>E: selectModel(model, session.savedModel)
    alt 模型不在 adapter.list()
        E-->>C: rejected(modelSelectionError, 2)
    end
    E->>R: loadTurnResources + 选中 Skill 正文
    alt 选中 Skill 不存在或无法加载
        E-->>C: rejected(error, exitCode 2)
    end
    opt request.mcp 存在
        E->>X: connectMcp(...)
        X-->>E: mcp 状态与工具声明
        E-->>C: mcp { status, declarations }
        alt 连接失败
            E-->>C: rejected(error, exitCode 1)
        end
    end
    E->>SP: buildTurnSystemPrompt(model, resources, selected, workspace)
    E->>C: start { model, session }
    E->>T: runTurn(adapter, request{systemPrompt, maxCalls?}, emit, workspaceTools, [...skillTools, ...historyTools, ...mcpTools])
    T-->>E: 结果 + 事件
    E->>X: close()
    E->>S: finish(turn, reason, compaction, usage, metrics)
    E->>S: close() 释放锁
    E-->>C: finish { report(resources, mcp?), session }
```

几个关键点：

- 回合 ID 用 `randomUUID()` 生成，`elapsedMs` 用 `performance.now()` 在 `execute()` 结束时四舍五入。
- 打开会话时，`cwd` 默认是 `process.cwd()`；`rill chat` 传入工作区真实路径。`workspace` 传给 `openSession()` 用于拒绝会话目录与工作区重叠，对应值来自 `workspacePath(access.root)`（读取 `/proc/self/fd/<fd>` 的真实路径）；工作区本身已在 `prepareWorkspace()` 中拒绝包含 `~/.rill`。`ExecuteSession` 还提供任务 runner 使用的可选钩子：`onOpen` 在会话打开后、第一次模型请求前保存 session ID 并检查锁与取消；`useSavedModel: false` 让任务 attempt 不继承会话中保存的模型；`waitForLock` 在恢复时等待被终止进程留下的会话锁；`beforeSessionWrite` 在每次会话写入（消息、回合结果、压缩保存）前再次检查数据库写锁和取消标记，失败会拒绝本次写入并结束回合。普通 `rill model` 和 `rill chat` 不传这些字段。
- `expectedProvider` 是可选的；`rill chat` 传入本地会话当前保存的提供方。如果另一个进程在聊天空闲时切换了保存模型，`execute()` 在发送任何历史之前拒绝，要求用户先 `/resume`。
- 模型按 `selectModel()` 的顺序选择：`request.model`（`--model` 或聊天中的临时选择）→ 会话保存的模型（任务设置为 `useSavedModel: false` 时跳过）→ `RILL_MODEL` → `deepseek/deepseek-flash`。思考档位不来自会话，只取当前进程 `--thinking` 或聊天 `/thinking` 设置的适配器值。
- 选定模型后，`loadTurnResources()` 读取当前项目指令并发现 Skills；如果请求指定了 `selectedSkill`，它必须存在于本次发现结果中，否则返回退出码 2。随后 [`system-prompt.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/system-prompt.ts#L11-L33) 的 `buildTurnSystemPrompt()` 把 Rill 身份（一般介绍保持简短，模型 ID 只在被询问时使用）、按需的附加说明、工作区路径与权限、项目指令、Skill 目录和选中的 Skill 正文组合成当前 `systemPrompt`；这些内容不保存在会话中。
- 请求带 `mcp` 配置时，在发出 `start` 之前调用 `connectMcp()`；连接过程通过 `mcp` 事件上报状态和当前工具声明，失败返回退出码 1，配置本身在 CLI 入口校验失败时返回 2。MCP 子进程在本回合结束时关闭。
- 环境变量 `RILL_MAX_CALLS` 如果设置，`execute()` 会把原始字符串 `Number()` 后作为 `maxCalls` 传下去，由 `runTurn()` 在打开模型连接前校验；未设置时不传，`runTurn()` 使用 `Infinity`。
- `runTurn()` 收到的 `sessionId` 在保存会话时是会话 ID，否则是本回合 UUID；除工作区工具外还接收 `skill`、符合条件的实验性 `history`（`session.historyTools`，要求已有摘要且 `RILL_HISTORY=1`）和 MCP 组成的 `harnessTools`。请求还可以带可选的 `toolJournal`，供 `rill task` 在整批检查后、工具执行前后记录证据并检查写锁与取消；普通客户端不传。
- `session.finish()` 在回合结束后保存停止原因、压缩报告、总用量和 `{ elapsedMs, modelCalls, toolCalls }`，并返回刷新后的 `session` 视图。报告中的 `sessionId` 只在本回合实际调用过模型（`result.modelCalls` 非零）时出现；`TurnReport` 还包含 `resources` 摘要，配置了 MCP 时包含最后一次 `mcp` 状态。
- `finally` 兜底关闭 MCP 子进程和会话锁，保证会话锁在 `finish` 事件返回给客户端之前释放。
- 如果 `execute()` 抛出未预期异常，`executeTurn()` 捕获并发出 `rejected`，错误文本固定为 `Turn interrupted. Check the session and workspace before retrying.`，退出码为 1，不把内部异常细节暴露给客户端。

## 3. 供应商适配与密钥绑定

[`piAdapter(thinking?)`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/pi-model.ts#L12-L59) 把 Rill 的 [`ModelAdapter`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/model.ts#L3-L57) 建在 `@earendil-works/pi-ai` 上：

- `list()` 返回排序后的所有内置 `provider/id`；`providers` 只列出 Pi 目录声明支持 API Key 登录的供应商。
- `capabilities(model)` 用 `getSupportedThinkingLevels()` 返回 `name`、窗口、最大输出、是否支持推理和可用思考档位；查找不到模型时返回 `undefined`，聊天据此显示 `unknown`。
- `open(request)` 解析 `provider/id`，用 `builtinModels().getModel()` 找到模型；模型不存在返回 `Unknown model. Use --list.`，供应商不支持 API Key 返回 `Choose a provider with API key support.`。
- 推理档位由适配器当前值决定（`thinking()`、`setThinking(value)` 和初始参数），必须是当前模型支持的档位；模型不支持推理返回 `This model does not support thinking settings.`，档位不在列表中返回 `Choose a thinking level from ...`。`off` 在连接上规范化为 `undefined`，其他合法档位作为 `ModelConnection.reasoning` 传下去。
- 密钥由 [`auth.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/auth.ts#L111-L120) 的 `credential(provider)` 解析：先读 `~/.rill/auth.json` 中对应供应商的本地值，再回退到 `<PROVIDER>_API_KEY` 环境变量；两者都没有时返回 `Set <VARIABLE> or use /login in chat.`，不会回退到另一个供应商的密钥。本机文件的权限、锁定与原子更新见 [ModelAdapter 的密钥规则](../api/model-adapter.md#密钥规则)。
- 返回 `{ selected, reasoning?, stream }`。`stream(context, options)` 在闭包里使用已经绑定的 `apiKey`、`selected` 和 `reasoning`，调用 `models.streamSimple(selected, context, { ...options, reasoning, apiKey, sessionId, signal, maxRetries: 0, identity: { client: "rill" } })`。`options` 可以带 `maxTokens` 和 `cacheRetention`，正常回复、压缩摘要和建议消息各自通过同一个绑定连接。

这里有几个值得注意的取舍：密钥在回合开始时绑定，整个回合不能换成另一个供应商；`maxRetries: 0` 关闭 Pi AI 的自动重试，目前的重试策略由上层保留为空，避免重复发起可能产生费用的请求。适配器不负责拼装系统提示词、历史消息或压缩逻辑：它接收的 `TranscriptContext` 由调用方（这里是 Pi agent-core 的循环和 `context.ts`）提供，并把其中的系统消息、历史消息、工具声明、推理档位和输出选项完整传给供应商。

[`packages/ai/test/model.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/test/model.test.ts#L11-L41) 用脚本化 `fetch` 验证了这条边界：`open()` 时绑定的密钥即使在打开后环境变量被改写也不变；调用方传入的 `systemPrompt`、两条历史和工具声明都会进入实际发往供应商的请求体。

## 4. 回合、事件与 Agent Loop

[`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381) 先定义本轮工具列表：`echo` 始终存在，`workspaceTools` 和 `harnessTools` 依次追加在后面。它检查可选的 `maxCalls`：未设置时取 `Infinity`，设置但不是正的安全整数时在调用 `adapter.open()` 之前返回错误。然后调用 `adapter.open(request)`，出错直接返回错误结果；接着创建带计数和取消检查的 `stream` 包装，并调用 [`createContext()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L239-L249)：

- 每次流请求前检查取消信号并增加 `counts.modelCalls`，然后调用 `connection.stream(transcript, options)`；
- 传给 `createContext` 的连接使用同一 `selected` 模型和这层 `stream`；
- 摘要 usage 回调同时累加到整回合 `usage` 并发出 `usage` 事件；
- `createContext` 的压缩状态回调发出 `compaction` 事件（`running`、`complete`、`error` 和当前报告）；
- `runTurn` 把 `budget.report` 和 `budget.compaction` 放进最终结果。

接着调用 `@earendil-works/pi-agent-core` 的公开 [`runAgentLoop`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381)，传入：

- 初始消息：`[{ role: "system", content: systemPrompt }, { role: "user", content: prompt }]`；客户端传入的 `systemPrompt` 来自 `system-prompt.ts`，固定含 Rill 身份，并在被问及时提供当前模型 ID；
- 上下文：`{ messages: [], tools: executingTools }`；`executingTools` 是给每个工具包装了一层 `execute` 的版本，在真正执行前发出 `tool` 的 `running` 事件，发出 `checking` 时带模型原始参数 `args`，并给 MCP 工具附上 `detail`；
- 配置：`model: connection.selected`、可选 `reasoning: connection.reasoning`、过滤并脱敏当前消息的 `convertToLlm`、`identity: { client: "rill" }`、`sessionId`、`toolExecution: "sequential"`、`missingToolError`、`finishTurn` 和 `beforeToolCall`；
- 事件回调：在 `tool_execution_start` 发出 `tool` `checking`（带 `args`），记录 `tool_execution_end` 并用 `completedTool()` 发出完整 `tool` 事件（`args`、`output`、`diff`、`durationMs`、未知结果、`exitCode`、`denied`、`detail` 等）；在 `message_end` 时保存用户消息、脱敏后的工具结果和正常完成的助手回复，累计用量并发出 `usage` 和带完整助手消息的 `reply_end`；把非 `redacted` 的 `message_update` 文本和思考分别转成 `text` 与 `thinking` 增量，并在思考块结束时发出 `thinking_end`；在助手消息结束时检查取消并调用 `checkBatch`；
- 流函数：设置错误结果后调用 `stream(transcript, { maxTokens: budget.report.outputLimit })`。

`convertToLlm` 做四件事。第一，只保留 `system`、`user`、`assistant`、`toolResult` 四类当前消息，过滤 `pi-coding-agent` 可能声明的 CLI 专用消息，确保它们永远不会发给供应商。第二，如果当前某个 `toolResult` 的 `toolCallId` 在 Rill 的 `refusals` 里记录了拒绝原因，就把内容替换成 Rill 的固定说明，避免 Pi 在 Schema 校验失败时回显模型原始参数；同一个 `toolResult()` 辅助函数也用于保存到会话，因此文件里不会留下原始敏感参数。拒绝记录来自事件回调：当 `tool_execution_end` 的 `isError` 为真且没有 `durationMs`（工具未执行）时，`runTurn` 将其归为 `blocked` 并记录对应原因。第三，调用 `budget.prepare(current, maxCalls - counts.modelCalls)`，把恢复历史或上一份摘要插在本次系统消息之后、本轮消息之前，并检查输入预算；`maxCalls` 缺省为 `Infinity`，只有设置了 `RILL_MAX_CALLS` 才会在请求间消耗这个余额。历史中的工具调用 ID 不会参与本回合的拒绝和预算检查，之前回合的 `history` 工具结果和成功的 `skill` 工具结果也已经在会话投影中替换为省略提示。第四，`prepare` 需要压缩时，通过同一个 `stream` 发起不带工具的摘要请求；摘要输入会给字符串用户消息加 `[entry <id>]`，并把成功且超过 2,000 UTF-16 单元的单个 `read` 文本缩成带条目 ID 的首尾片段，普通请求和原记录保持完整。检查摘要和压缩后的预算后返回精简消息；完整步骤见 [上下文预算与压缩](./context-compaction.md)。

事件回调在 `message_end` 时保存用户消息和工具结果，在助手消息 `stopReason` 为 `stop` 或 `toolUse` 时去掉 `diagnostics`、`errorMessage` 后保存回复。保存函数 `save()` 优先调用 `request.session?.append`，没有会话时使用 `request.onMessage`；它捕获追加失败并抛出固定的 `Could not save the session.`，`runTurn` 的 `catch` 不会把这条错误改写成通用模型错误，而是继续抛出，交给 `executeTurn()` 发出 `rejected` 事件。

`beforeToolCall` 只在 `blocked` 有值时返回 `{ block: true, reason: blocked }`。`finishTurn` 在取消信号触发、MCP 返回 `unknownOutcome` 或 `history` 调用执行失败时返回 `{ action: "end" }`，让 Pi 先把当前批次中剩余调用的配对结果补齐，再停止下一次模型请求；`history` 失败最终以 `History lookup failed.` 结束。

没有工具调用时，Agent Loop 在一次模型请求后结束；有工具调用时，它执行工具并把 `toolResult` 追加到上下文，再把更新后的上下文传给流函数。当前 Rill 不允许并行工具，因此一批中的调用顺序执行。

## 5. 输出、统计与退出码

带会话参数时的调用顺序如下图；参与者 `E` 是 `execute.ts`，`S` 是 `session.ts`，`CX` 是 `context.ts`，`S` 和 `CX` 只在需要会话历史、压缩或预算时参与。资源加载和 MCP 连接是可选的，发生在 `start` 之前；`budget.prepare` 对每次即将发出的请求都会运行，包括工具批次之后的下一次请求：

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as terminal.ts
    participant E as execute.ts
    participant S as session.ts
    participant CX as context.ts
    participant R as runTurn
    participant L as pi-agent-core runAgentLoop
    participant P as Pi AI
    participant M as 模型 API
    U->>T: ./rill model "Hello"
    T->>T: 解析参数、校验 MCP 配置和 RILL_CONTEXT_WINDOW、准备 workspace 并确认工作区不包含 ~/.rill
    T->>E: executeTurn(adapter, request{session, workspace, mcp, trustProject, selectedSkill}, emit)
    E->>S: openSession(id, {cwd, workspace})
    S-->>E: session（锁、投影历史、savedModel、append、planCompaction、historyTools）
    E->>E: selectModel(resources)、loadTurnResources()、加载选中 Skill、buildTurnSystemPrompt()
    opt 配置了 MCP
        E->>E: connectMcp()，发出 mcp 事件并更新工具声明
    end
    E-->>T: start {model, session}
    E->>R: runTurn(adapter, request{session, windowLimit, systemPrompt, maxCalls?}, emit, workspaceTools, harnessTools)
    R->>R: 校验 maxCalls、adapter.open（绑定密钥与 reasoning）并创建 stream 包装 / createContext
    R->>L: runAgentLoop([system, user], executingTools, config)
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
        P->>M: 发起请求（含 sessionId 与 reasoning）
        M-->>P: 流式数据
        P-->>L: 事件
        L-->>R: message_update / message_end
        R-->>T: text / thinking / usage / tool / reply_end / compaction 事件
        R->>S: message_end: append(message, model)
    end
    L-->>R: message_end / turn_end
    R-->>E: counts、toolResults、usage、context、compaction、reason
    E->>E: mcp.close()
    E->>S: finish(turn, reason, compaction, usage, metrics)
    E->>S: close() 释放锁
    E-->>T: finish { report(resources, mcp?), session }
    T-->>U: stdout 文本、stderr JSON 与退出码
```

结束时 `execute.ts` 构造 `{ turn, sessionId?, model, elapsedMs, ...result, resources, mcp? }` 作为 `TurnReport`，`terminal.ts` 把它序列化成单行 JSON 写入 stderr。使用保存会话且本回合实际发起了模型请求时才有 `sessionId`；摘要和正常回复都会增加 `modelCalls`，所以有一次摘要但没有成功回复的回合也可能带 `sessionId`。`turn` 每次调用都是新的 UUID。`result` 包含 `modelCalls`、`toolCalls`、`toolResults`、`usage`、`reason`，失败时还有 `error`，并带有：

- `context`：`{ window, inputLimit, outputLimit, estimates }`，其中 `estimates` 是按顺序记录的正常回复请求输入估算；如果发生压缩，压缩后的估算也会进入该列表。
- `compaction`：发生压缩尝试时出现，包含 `tokensBefore`、`tokensAfter?`、`modelCalls`、`inputTokens?`、`outputLimit`、`usage?` 和 `error?`。没有压缩尝试时省略。
- `resources`：项目指令状态、发现的 Skills、项目 Skills 是否被跳过、可选选中 Skill 和诊断摘要；不包含项目指令正文或 Skill 正文。
- `mcp`：配置了 MCP 时出现，记录服务器名、最后状态（`idle`、`connected`、`closed`、`failed`）、已发现的工具别名映射和可选错误。

退出码规则：

- `0`：`reason === "stop"` 且没有失败或被阻止的工具；
- `130`：`reason === "aborted"`（Ctrl+C 取消，也包括取消摘要）；
- `1`：其他原因，例如供应商错误、工具失败、无效请求、上下文超限、MCP 连接失败或 `Outcome unknown`、`history` 执行失败、会话保存失败、`RILL_MAX_CALLS` 非正整数或模型不支持所选思考档位；
- `2`：参数无效、模型不存在、工作区或会话无法打开、`RILL_CONTEXT_WINDOW` 非法、MCP 配置非法、选中的 Skill 不存在或无法加载等，在模型请求前后由 `terminal.ts` 或 `executeTurn()` 的 `rejected` 事件直接返回。

真实模型验收还覆盖了同一保存会话在 `deepseek/deepseek-flash` 与 `opencode-go/deepseek-v4.1-flash` 之间的切换、回复首字节后取消以及重启恢复，见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)。

`runTurn` 的 `catch` 不会把供应商异常原样输出，因为异常可能带请求正文和凭据；它根据取消信号返回 `aborted` 或通用错误说明。`ContextError` 是例外：预算和摘要错误的消息会放进结果的 `error`，方便调用者区分上下文限制。保存失败也是例外：它保留固定的 `Could not save the session.` 并向上抛出，`executeTurn()` 捕获后向客户端发出固定提示和退出码 1。

系统提示词贯穿整个工具回合：[`packages/ai/test/model.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/test/model.test.ts#L126-L134) 的 `echo` 回合两次请求都要求系统消息位于请求开头，并以 `Additional instructions:\nsynthetic rules` 结束，同时检查了两轮用量累计、`modelCalls: 2` 和 `toolCalls: 1`；`packages/cli/test/chat-resources.test.ts` 验证无资源、带资源时都包含固定 Rill 身份和按顺序拼接的段落。上下文估算和每个回合都调用同一个 `buildTurnSystemPrompt()`，因此当前资源或 `RILL_SYSTEM_PROMPT` 变化会同时反映在实际请求和聊天页脚/`/status` 的估算中。当前提交 `265a373` 上 `npm test` 的 171 个测试全部通过，终端布局与模型管理记录见 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)。

## 6. 自己阅读与思考

- [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/terminal.ts#L26-L120)：对照参数校验（含 `--thinking`）、MCP 配置、`RILL_CONTEXT_WINDOW`、工作区准备、共享事件消费和退出码。
- [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L111-L234)：看两个客户端共享的会话打开、模型选择、资源加载、系统提示组装、MCP 连接、提供方检查、`RILL_MAX_CALLS`、回合保存和错误包装。
- [pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/pi-model.ts#L12-L59)：看 `open()` 如何把模型、推理档位和本机/环境密钥绑定到 `stream`，`capabilities()` 如何提供页脚与 `/status` 元数据。
- [auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/auth.ts#L13-L147)：看 `~/.rill/auth.json` 的权限、锁定、原子写入、密钥优先级、工作区检查和显示过滤。
- [model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/model.ts#L3-L57)：比较 `ModelRequest`、`ModelConnection`（含 `reasoning?`）、`ModelCapabilities`（含 `name?`）和 `ModelResult` 的字段，并注意 `TranscriptContext` 直接来自 `@earendil-works/pi-ai`。
- [context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/context.ts#L23-L149)：看输入预算、消息估算、摘要调用和压缩保存条件如何决定每次请求的消息。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381)：看初始消息、`maxCalls` 校验、`runAgentLoop` 配置（含 `reasoning`）、思考/工具事件输出、预算调用和错误如何被包装成结果。
- [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L316-L413)：看会话打开、投影历史、视图、压缩计划和 `historyTools` 如何接到 `executeTurn()` 的 `session`。
- [resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/resources.ts#L508-L634) 与 [system-prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/system-prompt.ts#L11-L33)：看资源加载、身份与系统提示词组装如何接入 `execute()`。
- [mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts#L107-L218)：看 MCP 连接和工具适配如何接入 `execute()`。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/test/model.test.ts#L11-L41)：脚本化 `fetch` 如何验证绑定密钥、系统提示词、历史消息和工具声明。

思考：如果模型返回工具调用，这次请求会在哪一行从“文本路径”转入工具执行？如果模型返回工具调用时又命中输出长度限制，Rill 会怎样处理，还会继续下一轮请求吗？答案在 [工具循环导读](./tool-loop.md) 的 `checkBatch` 和 `stopReason` 规则里。会话的历史怎样插在系统消息与本轮用户消息之间，以及超限时摘要和压缩检查点怎样产生，见 [会话保存与恢复导读](./saved-sessions.md) 和 [上下文预算与压缩](./context-compaction.md)；实验性 `history` 只在会话已有摘要且 `RILL_HISTORY=1` 时进入工具表，失败会结束当前回合。项目指令、Skills 和 MCP 如何在 `start` 前进入请求，见 [项目指令与 Skills](./project-instructions-and-skills.md) 与 [本地 MCP 工具](./mcp-tools.md)。两个客户端为什么共享 `executeTurn()`，以及交互式终端如何消费这些事件，见 [交互式终端 `rill chat`](./interactive-chat.md)。
