---
title: 保存的任务与崩溃恢复
---

源码基线：[`b67370d`](https://github.com/carterwayneskhizeine/rill-agent/tree/b67370d25725dce76c585180d86fcb83f6812efe)。

`rill model` 和 `rill chat` 记录一次对话，但进程退出后，Rill 仍需要知道模型的目标是否完成、某个文件写入发生在崩溃之前还是之后，以及恢复时该不该再联系模型。保存任务把目标、工作区、检查条件、模型选择和工作证据放进共享的 Pi Durable SQLite 数据库（`~/.rill/runtime.sqlite`），每次执行记为一次 attempt；Rill 在工具真正改变文件前后留下证据，并在新的 launch 中重新读取文件来判断结果。本页沿当前 `rill task` 的路径读到任务准入、Durable 阶段、写入与 Bash/MCP 日记、恢复判定和取消；后台 worker、工作线、并发队列和结果交付见[后台任务、工作线与委派](./background-tasks.md)，命令用法见[快速开始](../getting-started.md#保存并继续一个任务rill-task)，测试清单见[如何验证当前实现](../engineering/testing.md)。

## 1. 入口与模块分工

启动器 [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/rill#L19-L25) 把 `task` 子命令交给 [packages/cli/src/task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/task.ts#L64-L207)。它解析参数、通过 `runtime-client.ts` 调用运行时操作、输出 JSON 和模型文本，并决定退出码。真正的逻辑分为几块：

| 文件 | 职责 |
|---|---|
| [task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task.ts#L24-L139) | `createTask()` 在源会话事务中创建任务/工作线子任务、worker conversation 和被动准入收据；`inspect()` 推导包含 `queued`/`waiting` 的状态视图；`startTask()` 校验授权、从内存 `launches` 取本轮能力并用 `Continue` 信号唤醒任务；`cancelTask()`、`runTask()`、`dispatchTask()`、`resumeWorker()`、`workerStatus()`、`currentResult()`、`activity()`、`acknowledge()` 和 `coordination()`。 |
| [task-phase.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-phase.ts#L43-L139) | `rill.task` v1 定义：`start`/`recover` 阶段、会话文档族 `EvidenceDoc`、`Continue` 信号、取消处理器、attempt 提示词，以及通过 `conversations.run()` 执行 attempt、提交结果；后台 worker 的两槽并发队列和 `queued` 标记也在这里。 |
| [task-evidence.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-evidence.ts#L1-L261) | 输入与证据 Schema（含 `workline` 和 `readOnly`）、`TaskStoreError`、写入和工具日记、文件效果比较、`--expect`/`--check` 验证、未知结果判断和 Bash 指纹去重。 |
| [task-results.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-results.ts#L1-L66) | 后台任务的有界结果（含 `workline`）、源会话被动收据、按当前 attempt 过滤的报告读取和 `Displayed` 已显示游标；前台成功任务也写一条结果条目。 |
| [workline.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/workline.ts#L1-L33) | `Workline` 父任务：用 `ownedTasks()` 和 `allSettled` 等待同组子任务；`worklineOwner()` 按会话和工作线名字复用或创建父任务。 |
| [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts) 的 `WriteCallHooks`、[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/turn.ts#L14-L24) 的 `ToolJournal` | 普通工具上的可选观测点：不传时普通回合行为不变；任务使用它们把写入和调用意图、结果提交到证据。 |
| [conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) | 每次 attempt 复用同一对话适配器；任务向它传入 `journal`、`hooks`、稳定 `requestId`、预授权工作区、权限模式（如有）和明文密钥。 |
| [runtime-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-server.ts#L7-L62) | 打开共享数据库、安装 `rill-tasks` extension、恢复时中止失去 launch 的原生 `pi.*` 运行，并把 `runTask`/`cancelTask`/`createTask` 等操作暴露给 socket 客户端。 |
| [archive.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/archive.ts#L1-L44) | 识别旧 `.jsonl`/`.sqlite` 任务为 `legacy`，保留其 request ID，拒绝新任务复用。 |

任务数据库和完成结果都不授予权限。`rill task run` / `resume` 继续使用本次命令行给出的 `--workspace`、`--allow-write`、`--allow-bash`、`--trust-project`、`--model`、`--thinking` 和 `--mcp-config`，并把这些值作为 `TaskGrants` 留在运行时进程内存里；从聊天委派的 worker 额外继承派发时的 `permissionMode`，`readOnly` 在每次启动时强制为只读模式，具体规则见[后台任务、工作线与委派](./background-tasks.md)。保存的检查命令必须在本次用同一个 `--allow-bash` 再次精确授予。`conversations.run()` 在任务调用中设置了 `extra`，所以不会继承会话里保存的模型；前台 attempt 使用本次命令行模型设置。

## 2. 任务记录、准入与视图

任务和对话共用 `~/.rill/runtime.sqlite`，由运行时进程中的唯一可写 `Harness` 管理。数据库目录和文件要求属于当前用户、不是链接、硬链接数为 1、权限不对组和其他用户开放；运行时通过 `runtime.lock` 的 `flock` 保证只有一个进程写入。

[`createTask()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task.ts#L54-L62) 在源会话（前台任务没有指定源时是根会话）的同一个 SQLite 事务里完成准入：

1. 如果没有显式 `--request-id`，对目标、工作区（没有工作区时用 `cwd`）、检查条件、`workline` 和 `readOnly` 计算 `auto-<sha256 前 32 位>`。`validateInput()` 要求目标非空且最多 32 KiB，request ID 是 1–128 个可打印 ASCII 非空白字符，`workline`（如果提供）是 1–80 字符且没有首尾空白或控制字符，`expect` 最多 16 项、每项内容最多 64 KiB 且路径是工作区相对路径，`command` 非空且最多 1,024 字符；检查条件必须有工作区。`--workline` 只用于后台 `dispatch`/`list`/`wait`，前台任务不接受它。
2. 用 `requestId` 作为源会话的 request key（前台为 `rill.task:<requestId>`，后台 worker 为 `rill.worker:<requestId>`）调用 `tx.submissionByRequest()`。已有准入收据时读取 `rill.task-admission` 条目指向的任务，比较目标、工作区、`workline`、`readOnly`、目录和检查条件：相同则返回原任务和 `created: false`，不同则拒绝且不改动任何记录。
3. 新建一个 `rill.task` 任务：没有 `workline` 的前台任务归属 `ownership: { kind: "conversation" }` 且 `background: true`，后台 worker 由任务归属或工作线父任务持有；有 `workline` 的后台任务在 `worklineOwner()` 找到或创建的 `rill.workline` 父任务下以 `ownership: { kind: "task", taskId: parent }` 创建。在同一个事务里创建一个归属该任务的独立 conversation 并写入 `Location`（角色 `worker`），创建 `EvidenceDoc` 并记录 `conversation` 为该 worker ID；然后向源会话追加 `rill.task-admission` 条目，并创建一条 `type: "write"`、状态 `done` 的被动 submission 收据。没有模型输入，也不会启动模型运行。
4. 创建前会调用 `rejectArchivedRequest()`：旧目录 `~/.rill/tasks` 中 12 位十六进制命名的 `.sqlite`/`.jsonl` 仍被保留；SQLite 任务只比较哈希后的 ID，旧 JSONL 还会读取首部确认 request ID。冲突时拒绝新任务。

查看和列表不会执行任务：

- [`inspect()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task.ts#L31-L73) 先拒绝旧 12 位十六进制 ID，再要求当前任务 ID 是正的 safe integer。读取 Durable 任务记录和按原生任务 ID 索引的 `EvidenceDoc` 快照，检查任务版本、输入 Schema、证据中存在用户 conversation ID、attempt 编号连续；终态 `completed` 必须对应最后一次 `passed` attempt。`EvidenceDoc` 是会话作用域的文档族，因为 Durable 会在任务终态结算时回收 task 作用域文档（[事故 010](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/010-shared-task-evidence.md)）。
- [`listTasks()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task.ts#L76-L93) 按 `rill.task` kind 分页扫描任务；没有指定源会话时列出全部任务，并把 `archivedTasks()` 的旧记录附在末尾；指定源会话时只返回属于该会话的后台 worker 任务。读取失败的条目报告 `damaged` 和原因，其他任务继续返回。
- `readTask()` 返回本次快照。实时运行状态需要内存 `launches` 或运行时进程的判断，因此它是一个快照，而不是跨进程的强制状态。

`state` 的推导顺序是：

| `state` | 条件 |
|---|---|
| `complete` | Durable 任务终态为 `terminal` 且 outcome 为 `completed`，对应最后一次 `passed` attempt。 |
| `cancelled` | Durable 终态为 `aborted`。 |
| `faulted` | 其他 Durable 终态。 |
| `queued` | 非终态后台 worker 已获得 launch，但正在等待运行时最多两个后台 worker 的执行槽位。 |
| `running` | 非终态，且任务当前在运行的 `launches` 表中持有一次 attempt（`queued` 为假）。 |
| `waiting` | 非终态且 `EvidenceDoc.waiting` 有说明，例如等待供应商密钥或 MCP 配置。 |
| `pending` | 非终态，还没有任何 attempt。 |
| `interrupted`、`failed`、`unverified`、`unknown`、`passed` | 非终态且有 attempt 时取最后一次 attempt 的 `outcome`，没有则记为 `interrupted`。`passed` 尚未变为终态的窗口极短，主要用于读写之间的过渡。 |

视图还包含任务输入（含 `workline`、`readOnly`）、`attempts`、`remaining`、`worker` 模型选择、`origin` 源会话 ID、`cancelled`、`conversation`（worker conversation ID）、`updated`，以及 `durable: { id, owner, version, status, restarts, phase, abortRequested, outcome }`。`durable.owner` 是工作线父任务 ID（独立任务没有或为空）。`remaining` 汇总 `waiting` 原因、未接受的未知效果/调用、不匹配的 `--expect` 和失败的 `--check`。`evidence.waiting` 是在缺少 API 密钥或 MCP 配置时由阶段写入的说明，例如 `Supply DEEPSEEK_API_KEY or use /login, then resume the task.`；存在该说明且任务非终态时，视图 `state` 显示为 `waiting`。

## 3. 阶段、启动与取消

[`definition()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-phase.ts#L54-L62) 定义一个带 `start` 和 `recover` 两个阶段的 `rill.task` v1。两个阶段其实是同一个 `run` 函数：它读取证据中的 conversation ID 和当前内存 `launches` 中的 launch：

- **没有 launch 时**（例如运行时重启后 Durable 恢复了阶段，或只有另一个进程打开调度器），阶段不碰模型和工具，提交 `sleeping`、一个同一阶段的新随机 `checkpoint.key` 和一个 `Continue` 信号键，然后退出。启动调度器本身绝不会恢复客户端的授权。
- **有 launch 时**调用 [`work()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-phase.ts#L62-L139)，验证旧证据、运行需要检查的命令、构造提示词、调用 `conversations.run()`，最后提交 outcome 和结果。

[`startTask()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task.ts#L62-L99) 是前台与后台共用的启动入口：

1. 检查任务是否已在 `starting` 或 `launches` 中、是否已经终态；有工作区或文件效果的任务必须再次给出 `--workspace`，而且必须是真实路径且等于创建时的路径；保存的 `--check` 命令必须在本次 `commands` 中；`pending` 只接受 `run`，已有 attempt 只接受 `resume`（后台待启动 worker 也接受 `resume`）。
2. 调用 `harness.resume()` 并等待任务第一次停到 `sleeping` 或终态，确保阶段已经运行并保存检查点。
3. 对后台 worker 读取保存的模型与推理档位：命令行 `--model` 覆盖模型，`--thinking` 仅在同一个模型时覆盖；选择变化会写回 `EvidenceDoc.worker`。`readOnly` worker 在这里被强制清空 `write`、`commands` 和 MCP 配置并设置 `permissionMode: "read-only"`，恢复时再次传入写权限、MCP 或更宽的聊天模式也不会生效。缺少 `--mcp-config` 时尝试从当前命令行读取配置；worker 的 `maxCalls` 默认是 24。是否需要排队由任务阶段在运行时全局的两槽并发队列中决定。
4. 把本轮 `launch` 存进内存 `launches`，用当前 checkpoint 的 `key` 调用 `harness.signal(task.id, Continue, key, true)`，然后等待任务进入终态或提交**不同 key 的** `sleeping`。Pi Durable 保存新信号时可能重新发布旧的等待状态，等待条件因此比较 key，而不是只看 `sleeping`（[事故 009](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/009-durable-resume.md)）。
5. `finally` 从 `launches` 删除任务；任务失败、进程重启或取消后都必须重新授权。

前台 `runTask()` 在 `done` 结束后读取最新视图并返回报告；后台 `dispatchTask()` 和 `resumeWorker()` 在信号送达后立即返回 `{ id, state }`。

### 取消与 Ctrl+C

- **永久取消**：[`cancelTask()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task.ts#L133-L164) 调用 `harness.abortTask(task.id)` 并等待任务到达终态，再确认视图是 `cancelled`。Durable 的 `abort` 处理器在事务中把尚未得出结论的最后一次 attempt 标为 `cancelled`，把所有未定效果标为 `unknown`，用 `markUnfinishedCalls()` 把已经开始的 Bash/MCP 调用标为 `unknown`；如果任务属于后台 worker，还向源会话写入一条 `cancelled` 结果收据，并清空报告里的 `answer`，避免重复显示旧回答（[事故 014](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/014-worker-reports.md)）。取消 queued worker 会在它打开工作区或请求模型之前移出队列。取消后不能再 `resume`，也不能撤销已完成写入或撤回已发给 MCP 的请求。
- **中断当前 attempt**：`rill task run`/`resume` 的前台客户端在 `SIGINT`/`SIGTERM` 时中止自己的 `AbortController`，`runtime-client.ts` 向 socket 写入 `cancel` 行，运行时中止该连接的 `AbortController`，其信号作为 `launch.interrupt` 与 Durable 的运行信号合并。`work()` 捕获中断后把 attempt 记为 `interrupted`（若有未知效果则保持 `unknown`），任务休眠在 `recover` 阶段等待新的 `resume`；客户端退出码为 130。`rill task cancel` 与 Ctrl+C 的区别正是终态与可恢复。

## 4. Durable 阶段、证据与日记

### attempt 流程与提交

一次满足 launch 的 `work()` 执行顺序：

1. **处理旧 attempt。** 如果存在旧 attempt，使用本次工作区授权里的文件句柄运行 [`verify()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-evidence.ts#L221-L261)，判定旧文件效果并运行本次重新授权的 `--check` / `--expect`。然后按结果决定：
   - 存在未接受的未知效果/调用，或旧 attempt 已是 `unknown`：记为 `unknown`，保存原因；没有 `--accept-unknown` 时直接休眠等待，不领取新 attempt；有 `--accept-unknown` 时把对应项标为 `accepted` 后继续。
   - 检查全部通过，且旧 attempt 没有 outcome 或为 `interrupted`：记为 `passed`，原因 `Verified after the interruption.`，直接提交 `completed` 终态，不联系模型。
   - 其他情况：没有 outcome 时记为 `interrupted`，原因说明检查未通过，然后进入新 attempt。
2. **准备新 attempt 的权限。** 后台 worker 若缺少本轮供应商密钥，或此前已记录过 MCP 调用而后台启动没有带上 MCP 配置，会写入 `waiting` 原因并休眠，等用户显式 `resume`；它不会从数据库恢复密钥或 MCP 授权。前台任务使用本次命令行已经解析出的密钥与 MCP 配置。
3. **先提交再调用模型。** 在一个 `runtime.commit()` 中清除 `waiting`，记录旧 attempt（如果有），写入编号为 `prior.length + 1` 的新 attempt（只有编号、时间、空 `effects`/`calls`、会话 ID），并把任务状态设为 `running`。此后的每个外部效果和调用结果都通过同一个 `runtime.commit()` 写入 `EvidenceDoc`；提交失败会阻止工具继续。
4. **调用共享对话适配器。** 用 `journal()` 生成的 `hooks` 和 `tools` 准备带钩子的工作区，调用 `conversations.run(conversation, ..., { journal: tools, hooks, requestId: "rill.attempt:<task>:<attempt>", access, apiKey })`。提示词由 [`prompt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-phase.ts#L133-L165) 组合：任务目标、前台/worker 说明、每次旧 attempt 的 outcome、原因和每个文件效果、要求先检查当前文件且不要重复已完成动作，以及定义了什么检查或要求模型说明如何验证。worker 的最终回复文本会从 `reply_end` 截取、替换已知密钥为 `[hidden]`，并最多保存 4,000 字符到 `attempt.answer`。
5. **保存并独立验证。** 回合结束或报错后保存 attempt 的 `turn` 用量摘要和 `answer`，用同一个工作区句柄重新运行 `verify(..., clean = false)`，结论顺序是：存在未接受的未知效果/调用 → `unknown`；回合被拒绝、worker 回合没有正常 `stop` 且检查未通过，或错误是 `Call limit reached.` / `Repeated tool request.` / `Repeated tool call ID.` → `failed`；没有定义检查 → `unverified`；否则检查全通过为 `passed`，否则 `failed`。模型文本从不参与判定。
6. **原子提交结果。** [`finish()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-phase.ts#L166-L205) 在同一个事务里：后台 worker 调用 `deliverResult()` 向源会话 `admit()` 一条 `rill.task-result` 被动条目；前台 `passed` 任务向源会话写入 `rill.result:<task>` 结果条目；清除 `waiting`；记录 attempt。`passed` 时提交 `{ status: "terminal", outcome: { status: "completed", result: attempt } }`，其他情况提交 `sleeping`、新的 `recover` checkpoint key 和 `Continue` 信号键。结果和证据要么一起出现，要么都不出现。

### 证据保存什么

每条 attempt 的结构在 [task-evidence.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-evidence.ts#L65-L75)：

| 字段 | 内容 |
|---|---|
| `attempt`、`started` | 从 1 连续递增的 attempt 编号和开始时间。 |
| `session` | worker conversation 的数值 ID。 |
| `effects` | 每次 `write`/`edit` 的效果：调用 ID、工具、目标路径、临时文件名、旧内容哈希或 `"unreadable"`、预期内容哈希、`phase`（`intent` 或 `saved`）、判定结果、观察到的哈希、说明和是否被 `--accept-unknown` 接受。 |
| `calls` | `write`/`edit`/`bash`/MCP 调用：调用 ID、工具名、`started`/`ended`、`ok`/`error`、退出码、Bash 命令或 MCP `[name, args]` 的 SHA-256 指纹、未知结果标记和接受标记。 |
| `turn` | 回合的 `reason`、模型、模型请求数、工具调用数、输入/输出/缓存 token 和耗时。 |
| `check` | 每个 `--expect` 文件是否匹配，以及检查命令的退出码与是否通过；不保存命令输出。 |
| `outcome`、`reason` | `interrupted`、`failed`、`unverified`、`unknown`、`passed` 或 `cancelled`，以及可读原因。 |
| `answer` | 仅后台 worker：有界最终回复，已遮住本轮已知密钥；永久取消时清空。 |

模型原始文本、工具参数和命令输出不进入任务证据。`guard` 只检查不变量，`journal` 只保存哈希和状态。

### 写入钩子与工具日记

[`writeText()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts) 在创建同目录 `.rill-<uuid>` 临时文件前调用 `intent`，传入预期内容、目标当前内容哈希（不存在为 `null`，读不到为 `"unreadable"`）和临时文件名；替换前调用 `beforeReplace` 再检查信号和状态；回读内容一致后调用 `saved`。[files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/files.ts) 把钩子绑定到具体工具调用 ID。

[`journal()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-evidence.ts#L120-L193) 把写入钩子和 `ToolJournal` 绑定到当前 attempt，并在每次改变前调用 `save()` 提交证据：

- `WriteHooks.forCall(id)` 在首次 `intent` 时创建 effect：先检查前一个未接受的、针对同一路径的效果。如果它已经成功写入且内容与本次相同，并且当前文件也已经是预期内容，拒绝重复写入；如果当前文件不等于上次观察值，拒绝并提示恢复后目标已被修改。`beforeReplace` 直接调用 `guard()`。`saved` 把 phase 设为 `saved`，用 `compare()` 判定并把该路径从 `previousWrites` 删除。
- `ToolJournal.beforeCall` 先 `guard()`；如果本 attempt 存在尚未完成的 `intent` 效果或有未解决的疑问，返回 `{ block: true }` 拒绝继续调用。对 `write`/`edit` 记录待写入路径；对 `mcp__*` 和 `bash` 生成指纹，检查此前 attempt 中是否有成功且相同指纹的已完成调用，有则阻止。然后记录 `calls` 的 `started`；Bash/MCP 立即 `save()`，所以进程在工具执行途中退出也能看到“开始过”。`afterCall` 标记 `ended`、`ok`/`error` 和退出码；MCP 结果未知，或 Bash 没有退出码且不是被拒绝（即 shell 结果丢失）时记 `outcome: "unknown"`。
- 批处理日记不记录普通读工具和 `skill`、`history`。Bash 在派发前已有持久意图和指纹（[事故 011](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/011-task-shell-intent.md)），因此中断命令在恢复时是未知而不是可重放。

```mermaid
sequenceDiagram
    participant T as Durable 工具执行
    participant J as journal()
    participant W as writeText
    participant D as EvidenceDoc
    T->>J: beforeCall(write, args)
    J->>D: save(call started, 待写路径)
    T->>W: execute write
    W->>W: 读取目标哈希
    W->>J: intent(content, previous, temp)
    J->>D: save(effect phase=intent)
    W->>W: 写临时文件、检查并发修改
    W->>J: beforeReplace()
    W->>W: 检查取消信号后 rename、回读校验
    W->>J: saved()
    J->>D: save(effect phase=saved, outcome)
    T->>J: afterCall(ok)
    J->>D: save(call ended, status=ok)
    T->>T: Durable 把结果配对回模型
```

## 5. 恢复与结果判定

[`verify()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-evidence.ts#L221-L261) 是所有恢复结论的唯一入口：

1. 调用 `markUnfinishedCalls()`：任何仍为 `started` 的 Bash 或 MCP 调用都记为 `unknown`。
2. 如果任务没有工作区，也没有文件效果或检查，返回 `false`；如果存在检查或效果却拿不到工作区句柄，抛出 `File verification requires the workspace.`。
3. 当调用方给出 `clean = true`（恢复旧 attempt 且本次有写入授权），对每个 phase 为 `intent` 的效果，在目标同目录尝试打开记录的临时文件；如果它仍是普通单链接文件且内容哈希等于预期内容，就删除它。这回到记录描述的“写入前”状态，临时文件本身只包含预期内容；失败则忽略。没有写入授权时不做清理。
4. 如果保存了 `--check` 命令，通过 `createBashTool(root, [command])` 以精确命令授权在宿主机上运行（从工作区目录起步），超时 30 秒；只记录退出码和是否为零。命令必须可安全重复；命令失败或异常时不一定记录为 `passed`。
5. **在检查命令之后**才读取文件：对每个变化的路径和每个 `--expect` 路径，各用固定工作区句柄观察一次，同时用于效果比较、期望内容比较和后续判断。读取期间若外部程序再修改文件，结论只描述读到的字节。
6. [`compare()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-evidence.ts#L98-L117) 有三条规则：当前内容等于预期哈希 → `applied`；当前不等于 `"unreadable"`，等于旧哈希或两边都为 `null`，且 phase 不是 `saved`、outcome 也不是 `applied` → `not-applied`；其余 → `unknown`。当前不可读时 `observed` 记为 `null`，不能把两个 `"unreadable"` 当成相等；旧内容不可读但当前等于预期内容仍可判为 `applied`。`--expect` 比较当前文件哈希与保存的期望内容。
7. [`doubts()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/task-evidence.ts#L210-L217) 收集未被接受的 `unknown` 效果和调用，作为 `remaining` 的文本。

旧 attempt 已经 `saved` 的文件如果之后又变化，会判为 `unknown`（`The verified file changed or disappeared after the write.`），不会因为符合旧内容而倒退成 `not-applied`。检查通过只证明当前内容满足检查；已完成的写入后面再被改掉不等于任务仍可靠。后台任务的结果读取还会用当前任务状态、worker conversation 和 attempt 数量过滤旧报告，聊天通知通过 `Displayed` 游标确认显示，详见[后台任务、工作线与委派](./background-tasks.md)。

工作区始终按本次 launch 的授权和权限模式重新打开，旧会话只提供历史和 worker 身份，不提供写入、命令、MCP 或模型权限。

### 退出码

- `run` / `resume`：任务到达 `complete` 为 0；`failed`、`unverified`、`unknown` 或无法读取任务为 1；参数错误、缺少授权、工作区不匹配、任务运行中或终态等未启动情况为 2；永久取消或被 Ctrl+C 中断为 130。
- `dispatch`、后台 `resume`：启动请求被接受就返回 0，并在 stdout 输出 `{ id, state }`；`show` 或 `list` 用来查看后续结果。
- 前台 `run` / `resume` 把模型文本写 stdout，最后一行 stderr 是包含 `id`、`attempt`、`state`、`outcome`、`reason`、`check`、`turn`、`session` 的 JSON。
- `list --workline NAME` 和 `wait ID...` / `wait --workline NAME` 是后台工作线查询与等待操作，成功返回 JSON 数组后退出 0；状态在返回行中判断，不表示全部成功。

## 6. 测试与实验

保存任务和后台工作的自动测试都在 `npm test` 中：

- [packages/agent/test/durable.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/durable.test.ts)（4 个测试）：并发准入相同 request ID 只创建一个任务和一个独立 worker conversation；旧 `.jsonl`/`.sqlite` 任务保留原字节并阻止重复准入；新调用 ID 不能重复上次成功的 MCP 操作；被中断的 Bash 调用保持未知，而且即使换了调用 ID、改了超时，新 attempt 也不能再运行同一授权命令。
- [packages/cli/test/task.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/task.test.ts)：通过真实 `./rill task`、脚本化 provider 和临时 HOME 验证共享数据库中的准入、worker transcript 和一条已验证收据；运行时在 rename 后立刻崩溃时，未改变的目标可由恢复直接确认完成，外部改过的目标保持 `unknown` 且保留外部修改；独立客户端可以查看并永久取消活动任务。
- [packages/cli/test/worker.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/worker.test.ts) 的 12 个测试覆盖后台委派、工作线、并发队列、只读限制、取消隔离、授权继承、MCP 未知结果和聊天确认，详见[后台任务、工作线与委派](./background-tasks.md)。
- 需要 `OPENCODE_GO_API_KEY` 的 [packages/cli/test/task.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/task.live.ts) 不在离线测试中自动运行。

自己验证时，用[快速开始](../getting-started.md#保存并继续一个任务rill-task)的临时 HOME 创建并运行任务，观察 `rill task show ID` 的 `attempts`、`durable` 与 `conversation`，并用 SQLite 只读查看 `~/.rill/runtime.sqlite` 中的 `tasks`、`documents`、`submissions` 和 `entries` 表。操作前先 `./rill runtime stop` 或复制一致的数据库及其 `-wal`/`-shm` 附属文件。

思考题：

1. 为什么 `createTask()` 把任务、worker conversation、证据文档和被动准入收据放进同一个 SQLite 事务？如果分几次提交，进程在中间退出会留下什么无法解释的状态？
2. `EvidenceDoc` 为什么是会话作用域文档族，而不是 task 作用域的普通文档？查看一下 Durable 终态结算时回收了哪些文档，以及事故 010 怎样暴露了这个问题。
3. `startTask()` 为什么要在 `signal()` 之后等待“不同 key 的 sleeping 或 terminal”，而不是看到 `sleeping` 就返回？如果改为只看状态，重启后的恢复会怎样提前结束？
4. 旧 attempt 恢复时，`verify()` 为什么先清理仍然等于预期内容的临时文件、再运行检查命令，最后才观察目标文件？顺序改变会带来哪些错误的 `applied`/`not-applied` 结论？
5. Bash 调用为什么必须像写文件一样在派发前提交意图和命令指纹？MCP 调用和 Bash 调用之外，还有什么外部工具可能产生类似的副作用？
6. `--accept-unknown` 只是把已记录项标为 `accepted`，并不重新执行它们。这样做的安全边界是什么？它能否证明外部操作没有发生过？
7. 永久 `cancel` 和前台 Ctrl+C 都会停止生成，但它们的状态和证据有什么不同？为什么前者不能再 `resume`？
8. 前台任务和后台 worker 使用同一套任务与证据阶段，却在不同位置交付结果。对照 `finish()` 看看哪些部分共享、哪些由 `worker` 标志区分。

继续阅读：[后台任务、工作线与委派](./background-tasks.md)、[权限模式与审批](./permissions.md)、[快速开始](../getting-started.md)、[Phase 3 第三步日志](../journal/phase-3-step-3.md)、[Pi 生态调研](../references/pi-ecosystem.md)、[工作区工具与权限隔离](./workspace-tools.md) 和 [会话保存与恢复](./saved-sessions.md)。
