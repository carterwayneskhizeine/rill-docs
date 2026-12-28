---
title: 保存的任务与崩溃恢复
---

源码基线：[`b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/tree/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2)。

`rill model` 和 `rill chat` 记录一次对话，但进程退出后，Rill 无法知道模型的目标是否完成、某个文件写入到底发生在崩溃之前还是之后，也不知道另一个进程是否同时在继续同一件事。Phase 3 第一步增加了 `rill task`：把目标、工作区和检查条件保存为任务，每次执行记为一次 attempt，在工具真正改变文件前后写记录，并由新进程在恢复时读取文件本身来判断结果。本页沿着真实代码读任务的记录格式、写入钩子、所有权检查、崩溃恢复、会话修复和取消流程；命令用法和状态表见[快速开始](../getting-started.md#保存并继续一个任务rill-task)，测试清单见[如何验证当前实现](../engineering/testing.md)。

## 1. 入口与模块分工

启动器 [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/rill#L13-L16) 增加 `task` 分支，执行 [packages/cli/src/task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/task.ts#L42-L171)。它只解析参数、输出 JSON 和决定退出码；三个组件各管一段职责：

| 文件 | 职责 |
|---|---|
| [task-store.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task-store.ts#L1-L903) | 追加日志格式、Pi Schema 校验、文件锁、从记录折叠出状态、损坏与旧格式处理、创建时的 request ID 去重。它不调用模型或工具。 |
| [task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task.ts#L50-L980) | 领取 attempt、在工具调用前后记账、等待旧进程留下的会话锁、读取文件证据、运行检查命令、修复会话、决定结果和下一个提示词。执行一次 attempt 时复用现有 `prepareWorkspace()`、`executeTurn()`、工具和会话，不写第二套 Agent Loop。 |
| [task-cancel.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task-cancel.ts#L16-L43) | 追加 `cancel` 记录；运行中的进程自己结束 attempt，已退出的进程由取消命令补写 `finished`。 |

授权规则是：任务记录从不授予权限。`run` 和 `resume` 只使用本次命令行给出的 `--workspace`、`--allow-write`、`--allow-bash`、`--trust-project`、`--model`、`--thinking`、`--mcp-config`；检查命令也必须在本次用同一个 `--allow-bash` 再次授予。`useSavedModel: false` 保证恢复 attempt 不继承会话里保存的旧模型。

## 2. 任务文件与派生状态

每个任务保存在 `~/.rill/tasks/<12 位十六进制 ID>.jsonl`，目录权限 `0700`、文件 `0600`，只追加、不原地改状态：

| 记录 | 内容 |
|---|---|
| `task` | 第一行：格式版本、任务 ID、`requestId`、目标、解析后的工作区、创建目录和检查条件。 |
| `started` | attempt 编号与 owner：PID、进程启动时间和本次启动的 boot ID。 |
| `session` | attempt 关联的会话 ID；在会话打开后、第一次模型请求前写入。 |
| `effect` | 一次 `write`/`edit` 的两条记录：`intent`（目标原内容哈希、预期内容哈希、临时文件名）与 `saved`（回读成功）。 |
| `call` | `write`、`edit`、`bash` 或 MCP 调用的结束状态；MCP 还在开始前记录一条 `started`。 |
| `settled` | 对缺失或不确定结果的判定：`applied`、`not-applied` 或 `unknown`，以及观察到的哈希。 |
| `accepted` | owner 用 `--accept-unknown` 接受某个不确定结果的记录。 |
| `cancel` | owner 的取消请求。 |
| `finished` | attempt 结果、原因、检查结果和 turn 摘要；不含模型文本或工具输出。 |

[`foldRecords()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task-store.ts#L400-L563) 每次读取都从记录重新计算状态，并检查跨记录约束：attempt 编号连续增加、每条记录指向已开始的 attempt、同一结果不会结算两次、一个 attempt 只有一条 `finished`。违反约束说明文件被并发写坏或被手工修改，直接报文件损坏。

状态由第一条命中的规则决定：有 `cancel` 且没有仍存活的未结束 attempt 时为 `cancelled`；最新 attempt 没有 `finished` 时，owner 仍存活为 `running`，否则为 `interrupted`；存在未接受的不确定结果时为 `unknown`；否则取最新 attempt 的结果（`passed`→`complete`、其余同名映射）；没有 attempt 时为 `pending`。owner 是否存活读取 `/proc/<pid>/stat` 的启动时间与 boot ID，避免 PID 复用被误判为同一进程；除 `ENOENT` 外的读取错误按“仍存活”处理，避免抢走活进程的任务。

文件锁没有使用 `proper-lockfile`：`task-store.ts` 用原子 `mkdir` 加一个含随机 token 的 `owner` 文件实现锁目录，释放和过期清理前检查 token，且不运行后台刷新定时器。这样进程被暂停后被接管时，旧进程退出不会删掉新 owner 的锁。读取遇到末尾没有换行的残缺记录会等待 200 ms，仍不完整就报损坏；下一个写入者先把残缺字节复制到 `.torn-` 文件，再从最后一条完整记录之后追加。格式版本不匹配时，旧版本通过注册的升级函数在内存中转换，第一次写入时先保留 `.vN` 备份再原子重写。

创建使用 `~/.rill/tasks.lock` 串行化：没有 `--request-id` 时按目标、工作区和检查条件计算 `auto-<hash>`；相同内容重复提交返回已有任务，相同 ID 配不同内容（或无工作区任务属于另一个目录）直接拒绝且不写文件。

## 3. 写入钩子：在效果前后留下可核对的证据

`writeText()` 原本就在同目录创建 `.rill-<uuid>` 临时文件，写完 `rename` 覆盖目标再回读。保存的任务只需要在正确位置知道文件名和前后内容，因此 [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/tools/src/workspace.ts#L96-L164) 增加了可选的 `WriteCallHooks`：

- `intent({ content, previous, temp })` 在创建临时文件之前调用；`previous` 是目标当前字节的 SHA-256，不存在为 `null`，读不到为 `"unreadable"`。钩子抛错会阻止写入，此时磁盘还没变化。
- `saved()` 在 `rename` 之后且目标回读内容一致时调用。

[files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/tools/src/files.ts#L60-L120) 把 `WriteHooks.forCall(callId)` 绑定到具体工具调用。工具循环 [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/turn.ts#L24-L38) 增加 `ToolJournal`：`beforeCall` 只在整批检查通过、工具执行前运行，可以返回 `block: true` 拒绝调用；`afterCall` 对到达 `tool_execution_end` 的每个调用各运行一次（包括被拒绝和失败的），并在工具结果送回模型前完成。不传 journal 时，`rill model` 和 `rill chat` 的行为不变。

[`createJournal()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task.ts#L532-L714) 把两套钩子与锁绑定在一起：

- `beforeCall` 在任务锁内确认当前 attempt 仍归自己、任务未被取消；MCP 调用先写 `call started`，`write`/`edit` 记下调用 ID 与路径。只读工具（`read`、`echo`、`skill`、`history`）不记录，Bash 只在结束时记录（它在只读 Bubblewrap 中运行，不会留下需要恢复的文件修改）。
- `writeText` 的 `intent` 在任务锁内写 `effect intent`，`saved` 写 `effect saved`。如果写入在两条记录之间失败，`afterCall` 调用 `settleLive()`，用与恢复相同的三条规则判断实际结果。
- MCP 调用没有结果时（超时、断线、取消），`afterCall` 在同一批记录里直接追加 `settled: unknown`，后续工具调用被拒绝，下一次 `resume` 必须带 `--accept-unknown`。
- 每次写任务记录都检查“最新 attempt 是本次 attempt 且没有 `finished`”；失去所有权的进程第一次迟到写入就会被拒绝。`execute.ts` 的 [`checkedSession()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/execute.ts#L208-L230) 在每次 `append`、`finish` 和压缩 `save` 之前再读一次任务记录，防止被接管的旧进程把迟到的模型回复写进新 owner 继续使用的会话。

```mermaid
sequenceDiagram
    participant T as runTurn
    participant J as createJournal
    participant W as writeText
    participant F as ~/.rill/tasks/ID.jsonl
    T->>J: beforeCall(write, args)
    J->>F: 加锁确认所有权，记录 pending
    T->>W: execute write
    W->>W: 读取目标哈希
    W->>J: intent(content, previous, temp)
    J->>F: 追加 effect(intent)
    W->>W: 写临时文件、rename、回读校验
    W->>J: saved()
    J->>F: 追加 effect(saved)
    T->>J: afterCall(ok)
    J->>F: 追加 call(ended)
    T->>T: 工具结果送回模型
```

## 4. 崩溃恢复：重新读文件，而不是相信旧记录

`resume` 在 [task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task.ts#L134-L198) 的 `recoverAndRun()` 中按固定顺序工作：

1. 如果旧 attempt 关联的会话文件存在，先调用 [`withSessionRepair()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L255-L263) 等待会话锁。被 SIGKILL 的进程留下的锁大约 10 秒后变成过期锁；`waitForSessionLock()` 每 250 ms 重试，最多 12 秒。等待期间不断重新检查任务是否被取消、是否已被其他进程接管或记录是否变化。
2. 持有会话锁、尚未持有任务锁时，`removeTempArtifacts()` 清理 `intent` 记录里登记但未完成的 `.rill-*` 临时文件，然后运行本次被授权的检查命令。临时文件只含预期内容，删掉它回到记录描述的状态。
3. 进入 `updateTask()` 的任务锁后，再确认任务没有被取消、没有其他进程接管、`lastSeq` 与开始时一致，然后用同一个只读工作区句柄和缓存观察结果读取未完成的效果文件。同一路径在一次恢复中只读一次，供效果判定、`--expect` 检查和会话修复共同使用。
4. 判定使用 [`classify()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task.ts#L334-L356) 的三条规则：当前字节等于预期内容为 `applied`；等于旧内容（或两边都不存在）为 `not-applied`；其余情况（被其他程序改成第三种内容、当前不可读、旧内容不可读且当前不匹配、文件消失但之前存在）为 `unknown`。不可读的当前文件记录 `unknown` 和 `null` 观察值，不能把两个 `"unreadable"` 当成内容相同。
5. 在同一个任务锁内写入 `settled`、旧的 `finished` 和新的 `started`（适用时）。如果旧 attempt 没有 `finished`，但检查已经通过，就直接记录 `passed`、状态 `complete` 并退出 0，不联系模型。如果存在未接受的 `unknown`，记录 `unknown`、退出 1，且不领取新 attempt。
6. `beforeAppend` 回调在同一把锁内调用会话修复 [`repairInterruptedSession()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L269-L324)：如果会话已经以 `rill.turn` 结束则不动；否则给每个没有结果的工具调用补一条 `toolResult`（写入结果来自本次观察），把没有得到任何回复的用户消息用上下文编辑排除，再追加一条 `reason: "error"` 的恢复结果。会话修复失败时任务记录不会追加，避免两边状态不一致。
7. 需要新 attempt 时，继续旧会话（只有记录了会话 ID 且会话文件真实存在时才继续，否则开新会话）。[`continuationPrompt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task.ts#L449-L460) 重复目标、列出每次旧 attempt 的结果和每个未完成或未验证的写入，并要求模型先读当前文件再改。

[事故 008](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/008-task-recovery.md) 记录了这套顺序为什么要如此严格：早期实现先读文件、再等会话锁，等待期间另一个进程把文件改成第三种内容，恢复仍沿用旧观察得出错误结论；旧代码还检查了 attempt 编号和结束状态，但取消一个已经失败的 attempt 时这两个字段都没变，导致等待者错误领取新 attempt。现在所有最终证据都在等待锁和检查命令之后读取，任务锁内还会重新确认记录序号和取消状态。

## 5. 取消、所有权与结果判定

`rill task cancel` 在 [task-cancel.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task-cancel.ts#L16-L43) 中追加 `cancel` 记录。若最新 attempt 的 owner 已不存活，取消命令直接补一条 `finished(cancelled)`，并在原因中说明未检查被中断的文件操作；若 owner 还活着，运行进程的 500 ms 轮询 `startCancelPoll()` 看到记录后中止当前 turn，`gateCall()` 和 `writeText` 的钩子也会在任务锁内看到取消并拒绝后续调用。正在写的文件先由 `settleLive()` 写出 `settled`，再与 `finished(cancelled)` 一起追加，避免已经落盘的效果一直悬而未决。取消后的任务不能再 `resume`。

`finalizeAttempt()` 在 turn 结束后重新打开只读工作区，对没有 `saved` 的 effect 和未结束的 MCP 调用再判定一次，运行检查并决定结果（[`decideOutcome()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task.ts#L922-L956)）：

1. 任务记录里有 `cancel` → `cancelled`；
2. attempt 未能启动或被拒绝 → `failed`；
3. Ctrl+C 中止 turn → `interrupted`（退出码 130，可再 `resume`）；
4. 存在无法验证的文件效果或 MCP 调用 → `unknown`，无论检查是否通过；
5. 整批检查拒绝模型请求（`isBatchRefusal()`）→ `failed`；
6. 否则 turn 已正常或带错误结束，由 Rill 自己的检查决定：通过为 `passed`，不通过为 `failed`，没有 `--expect`/`--check` 为 `unverified`。

模型最后说了什么从不参与判定。工具调用失败后模型自己读到错误并改对文件，只要检查通过，attempt 仍算 `passed`。检查只记录逐文件是否匹配和命令退出码，不保存命令输出。

退出码：`run`/`resume` 成功完成是 0；`failed`、`unverified`、`unknown` 或无法读取任务文件是 1；参数错误、缺少授权、不同目录、任务正在运行或终态等未启动 attempt 的情况是 2；取消或被 Ctrl+C 中断是 130。

## 6. 测试与实验

任务相关的自动测试分三组，都在 `npm test` 中：

- [packages/agent/test/task-store.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/task-store.test.ts)：进程内调用存储函数，验证追加记录、折叠状态、request ID 去重、并发锁、损坏与旧格式、残缺尾部、升级备份和锁目录接管。
- [packages/cli/test/task.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task.test.ts)：启动真实 `./rill task`，用 [task-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task-fetch.ts) 注入脚本化模型，可在 rename 前后或 `saved` 后 SIGKILL 进程。覆盖 intent 前/后、rename 后、`saved` 后、turn 后被杀，锁等待期间修改文件和取消，竞争 `resume`，旧 owner 迟到写入，MCP 超时/中断，不可读文件六种比较，会话修复与不再继承授权。
- [packages/cli/test/task-owner.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task-owner.test.ts)：在进程内运行 attempt，在两次模型请求之间让另一进程结束 attempt 并开始 attempt 2，验证迟到的模型回复既不写会话也不再写任务文件。

还有需要 `OPENCODE_GO_API_KEY` 的 [packages/cli/test/task.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task.live.ts)，它把 `opencode-go/deepseek-v4.1-flash` 的一次真实运行与 `--expect` 检查结合，并独立读取结果文件；这不包含在离线测试中。

自己验证的步骤见[快速开始](../getting-started.md#保存并继续一个任务rill-task)。观察 `~/.rill/tasks/ID.jsonl` 的每一行和 `rill task show ID` 的输出，可以对照上面的记录表。

思考题：

1. 为什么任务文件不保存当前状态，而是每次从记录重新计算？这样做的代价和好处分别是什么？
2. 如果进程在 `intent` 写入后、`rename` 前被杀，恢复为什么要删除临时文件，而不是把它当成用户文件？临时文件名和内容由谁保证？
3. 为什么 `resume` 必须等会话锁、清理临时文件并运行检查命令之后，才在任务锁内读取最终文件证据？如果提前读取会发生什么（参见事故 008）？
4. 一个已经 `failed` 的任务在 `resume` 等待会话锁时被 `cancel`，为什么只检查 attempt 是否已结束还不够？新的实现多检查了哪些字段？
5. 任务记录的 owner 用 PID、进程启动时间和 boot ID 三者判断存活。只用 PID 会在什么情况下误判？只读 `/proc` 的实现有哪些平台限制？
6. 为什么 `write`/`edit` 需要两条 `effect` 记录，而 Bash 只在结束时记录一条？Bash 若也能写工作区，这个假设还成立吗？
7. 如果模型先 `read` 一个不存在的文件得到错误，再 `write` 它，`read` 没有记录、`write` 有 `saved`，最终任务能否 `complete`？检查在判定中起什么作用？

继续阅读：[快速开始](../getting-started.md)、[Phase 3 第一步日志](../journal/phase-3-step-1.md)、[工具循环如何工作](./tool-loop.md)、[会话保存与恢复](./saved-sessions.md) 和 [工作区工具与权限隔离](./workspace-tools.md)。
