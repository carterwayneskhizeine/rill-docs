---
title: 保存的任务与崩溃恢复
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。

`rill model` 和 `rill chat` 记录一次对话，但进程退出后，Rill 无法知道模型的目标是否完成、某个文件写入发生在崩溃之前还是之后，也不知道另一个进程是否同时在继续同一件事。Phase 3 第一步增加了 `rill task`：把目标、工作区和检查条件保存为任务，每次执行记为一次 attempt，在工具真正改变文件前后留下证据，由新进程重新读取文件来判断结果。任务生命周期使用已发布的 `@earendil-works/pi-durable`（下称 Pi Durable），Rill 仍自己负责命令行授权、工作区边界、写入与工具钩子、文件证据、会话修复和取消请求。本页沿着真实代码读任务数据库、单写者锁、Durable 任务状态、写入钩子、崩溃恢复和取消流程；命令用法和状态表见[快速开始](../getting-started.md#保存并继续一个任务rill-task)，测试清单见[如何验证当前实现](../engineering/testing.md)。

## 1. 入口与模块分工

启动器 [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/rill#L12-L15) 把 `task` 子命令交给 [packages/cli/src/task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/task.ts#L42-L164)。它只解析参数、输出 JSON 和决定退出码。真正的任务逻辑分为三个文件，另复用共享的回合、会话和工具钩子：

| 文件 | 职责 |
|---|---|
| [task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L1-L343) | 任务目录与 SQLite 文件权限检查、request ID 去重与发布、Linux `flock` 独占写入、只读快照查看、`inspect()` 状态投影、`.cancel` 请求标记、前台 `runTask()` 等待 Durable 决策并处理 SIGINT。 |
| [task-phase.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L1-L227) | 定义版本化的 `rill.task` 任务与 `rill.evidence` 文档：`start`/`recover` 阶段、`Continue` 信号、`abort` 处理器、续写提示词；在一个 attempt 中调用现有 `executeTurn()`。 |
| [task-evidence.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts#L1-L258) | 输入和证据的 Pi Schema、`TaskStoreError`、工具与写入日记、文件效果比较、`--expect`/`--check` 验证、会话修复结果文本。 |
| [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L221-L314) | 等待旧会话锁、在持有会话锁时修复被中断的回合；普通客户端仍拒绝未收尾的会话。 |
| [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts#L100-L174)、[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L24-L38) | 可选的 `WriteCallHooks` 与 `ToolJournal`：不传时 `rill model` 和 `rill chat` 的行为不变。 |

授权规则没有改变：任务数据库从不授予权限。`run` 和 `resume` 只使用本次命令行给出的 `--workspace`、`--allow-write`、`--allow-bash`、`--trust-project`、`--model`、`--thinking` 和 `--mcp-config`；保存的检查命令也必须在本次用同一个 `--allow-bash` 再次精确授予。`useSavedModel: false` 保证恢复 attempt 不继承链接会话里保存的旧模型。

## 2. 任务数据库与创建、读取

每个任务保存在 `~/.rill/tasks/<12 位十六进制 ID>.sqlite`，目录权限 `0700`，数据库和可能出现的 `-wal`、`-shm`、`-journal` 文件都要求属于当前用户、不是链接、硬链接数为 1、权限不向组和其他用户开放（正常为 `0600`）。[`directory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L19-L30) 先沿父目录找到存在的祖先并拒绝符号链接，再创建目录并检查所有者和权限；[`database()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L32-L46) 检查 ID 格式和同一组文件属性。授权阶段还要求任务目录在本次工作区之外，工作区和任务目录不能互相包含。

一次任务对应一个独立的 Durable `Harness`。Durable 打开一个存储后，调度器可能运行其中所有就绪任务，因此按目标分库可以避免一次前台 `run` 用错误的权限唤醒无关任务。库的根会话只拥有一个版本化的 [`rill.task`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L45-L73)，attempt 历史放在版本化的 [`rill.evidence` 文档](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L29-L35) 中。没有提交 Durable 模型请求，也没有 `pi.generation` 或 `pi.tool` 任务；一次 attempt 直接调用 Rill 的 `executeTurn()`。每个库使用 SQLite WAL 和默认同步级别，事务把任务检查点或终态与证据文档一起提交；已测试的故障是进程死亡，机器断电可能丢掉最近的提交。

任务 ID 和去重由 Rill 自己做。[`createTask()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L192-L226) 在没有显式 `--request-id` 时，对目标、工作区（没有工作区时用创建目录）和检查条件计算 `auto-<sha256 前 32 位>`；数据库名是 `sha256(requestId)` 的前 12 位。创建时先对任务目录加 10 秒 `flock`，如果数据库已存在就比较完整 request ID 和内容：相同内容返回已有任务并标记 `existing: true`，不同内容则拒绝且不改动原文件。发布过程先在 `.create-*` 临时目录中创建并初始化一个闭合的 SQLite 数据库，写入根任务和空证据文档，再用 `rename` 原子移到正式文件名；并发提交相同请求只会发布一个数据库，测试还确认 `tasks` 表只有 `rill.task`、`entries` 表为 0。

读取和列表不执行任务：

- [`readTask()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L132-L142) 把锁探测结果交给 [`inspect()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L91-L130)。`inspect()` 检查只有一个 `rill.task`、没有额外 owner/background 标志、任务版本匹配、输入合法且 request ID 哈希与 ID 一致、证据文档合法、attempt 编号连续，终态 `completed` 还必须对应最后一次 `passed` attempt。
- [`usingHarness()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L72-L89) 在只读查看时先用 SQLite 在线备份接口复制一份一致快照到 `.view-*` 临时目录，再以 `readOnly: true` 打开 Harness。这样查看不会运行工作，也不计入重启次数，还不会触发 SQLite 适配器在只读连接上初始化迁移表。数据库表结构升级只在第一次写入时发生；测试把数据库改成 schema 2 后调用 `readTask()`，文件字节保持不变，随后 `cancelTask()` 才在写入路径上迁移。
- [`listTasks()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L144-L163) 为每个任务返回 `id`、`state`、`created`、`updated`、`goal` 和 attempt 数；读不出的 SQLite 文件标为 `damaged` 并附文件路径和原因。旧开发版本留下的 `.jsonl` 文件标为 `legacy`，只提示用 `b9d5071` 版本查看后归档；当前版本不解释或运行它们，但创建新任务时会读取其首行，拒绝复用已被占用的 request ID。

`show` 的视图由 `inspect()` 从 Durable 状态和证据推导而来：

| `state` | 含义 |
|---|---|
| `pending` | 任务已创建，还没有任何 attempt。 |
| `running` | 最新 attempt 所在任务处于活动状态；只有写进程持有数据库锁时才会显示。 |
| `interrupted` | 没有写进程持锁，最新 attempt 尚未得到终态结果；例如进程退出后还没有明确结果。 |
| `failed`、`unverified`、`unknown` | 最新 attempt 已得出结论但不是成功：检查未通过或回合被拒绝；没有定义检查；存在未接受的不确定文件效果或 MCP 调用。 |
| `complete` | 最后一次 attempt 为 `passed`，且 Durable 终态记录指向该 attempt。 |
| `cancelled` | Durable 终态为 `aborted`。 |
| `faulted` | 任务处于其他 Durable 终态或无法继续执行。 |

视图还会给出未解决的 `remaining` 列表、是否 `cancelled`、`updated` 时间，以及 `durable: { id, version, status, restarts, phase, abortRequested, outcome }`。损坏、版本不兼容或版本字段非法的数据库会被拒绝并保持原字节；`list` 会继续工作并把它标为 `damaged`。

## 3. 单写者、锁与取消

Pi Durable 的存储假定同一时间只有一个写入者，并且不提供跨进程锁。Rill 用 Linux `flock` 补上这一层：

- [`lock()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L48-L70) 用 `O_NOFOLLOW` 打开数据库，把文件描述符传给短命的 `/usr/bin/flock` 进程；成功后保留自己的文件描述符，在每次重要操作前通过 inode 和设备号确认文件没有被替换。写进程从打开可写 Harness 之前一直持有锁直到 Harness 关闭，进程退出（包括 SIGKILL）时由内核释放。被暂停的进程仍然持锁，Rill 不会按时间抢锁。环境需要 Linux 和 util-linux 的 `flock`。
- [`runTask()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L275-L342) 在取得整段锁后才会检查状态、`authorize()`、打开可写 Harness。第二个进程拿不到锁时以退出码 2 报告任务正在另一个进程运行。
- 查看进程先用非阻塞探测区分活写者和退出的写者，再用只读快照读取。它不会修改任务状态，也不会替写者把存储中的 `running` 记录改回待处理。测试暂停写进程（`SIGSTOP`）后确认 `show` 看到 `running`，`resume` 被拒绝，恢复运行后任务正常完成且 `restarts` 仍为 0。

取消使用数据库旁的 `<ID>.sqlite.cancel` 标记，而不是直接改另一个进程的数据库：

1. [`cancelTask()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts#L250-L273) 先以 `wx`、`0600` 创建或确认空标记，然后最多等待 12 秒获取写锁。
2. 如果写者仍在运行，`runTask()` 每 100 ms 检查标记；工具执行前的 `guard()`、`beforeReplace` 和会话写入前检查也会发现它，从而中止回合或拒绝继续修改。写者收到取消后调用 `h.abortTask()` 并等待任务结束。
3. Durable 的 `abort` 处理器把尚未得出结论的 attempt 标为 `cancelled`，把未验证的文件效果和 MCP 调用标为 `unknown`，并提交终态 `aborted`。取消命令拿到锁后会确认终态，删除标记并返回 `cancelled`。
4. 如果 12 秒内写者没有退出（例如被暂停），命令以“Cancellation requested. Check the task after the running process responds.”拒绝，标记保留；下一个取得写锁的进程在开始工作前先处理该标记并取消任务，即使前后两个进程都在处理前退出也不会丢失请求。
5. 取消是终态，之后不能 `resume`。它不能撤销已经完成的文件写入，也不能撤回已经发给 MCP 服务器的请求。

`SIGINT` 只终止当前 attempt：`runTask()` 注册的监听器中止 `AbortController`，它和 Durable 的运行信号合并传给回合；attempt 记录 `interrupted` 后任务进入等待新信号的状态，命令退出 130，之后仍可以 `resume`。

## 4. Durable 任务阶段、证据与写入日记

### 阶段与提交

[`definition()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L45-L73) 只定义两个业务阶段：`start`（第一次 `run`）和 `recover`（恢复）。阶段函数都调用 [`work()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L90-L227)：

- `start` 在没有可恢复证据时进入。它在发出模型请求之前先提交一条新 attempt 和 `checkpoint: { phase: "recover", key }`；如果进程还在这之前退出，重新进入 `start` 不会造成外部效果，因为还没有调用模型或工具。
- 一次 attempt 结束后，如果结果是 `passed`，[`finish()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L101-L110) 提交 `terminal` 结果 `completed`，并把结果指向该 attempt 编号。其他结果都提交 `sleeping` 和新 checkpoint 键，同时登记一个 [`Continue` 信号](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L35) 键。下一次 `resume` 必须提供新的权限，再通过 `h.signal(task.id, Continue, key, true)` 唤醒同一个任务；原本的模型请求和工具不会自动重放，新的 attempt 由 Rill 显式调用。
- 每次 `runtime.commit()` 原子地保存 checkpoint/终态以及与它同时变化的 `EvidenceDoc`。[证据文档](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts#L48-L73) 的 `attempts` 依次保存每次运行；即使 Durable 之后清理活动的 checkpoint，历史仍可供查看和恢复。

Pi Durable 在保存新信号时可能先把旧等待状态重新发布一遍。`runTask()` 不会把任意一次 `sleeping` 发布当成新决定：它记录原来的 checkpoint 键，通过 `observeCommits()` 等待终态或**不同键**的 `sleeping` 状态，然后再读取最终视图。这个顺序来自[事故 009](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/009-durable-resume.md)：如果一看到休眠状态就返回并关闭 Harness，恢复会在尚未完成时结束。

### 证据保存什么

每条 attempt 的证据结构见 [task-evidence.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts#L52-L73)：

| 字段 | 内容 |
|---|---|
| `attempt`、`started` | attempt 编号（从 1 连续增加）和开始时间。 |
| `session` | 链接的 Rill 会话 ID；在会话打开后、第一次模型请求前保存。 |
| `effects` | 每次 `write`/`edit` 的效果：调用 ID、工具、目标路径、临时文件名、目标旧内容哈希或 `"unreadable"`、预期内容哈希、`intent`/`saved` 阶段、判定结果、观察到的哈希、说明和是否被 `--accept-unknown` 接受。 |
| `calls` | `write`/`edit`/`bash`/MCP 调用：调用 ID、工具名、`started`/`ended`、`ok`/`error`、Bash 退出码、MCP 参数指纹、未知结果标记和接受标记。 |
| `turn` | 回合的 `reason`、模型、请求数、工具调用数和用量摘要。 |
| `check` | 逐文件 `--expect` 是否匹配，以及检查命令退出码与是否通过；不保存命令输出。 |
| `outcome`、`reason` |  `interrupted`、`failed`、`unverified`、`unknown`、`passed` 或 `cancelled`，以及可读原因。 |

模型最后说了什么、工具原始参数和输出都不进入任务证据；`guard` 只检查不变量，`journal` 只保存哈希和状态。

### 写入钩子与工具日记

[`writeText()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts#L135-L174) 在创建同目录 `.rill-<uuid>` 临时文件前调用 `intent`，传入预期内容、目标当前内容哈希（不存在为 `null`，读不到为 `"unreadable"`）和临时文件名；替换前调用 `beforeReplace` 再检查取消和锁；回读内容一致后调用 `saved`。[files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts#L60-L120) 把钩子绑定到具体工具调用 ID。

[`journal()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts#L113-L186) 把写入钩子和 `ToolJournal` 绑定到当前 Durable 调用：

- 工具循环 [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L284-L325) 只在整批检查通过、工具执行前调用 `beforeCall`，它可以返回 `block: true` 拒绝调用；`afterCall` 对到达 `tool_execution_end` 的每个调用各运行一次（包括被拒绝和失败的），并在结果送回模型前完成保存。日记保存失败会阻止同批剩余调用并在下一次模型请求前结束回合。
- `beforeCall` 先确认写锁仍有效、任务未取消；存在未完成的 `intent` 效果或未解决的疑问时拒绝继续调用。它记录 `bash` 和 MCP 调用的开始，MCP 调用还会把 `[name, args]` 的哈希作为指纹；之后跨 attempt 的有效记录会拒绝具有相同指纹的已完成 MCP 请求，即使调用 ID 变了。普通读工具和 `skill`、`history` 不记录。
- `intent` 在保存证据后返回，写入钩子失败就阻止写入，磁盘尚未改变。如果前一个 attempt 中已经成功且内容相同的写入再次被请求，或者目标文件在恢复后已经被另一次程序改动，`intent` 直接拒绝，避免重复副作用。
- `saved` 把效果标为 `saved`，用 `compare()` 与预期内容比较并保存。`beforeReplace` 在 `rename` 之前再调用 `guard()`，因此取消请求可以阻止最后一个瞬间的覆盖。
- MCP 调用在结果未知时记为 `unknown`。Rill 不自动重试：后续工具调用被阻止，`unknown` 需要 `--accept-unknown` 才继续。

```mermaid
sequenceDiagram
    participant T as runTurn
    participant J as journal()
    participant W as writeText
    participant D as Durable / SQLite
    T->>J: beforeCall(write, args)
    J->>D: guard() 检查锁与 .cancel，记录路径
    T->>W: execute write
    W->>W: 读取目标哈希
    W->>J: intent(content, previous, temp)
    J->>D: commit 保存 effect(intent)
    W->>W: 写临时文件、检查并发修改
    W->>J: beforeReplace()
    J->>D: guard() 检查锁与 .cancel
    W->>W: rename、回读校验
    W->>J: saved()
    J->>D: commit 保存 effect(saved) 与判定
    T->>J: afterCall(ok)
    J->>D: commit 保存 call(ended)
    T->>T: 工具结果送回模型
```

## 5. 崩溃恢复与结果判定

`recover` 阶段在有旧 attempt 时由 [`work()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L114-L147) 按固定顺序处理：

1. 调用 [`withSessionRepair()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L255-L266) 等待旧会话锁（被 SIGKILL 的锁约 10 秒后过期，每 250 ms 重试，最多约 12 秒；等待期间每次重试前都检查锁和取消标记）。[`checkedHistory(..., interrupted = true)`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L160-L195) 允许未收尾的会话通过修复入口打开，但仍检查文件以换行结束、会话 ID 一致和条目是一条连续历史链；普通客户端的 `openSession()` 仍要求最后一条是 `rill.turn`。
2. 持有会话锁后，如果本次有工作区授权，打开工作区并调用 [`verify()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts#L197-L241)。`clean` 标志为真时先检查并删除由 `intent` 记录登记、内容仍等于预期内容的 `.rill-*` 临时文件，然后运行本次重新授权的 `--check` 命令（Bubblewrap 只读沙箱，30 秒超时）。临时文件只含预期内容，删掉它回到记录描述的状态。
3. 等待锁和检查命令之后，才用同一个只读工作区句柄读取每个发生变化的文件一次，并把观察结果同时用于效果判定、`--expect` 检查和会话修复。顺序来自[事故 008](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/008-task-recovery.md)：等待期间其他程序可能再次修改文件，提前读取会得出过期结论。
4. [`compare()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts#L93-L111) 用三条规则判断：当前字节等于预期内容为 `applied`；当前等于旧内容（或两边都不存在），且效果尚未 `saved`、尚未 `applied`，为 `not-applied`；其余情况为 `unknown`。当前不可读时 `observed` 记为 `null`，不能把两个 `"unreadable"` 当成内容相同；旧内容不可读但当前等于预期内容仍可判为 `applied`。`--expect` 比较当前文件内容的哈希与保存的期望内容。`doubts()` 收集未被接受的 `unknown` 文件效果和 MCP 调用。
5. 会话修复在同一个回调内调用 [`repairInterruptedSession()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L269-L314)：如果最后一条已经是 `rill.turn` 就不动；否则给每个还没有结果的工具调用补一条 `toolResult`（文本来自 [`repairResults()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts#L243-L258)，写入结果来自刚读取的文件，MCP 未知结果提示不要重复），用上下文编辑排除没有得到任何回复的用户消息，再追加一条 `reason: "error"`、`interrupted: true` 的回合结果。会话修复失败时任务证据不会提交。
6. 结果处理：如果存在未接受疑问，把旧 attempt 记为 `unknown`（仍然保持休眠，退出 1）；只有本次带 `--accept-unknown` 时，才把对应的 `unknown` 项标为 `accepted` 并允许继续。否则如果检查通过且旧 attempt 没有结果或为 `interrupted`，记 `passed`、原因 `verified after the process exited`，直接提交完成，不联系模型。其他情况在没有结果时记 `interrupted`。
7. 需要新 attempt 时，只有记录了会话 ID 且会话文件真实存在时才继续旧会话，否则开新会话。新 attempt 先提交编号和检查点再构造写入钩子、打开工作区并调用 `executeTurn()`。回合结束、错误或拒绝时保存结果。[`prompt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts#L75-L88) 重复目标，列出每次旧 attempt 的结果和文件效果，说明 Rill 会检查哪些内容、会运行什么命令，并要求模型先检查当前文件、不要重复已完成动作。

工作区打开时使用本次授权；旧会话只提供历史，不提供写入权限、命令授权、MCP 配置或模型。

### 结果如何决定

正常回合结束后的判定顺序在 `work()` 中固化：

1. 存在未接受的 `unknown` 效果或调用 → `unknown`，列出原因；
2. 回合被整批拒绝（`isBatchRefusal()`）或返回拒绝结果 → `failed`；
3. 任务没有定义 `--expect` 或 `--check` → `unverified`；
4. 否则检查全部通过为 `passed`，否则为 `failed`。

模型文本从不参与判定。某个工具失败后模型读到错误并改对文件，只要检查通过，attempt 仍为 `passed`。如果回合被 Ctrl+C 或取消中止，先进入取消/中断分支，不会提交 `passed`。

退出码：`run`/`resume` 成功完成是 0；`failed`、`unverified`、`unknown` 或无法读取任务数据库是 1；参数错误、缺少授权、目录不匹配、任务正在运行或已终态等未启动 attempt 的情况是 2；取消或被 Ctrl+C 中断是 130。

## 6. 测试与实验

任务相关的自动测试有两组，都包含在 `npm test` 中：

- [packages/agent/test/durable.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/durable.test.ts)：进程内直接调用任务 API，使用临时 `HOME`，不联系模型。验证并发相同提交只发布一个任务且没有模型条目，schema 2 数据库只在第一次写入时迁移且查看不改字节，较新 schema、失败迁移、非法输入、非法检查点和缺失记录都阻止执行并保持原字节，旧 `.jsonl` 只保留 request ID，目录和数据库要求私有权限与非链接，未完成 SQLite 事务不发布部分更新，以及新调用 ID 不能重复相同成功 MCP 操作。
- [packages/cli/test/task.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/task.test.ts)：启动真实 `./rill task`，通过 [task-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/task-fetch.ts) 预加载和 [task-provider.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/task-provider.ts) 注入脚本化模型；预加载能在 rename 前后、`saved` 记录后或等待会话锁时发信号。覆盖创建/列表/查看跨进程一致、request ID 去重与冲突拒绝、参数限制、`run`/`resume` 状态约束、运行中互斥、取消（包括挂起进程与两次进程都退出后的标记）、各崩溃点的 SIGKILL、恢复时外部修改文件、并发 `resume`、不可读文件六种比较、权限与模型不继承、会话文件尚未写出时开新会话、MCP 中断/超时、检查命令在恢复时重跑以及接受 `unknown` 后才继续。测试还验证挂起写者仍持锁且查看者不能恢复任务。
- 需要 `OPENCODE_GO_API_KEY` 的 [packages/cli/test/task.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/task.live.ts) 用 `opencode-go/deepseek-v4.1-flash` 完成一次三行文件任务，并独立读取结果文件；它不包含在离线测试中。

自己验证的步骤见[快速开始](../getting-started.md#保存并继续一个任务rill-task)。可以观察 `~/.rill/tasks/ID.sqlite` 的 SQLite 结构、`rill task show ID` 输出中的 `durable` 与 `attempts`，以及 `~/.rill/sessions` 中对应的会话文件来对照本页。

思考题：

1. 为什么每个保存任务要单独使用一个 SQLite 数据库，而不是把多个任务放进同一个 Durable Harness？Durable 调度器对就绪任务的处理方式与命令行授权之间有什么冲突？
2. 为什么写者用 `flock` 而不是在 SQLite 里记录 owner PID 并在超时后接管？进程被 `SIGSTOP` 暂停和进程被 `SIGKILL` 杀掉时，这两种方案分别会发生什么？
3. 只读查看为什么先复制备份再打开 Harness？如果不这样做，打开一个旧 schema 的数据库会改掉哪些你原本只想查看的字节？
4. 为什么恢复时要在等待会话锁和运行检查命令之后才读取文件证据（见事故 008）？如果把读取提前，哪些情况下会给出错误结论？
5. `resume` 调用 `h.signal()` 后为什么不能一看到 `sleeping` 就结束等待（见事故 009）？新的等待条件是什么？
6. 为什么 `write`/`edit` 需要 `intent`、`beforeReplace` 和 `saved` 三个点，而 Bash 只在结束时记录？如果 Bash 也能修改工作区，这个假设还成立吗？
7. 任务证据中不保存模型文本、工具原始参数和命令输出，这对隐私和判定分别有什么好处？MCP 参数指纹又解决了什么问题？
8. 取消为什么使用独立标记文件而不是等待写者自己轮询数据库？如果取消命令在拿到写锁之前退出，标记由谁处理？

继续阅读：[快速开始](../getting-started.md)、[Phase 3 第一步日志](../journal/phase-3-step-1.md)、[Pi Durable 调研](../references/pi-ecosystem.md)、[工具循环如何工作](./tool-loop.md)、[会话保存与恢复](./saved-sessions.md) 和 [工作区工具与权限隔离](./workspace-tools.md)。
