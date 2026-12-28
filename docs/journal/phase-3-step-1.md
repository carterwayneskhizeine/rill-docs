---
title: Phase 3 · 第 1 步：保存任务与恢复
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。

这一阶段实现 Phase 3 第一步：`rill task` 可以创建、列出、查看、运行、恢复和取消保存的任务。任务只在命令行前台执行，生命周期交给已发布的 `@earendil-works/pi-durable`（Pi Durable），Rill 保留命令行授权、工作区边界、写入与工具钩子、文件证据、会话修复、取消请求和单写者锁。每次 attempt 复用现有 `executeTurn()`、工具和会话；新进程能判断上一次尝试实际改了什么，并在崩溃后安全继续而不重复已完成的写入。命令用法见[快速开始](../getting-started.md#保存并继续一个任务rill-task)，实现细节见[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)。

## 实现

### 任务数据库与命令

- 每个任务保存在 `~/.rill/tasks/<12 位十六进制 ID>.sqlite`，目录 `0700`、数据库及 WAL 等附属文件 `0600`，拒绝链接、硬链接、权限过宽和路径穿越。数据库 ID 是 request ID 的 SHA-256 前 12 位；没有显式 `--request-id` 时，Rill 对目标、工作区（或创建目录）和检查条件计算 `auto-<hash>`。创建前用目录 `flock` 串行化，在临时目录初始化闭合数据库后原子 `rename` 发布；相同请求返回已有任务，相同 ID 配不同内容拒绝且不改原文件。旧开发版本的 `.jsonl` 文件只列为 `legacy` 并保留其 request ID，不被解释或运行。
- [`packages/agent/src/task.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task.ts) 负责 SQLite 文件检查、创建与读取、`inspect()` 状态投影、Linux `flock` 单写者锁和 `.cancel` 标记。只读查看先在 `.view-*` 中做 SQLite 一致快照，再以只读 Durable Harness 读取，因此不运行任务、不计重启，也不改原数据库字节；表结构迁移只在第一次写入时发生。
- [`packages/cli/src/task.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/task.ts) 提供 `create`、`list`、`show`、`run`、`resume`、`cancel`。属于其他命令的选项会被拒绝；`--workspace` 必须解析到创建时的目录；任务保存的工作区路径和检查命令需要在本次用 `--allow-write`、`--allow-bash`、`--trust-project` 等重新授权，检查命令必须再次精确授予。`run` 只启动 `pending` 任务，`resume` 只继续已有 attempt 的任务。

### Durable 任务与证据

- [`packages/agent/src/task-phase.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-phase.ts) 定义一个 `rill.task` 版本的带阶段任务：根会话拥有任务，`start`/`recover` 都调用 `work()`，在调用模型前提交新 attempt 和检查点；结果为 `passed` 时提交指向该 attempt 的 `completed` 终态，否则提交休眠状态和新的 `Continue` 信号键。每次提交把检查点/终态与证据文档写入同一个 SQLite 事务。Rill 不提交 Durable 模型请求，不创建 `pi.generation` 或 `pi.tool` 任务，attempt 直接调用 `executeTurn()`。
- [`packages/agent/src/task-evidence.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/task-evidence.ts) 定义输入与证据 Schema、工具日记、效果比较和恢复结果文本。证据保存 attempt 编号、时间、会话 ID、文件效果哈希与临时文件名、调用状态和 MCP 参数指纹、回合用量摘要、检查结果和 outcome；不保存模型文本、工具原始参数或命令输出。
- [`packages/tools/src/workspace.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts) 的 `writeText()` 支持可选 `WriteCallHooks`：创建临时文件前报告旧内容哈希、预期内容哈希和临时文件名，替换前调用 `beforeReplace` 再检查取消与锁，回读成功后才报告 `saved`。[`turn.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts) 的可选 `ToolJournal` 在整批检查通过后、工具执行前记录或拒绝调用，在 `tool_execution_end` 时保存结果再送回模型；不传钩子的普通客户端行为不变。
- 一次 attempt 期间，`journal()` 拒绝在前一个未完成写入或未解决疑问之后继续调用；`intent` 拒绝重复已成功且内容相同的写入，也拒绝目标在恢复后被外部修改的写入；已完成的 MCP 调用按参数指纹阻止跨 attempt 重复。`beforeReplace` 和会话写入前检查会在 `rename` 或追加会话前发现取消请求和锁被替换。

### 恢复、取消与判定

- `resume` 在会话锁等待和检查命令之后读取最终文件证据，并把同一组观察用于效果判定、`--expect` 校验和会话修复。三条规则把当前文件判为 `applied`、`not-applied` 或 `unknown`；不可读的当前文件记录 `unknown` 和空观察值。检查通过时可以在不联系模型的情况下完成；存在未接受的 `unknown` 时退出 1 且不领取新 attempt，`--accept-unknown` 才继续。
- [`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts) 提供 `withSessionRepair()`、`hasSessionFile()` 和 `waitForSessionLock()`：修复被中断的会话时允许未收尾的会话通过，但仍检查换行结尾、会话 ID 和连续历史链；给没有结果的工具调用补上来自恢复观察的 `toolResult`，用上下文编辑排除未获回复的用户提示，再追加 `reason: "error"` 的恢复结果。会话已经是干净的回合结尾时不重复写入；会话修复失败时任务证据不会提交。
- 写进程在整个可写 Harness 生命周期持有数据库 `flock`，内核在进程退出（包括 SIGKILL）时释放，暂停的进程仍保持锁；查看者不代替写者恢复存储中的活动记录。取消命令写 `<ID>.sqlite.cancel` 标记并最多等待 12 秒锁；运行中的写者每 100 ms 及在工具、替换、会话写入边界检查标记，调用 `abortTask`，由 Durable `abort` 处理器提交 `cancelled` 和 `aborted` 终态。若写者未响应，标记保留给下一个写者处理；取消后任务不能再恢复。Ctrl+C 只结束当前 attempt，退出码 130，可再 `resume`。
- 前台客户端等待终态或不同 checkpoint 键的休眠状态，不把 Durable 保存新信号时重新发布的旧休眠状态当成恢复完成（[事故 009](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/009-durable-resume.md)）。恢复在锁等待和命令之后才读文件，避免使用过期证据（[事故 008](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/008-task-recovery.md)）。

## 验证记录

在 `265a373` 上（Linux、Node 26.15.1）运行的验证：

```text
npm run typecheck       通过
npm test                171 个测试通过（0 失败，0 跳过，168.2 秒）
```

任务相关自动测试包括 [packages/agent/test/durable.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/durable.test.ts) 的数据库、迁移、损坏、权限和 MCP 指纹测试，以及 [packages/cli/test/task.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/task.test.ts) 启动真实 `./rill task`、通过脚本化 provider 在写入各阶段 SIGKILL、恢复等待期间修改文件、并发 `resume`、取消、挂起写者和 MCP 中断/超时的测试。源码仓库 `docs/evaluation.md` 记录同一批验证的对照：完整套件 171 个通过；真实 `task.live.ts` 使用 `opencode-go/deepseek-v4.1-flash` 完成三行清单，回合 7,266 ms、`run` 命令 10,540 ms，3 次模型请求、2 次工具调用、4,068 token（1,599 input、165 output、2,304 cache reads，无 cache write）。本次文档更新重新运行了离线检查，没有发起付费模型请求，也没有重新运行实时测试。

## 局限与未验证部分

- 任务只在启动它的命令行前台执行；后台 worker、任务队列、工作线委派、外部编码代理和定时跟进仍是后续步骤。任务完成不等于无人值守执行。
- 已验证的故障是进程死亡；SQLite 使用 WAL 和默认同步级别，机器断电可能丢失最近的提交。共享或网络文件系统、PID namespace 和其他操作系统未验证。
- 每个只读查询都会复制一份 SQLite 一致快照，磁盘空间和时间随数据库大小增长。文件证据读取与外部程序写入之间没有强制互斥：恢复报告描述的是读取时的内容，之后仍可能被外部程序修改。
- 取消请求最多等待 12 秒写者退出；写进程被暂停或文件系统挂起时，命令会报告请求挂起而不能保证立即停止。取消不能撤销已经完成的写入或撤回已发给 MCP 的请求。
- 旧开发版本的 `.jsonl` 任务只被识别为 `legacy`，没有自动转换；不确定的外部效果仍需用户用 `--accept-unknown` 明确接受。
- `task.live.ts` 只覆盖一个真实模型和一个合成任务；没有对多种模型、长时间任务、真实故障注入或断电做统计性验证。

## 留下来的经验

1. **复用已有的持久任务运行时，只保留 Rill 独有的边界。** Pi Durable 提供状态机、checkpoint、信号、等待、终态和事务提交；权限、工作区隔离、文件名/内容证据、会话修复和取消语义仍由 Rill 实现并测试，普通 `rill model` 和 `rill chat` 不依赖 Durable。仓库工程规范第 9 条要求先检查现有依赖和已发布包的公开接口，再写新的机制。
2. **效果由文件本身作证，未知结果必须显式处理。** 在写入前保存旧内容哈希，写入后保存 `saved`；崩溃后只按当前字节与预期/旧内容比较得出 `applied`、`not-applied` 或 `unknown`，两个不可读值不能证明相等，未接受的 `unknown` 阻止继续。
3. **锁的顺序决定证据是否过期，信号等待要看接收方的决定。** 读取文件必须在等待会话锁和运行检查之后（事故 008）；调用 `signal()` 只确认信号送达，必须等任务提交新的检查点或终态后才能关闭 Harness（事故 009）。
4. **单写者交给内核锁，查看者用一致快照。** 进程退出时内核释放 `flock`，暂停的进程不会按超时被抢锁；只读查看复制 SQLite 备份并只读打开，不触发迁移、调度或重启计数。
5. **取消、幂等和判定都放在程序代码里。** 取消通过标记文件和 Durable `abort` 提交终态；重复提交由 request ID 和完整内容比较去重；重复 MCP 调用由参数指纹阻止；任务是否完成只由 `--expect` 与再次授权的 `--check` 决定，模型文本不参与。

继续阅读：[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[快速开始](../getting-started.md)、[工具循环如何工作](../walkthrough/tool-loop.md)、[如何验证当前实现](../engineering/testing.md) 和 [Pi 生态与派生 Harness 调研](../references/pi-ecosystem.md)。
