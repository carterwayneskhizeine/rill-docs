---
title: 会话保存与恢复
---

源码基线：[`a360db5`](https://github.com/carterwayneskhizeine/rill-agent/tree/a360db5911399266869808a2f39030b27398fb3c)。

`./rill model` 默认不读取历史，也不留下记录；传入 `--new-session` 后，Rill 把这段对话保存进共享的 `~/.rill/runtime.sqlite`，之后在同一个工作目录用 `--session ID` 继续；`rill chat` 会自动打开该工作区的默认保存对话。保存会话由常驻的本地运行时和一个 Pi Durable `Harness` 管理：客户端通过 Unix socket 使用共享数据库，当前会话和任务不再使用按会话 JSONL 文件和跨进程文件锁。本页从启动器、本地运行时和 socket 协议读到 `conversation.ts` 的会话打开、历史投影、模型选择、回合提交、用量恢复和旧记录归档；预算与压缩细节见[上下文预算与压缩](./context-compaction.md)，后台任务见[后台任务、工作线与委派](./background-tasks.md)。

## 1. 命令行入口与本地运行时

[terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/terminal.ts#L15-L120) 解析三个会话选项：

- `--new-session`：创建并保存一段新对话；
- `--session ID`：恢复一个已有对话，ID 是当前运行时的数值 ID；
- `--list-sessions`：列出当前工作目录的会话 ID、最后活动时间和消息数。

`--new-session` 和 `--session` 不能同时使用；`--list-sessions` 不能和位置参数或其他选项混用。`--list-sessions` 在创建 `piAdapter()` 和准备密钥之前调用 `call("list", [{ cwd: process.cwd() }])`，因此不需要 API 密钥。清单不输出提示词内容。

不带会话参数时，[`runTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-client.ts#L54-L62) 在客户端进程里用 `MemoryStorage` 打开同一套 `openConversations()`，回合结束后关闭 Harness，`finish` 事件中的 `sessionId` 被剥掉，不会留下 Durable 记录。带 `--new-session`、`--session`，以及 `rill chat` 和 `rill task`，都通过 `~/.rill/runtime.sock` 调用常驻运行时。

### 启动器与进程锁

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/rill#L7-L29) 的 `runtime` 子命令有两种用法：

- `./rill runtime` 在前台运行 [runtime-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-server.ts#L62-L92)，可以直接看到启动错误；
- `./rill runtime stop` 通过 [runtime-client.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-client.ts#L54) 发送 `stop` 请求，不自动启动新进程。

客户端第一次调用时，[`request()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-client.ts#L20-L54) 连接 socket；如果遇到 `ENOENT` 或 `ECONNREFUSED`，就启动一个 `detached: true` 的 Node 进程运行 `runtime-server.ts`。子进程的环境变量会删去名称以 `API_KEY`、`TOKEN`、`SECRET` 或 `PASSWORD` 结尾的项，因此自动启动的运行时不会从环境继承供应商密钥；密钥由客户端随本次请求发送，只留在运行时内存中。客户端最多尝试连接 100 次（间隔 50 ms）；仍连不上就提示运行 `./rill runtime` 查看启动错误。另一个启动器可能已经拿到锁并正在打开数据库，客户端会继续重试。

[runtime-path.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-path.ts#L6-L20) 要求 `~/.rill` 本身或最近的已存在父目录没有符号链接，创建 `~/.rill` 时使用 `0700`，并检查所有者、目录类型和权限；返回 `database: runtime.sqlite`、`lock: runtime.lock`、`socket: runtime.sock`。

运行时的启动顺序：

1. 设置 `umask(077)`，检查 `runtime.lock` 是私有的单硬链接普通文件；用 `/usr/bin/flock -n` 辅助进程对锁文件加独占锁。已有另一个运行时持锁时安静退出（锁冲突以退出码 1 返回）；缺少 util-linux `flock` 时报错。
2. 检查 `runtime.sqlite` 和可能存在的 `-wal`、`-shm`、`-journal` 文件：必须是当前用户所有、单硬链接、非链接、权限不向组和其他用户开放。
3. 如果 `runtime.sock` 已存在且是当前用户的 socket，删除陈旧路径；若是普通文件或其他所有者，拒绝启动。
4. 调用 [`openRuntime()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-server.ts#L7-L51) 打开 SQLite 存储、`openConversations()` 和 `rill-tasks` extension，执行恢复检查后调用 `harness.resume()`，再监听 socket。
5. 收到 `SIGINT`/`SIGTERM` 或 `stop` 请求时停止监听、销毁连接、等待正在处理的请求、关闭 Harness、释放锁。锁保持到 SQLite 关闭。

只有单个运行时进程持有唯一的可写 Harness，所有客户端共享这个连接，因此会话和任务不需要各自维护文件锁；`~/.rill/auth.json` 的原子更新由 `auth.ts` 使用 `proper-lockfile`。

### socket 协议与操作表

每个客户端连接只发送一行 JSON `{ "op": "...", "args": [...] }`，服务端按行返回事件、结果或错误：

- 成功时 `{ "result": ... }`；
- 进行中推送 `{ "event": <TurnEvent> }`；
- 失败时 `{ "error": "...", "kind"?: "usage" | "refused" | "damaged" | "failed" }`，`TaskStoreError` 会带 `kind`；
- 连接建立后，客户端可以发送纯文本行 `cancel`，服务端中止该连接的 `AbortController`；socket 关闭也会中止。运行中的回合、任务或 `activity` 查询都与这个信号关联。
- 单条消息和累计未处理数据都有 8 MiB 上限，超出则断开。

[`operations()`](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/cli/src/runtime-server.ts) 暴露的操作包括：`list`、`rename`、`transcript`、`branch`、`compact`、`read`、`main`、`turn`、`createTask`、`dispatchTask`、`activity`、`resumeWorker`、`resumeChatTask`、`chatTask`、`listTasks`、`listChatTasks`、`readTask`、`cancelTask`、`runTask`。其中 `compact` 以 `manualCompact: true` 调用 `conversations.run()`，返回会话视图和压缩报告；`rename`、`transcript`、`branch` 直接委托给对话适配器。每个连接的 `emit` 只把事件送给发起请求的客户端。

## 2. 会话、位置与打开规则

[`openConversations()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L117-L209) 在 [`Durable.open()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L117-L209) 中配置：

- 扩展列表为空，回合开始时临时安装并卸载 `rill-turn-*` extension；
- `toolExecution: "sequential"`，工具按模型给出的顺序执行；
- `afterFailedRun: "withdraw"`，失败的模型运行退出当前提交；
- 重试关闭、`stream.maxRetries: 0`；
- 原生压缩开启，`backgroundTokens: 0`，不在后台自行发起压缩。

每个会话有一个 [`Location`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L38-L40) 文档：`{ cwd, workspace, role, created }`，角色是 `main`、`chat` 或 `worker`。`setLocation()` 同时调用 `configure(tx, id, { cwd: workspace ?? cwd, extensions: [] })`，告诉 Durable 该会话的工作目录。会话还可以有 [`Title`](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/agent/src/conversation.ts) 文档（`rill.title`，`{ name }`），由聊天 `/name`、`/rename` 写入；`view()` 把它作为 `SessionView.name` 返回，`list()` 的每项同时带上 `name` 和父条目 `parent`，供 `/tree` 和 `/resume` 显示。

[`open(location, fresh)`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L110-L138) 决定打开哪个会话：

1. 如果 `fresh` 为真（`rill model --new-session` 或聊天 `/new`），创建新的 `ownerless` conversation，并在 `Location` 中写入当前位置，角色为 `chat`。
2. 否则先看根会话 `harness.root()` 的 `Location`。根会话还没有位置时，把当前 `cwd`/`workspace` 绑定为 `main` 并返回根会话；位置正好相同时直接返回根会话。第二个不同工作区首次打开时，会再检查 `WorkspaceConversations` 文档（`kind: "rill.workspaces"`），为 `[cwd, workspace]` 分配并记住一个独立、稳定的角色 `chat` 会话。
3. 这个规则使第一个启动默认聊天的位置成为主对话，其他工作区各有自己的默认对话；`/new` 每次开启全新对话，但当前进程的模型覆盖继续生效。

[`find(id, location)`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L105-L108) 用于 `--session`、`/resume` 和聊天中的任务操作：

- 归档的 36 位 UUID 会话 ID 会直接得到 `This JSONL session is archived. See the CLI guide for read-only access.`；
- 其他 ID 必须匹配 `^[1-9][0-9]*$` 且是安全整数，然后通过 `nativeId()` 转成数字；
- 目标必须存在 `Location`、角色不是 `worker`，且位置与当前请求匹配。`sameLocation()` 比较 `saved.cwd === (location.cwd ?? process.cwd())`，并要求当请求给了 `workspace` 时 `saved.workspace ?? saved.cwd === location.workspace`。所以不同工作区或 worker 会话都不能用普通会话 ID 打开；worker 只能通过任务命令查看。
- 未知、位置不符或 worker 会话都返回统一的 `Unknown conversation in this directory and workspace.`。

[`list(location)`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 分页扫描 `tx.scanConversations()`，跳过没有位置、位置不符和 worker 会话；每条用 `view()` 计算消息数和名称，用最新条目中的消息时间（没有则用位置创建时间）生成 `modified`，按时间倒序返回 `{ id, name, parent, modified, messageCount }`。`id` 是字符串形式的数值 ID；`parent` 来自 Durable 的 fork 记录，用于 `/tree` 的父子关系。

### 归档的旧会话

当前版本不读取 `~/.rill/sessions` 或 `RILL_SESSION_DIR` 中的 JSONL 会话，也不会把旧 UUID 会话自动导入共享数据库。旧文件可以作为文本复制查看；当前运行时遇到 UUID 会提示已归档。类似地，旧 `~/.rill/tasks` 下的按任务 `.jsonl`/`.sqlite` 只作为 `legacy` 列表保留，并阻止新任务复用其中的 request ID，详见[保存的任务与崩溃恢复](./saved-tasks.md)和[历史记录](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/docs/cli.md#historical-records)。

## 3. 一次保存对话回合

### 模型、密钥与权限

[`run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 开始时先在内存的 `busy` 集合中检查该会话是否已有回合并占位；同一会话同时只运行一个回合，第二个请求得到 `This conversation already has a running turn.`。客户端提供的 `expectedProvider` 不为 `undefined` 时，若会话保存的供应商与之不同，返回 `The saved conversation changed provider. Use /resume before sending again.`，这是聊天在另一个进程切换供应商后的保护。

任务与普通回合的选择模型规则不同：

```text
普通回合：request.model ?? savedModel ?? settings.model ?? "deepseek/deepseek-flash"
任务回合：request.model（任务传入 grants.model 或 worker 保存的模型），不读取 savedModel
```

模型必须存在于当前 Pi AI 目录中，供应商必须支持 API 密钥登录。`--thinking` 或聊天当前档位必须属于模型支持的类型，而且模型声明了推理能力；否则在联系模型前失败。密钥来自本次 launch 的 `extra.apiKey`（任务使用）或 `credential(provider, settings.keys[provider] ?? "")`：优先读 `~/.rill/auth.json` 的本地密钥，其次使用客户端从环境变量收集并随请求发来的值。缺少密钥返回 `Set <VAR> or use /login in chat.`。这些失败通过 `setupFailure()` 发出带零模型调用的 `finish` 报告。

工作区、项目指令、Skills 和 MCP 按本次请求重新建立：

- 有 `--workspace` 时调用 `prepareWorkspace()` 打开目录描述符并检查 `~/.rill` 边界；任务的 `extra.access` 已经由任务阶段带着写入钩子准备好并复用。路径在打开后必须仍等于请求值。
- `loadTurnResources()` 按 `trustProject` 和 `skillDirs` 读取项目指令和 Skills；`selectedSkill` 不存在时直接拒绝本轮。
- 可用工具起初是 `echo` 加工作区工具；发现 Skill 时加 `skill`，设置 `history` 且恢复历史已有摘要时加实验性 `history`，本次提供 MCP 配置时连接服务器并加 MCP 工具，保存对话运行时再加 `delegate`，该会话曾创建任务时再加 `task_status`。普通未保存回合没有 `delegate`/`task_status`。
- 系统提示词由 `buildTurnSystemPrompt()` 按当前模型、资源、选中 Skill、工作区和附加说明生成；有 `delegate` 时追加委派说明；存在已保存结果时追加最近 5 条后台报告摘录并标注为数据。

### 提交、等待与上下文编辑

1. 在每回合安装的 extension 内，`GenerationTask`、`CompactionTask` 和 `ToolTask` 钩子负责整批检查、受保护的压缩和工具前后规则，工具通过 `defineTool()` 注册为 `replay: "unsafe"`。
2. 调用 `conversation.commit()` 配置本回合模型、推理档位、扩展、`instructions: null` 和压缩参数，并读取 `ProviderDoc.sessionId`；把当前 `Active`（密钥、事件回调、signal、系统提示词、预算、报告）放进 `active` 映射。Durable 只会以这个 `sessionId` 调用被包装的 `streamSimple`，所以没有当前 launch 或已取消的流会被拒绝。
3. 对恢复出的历史计算 `safeHistory(before, false)`（应用 `historicalMessage()` 的旧 Skill/history 省略和截断工具片段清理），有变化时向会话写入 `kind: "rill.context"` 的 `replace` 编辑。原始条目不受影响，只是改变后续投影。
4. 发出 `start` 事件，用 `requestId: turn` 提交 `{ type: "input", content: prompt, whenBusy: "reject" }`。如果同一会话已有 Durable 提交在运行，提交被拒绝。
5. 把 client `signal` 挂到 `conversation.abort()`，等待 `submission.wait()`、取消完成和 `conversation.waitForIdle()`。
6. 如果提交结果是 `unanswered`，写入一条 `rill.context` `omit` 编辑，排除未回答的用户消息；原始 prompt 仍留在记录中。如果本回合发生过原生压缩，把摘要的模型调用数和 token 用量写入 `SummaryUsage` 文档，绑定到对应的用户条目 ID，供以后重新打开会话时恢复上一回合统计。
7. 关闭 MCP；重新读取会话视图。reason 的规则是：client 被中止或 Durable 报告 `aborted` → `aborted`；提交 `done`、没有失败工具且没有 `halt` → `stop`（模型因输出长度停止时为 `length`）；其他 → `error`。发出 `finish` 报告，并附带 `session` 画面。

`finally` 中总会移除 signal 监听、从 `active` 删除本次 `ProviderDoc.sessionId`、卸载临时 extension、关闭 MCP、关闭本次新建的工作区句柄，并释放 `busy`。

### 视图与恢复的上一回合统计

### 命名、分支与原始对话

除普通回合外，`openConversations()` 还返回三个会话操作，供聊天和运行时 socket 调用：

- [`rename(id, location, name)`](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/agent/src/conversation.ts) 校验名称为非空、最多 120 字符且不含控制字符，写入或创建该会话的 `Title` 文档；没有传 `id` 时先打开当前位置的默认会话，因此可以给空聊天命名。
- [`transcript(id, location)`](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/agent/src/conversation.ts) 按升序遍历全部原始条目，跳过 `CompactionEntry` 和 `system` 消息，对每条消息应用 `historicalMessage()` 后返回 `{ at, boundary, role, time, tool?, text }`。`boundary` 只在 assistant 是条目中最后一条消息、`stopReason` 为 `stop` 或 `length` 且没有 `toolCall` 时为真，表示可以作为分支点；原始 messages 不包含工具调用参数和思考块，只保留文本内容。导出和 `/fork` 都使用这份原始视图，所以压缩前的历史仍然可见。
- [`branch(id, location, at?)`](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/agent/src/conversation.ts) 在会话没有运行中的回合时，从 `transcript()` 中找一个 `boundary` 条目作为切点（不给 `at` 时取最后一个）；通过 Durable `conversation.fork()` 创建一个新的 `ownerless` 会话，并在初始化时把原会话的 `Location` 写进子会话，原会话的 `Title` 不复制。分支只复制条目，不执行工具或启动 worker，也不携带任何权限或运行状态。
- `run()` 接受 `manualCompact: true`：在正常发送路径之前，它读取当前会话的上下文并把摘要配置的 `keepRecentTokens` 限制到当前估算的约四分之一（最多 12,000），调用 `conversation.compact(prompt)` 启动一次摘要任务，等待任务完成并把压缩后的估算写进报告；无论成功还是失败，`finally` 都会把会话的模型和压缩配置恢复为原来的值。摘要输入放不下、没有可压缩的早期消息或取消都会作为错误返回，不改变原始条目。详细压缩路径见[上下文预算与压缩](./context-compaction.md#4-原生压缩当前回合保护与摘要用量)。

[`view()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L92-L104) 从 Durable 重建界面和统计：

- `conversation.context()` 返回有效历史和压缩头。若头部是 `CompactionEntry`，`summary` 取该压缩条目的摘要文本；`messages` 来自不含压缩头的条目投影，过滤 `system` 消息。
- 最后一个用户消息之后的 assistant 和 toolResult 消息构成当前回放；assistant 回复的用量求和，再加上 `SummaryUsage` 中属于最后一个含用户消息条目的摘要调用用量，得到 `usage` 和 `modelCalls`。
- 若 Durable 的 `LiveDoc` 仍在运行（`live.run` 为真），`reason` 为空；否则按 `runFailure === "aborted"`、其他 `runFailure` 或存在 `isError` 工具结果、最后一条 assistant 的 `stopReason` 的顺序决定原因。
- `name` 来自 `Title` 文档；`savedModel` 从 Durable `agent.model` 读出 `provider/modelId`；`revision` 是最后条目 ID，客户端据此发现另一个客户端推进了会话。
- `toolCalls` 是当前回合未出错的 toolResult 数；`elapsedMs` 是当前回合最后一条消息与第一条消息的时间差（消息多于一条时）。

恢复时会话只要还能被 Durable 打开就显示活跃历史与摘要，不会重新联系模型，也不会执行记录中的旧工具调用。模型选择、会话名称和分支父子关系随会话保存；推理档位、工具授权、权限模式、项目信任、选中的 Skill 和 MCP 配置不保存，下次必须重新提供。即使之前以 Full Access 结束，恢复后也从新进程的启动参数开始，通常为只读，除非再次授权。后台任务的结果条目通过 `Displayed` 会话文档确认已显示，当前历史中旧的 `task_status` 工具结果在投影时省略。聊天开启一个旧会话时使用 `read` 视图；`rill model --session` 使用同一 `find` 和 `run`。聊天还通过 `rename`、`transcript`、`branch`、`compact` 操作完成 `/name`、`/export`、`/fork` 和 `/compact`。

## 4. 运行时重启与并发边界

- **单写者**：运行时启动时通过 `runtime.lock` 排他；第二个运行时进程看到锁被占用就退出，不会并发写同一个 SQLite。所有客户端通过 socket 排队使用同一个 Harness，SQLite 事务保证单次准入、提交和收据原子性。
- **连接断开**：每个连接有自己的 `AbortController`，socket 关闭会中止该连接上的回合或任务启动请求。后台 worker 已经准入后属于运行时，不跟随客户端连接；保存对话的连接断开时，当前原生提交被中止，保留已提交的对话记录。再次启动运行时，`harness.inspect()` 会中止没有新 launch 的原生 `pi.*` 运行，排除未回答的用户输入，并要求下一次显式授权。
- **重启后的对话**：已提交的 assistant 消息、工具结果、压缩摘要和用量都留在 `runtime.sqlite`。没有原地 launch 的原生运行不会自动重试；下一次发送会新建提交。持久化失败不会被忽略：`run()` 抛出的存储或提交错误会交给客户端显示，并提示检查会话和工作区。
- **备份**：数据库可能包含明文对话、工具结果、文件内容、任务目标和 MCP 返回数据。`~/.rill` 应保持 `0700`；停止运行时后再复制 `runtime.sqlite` 及其可能存在的 `-wal`/`-shm` 附属文件。自动启动的运行时不会从环境继承密钥，但客户端会把当前密钥通过本机 socket 发送给同一用户的运行时进程。

## 5. 测试与实验

相关自动测试：

- [packages/agent/test/session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/session.test.ts)（1 个测试）：在 `MemoryStorage` 上直接验证主会话稳定、不同工作区有独立默认会话、`/new` 获得全新会话。
- [packages/agent/test/execute.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/execute.test.ts)（1 个测试）：验证原生生成流式输出，并在 `finish` 事件之前把回复保存进会话。
- [packages/cli/test/chat-commands.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/cli/test/chat-commands.test.ts)：通过真实启动器和脚本化 provider 验证 `/name`/`/rename`、`/trust`、`/reload`、`/fork`/`/clone`、`/tree`、`/compact` 取消与成功、`/export` 拒绝覆盖和私有权限，以及 `/resume` 按名称过滤。
- [packages/cli/test/chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat.test.ts)、[chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-work.test.ts)、[providers.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/providers.test.ts)：通过真实启动器、脚本化网络和 tmux 验证跨进程恢复、模型切换、供应商变更保护、并发客户端、上下文状态恢复、终端模式和密钥存储。
- [packages/cli/test/resources-cli.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/resources-cli.test.ts)：验证 headless 保存会话中的项目指令、Skill、压缩和“长度截断的工具片段不进入下一请求”的回归。
- [packages/cli/test/task.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/task.test.ts) 与 [worker.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/worker.test.ts)：验证共享数据库中任务准入、worker transcript、结果条目和密钥不落盘。

自己实验时，用临时 `HOME` 观察共享数据库和运行时：

```bash
export HOME="$(mktemp -d)"
mkdir "$HOME/work"
cd "$HOME/work"
/path/to/rill-agent/rill model --new-session 'Call echo once with RILL_42. Reply only with DONE.'
/path/to/rill-agent/rill model --list-sessions
/path/to/rill-agent/rill runtime stop
sqlite3 "$HOME/.rill/runtime.sqlite" '.tables'
```

先停止运行时再检查数据库，避免在活跃写入时复制；查看 `conversations`、`entries`、`submissions` 和 `documents` 表中的原生 ID 与 `Location` 记录。

思考题：

1. 为什么 `rill model` 不带会话参数时可以在内存里使用同一个 `openConversations()`，而保存会话和任务必须经过本地运行时？两种路径共享了什么，差别又是什么？
2. `open()` 为什么把根会话绑定给第一个位置、把其他位置放进 `WorkspaceConversations` 文档？如果只按 `cwd` 查询，`/resume` 和 `rill chat` 会在什么情况下串会话？
3. `historicalMessage()` 在发送前改写哪些历史？为什么原始数据库条目仍然保留——这对审计和隐私分别意味着什么？
4. `SummaryUsage` 为什么单独记录摘要调用，而不能只从 assistant 消息重建用量？查看 `view()` 如何把它绑定到最后一次用户条目。
5. `expectedProvider` 检查解决的是什么问题？如果另一个聊天进程把会话模型从 A 供应商换成了 B，当前进程发送时会看到什么，用户应该怎样恢复？
6. 运行时锁、socket 断连中止和 Durable 提交事务各自保护哪一部分？如果客户端在发出 prompt 后立刻拔掉网络（本机 socket 断开），已经提交的哪些内容会保留？

继续阅读：[上下文预算与压缩](./context-compaction.md)、[后台任务、工作线与委派](./background-tasks.md)、[交互式终端 `rill chat`](./interactive-chat.md)、[一次模型请求如何完成](./model-request.md) 和 [Phase 3 第二步日志](../journal/phase-3-step-2.md)。
