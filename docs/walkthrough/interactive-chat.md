---
title: 交互式终端 rill chat
---

源码基线：[`b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/tree/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2)。

`rill model` 一次调用只跑一个回合，适合脚本和一次性任务。持续工作需要在同一个终端里连续对话、随时查看当前工作区和权限、在回合进行中取消，并且让两个终端客户端使用完全相同的模型、工具、资源和会话规则。Phase 2 第一步加入了 `rill chat`，第二步把启动时的工作区授权、页脚和建议下一条消息接到这个终端上，第三步加入项目指令与 Skills，第四步加入本地 MCP 工具，后续提交把终端布局、模型密钥与推理档位、Rill 默认身份、可见思考与工具区块以及 `/status` 完整信息补齐；第五步的 Harness 效率仍在进行，聊天只在恢复已有摘要的会话且进程设置 `RILL_HISTORY=1` 时显示和使用实验性 `history` 工具。

本页沿着一次 `rill chat` 启动和一次输入，从启动器读到共享的 `executeTurn`、TUI 事件、渲染与终端清理。文件权限与沙箱本身见 [工作区工具与权限隔离](./workspace-tools.md)，会话文件与锁见 [会话保存与恢复](./saved-sessions.md)，建议消息单独见 [建议下一条消息](./suggestions.md)，项目指令与 Skills 见 [项目指令与 Skills](./project-instructions-and-skills.md)，MCP 见 [本地 MCP 工具](./mcp-tools.md)，模型密钥、推理档位与身份的完整说明见 [终端布局、模型密钥与身份](../journal/phase-2-terminal-and-identity.md)。

## 1. 为什么两个客户端共用一个入口

`rill model` 和 `rill chat` 都调用 [packages/agent/src/execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/execute.ts#L112-L236) 的 `executeTurn()`。这样做不是为了少写几行代码，而是为了避免两个入口在以下规则上出现差异：

- 打开和锁定会话、恢复投影历史、检查保存的模型；
- 选择模型、校验 `RILL_MAX_CALLS`、生成回合 UUID、计时；
- 按当前信任状态加载项目指令与 Skills、解析选中 Skill、连接并关闭 MCP；
- 用 `buildTurnSystemPrompt()` 组合包含 Rill 身份、被询问时的模型 ID 说明、工作区、项目指令和 Skill 的系统提示词；
- 把 `session`、`windowLimit`、工作区工具、Skill 工具、实验性 `history` 和 MCP 工具传给 `runTurn()`；
- 把回合结果、token 用量和压缩报告写回 `session.finish()`；
- 在进程异常退出时仍返回统一的拒绝事件。

`executeTurn()` 的事件类型由 [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/turn.ts#L61-L67) 和 [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/execute.ts#L72-L92) 定义：

```mermaid
flowchart LR
    A[rill model] --> T["terminal.ts"]
    C[rill chat] --> H["chat.ts"]
    T --> E["executeTurn()"]
    H --> E
    E --> X["openSession / readSession"]
    E --> M["selectModel + piAdapter"]
    E --> SP["buildTurnSystemPrompt + resources"]
    E --> MC["connectMcp"]
    E --> RT["runTurn()"]
    RT --> P["Pi AI / Agent Loop"]
    E -->|"mcp / start / text / thinking / thinking_end / tool / usage / compaction / finish / rejected"| T
    E -->|"同上，含 session 视图和资源状态"| H
```

- `mcp`：连接或关闭本地 MCP 服务器时发出，携带 `McpStatus` 和当前工具声明列表；
- `start`：会话、模型和资源都已确定，携带本次 `model` 和最新的 `session` 视图（`SessionView`）；
- `TurnProgress`：
  - `text` 与 `thinking`：增量文本，并携带完整的部分 `AssistantMessage`；`thinking` 只转发非 `redacted` 的可见思考块，`thinking_end` 在思考块结束时发出；
  - `reply_end`：携带完整的 `AssistantMessage`；
  - `tool`：`ToolProgress`，包含 `id`、`name`、状态（`checking`、`running`、`ok`、`error`、`blocked`）、可选 `args`、`output`、`diff`、`durationMs`、`exitCode`、`denied`、`unknown` 和 `detail`；
  - `usage`、`compaction`（`running` / `complete` / `error` 和报告）；
- `finish`：包含 `TurnReport`（`turn`、`sessionId?`、`model`、`elapsedMs`、`modelCalls`、`toolCalls`、`toolResults`、`usage`、`reason`、`context`、`compaction`、`resources`、`mcp?`）以及保存后的 `session` 视图；
- `rejected`：会话、模型、选中 Skill、MCP 连接或资源配置在发请求前就不能使用，或回合出现未预期异常，携带错误文本和 `exitCode`（1 或 2）。

`rill model` 只有 `text` 写到 stdout，`rejected`/`finish` 写到 stderr；它不直接显示 `mcp` 或 `start` 事件，而是在最终报告中看到 `mcp` 状态和 `resources` 摘要。`rill chat` 消费全部事件来更新对话记录、思考区块、工具区块、加载提示、资源状态和底部页脚。

## 2. 启动参数与前置检查

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/rill) 识别 `model` 和 `chat` 两个子命令；`chat` 分支清除 `PI_TUI_WRITE_LOG`、`PI_TUI_DEBUG`、`PI_TUI_DEBUG_REDRAW`，再用 `exec node` 启动 [packages/cli/src/chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L584-L648)。

`main()` 在进入 TUI 之前依次检查：

1. `parseArgs` 接受 `--workspace`、`--model`、`--session`、`--allow-write`、可重复的 `--allow-bash`、`--mcp-config`、`--trust-project`、`--no-suggestions` 和 `--help`。`--workspace` 必填；`--model` 与 `--session` 不能同时传，否则返回 2。
2. 每条 `--allow-bash` 不能是空白字符串，否则返回 2。
3. 标准输入和标准输出都必须是 TTY。管道或重定向输入会提示 `rill chat needs an interactive terminal. Use rill model for piped input or output.` 并返回 2。
4. 创建 `piAdapter()`。聊天进程内只保留一个适配器实例，推理档位也保存在这个实例上；只有未指定 `--session` 时才在启动时检查 `--model` 或默认模型是否在目录中；指定会话时，模型可能来自保存的会话，发回合时再由 `executeTurn()` 校验。
5. 校验 `--mcp-config` 和 `RILL_CONTEXT_WINDOW`；配置不合法（`Invalid MCP config...`）或窗口非法都返回 2。配置此时只是解析，服务器连接发生在每个回合。
6. 调用 `prepareWorkspace()` 打开工作区，失败返回 2。`prepareWorkspace()` 先调用 `checkWorkspace()`，拒绝工作区等于或包含 `~/.rill`（本地密钥和会话目录所在位置），再使用与 `rill model` 相同的工作区工具。
7. 如果带 `--session ID`，用 `readSession(id, { cwd: path, workspace: path })` 读取会话视图；失败时直接打印 `sessionErrorMessage()` 并返回 2。
8. 进入 `chat()`，并把 `--trust-project`、`--mcp-config` 解析结果传给 `chat()`；`finally` 中关闭工作区根目录描述符。

注意会话位置由**解析后的工作区真实路径**决定：`workspacePath(access.root)` 读取 `/proc/self/fd/<fd>` 的 `realpath`，随后既作为会话的 `cwd`，也作为 `workspace` 传给 `openSession()` / `readSession()`。因此从其他目录启动 `rill chat --workspace /path/to/project`，仍然能看到在 `/path/to/project` 下用 `rill model` 创建的会话；会话目录不能与工作区互相包含的检查也使用这个真实路径。

## 3. 启动时授权的工具与信任

`chat()` 只调用一次 `prepareWorkspace(values.workspace, values["allow-write"] ?? false, commands)`，把得到的 `access` 保留到进程结束：

- `access.tools` 是本进程每一轮发给 `runTurn()` 的工作区工具列表；
- `access.write` 和 `access.commands` 用于页脚和 `/status` 的权限摘要；
- 每次 `send()` 传给 `executeTurn()` 的 `workspace` 都是同一个 `access`，不会从恢复的会话、历史 toolResult 或工作区文件重新读取授权。

在会话文件里，授权不会留下可恢复的记录。新进程用 `--session ID` 恢复同一个会话时，如果没有再次传 `--allow-write` 或 `--allow-bash`，页脚显示 `Read-only`，`/status` 的 `Tools:` 为 `echo, read`；模型如果从历史里学着请求 `write`，本轮的工具表检查仍会拒绝它，并返回配对的拒绝结果。具体过程见 [工作区工具与权限隔离](./workspace-tools.md) 和 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/003-historical-tool-permission.md)。

`--trust-project` 同样只作用于本进程；它控制工作区根指令文件和 `<workspace>/.agents/skills`。`--mcp-config` 的服务器授权也只属于当前启动的进程，并且每个回合重新连接。推理档位、选中 Skill 和本地密钥来源都不写入会话；恢复会话不会自动沿用它们。

## 4. 会话、模型、资源与并发进程

`chat()` 中的状态由几个独立变量组成（[chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L72-L147)）：

| 变量 | 含义 |
|---|---|
| `session` | 当前 `SessionView`，包含 `id`、`revision`、`messages`、摘要、保存的模型和上一回合指标 |
| `override` | 用户在 `/model` 中临时选择、或在 `/new` 保留的模型；回合完成后清空 |
| `model` | 启动时 `--model` 给出的模型 |
| `selectedModel()` | 按 `override ?? session?.savedModel ?? RILL_MODEL ?? deepseek/deepseek-flash` 计算当前模型 |
| `thinking`（适配器内） | `adapter.thinking()` / `adapter.setThinking()` 保存本进程的推理档位；`/thinking` 修改它，不写入会话 |
| `turn` | 页脚和 `/status` 显示的上一回合用量、耗时、停止原因和调用数 |
| `branch` | 启动、切换会话、`/status` 和回合结束后读取的 git 分支 |
| `controller` / `pending` | 当前回合的 `AbortController` 和等待中的 Promise，用来禁止并发提交 |
| `closing` | 是否正在退出；关闭后忽略新输入和迟到事件 |
| `resources` | 最近一次 `loadTurnResources()` 结果，含项目指令状态和 Skill 目录 |
| `pendingSkill` | 用户通过 `/skill` 选中的下一条消息 Skill 及其正文 |
| `mcpStatus` / `mcpDeclarations` | 启动配置对应的当前 MCP 状态和工具声明，由 `mcp` 事件更新 |
| 临时工具声明 | `updateStatus()` 用 `skillTools(pendingSkill?.info.name)` 和 `historyTools(session?.summary)` 构造声明，后者仅在当前视图已有摘要且进程设置 `RILL_HISTORY=1` 时返回 `history`；没有单独的聊天开关或斜杠命令 |
| `trustProject` / `mcp` | 本进程固定的资源信任和 MCP 配置 |

`updateStatus()` 不仅更新页脚，也用与真实回合相同的输入计算上下文估算：它调用 `buildTurnSystemPrompt(current, resources, selected, workspace)` 生成系统消息，附上 `turnToolDeclarations(access.tools, harness)` 和当前 MCP 声明，再拼上 `sessionHistory()` 交给 `contextSnapshot()`。因此 Rill 身份、被询问时的模型 ID 说明、工作区路径与权限、项目指令、Skill 目录、选中 Skill 和工具声明都参与状态估算，与下一回合的投影一致。`history` 的环境变量和摘要条件只影响状态栏与真实回合的工具表；切换会话或清空当前会话后，下一次 `updateStatus()` 会重新调用 `historyTools(session?.summary)`，恢复无摘要会话时会从 `Tools:` 与上下文估算中去掉该声明。

`session` 与磁盘的一致性依靠两个机制：

- **回合开始时的版本比较。** `executeTurn()` 在拿到跨进程锁后重新打开会话，并在 `start` 事件里带回最新的 `session` 视图。`chat.ts` 比较 `event.session.revision` 与本地 `session.revision`；如果另一个进程在此期间推进了会话（例如在 `rill model` 中追加了一轮），就先调用 `showSession(event.session, true)` 重建屏幕上的历史并保留当前选中的 Skill，再把当前提示词加入对话。
- **模型提供方变化检查。** `send()` 传 `expectedProvider: modelProvider(session?.savedModel)`。`execute()` 打开会话后，如果保存的模型提供方与这个值不同，就以退出码 2 返回 `The saved session changed provider. Use /resume before sending again.`，避免在用户不知情时把历史发给另一个供应商。`/resume` 会重新读取保存的模型并清空 `override` 与 `pendingSkill`。

如果另一个进程正持有同一个会话的 `proper-lockfile` 锁，`openSession()` 抛出 `ELOCKED`，`sessionErrorMessage()` 返回 `Session is busy. Wait for the current turn to finish.`，界面把它作为普通提示显示，草稿保留在编辑器里，等锁释放后可以再次提交。

命令与辅助选择集中在 [submit() 及同组函数](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L207-L513)：

| 输入 | 行为 |
|---|---|
| 普通文本 | 创建新的 `AbortController`，刷新资源并记录选中 Skill，通过 `perform()` 进入忙碌状态并调用 `send()` |
| `/new` | 清空当前会话并保留当前选中的模型，清除 Skill 选择，下一个回合创建新会话 |
| `/resume [过滤词]` | 调用 `listSessions({ cwd: path, workspace: path })`，显示可选择列表，选中后用 `readSession()` 载入 |
| `/model [provider/id]` | 未配置供应商时提示 `/login`；不带参数时列出所有已配置供应商的模型及其密钥来源，可按 `provider/id` 过滤；带完整 `provider/id` 时直接检查模型与密钥。切到不同供应商前会用第二个选择框确认，因为下一回合会把历史发给新供应商 |
| `/thinking [level]` | 不带参数时用选择框列出当前模型支持的档位（包含 `off`）；带档位时校验并设置，`default` 清除覆盖；不支持推理的模型只显示提示 |
| `/login` | 从支持 API key 的供应商中选择一个，出现 `API key (hidden) · Enter save · Esc cancel` 隐藏输入，保存或替换本地密钥并提示使用 `/model` 选择模型 |
| `/logout` | 从已配置的供应商中选择一项；本地密钥会被删除，并提示是否仍有环境变量可用；没有本地项时说明当前来源 |
| `/suggestions [on\|off\|status]` | 打开、关闭或查看建议消息统计 |
| `/status` | 刷新资源与 git 分支，在对话区显示完整状态报告 |
| `/mcp` | 显示服务器名称、状态、是否运行在工作区沙箱外，以及工具原名到模型别名的映射；未连接时显示启动时允许但未验证的名单 |
| `/skills` | 刷新并列出项目指令状态和路径、每个 Skill 的来源/路径/描述、跳过项目 Skills 的提示和忽略原因 |
| `/skill NAME` | 刷新目录，加载并校验当前 `SKILL.md`，标记为下一条消息的选中 Skill；替换之前的选择或报告不可用 |
| `/help` | 在对话区显示命令与快捷键说明 |
| `/exit` | 调用 `stop(0)` 退出终端 |

`/model` 切换供应商时的确认不是装饰：`execute()` 的 `expectedProvider` 检查覆盖并发切换，而这里的确认框覆盖用户在当前进程内的显式选择，因为下一次请求会把历史消息发给新供应商。`/model`、`/login` 和 `/logout` 都通过 [packages/ai/src/auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/src/auth.ts#L13-L147) 的 `sources()` 和 `updateKey()` 读取或更新 `~/.rill/auth.json` 中的本地密钥；密钥不会作为命令行参数或聊天消息进入历史。

`/thinking` 的设置由适配器保存。切换模型后，`updateStatus()` 检查当前档位是否仍被新模型支持；不支持时会清除该档位并显示 `The selected model does not support that thinking level. Using its default.`。`/thinking` 设置的档位跨回合保留，重启聊天或运行新的 `rill model` 进程则从默认或 `--thinking` 开始；会话只保存模型选择，不保存推理档位。

## 5. TUI 渲染、事件与状态

界面由 [packages/cli/src/chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat-view.ts#L167-L465) 的 `ChatView` 和 [packages/cli/src/tool-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/tool-view.ts#L29-L66) 的 `toolBlock()` 组织，使用 Pi 的公开组件：

- `ProcessTerminal` 与 `TuiAltScreen` 负责原始模式、备用屏幕、差分重绘、窗口调整和退出时恢复终端；构造时启用鼠标事件并关闭复制选中；
- 对话区用 `Container` 和 `Text`，用户提示用 `UserMessageComponent` 包在黑色文字、白色背景的色带里（没有颜色时退化为 `│` 边距），助手回复用继承自 `AssistantMessageComponent` 的 `Reply`，可见思考与 Markdown 回答分开显示；
- 输入区使用继承自 `Editor` 的 `ComposerEditor`，提示文字为 `Ask Rill anything`，在空编辑器时绘制建议文本，并保留多行输入、历史和斜杠命令补全；输入框下方显示 `Ready · @ file · / commands`；
- 选择框使用 `SelectList` 和 `Input`，模型、会话、层级、供应商和密钥管理共用 `choose()`，支持过滤、窄屏下在列表下方显示所选条目的描述；
- 登录密钥使用继承自 `Input` 的 `SecretInput`，只显示 `API key (hidden)`，输入不会回显；
- 忙碌或压缩期间使用 `Loader` 显示进度；`Ctrl+O` 切换所有详情区块的展开状态，并影响之后新建区块的初始状态；`Page Up`/`Page Down` 由备用屏幕滚动。

`showSession()` 每次都会重建对话区：先清空 transcript、工具区块、详情状态和建议，再按会话视图渲染。如果会话有摘要，先显示一条 `Earlier turns compacted`；有历史消息或摘要时启动画面使用紧凑模式。用户消息显示在色带中；助手消息中的可见思考部分进入可折叠的 `Thinking……` 区块，文本部分进入 Markdown 回复；工具结果根据 `completedTool()` 生成的 `ToolProgress` 重建工具区块，保留 `details` 中的 Skill 名称/资源路径或 MCP `server/tool` 标签。恢复会话只显示已保存的可见思考和工具内容，不重新联系模型，也不重放调用。

回合进行时，`send()` 用 `view.addPrompt()` 把提示词加入对话区，并消费 `executeTurn()` 的事件：

- `mcp` 更新连接状态和工具声明后刷新页脚；
- `start` 在会话被其他进程推进时先刷新屏幕，然后清空上一回合指标；
- `text`、`thinking` 和 `reply_end` 更新当前回复或思考区块；`thinking_end` 结束当前思考状态，把折叠标题改为 `Thinking…… ▸ Expand · Ctrl+O`；
- `tool` 事件按调用 ID 创建或更新对应的工具区块，从 `Checking` 变为 `Running`、`Succeeded`、`Failed`、`Denied`、`Cancelled`、`Interrupted` 或 `Outcome unknown`，显示退出码、耗时和 `detail`；
- `compaction` 事件在运行时显示 `Compacting earlier turns…`，完成后记录一条 `Compacted earlier turns (before → after estimated tokens).`；
- `finish` 更新会话、上一回合指标、分支、重新加载资源并更新页脚；取消时显示 `Turn cancelled.`，失败时显示报告中的错误；正常结束且开启建议时准备建议种子；
- `rejected` 如果在 `start` 之前发生，就把提示词放回编辑器，让用户修改或重试；`settle()` 会把未完成的思考标记为 `Interrupted`，并中断仍在显示的工具区块；选中 Skill 无论如何都会在 `send()` 的 `finally` 中清除。

### 5.1 可见思考与输出脱敏

`ChatView` 只接收 `AssistantMessage` 中非 `redacted` 且内容非空的思考块，并用 `safe()` 过滤后再渲染。回复请求显式要求了思考档位、usage 带有 reasoning，或消息里有思考内容，但最终没有任何可见思考文本时，界面会显示 `No visible thinking returned.`——这避免把 token 计数或请求设置误当成可见推理内容。`thinking` 设置会同时传给 Pi AI 的请求选项和 `runAgentLoop` 的 `reasoning`，因此保存的助手消息也会记录正确的 `thinkingLevel`，见 [事故 006](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/006-thinking-level.md)。

`displayFilter()` 为会话和每条实时提示捕获一次 [auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/src/auth.ts#L132-L147) 的 `credentialFilter()`：它收集名称以 `API_KEY`、`TOKEN`、`SECRET` 或 `PASSWORD` 结尾的非空环境变量值，以及 `~/.rill/auth.json` 中可用的本地密钥；读取本地文件失败时返回 `[Cannot check local credentials]` 作为可见提示。`safe()` 还会去掉终端控制序列、双向控制字符，把制表符替换为空格，遮住私钥块、`authorization`/`cookie`/`api_key`/`password`/`secret`/`token`/`credential` 等字段和常见 Bearer、`sk-`、`gh*` 前缀。这个过滤器只作用于屏幕显示，不会改写发给模型的工具结果或写入会话的原始内容；任意文件、命令输出和 MCP 数据仍应按敏感内容处理。

### 5.2 工具区块的折叠、diff 与秘密处理

`tool-view.ts` 用 `ToolExecutionComponent` 渲染每个工具：

- 标题显示 `Tool <name> · <状态>`、可选的退出码（`bash`）与耗时（毫秒），以及针对工具的简短参数摘要：`read` 显示路径与行范围，`write`/`edit` 显示路径，`bash` 显示命令，`skill` 显示名称和资源，MCP 工具显示参数 JSON，其中键名匹配 `key`/`auth`/`pass`/`secret`/`token`/`cookie`/`credential`/`header` 的值替换为 `[hidden]`；
- 工具结果写入 `output`（`edit` 成功的 diff 单独保留），`edit` 的 diff 在有颜色时用 Pi 的 `renderDiff()` 着色；结果超过四行时折叠为前四行加 `… N more lines · Ctrl+O`，展开后显示工具实际保留的完整输出（工具本身可能已经截断）；没有输出显示 `(No output)`；
- `unknown` 结果优先显示 `Outcome unknown`，取消显示 `Cancelled`，被中断显示 `Interrupted`，未执行的 `blocked` 显示 `Denied`；单项可通过鼠标点击展开或折叠，`Ctrl+O` 全局切换。

### 5.3 页脚与 `/status`

底部页脚由 [packages/cli/src/status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/status.ts#L139-L176) 的 `statusLines()` 生成：

- 内容优先顺序为：工作区路径（家目录缩成 `~`）、`⎇ <branch>` 或 `⎇ detached @<hash>`（放得下时）、权限摘要（`Read-only` 或 `Write enabled` / `Bash allowed` / `MCP`）、`✦ <模型显示名> · Effort <default|off|档位>`、`Context <N>% left`（还没有估算时显示 `Context unknown`）；
- 宽度足够时全部放在一行；放不下时先省略分支，再把路径缩成 `…/<目录名>`，权限和模型改用短标签（`Write`、`Bash`、`MCP`，`Name · effort`），上下文缩成 `Ctx N%`；仍然放不下就分成两行，且每行都不超过终端宽度；
- 页脚只显示这些常用信息；会话 ID、工具列表、上一回合 token、建议开关、项目指令和 Skill 数量在 `/status` 中查看。

`/status` 调用 `statusReport()`（[status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/status.ts#L119-L133)）在对话区输出六行：

1. 路径、分支、权限摘要；
2. `Session: <id>` 或 `new`；
3. `Model: provider/id` 与 `Reasoning: <current> (supports ...)` 或 `Reasoning: unsupported`；
4. `Context window N% left · input budget M% left`；
5. `Tools: ...`、`Turn tokens: total (in …, out …) · 耗时 · 速度`、`Suggestions: on/off`；
6. `Project instructions: ...`、`Skills: N`、`MCP: server · state · N tool(s)`（如有）、`Selected Skill: NAME`（如选中）。

`updateStatus()` 把当前系统消息（含身份与工作区）、`sessionHistory()` 和包括 `history` 在内的当前工具声明交给 `contextSnapshot()`；`sessionHistory()` 会省略旧 `history` 与旧 Skill 结果，所以页脚与 `/status` 的数字和下一回合的投影模型一致。`readGitBranch()` 只运行固定的只读 `git` 命令（`rev-parse --is-inside-work-tree`、`symbolic-ref --short HEAD`、`rev-parse --short HEAD`），设置 `GIT_OPTIONAL_LOCKS=0` 和 `LC_ALL=C`，超时 500 毫秒；不在 git 工作区内时省略分支字段，不会因为查看分支而取得工具授权。速度只在正常结束、仅一次模型请求、没有工具调用且有有效输出时显示，避免把缓存命中或多请求回合误报成可比速度。

启动画面由 [packages/cli/src/brand.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/brand.ts#L56-L104) 渲染：宽终端显示 Rill 标志的方块标记和 `Rill` 字标、`Rill v<version>`（宽度至少 70 列时附带标语）以及两行快捷键；宽度低于 60 列、打开有历史或摘要的会话时显示紧凑单行 `▐██ Rill v<version>`。`NO_COLOR` 已设置或 `TERM=dumb` 时关闭颜色。版本号直接读取仓库根目录 `package.json` 的 `version` 字段，当前格式为日期版本 `YY.MMDD.N`（截至本基线是 `26.1227.1`）。

## 6. 取消、信号与终端恢复

`chat()` 注册了键盘和进程信号两套中断路径：

- **键盘**：`screen.addInputListener()` 中，回合进行中的 `Ctrl+C` 和 `Esc` 调用 `interrupt(0)`，它会中止当前 `AbortController` 并显示 `Cancelling turn…`。空闲时按键盘 `Ctrl+C` **不会退出**，只显示 `Ctrl+C cancels a running turn. Use /exit to leave chat.`，避免把复制快捷键误当成退出命令；退出使用 `/exit`。`Ctrl+O` 切换详情，`Tab` 在编辑器为空且建议可见时接受建议。
- **进程信号**：`SIGINT` 调用 `interrupt(130)`（有活动回合时取消，空闲时以 130 退出），`SIGHUP` 以 129 退出，`SIGTERM` 以 143 退出，`SIGQUIT` 以 131 退出；`uncaughtException` 以 1 退出，并在恢复终端后向 stderr 打印 `Interactive terminal stopped unexpectedly.`。

`interrupt()` 只发送取消，不在 TUI 里直接结束进程。回合的清理由 `executeTurn()` 和 `session.finish()` 完成：当前工具批次补齐配对结果，未回答的用户消息用上下文编辑排除，MCP 服务器若在调用中或回合结束被关闭，`rill.turn` 结果写入会话，最后释放跨进程锁；`perform()` 的 `finally` 才把编辑器恢复为可提交状态。这样界面不会在会话仍被锁住时接受下一次输入。

退出流程集中在 [chat() 的 finally](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L559-L579)：

1. 停止进度动画并取消建议；
2. 等待可选的在途回合和后台建议 Promise；
3. 调用 `terminal.drainInput(250)`，再执行 `screen.stop()` 停止重绘并恢复备用屏幕和终端模式，向 stdout 写入重置颜色序列；
4. 如果标准输入原本不是 raw 模式，恢复原值；
5. 移除所有进程信号监听器。

`packages/cli/test/chat.test.ts` 用 tmux 和真实伪终端在退出后比较 `stty -g`，并检查 SIGTERM 和未捕获异常之后终端模式也恢复、没有遗留 `.lock` 文件；`packages/cli/test/providers.test.ts` 还检查退出后屏幕不残留用户消息色带的背景色。

## 7. 命令与快捷键速查

| 按键或命令 | 作用 |
|---|---|
| `Enter` | 发送提示词 |
| `Shift+Enter` 或 `Ctrl+J` | 插入新行 |
| 空编辑器中的 `Up` | 回顾本会话之前的提示词 |
| `Tab` | 接受可见建议；否则补全斜杠命令或交给选择框 |
| `Esc` / 回合中的 `Ctrl+C` | 取消当前回合 |
| 空闲时的 `Ctrl+C` | 显示使用 `/exit` 退出的提示，不退出 |
| `Ctrl+O` | 展开或折叠所有思考与工具区块 |
| `Page Up` / `Page Down` | 滚动对话区 |
| 鼠标点击区块 | 展开或折叠对应思考或工具区块 |
| `/new` | 清空会话并保留当前模型 |
| `/resume` | 打开当前工作区的会话列表 |
| `/model [provider/id]` | 从已配置密钥的模型中选择 |
| `/thinking [level]` | 查看或设置当前模型的推理档位 |
| `/login` / `/logout` | 保存或删除本地供应商 API 密钥 |
| `/suggestions [on\|off\|status]` | 控制或查看建议消息 |
| `/status` | 显示完整状态报告 |
| `/mcp`、`/skills`、`/skill NAME` | 查看 MCP、项目指令与 Skills，或选择 Skill |
| `/help`、`/exit` | 查看帮助或退出 |

## 8. 测试与实验

`packages/cli/test/chat.test.ts`、`packages/cli/test/chat-work.test.ts`、`packages/cli/test/chat-resources.test.ts`、`packages/cli/test/mcp.test.ts` 的聊天场景通过 [packages/cli/test/chat-pty.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-pty.ts) 启动真实 tmux 面板，绝对路径调用 `./rill chat`，用脚本化 `fetch`（[packages/cli/test/chat-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-fetch.ts) 和 [packages/cli/test/resources-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/resources-fetch.ts)）、本地 MCP 测试服务器，或 [packages/cli/test/providers.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/providers.test.ts) 的本地密钥测试检查请求体、屏幕和文件。它们覆盖：

- 缺少工作区、非 TTY 和非法授权组合在进入界面前返回 2；空闲 `Ctrl+C` 保持打开并提示使用 `/exit`；
- 三回合对话、中文输入与粘贴多行、调整窗口大小、切换供应商和恢复会话；
- 强制压缩、`/new` 重置上下文百分比、恢复后状态一致；
- 恢复会话不继承写入或 Bash 授权，模型请求历史工具时显示 `Denied` 且文件不变；
- 供应商错误、工具失败、取消不重放写入、会话竞争时提示忙碌并在另一个进程推进后重载；
- 项目指令和 Skill 的信任、`/skills`、`/skill`、自动加载、删除后拒绝、取消清理和恢复时重放工具详情；
- MCP 状态栏、`/mcp`、取消挂起调用得到 `Outcome unknown`、新回合重新连接和 `/new` 后关闭服务器；
- 两个客户端发送相同的 Rill 身份与按顺序排列的指令，工具声明一致；
- 本地密钥文件权限、链接和锁拒绝、`/login` 替换与 `/logout`、模型列表只显示已配置密钥的来源、`/thinking` 设置与重置、重启后 `--thinking` 生效；
- 40、60、80、120 列下的页脚重排、彩色用户消息带和 `NO_COLOR`/`TERM=dumb` 退化；
- 可见思考、工具区块折叠与展开、`Ctrl+O`、鼠标点击、`Page Up`/`Page Down` 滚动、diff 着色、敏感字段遮盖，以及重启后只重放已保存内容；
- SIGTERM 和未捕获异常后终端模式恢复、锁被清理。

运行这些测试不需要真实模型：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

当前提交 `b9d5071` 上有 181 个测试，全部通过，0 跳过。`packages/cli/test/identity.live.ts` 和 `packages/cli/test/thinking.live.ts` 需要真实 `OPENCODE_GO_API_KEY`，不会由 `npm test` 自动运行；它们分别检查真实模型能否区分 Rill、底层模型与模拟的 Orca Skill，以及显式 `high`/`off` 推理请求的字段、流事件、助手消息 `thinkingLevel` 和可见思考。

也可以通过真实启动器观察一次会话（使用合成工作区和自己的 API 密钥）：

```bash
demo=$(mktemp -d)
printf 'color=blue\n' > "$demo/sample.txt"
./rill chat --workspace "$demo"
```

进入界面后发送一条消息，观察页脚中的工作区、`Read-only`、`Effort` 和 `Context`；用 `/status` 查看会话、模型、推理档位、工具、项目指令和 Skill 完整信息。用 `/login` 保存一个本地密钥，再用 `/thinking high` 观察 `Effort high` 和可见思考区块；点击区块或按 `Ctrl+O` 展开，按 `Page Up`/`Page Down` 滚动。按 `Ctrl+C` 取消一个正在流式回复的回合，空闲时再按 `Ctrl+C` 确认只出现提示，最后用 `/exit` 退出，检查 shell 的终端模式是否恢复正常。需要项目指令时加 `--trust-project`，需要本地 MCP 时加 `--mcp-config FILE`。

## 9. 自己阅读与思考

- [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat.ts#L72-L582)：对照 `updateStatus()`、`chooseThinking()`、`manageKey()`、`chooseModel()`、`send()`、`perform()`、`startSuggestion()`、`showSession()`、`skillsReport()`、`selectSkill()` 和 `submit()`，看状态、推理档位和实验性 `history` 声明如何随事件变化。
- [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/execute.ts#L112-L236)：看两个客户端共享的会话打开、模型选择、资源加载、系统提示词、MCP 连接、`RILL_MAX_CALLS`、回合保存与错误包装。
- [system-prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/system-prompt.ts#L1-L33) 与 [auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/src/auth.ts#L1-L147)：看默认身份、工作区描述、项目指令与 Skill 的顺序，以及本地密钥的权限、锁、优先级和显示遮盖。
- [chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/chat-view.ts#L167-L465) 与 [tool-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/tool-view.ts#L29-L66)：看 `ChatView` 如何把共享事件变成思考、回复与工具区块，以及显示过滤和秘密输入如何处理。
- [status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/status.ts#L113-L176)：看 `formatContext()`、`statusReport()` 和 `statusLines()` 的字段来源、窄屏收缩方式以及哪些情况显示 `unknown`。
- [chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat.test.ts#L274-L340)、[chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-work.test.ts)、[providers.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/providers.test.ts#L24-L195)：看伪终端测试如何检查屏幕内容、请求体、密钥文件、会话条目和终端模式。

思考题：

1. 为什么聊天客户端不直接调用 `runTurn()`，而是通过 `executeTurn()`？如果 `/model` 在另一个进程修改会话后立即发送请求，哪一层保证历史不会悄悄发给另一个供应商？
2. `/new` 为什么保留当前选中的模型，而不是回到启动参数？但推理档位为什么不随会话保存，而只存在于当前进程？如果希望保存它，应该把它写进哪类记录，并在什么时机校验它对当前模型仍有效？
3. 为什么恢复会话后 `--trust-project` 和 `--mcp-config` 都不生效？如果恢复会话自动沿用它们，用户可能在未重新检查文件或程序的情况下授权什么？
4. 页脚的 git 分支信息为什么不会扩大工具权限？如果以后要加一个“允许运行 git”的按钮，应该连接到哪一层，而不是只改 `status.ts`？
5. 显示过滤器为什么会遮盖屏幕上的密钥，却不能改变“工具结果会发给模型并写入会话”这一事实？如果要让敏感内容根本不离开本机，应该修改哪条路径，而不是只扩展 `displayFilter()`？
6. 可见思考与 Markdown 回答为什么分成两个组件？如果模型请求了高推理档位但没有返回可见思考，界面显示 `No visible thinking returned.` 的依据是什么？这与“模型确实没有思考”有何区别？
7. 为什么工具区块默认只显示四行，却在展开时说明“工具保留的输出可能已被截断”？这分别对应哪两层的截断？
