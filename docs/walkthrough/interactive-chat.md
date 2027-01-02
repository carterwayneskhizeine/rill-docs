---
title: 交互式终端 rill chat
---

源码基线：[`a360db5`](https://github.com/carterwayneskhizeine/rill-agent/tree/a360db5911399266869808a2f39030b27398fb3c)。

`rill model` 一次调用只跑一个回合，适合脚本和一次性任务。持续工作需要在同一个终端里连续对话、随时查看当前工作区和权限、在回合进行中取消，并且让模型、工具、资源和持久化规则与 headless 客户端完全一致。`rill chat` 通过常驻本地运行时打开工作区的默认保存会话，在备用屏幕 TUI 中显示流式回复、可见思考、工具区块、状态栏和通知；它还会显示后台任务计数并通过 `/tasks` 管理工作，支持 `@` 工作区文件引用、会话命名与分支、手动压缩、私有 Markdown 导出、持久化项目信任和集中设置。全局 `rill` 命令不带子命令时会在当前目录启动同一套聊天，并透传其他参数。权限模式、审批对话框和后台继承规则见[权限模式与审批](./permissions.md)，工作区工具与权限边界见[工作区工具与权限隔离](./workspace-tools.md)，会话存储见[会话保存与恢复](./saved-sessions.md)，建议消息见[建议下一条消息](./suggestions.md)，后台任务、工作线与状态查询见[后台任务、工作线与委派](./background-tasks.md)，项目指令与 Skills 见[项目指令与 Skills](./project-instructions-and-skills.md)，MCP 见[本地 MCP 工具](./mcp-tools.md)。

本页沿着一次启动、一次输入和一次权限变更，从 `chat.ts` 读到对话适配器、审批通道、事件、渲染、后台结果与通知确认、斜杠命令、会话操作和终端清理。

## 1. 启动与共享回合入口

[`main()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L768-L856) 依次检查：

1. 用 `parseArgs()` 解析 `--workspace`（必填）、`--model`、`--session`、`--permissions MODE`、旧授权标志 `--allow-all`、`--allow-write`、可重复的 `--allow-bash`、`--mcp-config`、`--trust-project`、`--no-suggestions` 和 `--help`。`--model` 与 `--session` 不能同时使用；`--allow-bash` 不能是空白命令；`--permissions` 只接受 `ask`、`approve`、`full`、`read-only`，与任何旧授权标志同时出现时返回 2。[`parsePermissionMode()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/permissions.ts#L29-L31) 拒绝其他值。
2. 把启动状态整理成 `PermissionState`：显式 `--permissions` 使用对应模式；否则 `--allow-all` 等价于 `full`，并且优先于同时提供的 `--allow-write` / `--allow-bash`；没有任何新标志或旧授权时保持只读的 `legacy` 状态。旧 `--allow-write` 与精确 `--allow-bash` 仍按[工作区工具](./workspace-tools.md)的旧语义执行，不弹审批框。`--allow-all` 进入 Full Access，其 Bash 直接在宿主机从工作区目录执行。
3. 标准输入和标准输出必须都是 TTY；管道输入应使用 `rill model`。
4. 创建 `piAdapter()`，用于列出模型、读取能力、管理本地密钥和生成建议。没有 `--session` 时，默认模型必须存在于模型目录中。
5. 用 `readMcpConfig()` 和 `contextWindowLimit()` 校验 MCP 配置和 `RILL_CONTEXT_WINDOW`，再调用 `prepareWorkspace()` 打开工作区根目录并组装本轮可授权工具；失败返回 2。模式启动时把 `permissionMode` 交给 [`prepareWorkspace()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/execute.ts#L71-L87)，由 `modeGrant()` 派生写权限和 `BashCommands = "workspace"` 或只读工具；旧授权路径不传模式。
6. 通过 `runtime-client.ts` 的 `call("read", [sessionID, { cwd: path, workspace: path }])` 读取指定会话，或 `call("main", [{ cwd: path, workspace: path }])` 获取该工作区的默认保存会话。`path` 是工作区目录描述符的真实路径；`Location` 也使用同一个真实路径，所以从任意目录启动都能找到同一工作区的会话。
7. 把工作区句柄、初始会话、模型覆盖、窗口限制、建议开关、项目信任、MCP 配置和 `PermissionState` 交给 [`chat()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L103-L137)，退出后关闭根目录描述符。`chat()` 创建 `ChatView` 时传入工作区根句柄供 `@` 文件搜索使用，并在 `--trust-project` 为假时从 `~/.rill/trust/` 读取该项目已保存的信任记录。

`chat()` 中的每次发送都调用 [`runTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-client.ts#L110-L128)，也就是运行时的 `turn` 操作，而不是在客户端进程里直接调用模型。运行时用共享的 `conversations.run()` 执行模型、工具、压缩和提交；`chat.ts` 只维护会话画面、当前模型/档位、权限状态、资源、MCP 状态、建议和后台任务通知。这样聊天和 `rill model --session`、保存任务共享模型校验、上下文预算、历史投影、MCP 限制和取消处理。

聊天启动时读取 `~/.rill/trust/` 中按项目真实路径保存的信任记录（`--trust-project` 也会设置本次启动的信任），再读取当前模式或旧授权、`--mcp-config` 和 `/skill` 选择的 Skill；权限模式只放在当前进程的能力里，项目信任可以由 `/trust` 保存；`launchSettings()` 会收集本进程的环境密钥、`RILL_MAX_CALLS`、`RILL_MODEL`、`RILL_SYSTEM_PROMPT`、`RILL_SKILLS_DIRS` 和 `RILL_HISTORY`，随请求发送给运行时。权限模式只属于当前进程：恢复会话不会恢复之前的权限、信任、选中 Skill、MCP 授权或推理档位，也不会恢复之前的 Full Access；`/new` 和 `/resume` 保留本进程当前选择的模式。后台 worker 派发时复制当时模式，不能提高权限。

## 2. 终端视图与状态

[`ChatView`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat-view.ts) 使用 `@earendil-works/pi-tui` 的 `TuiAltScreen`、`ProcessTerminal`、`Editor`、`SelectList` 和 `Markdown`，以及 `@earendil-works/pi-coding-agent` 的 `AssistantMessageComponent`、`UserMessageComponent` 渲染对话。`tool-view.ts` 基于 `ToolExecutionComponent` 和 `renderDiff()` 显示每个工具调用。显示文本先经过 `plain()` 清理终端控制字符，再经过 `credentialFilter()` 和常见凭据字段、私钥、Bearer/sk/token 模式遮盖。这只影响屏幕显示，不改变发给模型或保存在数据库中的原始内容。

[`status.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/status.ts#L64-L83) 负责两种状态呈现：

- **页脚** `statusLines()` 显示工作区路径（家目录缩写为 `~`）、放得下时的 git 分支或 detached commit、权限摘要、模型显示名与 `Effort`、输入预算剩余百分比，以及后台任务运行数（`1 task running`、`N tasks running`，窄屏为 `N running`）。模式启动时摘要来自 `permissionModeLabel()`，显示 `Ask for approval`、`Approve for me`、`Full Access` 或 `Read Only`，窄屏缩为 `Ask` 或 `Approve`，配置了 MCP 时追加 `MCP`；旧授权和只读启动仍由 `permissionSummary()` 显示 `Read-only`、`Write enabled`、`Bash allowed`、`Workspace Bash` 或内部 `Host Bash`。宽度变化时按 40/60/80/120 列等宽度省略分支、压缩路径、缩短模型/权限/任务标签并重排为一行或两行。git 信息只通过固定只读 `git` 子进程查询，不获得工具授权。
- **`/session`** `statusReport()` 显示工作区/分支/权限、`Session: ID`（新会话显示 `new`）、会话名称（存在时）、完整模型 ID 与支持的推理档位、窗口和输入预算百分比、工具列表、上一回合 token 与耗时（单请求无工具正常回合附带 tok/s）、建议状态、项目指令来源、Skill 数量与选中 Skill、MCP 服务器状态与工具数。

页脚和 `/session` 的上下文数字由 `chat.ts` 的 `updateStatus()` 在客户端用当前系统提示词、资源、选中 Skill、工具声明和恢复历史计算 `contextSnapshot()` 得到，与运行时实际使用的预算公式相同。默认保存对话的本地工具声明包括 `delegate` 和委派说明；当 `SessionView.hasTasks` 为真（该会话曾创建任务）时，同时加入 `task_status` 及其声明，反映运行时随后会提供的状态查询工具。`updateStatus()` 每次在模型切换、资源刷新、会话切换、任务计数变化、回合事件和设置变化时调用；状态对象 `ChatStatus` 传入 `view.setStatus()`，不涉及网络请求。

交互行为：

- `Enter` 发送；`Shift+Enter` 或 `Ctrl+J` 换行；空编辑器按 `Up` 回放该会话的提示词；`Tab` 在编辑器为空时接受可见建议，否则补全斜杠命令或交给选择框。输入 `/` 弹出命令补全。
- 在词首输入 `@` 时，`chat-view.ts` 通过 `files.ts` 的 `fileSearch()` 列出工作区文件候选。`workspaceFiles()` 从固定的工作区目录句柄出发，只通过 `/proc/self/fd` 逐层打开目录，不跟随链接；最多扫描 50,000 个条目、48 层目录，跳过隐藏项、`node_modules`/`vendor`/`target`/`dist`、常见凭据和数据库文件名，以及包含控制字符或引号/反斜杠的名字。候选按 `fuzzyFilter()` 排序，显示最多 80 条；结果按 `@` 前缀插入，含空格的相对路径用 `@"..."` 包裹。查询拒绝以 `~`、`/`、`file:` 开头或包含 `..` 的路径。首次扫描结果缓存到 `ChatView`，`/reload` 时清空。这里只插入文本，不读取文件，也不授予权限。
- 回合进行中 `Esc` 或 `Ctrl+C` 调用 `interrupt()` 中止当前 `AbortController`，聊天显示 `Cancelling turn…` 并等待运行时提交结束再解锁编辑器；空闲时按 `Ctrl+C` 只显示提示，用 `/exit` 退出。
- `Page Up`/`Page Down` 滚动备用屏幕；可见思考默认展开（`thinkingExpanded = true`），工具区块默认折叠（`toolExpanded = false`）。`Ctrl+O` 在并非全部已展开时把两者都设为展开，全部已展开时把两者都折叠，并决定新区块的初始状态。点击区块也可单独展开/折叠；长工具结果默认显示四行并显示剩余行数。
- 流式文本、可见思考（`thinking`/`thinking_end`）、工具参数/输出/diff、用量和压缩事件由 `runTurn()` 的事件回调处理；`view.progress()` 更新当前块，`reply_end` 后由 Pi 的 Markdown 组件渲染完整回复。

## 3. 一次发送的事件流

`submit()` 收到非斜杠文本后：如果已有回合或正在提交则忽略；使旧建议失效；创建新的 `AbortController`，刷新资源并更新状态；读取待选 Skill 名称；通过 `perform("Waiting for the model…", () => send(...))` 进入 `send()`。

[`send()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L497-L579) 调用：

```ts
runTurn({
  prompt, model: override, thinking: adapter.thinking(), windowLimit,
  ...location(), write: access.write, commands: access.commands,
  trustProject, mcp, selectedSkill,
  id: session?.id, fresh, expectedProvider: modelProvider(session?.savedModel),
}, signal, event => { ... })
```

各字段的作用：`id` / `fresh` 决定运行时打开哪个会话；`expectedProvider` 让运行时检查会话保存的供应商是否被另一个客户端改掉；`model`、`thinking`、`windowLimit` 是本次覆盖；`write`、`commands` 从当前 `PermissionState` 派生，`permissionMode` 只在模式状态下发送；`trustProject`、`mcp`、`selectedSkill` 只来自当前启动和本条消息；`location()` 使用当前工作区真实路径。`fresh` 只在 `/new` 后为真，发送成功后清除。发布权限模式的 `permissionMode` 必须与 `write` / `commands` 一致：运行时根据它创建 `createPermissionGate()` 并拒绝缺少工作区的非只读模式。

事件处理：

| 事件 | 聊天行为 |
|---|---|
| `mcp` | 更新 `/mcp` 和 `/session` 的服务器状态、已发现工具及声明；运行中的预算会使用当前声明。 |
| `start` | `started = true`；若运行时返回的会话 `revision` 与客户端不同（另一个客户端推进了会话），先 `showSession(event.session, true)` 刷新历史但保留当前待选 Skill；清除旧 turn 状态，把用户提示词加入画面，更新状态。返回的会话视图还可能更新 `hasTasks`，从而显示/隐藏 `task_status` 声明。 |
| `usage` | 更新当前回合 token 并刷新页脚/状态。 |
| `rejected` | 回合尚未 `start` 时把提示词放回编辑器；`view.settle()`；显示错误；释放提交状态。 |
| `finish` | 结束进度；若未 `start` 且 `reason === "error"`，恢复草稿；若带 `session` 则更新当前会话并清除模型覆盖；从报告和会话重建上一回合 usage/耗时/reason/modelCalls/toolCalls；刷新分支、资源和状态；正常 `stop` 且有会话时准备建议种子；`aborted` 显示 `Turn cancelled.`，其他非 `stop` 显示报告错误。 |
| `text`/`thinking`/`thinking_end`/`reply_end`/`tool`/`compaction` | 交给 `view.progress(event, signal.aborted)` 更新流式文本、思考、工具区块或压缩状态。 |

`perform()` 在动作结束后释放 `pending`、清除 `controller`、重新设置提交状态和 `Ready`、更新状态、调用 `refreshTasks()`，并启动等待中的建议请求。如果动作抛出未捕获错误，`perform` 捕获后调用 `stop(1)`，避免终端停留在半初始化的状态。

### 权限状态与审批通道

`/permissions` 通过 [`choosePermissions()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L340-L351) 打开选择框或解析参数，[`applyPermission()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L332-L338) 更新本进程的 `PermissionState`、刷新工具声明和页脚，并立即通过当前 socket 发送 `{ permission: { mode } }`。运行时侧每条连接有一个 `Channel`（`runtime-server.ts` 的 `createChannel()`）：`turn` 开始时用请求中的模式初始化，收到上面的帧后调用 `setMode()`；`conversations.run()` 在每次工具执行前调用 `gate.authorize()`，而 gate 的 `getMode()` 读取这个通道的当前值。因此同一回合中切换模式也会约束后续工具调用，但已经开始的命令不会被追溯改变。

需要审批时，`createPermissionGate()` 调用注入的 `approve`，运行时把它转成 `{ approval: request }` 帧写入 socket 的 `pending` 映射；客户端 `runtime-client.ts` 对同一审批 ID 去重，调用 [`requestApproval()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L353-L382) 用替换编辑器的选择框显示操作类型、目标路径或精确命令以及原因。选项为 **Approve once**（仅此次放行）、**Deny**（把拒绝结果成对返回模型，不执行）和 **Cancel turn**（中止整回合）；Esc 也取消回合。客户端写回 `{ approval: { id, decision } }`，通道的 `decide()` 解决等待中的 Promise；socket 关闭或信号中止会把未决审批解析为 `cancel`。重复执行保护在 `conversation.ts` 的 `executedCalls` 集合中：同一调用的 ID 已运行后再次请求会返回 `Denied. This tool call already ran and is not repeated.`，且工具参数重复的写请求也会在测试中表现为 `Repeated tool request`。

后台 worker 没有交互式客户端，所以它在派发时继承当时的 `TaskGrants.permissionMode`；`approve` 模式下只有显式规则自动放行，`ask` 模式下需要审批的写操作和 Bash 会被拒绝，`read-only` worker 的恢复仍强制只读。审批对话框和模式选择框都占用 TUI 输入；等待期间 Ctrl+C 以 `abort` 取消当前回合，终止信号则直接清理终端后退出。

### 取消与并发会话

- 中止 `controller` 时，`runtime-client.ts` 向 socket 写入 `cancel` 行；运行时中止该连接的 `AbortController`，`conversations.run()` 的 `signal` 被触发，Durable 原生提交进入中止路径。`runTurn()` 最终返回或抛出 `rejected`，`finish` 报告 `reason: "aborted"`；聊天显示取消提示，保留已经流出的部分回复，但不会把部分回复当作成功回合。已经保存到会话的写入和工具结果仍会保留，下一次成功回合不会自动重放被取消的旧调用。
- 运行时在 `conversations.run()` 中用 `busy` 拒绝同一会话的并发回合。另一个客户端正在发送时，当前聊天提交的 `rejected` 会显示运行时错误，编辑器恢复草稿，用户可以等对方结束后重发。
- 另一个客户端推进了会话但当前回合仍能执行时，`start` 事件带出新 `session`；`showSession(event.session, true)` 重新显示活跃历史，同时保留当前待选 Skill，避免看到过期画面。
- 如果另一个客户端把会话保存的模型换到了不同供应商，当前聊天下一回合发送的 `expectedProvider` 不匹配，运行时拒绝并提示 `The saved conversation changed provider. Use /resume before sending again.`。用户用 `/resume` 打开该会话查看模型后再发送；不会悄悄把历史发给未确认的供应商。
- 终端收到 `SIGHUP`、`SIGTERM`、`SIGQUIT` 或未捕获异常时分别以 129、143、131、1 结束，并在 `finally` 中恢复终端模式。

## 4. 斜杠命令与资源刷新

命令由 `chat-view.ts` 的 `commands` 提供补全，`submit()` 分发：

| 命令 | 行为 |
|---|---|
| `/new` | `showSession()` 清空当前画面和待选 Skill、重置任务游标和运行计数；`override` 设成当前选中模型；`fresh = true`。下一回合由运行时创建新的 `ownerless` 会话；当前进程的权限模式保持不变。 |
| `/copy` | `perform("Copying reply…", () => view.copyLastReply(session))`：从当前会话 `session.messages` 找最后一条 `role === "assistant"`、`stopReason === "stop"` 且正文非空的回复，经过 `ChatView.safe()` 的显示脱敏后用 Pi 的 `copyToClipboard()` 以 Markdown 复制。没有可复制回复时提示 `No reply to copy in this conversation.`；复制失败时显示 `Could not copy the reply.`。它不包含思考、工具输出或未完成回复，也不会修改会话或发模型请求。 |
| `/permissions [ask\|approve\|full\|read-only]` | 无参数时打开模式选择框（当前模式与四项说明，Esc 保持不变）；给出参数时校验并直接切换。模式只影响当前进程，立即更新页脚并发送到运行时通道。 |
| `/name NAME`、`/rename NAME` | 调用运行时 `rename` 操作保存 `rill.title` 文档；名称经显示脱敏检查，拒绝空、超过 120 字符或含控制字符的名称。没有当前会话时先打开默认会话，因此命名空聊天也会保存。 |
| `/tree` | 调用 `list` 读取当前工作区会话，按父条目的 `conversationId` 组成缩进树并显示 `#条目号 →` 分支点；选择会话后查看消息预览并可打开。 |
| `/fork`、`/clone` | `/fork` 从 `transcript` 的已完成 assistant 回复中选择分支点；`/clone` 直接选择最近一条可分支回复。两者调用运行时 `branch` 创建新的整个工作区会话，复制到该回复为止的条目，并保持原 `Location`（不含 worker/权限）。当前回合忙碌时拒绝。 |
| `/compact [instructions]` | 调用运行时 `compact`，以 `manualCompact` 运行一次仅摘要的回合；可带补充指令，`Esc` 取消。成功后显示压缩前后估算 token 与摘要用量，并刷新会话视图。 |
| `/export [file.md]` | 调用 `transcript` 读取原始消息（跳过压缩条目，包含压缩前的消息）并写入 `~/.rill/exports/`；默认文件名为 `session-<id>-<时间>.md`。文件以 `O_CREAT|O_EXCL|O_NOFOLLOW` 和 `0600` 创建，拒绝覆盖、子目录、链接和非法文件名；导出经过 `displayFilter()` 脱敏，省略系统消息、思考块、工具调用参数，正文保留原始用户/助手文本与工具结果文本。 |
| `/settings` | 打开集中选择框列出模型、推理档位、建议开关、权限模式、项目信任（标记为保存）以及当前进程的思考/工具展开开关；选择会复用对应命令，不直接授予权限。 |
| `/trust [on\|off]` | 无参数时显示当前项目是否信任；`on`/`off` 通过 `chat-files.ts` 的 `projectTrust()` 在 `~/.rill/trust/<sha256(真实路径)>` 写入或删除 `0600` 信任记录，并清除本次进程的 `--trust-project` 覆盖。要求路径 `realpath` 等于传入路径，信任目录和记录都必须是私有目录/单硬链接普通文件。 |
| `/reload` | 清除待选 Skill、重建 `ChatView` 的文件候选缓存，并调用 `refreshResources()` 重新读取项目指令和 Skills；MCP 配置或环境变量变化仍需重启聊天。 |
| `/changelog` | 读取仓库根目录的 `CHANGELOG.md` 并显示；文件不可用时提示本地 changelog 不可用，不发起请求。 |
| `/resume [filter]` | 通过运行时 `list` 获取当前工作区会话，可按 ID 或名称过滤并用选择框打开；`call("read", ...)` 取得视图后 `showSession()`，清除模型覆盖。会话名经过显示脱敏。 |
| `/model [provider/id]` | 用 `piAdapter().list()` 和本地/环境密钥来源列出模型；按 `provider/id` 过滤或直接选择；切换供应商前要求确认，因为下一回合会把会话历史发给新供应商。只改当前进程的 `override`，回合开始时通过 `run()` 写入会话模型。 |
| `/thinking [level]` | 用 `piAdapter().capabilities()` 校验当前模型支持的档位，写入内存 adapter；不随会话保存。`default` 清除覆盖。切换模型不支持当前档位时自动重置并提示。 |
| `/login`、`/logout` | 列出支持或已配置的供应商，`/login` 用隐藏输入框保存 `~/.rill/auth.json` 中的本地密钥；`/logout` 删除本地项并提示是否仍有环境变量来源。 |
| `/tasks [group NAME \| ID \| cancel ID \| resume ID]` | 列出当前会话的后台任务、按工作线过滤、查看详情、永久取消，或用当前聊天授权恢复；`readOnly` worker 恢复时仍只读。见[后台任务、工作线与委派](./background-tasks.md)。 |
| `/suggestions [on\|off\|status]` | 开关建议请求或显示本进程的请求/token 统计。 |
| `/session` | 刷新资源和分支，显示完整状态和会话名称。 |
| `/mcp` | 显示当前服务器、连接状态、已发现工具映射；未连接前显示配置中声明的 `allowedTools`，省略参数、环境值和 stderr。 |
| `/skills` | 重新读取项目指令状态和 Skill 目录；列出每个 Skill 的作用域、路径、描述、未信任项目时的跳过提示和忽略诊断。 |
| `/skill NAME` | 重新发现 Skills，按名字加载当前正文；设置为本条消息的待选 Skill，替换旧选择。删除或失效后发送会被运行时拒绝并恢复草稿。 |
| `/help`、`/exit`、`/quit` | 显示帮助；退出并恢复终端。 |

资源按回合重新读取：`refreshResources()` 在 `showSession()`、`/skills`、`/session`、提交前和回合 `finish` 时调用，更新 `resources` 和待选 Skill 的显示；运行时 `conversations.run()` 在真正发送前还会再次读取当前文件和 Skill。`/skill` 选中的正文放进**该条消息**的系统提示词，不保存成会话系统消息；回合结束、`/new`、`/resume` 都清除待选 Skill（刷新其他客户端推进的会话时 `showSession(next, true)` 是例外，保留本次选择）。

## 5. 建议消息与后台任务通知

正常 `stop` 且没有失败工具时，`finish` 设置 `suggestionSeed`，包含当前 `session.id`、`turn` ID、模型和会话消息。`perform()` 结束后 `startSuggestion()` 调用 `suggestNextMessage()`，在**聊天客户端进程**里通过 `piAdapter()` 发一次无工具、无系统提示的独立请求；结果只写进 `view.setSuggestion()`。新输入、切换会话、新回合、模型切换或退出都会取消并拒绝迟到结果。Adapters 建议请求不计入保存回合用量，也不写入会话；详见[建议下一条消息](./suggestions.md)。

后台任务由 `refreshTasks()` 和每秒一次的 `taskPoll` 驱动：空闲时调用运行时 `activity`（没有内存游标时从源会话的 `Displayed` 文档继续），把游标之后、且通过当前任务/attempt 匹配的新 `rill.task-result` 条目通过 `view.notice()` 显示，然后调用运行时 `acknowledge` 更新已显示条目，并刷新页脚运行任务数（不含 `queued`）。主回合进行中刷新会等待，所以结果通知不会打断流式回复。确认成功后重新打开聊天或重新连接不会重复显示旧通知；显示和确认之间崩溃可能再显示一次。`/tasks` 系列命令通过 `listChatTasks`、`chatTask`、`resumeChatTask` 操作，不把 worker 的 transcript 拉进当前对话；`/tasks group NAME` 按工作线筛选，`/tasks ID` 显示工作线，`resume` 对 `readOnly` worker 仍保持只读限制。详细交付、并发队列和恢复语义见[后台任务、工作线与委派](./background-tasks.md)。

## 6. 终端清理与测试

按下 `/exit` 或 `/quit`、收到终止信号或未捕获异常后，`stop()` 设置 `closing`、使建议失效、中止 `shutdown` 和当前回合 `controller`，用 `exit.resolve(code)` 离开主循环。`finally` 清除任务轮询、停止进度动画、使建议失效、尝试排空最多 250 ms 的输入、停止备用屏幕并重置颜色、恢复终端 raw 模式、等待当前 `pending` 和建议任务结束，最后移除所有进程监听器。只有非正常退出码时才在 stderr 输出 `Interactive terminal stopped unexpectedly.`。

测试覆盖：

- [packages/cli/test/chat-commands.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/cli/test/chat-commands.test.ts)：验证 `@` 文件搜索跳过隐藏项、链接和常见凭据名、大目录上限和模糊匹配；tmux 中验证 `@` 文件多选、`/name`/`/rename`、`/trust`、`/reload`、`/fork`/`/clone`、`/tree`、`/compact` 的取消与成功、`/export` 的私有权限与拒绝覆盖、`/changelog` 和 `/settings`。
- [packages/cli/test/chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat.test.ts)：参数边界；三回合对话、中文输入、窗口调整、模型切换和恢复；压缩显示；供应商失败、工具失败、取消不重放、并发会话争用；终止信号和未捕获异常恢复终端；可见思考与工具区块流式、折叠、滚动和重放。
- [packages/cli/test/chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-work.test.ts)：启动布局与中文输入、状态栏、`/session`、git 分支、模型/推理、上下文压缩后状态、恢复状态和新会话；建议消息的出现、Tab、按键让位、超时/失败静默和迟到拒绝；工作区写入与检查、无授权拒绝、失败检查、取消和供应商失败不重放；`/copy` 只复制最新完成回复并跟随 `/new`、`/resume` 和剪贴板失败；`--allow-all` 的 Full Access、工作区 Bash 和恢复后不继承授权。
- [packages/cli/test/permissions.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/permissions.test.ts)（8 个）与 [packages/tools/test/permissions.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/test/permissions.test.ts)（8 个）：全局 `rill` 从当前目录启动与恢复、`--trust-project --allow-all`、四种模式的启动与 `/permissions` 切换、审批对话框的批准/拒绝/取消/重复调用、Approve for me 的显式 Bash 规则、Full Access 宿主机 Bash 与 MCP、Read Only 拒绝副作用、等待审批或信号退出、后台 worker 继承模式，以及旧标志优先级和互斥参数；单元测试直接覆盖 `createPermissionGate()`、`classifyBash()` 和宿主机 Bash 授予。
- [packages/cli/test/chat-resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-resources.test.ts)：身份与指令顺序、`/skills`/`/skill`、编辑刷新、会话切换、自动选择 Skill、未信任提示、取消后的 Skill 清理、压缩与过长 Skill 的预算显示。
- [packages/cli/test/providers.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/providers.test.ts)、[mcp.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/mcp.test.ts) 和 [worker.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/worker.test.ts)：密钥登录/替换/删除、推理档位、窄屏重排、MCP 状态与取消、后台任务计数、`/tasks group` 工作线过滤、通知确认与重连、详情、恢复和取消。

自己启动一个最小聊天（需要可用的模型密钥）：

```bash
demo=$(mktemp -d)
/path/to/rill-agent/rill chat --workspace "$demo" --permissions ask --no-suggestions
```

在终端输入消息后可以观察审批框、`/permissions` 切换模式、页脚变化、`/session`、`@` 文件候选以及 `/trust`、`/name`、`/fork`、`/export` 等会话命令；`--permissions ask` 会让第一次写文件或运行 Bash 请求确认，默认不加标志则从只读开始。

在真实终端输入消息观察流式回复、`/session` 和页脚；仓库的 tmux 测试用脚本化 provider 验证同样的界面行为，不消耗 API 配额。

思考题：

1. `rill chat` 为什么在客户端保留 `piAdapter()` 做模型列表、密钥管理和建议，却把实际回合放进运行时 `turn` 操作？如果两处都调用模型，会在哪些状态上分叉？
2. `expectedProvider` 和 `start` 事件里的 `revision` 分别解决什么问题？一个处理“别人换了供应商”，另一个处理“别人推进了会话”，它们的处理方式为什么不同？
3. `send()` 中 `finish` 只在 `!started && reason === "error"` 时恢复草稿。被取消或已经开始的失败回合为什么不把提示词放回编辑器？
4. `/skill` 选中的 Skill 为什么在刷新另一个客户端的会话时保留，但在正常回合结束、`/new` 和 `/resume` 时清除？对照 `showSession(next, keepSkill)`。
5. 后台结果通知为什么等主回合空闲后才显示，而不是在 `activity` 查询看到时立刻插入屏幕？这样对编辑器和回放有什么好处？
6. 终端清理为什么要在 `screen.stop()` 前后分别排空输入、重置颜色、恢复 raw 模式并等待 `pending`？如果提前退出进程，哪些终端状态可能残留？
7. `/permissions` 为什么要在同一 socket 上发送 `{ permission: { mode } }`，而不是等下一回合重建请求？如果模式只保存在 `chat.ts` 的局部变量里，正在运行的工具调用会看到什么？

继续阅读：[权限模式与审批](./permissions.md)、[会话保存与恢复](./saved-sessions.md)、[后台任务、工作线与委派](./background-tasks.md)、[建议下一条消息](./suggestions.md)、[项目指令与 Skills](./project-instructions-and-skills.md)、[本地 MCP 工具](./mcp-tools.md) 和 [上下文预算与压缩](./context-compaction.md)。
