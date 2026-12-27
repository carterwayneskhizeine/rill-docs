---
title: 交互式终端 rill chat
---

源码基线：[`f5e3ab5`](https://github.com/carterwayneskhizeine/rill-agent/tree/f5e3ab5036c0e21c52913f71e062b66af0c99697)。

`rill model` 一次调用只跑一个回合，适合脚本和一次性任务。持续工作需要在同一个终端里连续对话、随时查看当前工作区与权限、在回合进行中取消，并且让两个终端客户端使用完全相同的模型、工具、资源和会话规则。Phase 2 第一步加入了 `rill chat`，第二步把启动时的工作区授权、状态栏和建议下一条消息接到这个终端上，第三步加入项目指令与 Skills，第四步加入本地 MCP 工具；第五步仍在进行，聊天只在恢复已有摘要的会话且进程设置 `RILL_HISTORY=1` 时显示和使用实验性 `history` 工具。

本页沿着一次 `rill chat` 启动和一次输入，从启动器读到共享的 `executeTurn`、TUI 事件和终端清理。文件权限与沙箱本身见 [工作区工具与权限隔离](./workspace-tools.md)，会话文件与锁见 [会话保存与恢复](./saved-sessions.md)，建议消息单独见 [建议下一条消息](./suggestions.md)，项目指令与 Skills 见 [项目指令与 Skills](./project-instructions-and-skills.md)，MCP 见 [本地 MCP 工具](./mcp-tools.md)。

## 1. 为什么两个客户端共用一个入口

`rill model` 和 `rill chat` 都调用 [packages/agent/src/execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/execute.ts#L86-L170) 的 `executeTurn()`。这样做不是为了少写几行代码，而是为了避免两个入口在以下规则上出现差异：

- 打开和锁定会话、恢复投影历史、检查保存的模型；
- 选择模型、生成回合 UUID、计时；
- 按当前信任状态加载项目指令与 Skills、解析选中 Skill、连接并关闭 MCP；
- 把 `session`、`windowLimit`、工作区工具、Skill 工具和 MCP 工具传给 `runTurn()`；
- 把回合结果、token 用量和压缩报告写回 `session.finish()`；
- 在进程异常退出时仍返回统一的拒绝事件。

`executeTurn()` 的事件类型由 [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/turn.ts#L23-L28) 和 [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/execute.ts#L35-L50) 定义：

```mermaid
flowchart LR
    A[rill model] --> T["terminal.ts"]
    C[rill chat] --> H["chat.ts"]
    T --> E["executeTurn()"]
    H --> E
    E --> X["openSession / readSession"]
    E --> M["selectModel + piAdapter"]
    E --> R["loadTurnResources + skill tool"]
    E --> MC["connectMcp"]
    E --> RT["runTurn()"]
    RT --> P["Pi AI / Agent Loop"]
    E -->|"mcp / start / text / tool / usage / compaction / finish / rejected"| T
    E -->|"同上，含 session 视图和资源状态"| H
```

- `mcp`：连接或关闭本地 MCP 服务器时发出，携带 `McpStatus` 和当前工具声明列表；
- `start`：会话、模型和资源都已确定，携带本次 `model` 和最新的 `session` 视图（`SessionView`）；
- `TurnProgress`：`text`、`reply_end`、`tool`（`checking` / `running` / `ok` / `error` / `blocked`，可选 `exitCode`、`denied` 与 `detail`）、`usage`、`compaction`（`running` / `complete` / `error` 和报告）；
- `finish`：包含 `TurnReport`（`turn`、`sessionId?`、`model`、`elapsedMs`、`modelCalls`、`toolCalls`、`toolResults`、`usage`、`reason`、`context`、`compaction`、`resources`、`mcp?`）以及保存后的 `session` 视图；
- `rejected`：会话、模型、选中 Skill、MCP 连接或资源配置在发请求前就不能使用，或回合出现未预期异常，携带错误文本和 `exitCode`（1 或 2）。

`rill model` 只有 `text` 写到 stdout，`rejected`/`finish` 写到 stderr；它不直接显示 `mcp` 或 `start` 事件，而是在最终报告中看到 `mcp` 状态和 `resources` 摘要。`rill chat` 消费全部事件来更新对话记录、工具行、加载提示、资源状态和底部状态栏。

## 2. 启动参数与前置检查

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/rill) 识别 `model` 和 `chat` 两个子命令；`chat` 分支清除 `PI_TUI_WRITE_LOG`、`PI_TUI_DEBUG`、`PI_TUI_DEBUG_REDRAW`，再用 `exec node` 启动 [packages/cli/src/chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat.ts#L504-L570)。

`main()` 在进入 TUI 之前依次检查：

1. `parseArgs` 接受 `--workspace`、`--model`、`--session`、`--allow-write`、可重复的 `--allow-bash`、`--mcp-config`、`--trust-project`、`--no-suggestions` 和 `--help`。`--workspace` 必填；`--model` 与 `--session` 不能同时传，否则返回 2。
2. 每条 `--allow-bash` 不能是空白字符串，否则返回 2。
3. 标准输入和标准输出都必须是 TTY。管道或重定向输入会提示 `rill chat needs an interactive terminal. Use rill model for piped input or output.` 并返回 2。
4. 创建 `piAdapter()`。只有未指定 `--session` 时才在启动时检查 `--model` 或默认模型是否在目录中；指定会话时，模型可能来自保存的会话，发回合时再由 `executeTurn()` 校验。
5. 校验 `--mcp-config` 和 `RILL_CONTEXT_WINDOW`；配置不合法（`Invalid MCP config...`）或窗口非法都返回 2。配置此时只是解析，服务器连接发生在每个回合。
6. 调用 `prepareWorkspace()` 打开工作区，失败返回 2。这里使用的是共享的 [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/execute.ts#L75-L84) 和 `workspaceTools()`，因此 `read`、`write`、`edit`、`bash` 的路径检查、原子写入和 Bubblewrap 限制与 `rill model` 完全相同。
7. 如果带 `--session ID`，用 `readSession(id, { cwd: path, workspace: path })` 读取会话视图；失败时直接打印 `sessionErrorMessage()` 并返回 2。
8. 进入 `chat()`，并把 `--trust-project`、`--mcp-config` 解析结果传给 `chat()`；`finally` 中关闭工作区根目录描述符。

注意会话位置由**解析后的工作区真实路径**决定：`workspacePath(access.root)` 读取 `/proc/self/fd/<fd>` 的 `realpath`，随后既作为会话的 `cwd`，也作为 `workspace` 传给 `openSession()` / `readSession()`。因此从其他目录启动 `rill chat --workspace /path/to/project`，仍然能看到在 `/path/to/project` 下用 `rill model` 创建的会话；会话目录不能与工作区互相包含的检查也使用这个真实路径。

## 3. 启动时授权的工具与信任

`chat()` 只调用一次 `prepareWorkspace(values.workspace, values["allow-write"] ?? false, commands)`，把得到的 `access` 保留到进程结束：

- `access.tools` 是本进程每一轮发给 `runTurn()` 的工作区工具列表；
- `access.write` 和 `access.commands` 用于状态栏的 `permissionSummary()`；
- 每次 `send()` 传给 `executeTurn()` 的 `workspace` 都是同一个 `access`，不会从恢复的会话、历史 toolResult 或工作区文件重新读取授权。

在会话文件里，授权不会留下可恢复的记录。新进程用 `--session ID` 恢复同一个会话时，如果没有再次传 `--allow-write` 或 `--allow-bash`，状态栏显示 `Read-only`，工具列表为 `echo, read`；模型如果从历史里学着请求 `write`，本轮的工具表检查仍会拒绝它，并返回配对的拒绝结果。具体过程见 [工作区工具与权限隔离](./workspace-tools.md) 和 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/003-historical-tool-permission.md)。

`--trust-project` 同样只作用于本进程；它控制工作区根指令文件和 `<workspace>/.agents/skills`。`--mcp-config` 的服务器授权也只属于当前启动的进程，并且每个回合重新连接。二者都不写入会话，恢复会话不会自动生效。选中 Skill 是单条消息状态：`/skill NAME` 只持续到下一条消息结束，`/new`、`/resume`、取消也会清空它。

## 4. 会话、模型、资源与并发进程

`chat()` 中的状态由几个独立变量组成（[chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat.ts#L69-L138)）：

| 变量 | 含义 |
|---|---|
| `session` | 当前 `SessionView`，包含 `id`、`revision`、`messages`、摘要、保存的模型和上一回合指标 |
| `override` | 用户在 `/model` 中临时选择的模型；回合完成后清空 |
| `model` | 启动时 `--model` 给出的模型 |
| `selectedModel()` | 按 `override ?? session?.savedModel ?? RILL_MODEL ?? deepseek/deepseek-flash` 计算当前模型 |
| `turn` | 状态栏显示的上一回合用量、耗时、停止原因和调用数 |
| `branch` | 启动、切换会话和回合结束后读取的 git 分支 |
| `controller` / `pending` | 当前回合的 `AbortController` 和等待中的 Promise，用来禁止并发提交 |
| `closing` | 是否正在退出；关闭后忽略新输入和迟到事件 |
| `resources` | 最近一次 `loadTurnResources()` 结果，含项目指令状态和 Skill 目录 |
| `pendingSkill` | 用户通过 `/skill` 选中的下一条消息 Skill 及其正文 |
| `mcpStatus` / `mcpDeclarations` | 启动配置对应的当前 MCP 状态和工具声明，由 `mcp` 事件更新 |
| 临时工具声明 | `updateStatus()` 用 `skillTools(pendingSkill?.info.name)` 和 `historyTools(session?.summary)` 构造声明，后者仅在当前视图已有摘要且进程设置 `RILL_HISTORY=1` 时返回 `history`；没有单独的聊天开关或斜杠命令 |
| `trustProject` / `mcp` | 本进程固定的资源信任和 MCP 配置 |

`history` 的环境变量和摘要条件只影响状态栏与真实回合的工具表；切换会话或清空当前会话后，下一次 `updateStatus()` 会重新调用 `historyTools(session?.summary)`，恢复无摘要会话时会从 `Tools:` 与上下文估算中去掉该声明。

`session` 与磁盘的一致性依靠两个机制：

- **回合开始时的版本比较。** `executeTurn()` 在拿到跨进程锁后重新打开会话，并在 `start` 事件里带回最新的 `session` 视图。`chat.ts` 比较 `event.session.revision` 与本地 `session.revision`；如果另一个进程在此期间推进了会话（例如在 `rill model` 中追加了一轮），就先调用 `showSession(event.session, true)` 重建屏幕上的历史并保留当前选中的 Skill，再把当前提示词加入对话。
- **模型提供方变化检查。** `send()` 传 `expectedProvider: modelProvider(session?.savedModel)`。`execute()` 打开会话后，如果保存的模型提供方与这个值不同，就以退出码 2 返回 `The saved session changed provider. Use /resume before sending again.`，避免在用户不知情时把历史发给另一个供应商。`/resume` 会重新读取保存的模型并清空 `override` 与 `pendingSkill`。

如果另一个进程正持有同一个会话的 `proper-lockfile` 锁，`openSession()` 抛出 `ELOCKED`，`sessionErrorMessage()` 返回 `Session is busy. Wait for the current turn to finish.`，界面把它作为普通提示显示，草稿保留在编辑器里，等锁释放后可以再次提交。

命令的处理集中在 [submit()](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat.ts#L390-L443)：

| 输入 | 行为 |
|---|---|
| 普通文本 | 创建新的 `AbortController`，刷新资源并记录选中 Skill，通过 `perform()` 进入忙碌状态并调用 `send()` |
| `/new` | 清空当前会话并保留当前选中的模型，清除 Skill 选择，下一个回合创建新会话 |
| `/resume [过滤词]` | 调用 `listSessions({ cwd: path, workspace: path })`，显示可选择列表，选中后用 `readSession()` 载入 |
| `/model [过滤词]` | 列出 `adapter.list()`；切到不同供应商前需要用第二个选择框确认 |
| `/suggestions [on\|off\|status]` | 打开、关闭或查看建议消息统计 |
| `/mcp` | 显示服务器名称、状态、是否运行在工作区沙箱外，以及工具原名到模型别名的映射；未连接时显示启动时允许但未验证的名单 |
| `/skills` | 刷新并列出项目指令状态和路径、每个 Skill 的来源/路径/描述、跳过项目 Skills 的提示和忽略原因 |
| `/skill NAME` | 刷新目录，加载并校验当前 `SKILL.md`，标记为下一条消息的选中 Skill；替换之前的选择或报告不可用 |
| `/help` | 在对话区显示命令与快捷键说明 |
| `/exit` | 调用 `stop(0)` 退出终端 |

`/model` 切换供应商时的确认不是装饰：`execute()` 的 `expectedProvider` 检查覆盖并发切换，而这里的确认框覆盖用户在当前进程内的显式选择，因为下一次请求会把历史消息发给新供应商。

## 5. TUI 渲染、事件与状态栏

界面由 [packages/cli/src/chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat-view.ts#L126-L359) 的 `ChatView` 组织，使用 `@earendil-works/pi-tui` 的公开组件：

- `ProcessTerminal` 和 `TuiMainScreen` 负责原始模式、差分重绘、调整窗口大小和清理终端模式；
- 对话区用 `Container`、`Text` 和 `Markdown` 显示用户提示、助手回复、工具状态行和系统提示；
- 输入区使用继承自 `Editor` 的 `ComposerEditor`，在空编辑器时绘制占位文字或建议文本，并保留多行输入、历史和斜杠命令补全；
- 选择框使用 `SelectList` 和 `Input`，模型、会话和供应商确认共用同一套 `choose()` 逻辑；
- 忙碌或压缩期间使用 `Loader` 显示进度。

`showSession()` 每次都会重建对话区：先清空 transcript、工具行和建议，再按会话视图渲染。如果会话有摘要，先显示一条 `Earlier turns compacted`，然后按顺序显示历史消息：用户消息为 `You`，助手消息为 `Rill`，工具结果则压缩成 `Tool <name> · <状态>`（如果有 Bash 退出码则附带 `(exit N)`，被拒绝的显示 `Denied`）。Skill 结果根据 `details` 追加 `alpha (project)` 或 `alpha/references/note.md`，MCP 结果追加 `server/tool`，丢失结果的 MCP 调用还附加 `· Outcome unknown`。恢复会话时也走同一个函数，因此工具状态和建议在恢复、切换会话或 `/new` 后不会残留。

回合进行时，`send()` 用 `view.addPrompt()` 把提示词加入对话区，并消费 `executeTurn()` 的事件：

- `mcp` 更新连接状态和工具声明后刷新底部状态栏；
- `start` 在会话被其他进程推进时先刷新屏幕，然后清空上一回合指标；
- `text` 增量累积到当前 Markdown 助手消息；
- `reply_end` 结束当前回复块，下一段文本会新建一个回复块；
- `tool` 事件按调用 ID 更新对应的状态行，从 `Checking` 变为 `Running`、`Succeeded`、`Failed` 或 `Denied`，并显示退出码和 `detail`；
- `compaction` 事件在运行时显示 `Compacting earlier turns…`，完成后记录一条 `Compacted earlier turns (before → after estimated tokens).`；
- `finish` 更新会话、上一回合指标、分支、重新加载资源并更新状态栏；取消时显示 `Turn cancelled.`，失败时显示报告中的错误；正常结束且开启建议时准备建议种子；
- `rejected` 如果在 `start` 之前发生，就把提示词放回编辑器，让用户修改或重试；选中 Skill 无论如何都会在 `send()` 的 `finally` 中清除。

`send()` 的 `finally` 还会清空 `pendingSkill`，从而在选中 Skill 放不下上下文（`start` 前拒绝）或回合被取消后也不会残留到下一回合。

底部状态栏由 [packages/cli/src/status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/status.ts#L97-L148) 的 `statusLines()` 生成，内容来自本轮真实的授权、资源、模型和 MCP 元数据：

| 行 | 内容 | 来源 |
|---|---|---|
| 第一行 | 工作区路径（家目录缩成 `~`）、`⎇ <branch>` 或 `⎇ detached @<hash>`、权限摘要、`Session: <id>` 或 `new` | `displayPath()`、`readGitBranch()`、`permissionSummary()`、当前会话 |
| 第二行 | `Model: provider/id`、支持的非关闭推理档位、`Context window N% left · input budget M% left` | `adapter.capabilities()`、`contextSnapshot()` |
| 第三行 | `Tools: ...`、`Turn tokens: ... · 耗时 · 速度`、`Suggestions: on/off` | `toolNames()`、`formatTurn()`、聊天状态 |
| 第四行 | `Project instructions: none/loaded/not loaded/rejected`、`Skills: N`、`MCP: server · state · N tools`（如果配置了）、`Selected Skill: NAME`（如果选中） | `formatProjectInstructions()`、`resources`、`mcpStatus`、`pendingSkill` |

`updateStatus()` 把 `sessionHistory()` 和包括 `history` 在内的当前工具声明交给 `contextSnapshot()`；`sessionHistory()` 会省略旧 `history` 与旧 Skill 结果，所以状态栏数字与下一回合的投影模型一致。`readGitBranch()` 只运行固定的只读 `git` 命令（`rev-parse --is-inside-work-tree`、`symbolic-ref --short HEAD`、`rev-parse --short HEAD`），设置 `GIT_OPTIONAL_LOCKS=0` 和 `LC_ALL=C`，超时 500 毫秒；不在 git 工作区内时省略分支字段，不会因为查看分支而取得工具授权。

上下文百分比与回合预算共用 [context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/context.ts#L36-L61) 的 `contextLimits()` 和 `contextSnapshot()`。每次 `updateStatus()` 都用当前模型、`RILL_SYSTEM_PROMPT`、当前加载的项目指令、Skill 目录或选中正文、工具声明（含符合条件时的实验性 `history` 和 MCP 声明）和 `sessionHistory()` 重新估算，所以压缩、切换模型、恢复会话、`/new`、`/skill` 或 MCP 状态变化之后数字会立即变化；模型没有 `capabilities` 或缺少窗口信息时显示 `unknown`。速度只在正常结束、仅一次模型请求、没有工具调用且有有效输出时显示，避免把缓存命中或多请求回合误报成可比速度。

启动画面由 [packages/cli/src/brand.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/brand.ts#L7-L97) 渲染：宽终端显示基于 Rill 标志的方块字标、`RILL v<version>` 和两行快捷键；窄于 42 列或打开已压缩会话时显示紧凑单行；`NO_COLOR` 已设置或 `TERM=dumb` 时关闭颜色。版本号直接读取仓库根目录 `package.json` 的 `version` 字段，当前格式为日期版本 `YY.MMDD.N`（截至本基线是 `26.1227.1`）。

## 6. 取消、信号与终端恢复

`chat()` 注册了键盘和进程信号两套中断路径：

- **键盘**：在 `screen.addInputListener()` 中，回合进行中的 `Ctrl+C` 和 `Esc` 调用 `interrupt(0)`，它会中止当前 `AbortController` 并显示 `Cancelling turn…`。空闲时按键盘 `Ctrl+C` **不会退出**，只显示 `Ctrl+C cancels a running turn. Use /exit to leave chat.`，避免把复制快捷键误当成退出命令；退出使用 `/exit`。
- **进程信号**：`SIGINT` 调用 `interrupt(130)`（有活动回合时取消，空闲时以 130 退出），`SIGHUP` 以 129 退出，`SIGTERM` 以 143 退出，`SIGQUIT` 以 131 退出；`uncaughtException` 以 1 退出，并在恢复终端后向 stderr 打印 `Interactive terminal stopped unexpectedly.`。

`interrupt()` 只发送取消，不在 TUI 里直接结束进程。回合的清理由 `executeTurn()` 和 `session.finish()` 完成：当前工具批次补齐配对结果，未回答的用户消息用上下文编辑排除，MCP 服务器若在调用中或回合结束被关闭，`rill.turn` 结果写入会话，最后释放跨进程锁；`perform()` 的 `finally` 才把编辑器恢复为可提交状态。这样界面不会在会话仍被锁住时接受下一次输入。

退出流程集中在 [chat()](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat.ts#L471-L502) 的 `finally`：

1. 停止加载动画并取消所有建议请求；
2. 调用 `terminal.drainInput(250)`，再执行 `screen.stop()` 停止重绘；
3. 如果标准输入原本不是 raw 模式，恢复原值；
4. 等待仍在进行的回合 Promise 和后台建议 Promise 结束；
5. 移除所有进程信号监听器。

`tests/chat.test.ts` 用 tmux 和真实伪终端在退出后比较 `stty -g`，并检查 SIGTERM 和未捕获异常之后终端模式也恢复、没有遗留 `.lock` 文件；空闲时按 `Ctrl+C` 的提示由 `tests/chat-resources.test.ts` 等工作流测试覆盖。

## 7. 命令与快捷键速查

| 按键或命令 | 作用 |
|---|---|
| `Enter` | 发送提示词 |
| `Shift+Enter` 或 `Ctrl+J` | 插入新行 |
| 空编辑器中的 `Up` | 回顾本会话之前的提示词 |
| `Tab` | 接受可见建议；否则补全斜杠命令或交给选择框 |
| `Esc` / 回合中的 `Ctrl+C` | 取消当前回合 |
| 空闲时的 `Ctrl+C` | 显示使用 `/exit` 退出的提示，不退出 |
| `/new`、`/resume`、`/model`、`/suggestions`、`/mcp`、`/skills`、`/skill`、`/help`、`/exit` | 管理会话、模型、建议、MCP、Skills 和退出 |

## 8. 测试与实验

`tests/chat.test.ts`、`tests/chat-work.test.ts`、`tests/chat-resources.test.ts` 和 `tests/mcp.test.ts` 的聊天场景通过 [tests/chat-pty.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat-pty.ts#L26-L106) 启动真实 tmux 面板，绝对路径调用 `./rill chat`，用脚本化 `fetch`（[tests/chat-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat-fetch.ts#L19-L156) 和 [tests/resources-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/resources-fetch.ts)）或本地 MCP 测试服务器检查请求体。它们覆盖：

- 缺少工作区、非 TTY 和非法授权组合在进入界面前返回 2；空闲 `Ctrl+C` 保持打开并提示使用 `/exit`；
- 三回合对话、中文输入与粘贴多行、调整窗口大小、切换供应商和恢复会话；
- 强制压缩、`/new` 重置上下文百分比、恢复后状态一致；
- 恢复会话不继承写入或 Bash 授权，模型请求历史工具时显示 `Denied` 且文件不变；
- 供应商错误、工具失败、取消不重放写入、会话竞争时提示忙碌并在另一个进程推进后重载；
- 项目指令和 Skill 的信任、状态栏、`/skills`、`/skill`、自动加载、删除后拒绝、取消清理和恢复时重放工具详情；
- MCP 状态栏、`/mcp`、取消挂起调用得到 `Outcome unknown`、新回合重新连接和 `/new` 后关闭服务器；
- SIGTERM 和未捕获异常后终端模式恢复、锁被清理。

运行这些测试不需要真实模型：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

也可以通过真实启动器观察一次会话（使用合成工作区和自己的 API 密钥）：

```bash
demo=$(mktemp -d)
printf 'color=blue\n' > "$demo/sample.txt"
./rill chat --workspace "$demo"
```

进入界面后发送一条消息，观察状态栏中的工作区、`Read-only`、`Tools: echo, read`、模型、上下文百分比和第四行的 `Project instructions` / `Skills`；按 `Ctrl+C` 取消一个正在流式回复的回合，空闲时再按 `Ctrl+C` 确认只出现提示，最后用 `/exit` 退出，检查 shell 的终端模式是否恢复正常。需要项目指令时加 `--trust-project`，需要本地 MCP 时加 `--mcp-config FILE`。

## 9. 自己阅读与思考

- [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat.ts#L69-L502)：对照 `updateStatus()`、`send()`、`perform()`、`startSuggestion()`、`showSession()`、`skillsReport()`、`selectSkill()` 和 `submit()`，看状态和实验性 `history` 声明如何随事件变化。
- [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/execute.ts#L86-L170)：看两个客户端共享的会话打开、模型选择、资源加载、MCP 连接、回合保存与错误包装。
- [chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat-view.ts#L126-L359)：看 `ChatView` 如何把共享事件变成对话区、工具行和选择框。
- [status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/status.ts#L18-L148)：看每一行状态信息的来源，以及哪些情况显示 `unknown`。
- [chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat.test.ts#L32-L271)、[chat-resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat-resources.test.ts#L70-L351)：看伪终端测试如何检查屏幕内容、请求体、会话条目和终端模式。

思考题：

1. 为什么聊天客户端不直接调用 `runTurn()`，而是通过 `executeTurn()`？如果 `/model` 在另一个进程修改会话后立即发送请求，哪一层保证历史不会悄悄发给另一个供应商？
2. `/new` 为什么保留当前选中的模型，而不是回到启动参数？如果保存的会话来自别的模型，`/new` 后下一回合使用哪个模型？
3. 为什么恢复会话后 `--trust-project` 和 `--mcp-config` 都不生效？如果恢复会话自动沿用它们，用户可能在未重新检查文件或程序的情况下授权什么？
4. 状态栏的 git 分支信息为什么不会扩大工具权限？如果以后要加一个“允许运行 git”的按钮，应该连接到哪一层，而不是只改 `status.ts`？
5. 退出时为什么先 `drainInput(250)` 再停止屏幕，并等待 `pending` 和 `suggestionTask`？如果跳过其中一步，终端或会话文件可能出现什么可见问题？
