---
title: Phase 3 · 第 3 步：工作线与委派
---

源码基线：[`6c0a677`](https://github.com/carterwayneskhizeine/rill-agent/tree/6c0a677f8f3d461b69a3492ab121d3548d594ca5)。

这一步让主对话在同一回合委派多个独立目标是同一组工作时保持可追踪：`delegate` 可以一次发起多个后台 assignment，用命名 `workline` 把它们归到同一个 Durable 后台父任务下；运行时限制同时执行的后台 worker 数量；只读任务在恢复时仍保持只读；报告按当前 attempt 匹配、取消时清空旧回答，聊天用持久化游标确认已显示的通知。模型还可以用 `task_status` 读取最近 16 个任务/工作线的当前状态，CLI 增加 `rill task list --workline` 和 `rill task wait`。实现见[后台任务、工作线与委派](../walkthrough/background-tasks.md)、[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[系统架构](../architecture/overview.md) 和[交互式终端 `rill chat`](../walkthrough/interactive-chat.md)。

## 实现

### 多委派与工作线父任务

- `delegate` 新增可选 `workline`（1–80 字符，无首尾空白或控制字符，允许空格并区分大小写）和 `readOnly` 参数。request ID 从 `hash(turn)` 改为 `hash(JSON.stringify([turn, callId]))`，同一回合第二个不同调用的准入收据不再与第一个冲突；同一调用重放仍找到原任务。准入内容比较加入 `workline` 和 `readOnly`。
- [`workline.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/src/workline.ts) 定义 `rill.workline` 任务和 `rill.workline-owner` 会话文档族。`worklineOwner(tx, origin, name)` 查找当前父任务；父任务不存在、终态、`completing` 或已请求取消时创建新的 `background: true` 父任务。带 `workline` 的后台子任务以 `ownership: { kind: "task", taskId: parent }` 创建；没有 `workline` 的任务是独立后台任务。
- 父任务阶段 `join` 通过 `runtime.ownedTasks(ctx)` 取得子任务，提交 `waiting`、检查点 `join` 和原生 `allSettled` 等待策略；被 Durable 唤醒时重新执行 `join`，因此等待期间新准入的子任务也被观察到。所有子任务结束后父任务终止，名称可被下一次委派复用；每个任务输入保留自己的 `workline` 名字，旧任务仍可查询。取消一个子任务不影响其他子任务。

### 并发队列与只读限制

- [`task-phase.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/packages/agent/src/task-phase.ts#L57-L128) 在 `definition()` 内维护运行时级 `available = 2` 和可中止队列。只有后台 worker 阶段受限制；进入阶段时设置 `launch.queued`，通过 `acquire(runtime.signal)` 取得槽位后再执行 `work()`，`finally` 把位置交给下一个排队者或归还计数。`queued` 任务存在于 Durable 中并显示为 `queued`，取消它会在打开工作区或请求模型前移出队列；聊天运行计数排除 queued 任务。
- `readOnly` 作为任务输入持久保存。`startTask()` 对只读 worker 在每次 launch 强制 `write: false`、`commands: []`、MCP 配置为空，`resume` 时传入 `--allow-write`/`--allow-bash`/`--mcp-config` 也不会恢复这些能力。源码测试用带写授权的恢复确认计划 worker 的请求工具仍不含 `write`。
- 任务视图新增 `queued`、`waiting` 状态：`inspect()` 按 `queued`、`running`、`evidence.waiting` 的顺序判断；`durable.owner` 暴露父任务 ID。`activity.running` 排除 queued。

### 当前报告、取消与显示确认

- `workerResult()` 加入可选 `workline`，结果文本首行显示 `Task <id> · <outcome> · <workline>`。永久取消报告把 `answer` 清空，避免旧 attempt 的回答随取消报告再次进入模型或屏幕（[事故 014](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/postmortem/014-worker-reports.md)）。
- `taskResults()` 接收 `current` 谓词并用已见 task 集合保证每个任务只考虑一个当前报告；`currentResult()` 要求视图 `state === report.outcome`、worker conversation ID 相同、attempt 数量相同。旧 attempt 报告或被取消后旧 outcome 的报告不会再显示。
- 新增会话文档 `Displayed` 记录聊天最后确认显示的结果条目。`activity` 在无显式游标时从该条目继续；聊天显示通知后调用运行时 `acknowledge` 更新它。显示后确认前崩溃可能重发一次通知，但结果条目本身的提交收据仍唯一；确认后重连不再重复通知。
- `task_status` 工具在源会话曾创建任务（`SessionView.hasTasks`）后出现，最多读取当前会话或指定工作线最近 16 个任务的当前状态和有界回答。旧 `task_status` 工具结果在后续历史投影中替换为 `Earlier task snapshot omitted. Check current task status.`，避免过期状态留在模型请求中。

### CLI 查询、等待与聊天

- `rill task dispatch --workline NAME` 创建或复用工作线父任务下的子任务，返回包含 `workline` 的 JSON。`rill task list --workline NAME` 通过 `workerStatus()` 返回该组的当前 worker 行；跨会话同名时拒绝并提示用任务 ID。
- 新增 `rill task wait ID...` 和 `rill task wait --workline NAME`，等待请求时选中的 attempt 全部到达休眠或终态边界（包括等待凭据的 `waiting`），返回 JSON 数组后退出 0；退出码不表示任务成功。等待只观察 Durable 任务边界，不取消 worker；Ctrl+C 结束等待；运行时重启后需要逐个恢复并重新等待。
- 聊天增加 `/tasks group NAME` 按工作线过滤；`/tasks ID` 显示 `workline`；通知通过 `activity` 与 `acknowledge` 配合 `Displayed` 游标，重开聊天不重复显示已确认通知。

## 验证记录

源码提交 `6c0a677` 记录（Linux、Node 26.15.1、tmux、Bubblewrap、`strace`，临时 HOME 与合成工作区）：

```text
npm run typecheck       通过
npm test                122 个测试通过（0 失败，0 跳过，约 168.8 秒）
bash scripts/check      通过
git diff --check        通过
```

新增的 4 个 worker launcher 测试和 tmux 测试覆盖同回合两次委派与工作线 `wait`、四任务两槽队列与取消释放槽位、运行时崩溃后写入验证与只读恢复、聊天 `/tasks group` 与连接重开后的通知确认。源码仓库 `docs/evaluation.md` 记录两个合成真实运行：两次都返回两个任务 ID 并正确回答无关加法，写入任务产出 33 字节精确文件、计划任务保持只读，第二个试次在重启运行时后通过摘要请求核对 `complete`/`unverified`；表中详细记录各回合请求数、工具调用、token 和耗时。实时外部 MCP 与实时取消没有运行，由脚本化测试覆盖丢失回复和取消。本次文档更新没有重新发起付费模型请求。

## 局限与未验证部分

- 并发上限是运行时内存状态，不跨进程或重启共享；重启后队列重新开始，需要逐个显式 `resume` 未完成任务。
- 两个写 worker 仍共享同一工作区文件，没有任何文件锁；并发限制只控制同时进入执行阶段的 worker 数量，不防止同时写同一路径。
- `rill task wait` 只等待请求时选中的任务，且只观察本次运行时的活动 attempt；等待返回不代表任务成功，也不覆盖之后新建的任务。
- 通知确认采用“显示后写游标”的至少一次语义：显示和确认之间崩溃可能再次显示同一通知。
- 工作线父任务的取消不会自动取消全部子任务；子任务仍需单独取消。工作线名字属于一个源会话，跨会话同名必须用 ID 操作。
- 持续进度流、外部编码代理适配器（Step 4）、定时跟进（Step 5）、个人记忆和其他客户端仍未实现。

## 留下来的经验

1. **一个回合可以委派多个目标，收据必须以调用为粒度。** 只用 turn ID 去重会让同一回合的第二次 delegate 被当成冲突；把 turn ID 与 tool call ID 一起哈希后，同一调用重放仍幂等，不同调用互不影响。
2. **协调用原生父子任务和等待策略，而不是自己轮询子任务数组。** Durable 的 `ownedTasks()`、`allSettled` 和重新进入 `join` 能处理等待期间新增的子任务；Rill 只在每个任务上保留 `workline` 名字，终态回收父任务后旧任务仍可解释。
3. **并发限制与持久化分开。** 两槽队列放在运行时内存中以快速中止 queued 任务；Durable 仍拥有任务状态、取消和恢复，代价是重启后需要重新排队。
4. **报告必须匹配当前状态，显示要能确认。** 旧 attempt 或取消后的旧回答会误导模型和用户；当前谓词、取消清空回答和 `Displayed` 游标共同避免过期内容，代价是显示与确认之间可能重发一次通知。
5. **只读是任务属性，不是一次性工具过滤。** 只读计划任务在运行时重启、用户重新给写授权后仍应只读，因此限制必须随输入保存并在每次 launch 重新施加。

继续阅读：[后台任务、工作线与委派](../walkthrough/background-tasks.md)、[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[会话保存与恢复](../walkthrough/saved-sessions.md)、[交互式终端 `rill chat`](../walkthrough/interactive-chat.md)、[系统架构](../architecture/overview.md)、[快速开始](../getting-started.md) 和 [如何验证当前实现](../engineering/testing.md)。
