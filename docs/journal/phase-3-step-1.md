---
title: Phase 3 · 第 1 步：任务记录与恢复
---

源码基线：[`b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/tree/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2)。

这一阶段实现 Phase 3 第一步：`rill task` 可以创建、列出、查看、运行、恢复和取消保存的任务，任务在命令行前台运行并复用现有 `executeTurn()`、工具和会话；新进程能判断上一次尝试实际改了什么，并在崩溃后安全继续而不重复已完成的写入。配套提交还包括更简短的身份介绍、Pi 生态调研与 Phase 3 规划，以及测试目录迁移到各 package 下。以下按实际代码和验证记录描述；命令用法见[快速开始](../getting-started.md#保存并继续一个任务rill-task)，实现细节见[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)。

## 前置提交

- [`8be2013`](https://github.com/carterwayneskhizeine/rill-agent/commit/8be2013309948366514633c6405d5bee18a49f3f) 调整系统提示词的身份段：一般介绍只报名字和几项帮助，模型、供应商、运行时或集成只在用户明确询问时提及；被问及模型时仍给出当前 `provider/model ID`，Orca 只在真实工具提供访问时才可描述为可用。身份测试和聊天脚本测试随提示词一起更新。
- [`3410c95`](https://github.com/carterwayneskhizeine/rill-agent/commit/3410c95a06fd837397e1775eb19e86d423ba08d5) 在 `docs/reference` 增加 Pi 生态调研，比较 Pi Durable、oh-my-pi、harness-pi、Batty、Prime Agent、GSD Pi、Letta Code、OpenClaw、Orca、Pi-Harness 等项目的会话、压缩、工具、任务协调和记忆实现，并列出对 Rill 各阶段的参考优先级；没有安装、运行或引入这些项目。
- [`8bfc66d`](https://github.com/carterwayneskhizeine/rill-agent/commit/8bfc66dd1dbbd04de259f76474cf9e67bdbaf2b6) 在 `docs/phase.md` 定义 Phase 3 的五个步骤和验收边界：第一步只做前台任务记录与恢复，后台 worker、工作线委派、外部编码代理和定时跟进都留到后续步骤。Phase 2 第五步的效率检查继续保持开放。
- [`a6af62e`](https://github.com/carterwayneskhizeine/rill-agent/commit/a6af62e5ec161ad1cfa21e941b3b5c730cfef7ee) 把顶层 `tests/` 移到各 package 的 `test/` 目录：`packages/agent/test` 放会话、执行入口、界面和资源测试，`packages/ai/test` 放模型适配测试与脚本化 provider，`packages/cli/test` 放驱动 `./rill` 的终端、资源和 MCP 测试及共享辅助文件；`npm test` 和 `npm run typecheck` 改为匹配 `packages/*/test/*.ts`。

## 已实现

### 任务存储与命令

- [`packages/agent/src/task-store.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/task-store.ts) 只追加 `~/.rill/tasks/<ID>.jsonl`，记录为 `task`、`started`、`session`、`effect(intent/saved)`、`call(started/ended)`、`settled`、`accepted`、`cancel` 和 `finished`。每条记录写入前用 Pi Schema 校验，读取时再次校验并折叠出状态；跨记录约束防止同一 attempt 被结算或结束两次。任务目录 `0700`、文件 `0600`，拒绝链接和权限过宽。
- 状态由记录和 owner 存活情况推导：`/proc/<pid>/stat` 的启动时间与 boot ID 决定 attempt 是否 `running`；缺少 `finished` 且 owner 已退出为 `interrupted`；未接受的不确定结果为 `unknown`；`cancel` 且无存活 attempt 为 `cancelled`。任务锁使用自己的 `mkdir` + token 目录锁，不运行刷新定时器；末尾残缺记录等待 200 ms 后报损坏，下一个写入者把残缺字节另存为 `.torn-` 文件；旧格式经注册的升级函数转换，第一次写入前保留 `.vN` 备份。
- `createTask()` 用 `~/.rill/tasks.lock` 串行化重复提交：相同目标、工作区和检查条件返回已有任务（显式 `--request-id` 或内容派生的 `auto-<hash>`）；同一 ID 配不同内容，或无工作区任务从另一目录提交，会被拒绝且不写文件。`list` 把无法读取的任务标为 `damaged` 并给出文件路径和原因。
- [`packages/cli/src/task.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/task.ts) 提供 `create`、`list`、`show`、`run`、`resume`、`cancel`。属于其他命令的选项会被拒绝；`--workspace` 必须解析到创建时的目录；任务记录的 workspace/check 需要本次用 `--allow-write`、`--allow-bash`、`--trust-project` 等重新授权，检查命令必须再次精确授予。`run` 只启动 `pending` 任务，`resume` 只继续已有 attempt 的任务。

### 写入记账与所有权

- [`workspace.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/tools/src/workspace.ts) 的 `writeText()` 增加可选 `WriteCallHooks`：创建临时文件前报告预期内容和目标旧内容哈希，回读成功后报告 `saved`；[files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/tools/src/files.ts) 把钩子绑定到调用 ID，不传钩子时行为不变。
- [`turn.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/turn.ts) 增加可选 `ToolJournal`：`beforeCall` 只在整批检查通过后运行并可拒绝调用，`afterCall` 对到达 `tool_execution_end` 的调用各运行一次。任务 runner 用它记录 `write`/`edit`/`bash` 的结束状态和 MCP 的开始/结束，并在 MCP 无结果时立即结算 `unknown`。任务记录写入失败时剩余批次的调用被拒绝，回合以 `Could not update the task record. Check the task file and workspace.` 结束。
- 每次任务记录追加都在任务锁内确认最新未完成 attempt 属于本进程；[`execute.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/execute.ts) 的 `beforeSessionWrite` 在每次会话写入前做同样检查，避免旧进程迟到回复分叉新 owner 的会话。任务 attempt 的模型只来自本次 `--model`，不从链接会话继承保存的模型。

### 恢复、取消与判定

- `resume` 先等旧会话锁（被 SIGKILL 的锁约 10 秒后过期，最多重试 12 秒），在持有会话锁时删除记录中登记的 `.rill-*` 临时文件并运行已授权的检查命令；随后在任务锁内重新确认任务未被取消或改写，用一次读取得到的文件证据同时完成效果判定、`--expect` 校验和会话修复。三条判定规则把当前文件分为 `applied`、`not-applied` 或 `unknown`；不可读文件记录 `unknown` 和空观察值。
- [`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts) 增加 `withSessionRepair()`、`hasSessionFile()` 和 `waitForSessionLock()`：修复被中断的会话时补上缺失的 `toolResult`、排除未获回复的用户提示、追加错误收尾结果；会话已经是干净的回合结尾时不重复写入。`openSession()` 的锁文件系统视图记录本进程设置过的锁目录时间，避免被接管的旧进程退出时删除新 owner 的会话锁。
- 取消记录由运行中的进程在 500 ms 轮询或下一次调用前响应，并在同一批记录里结算正在进行的写入后结束 attempt；owner 已退出时取消命令直接完成 attempt 并说明未检查中断的文件操作。`resume` 中检查通过可以在不联系模型的情况下直接完成；存在未接受的 `unknown` 时退出 1 且不领取新 attempt，`--accept-unknown` 才继续。模型文本不参与判定，检查通过才为 `complete`。
- 事故 [`008-task-recovery.md`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/008-task-recovery.md) 记录了恢复时先读文件、后等锁导致的错误结论，以及取消已结束 attempt 时错误领取新 attempt 的两个问题；当前实现在锁等待和检查命令之后才读取最终证据，并在任务锁内同时检查记录序号和取消状态。

## 验证记录

在 `b9d5071` 上（Linux、Node 26.15.1、tmux、Bubblewrap）运行的验证：

```text
npm run typecheck       通过
npm test                181 个测试通过（0 失败，0 跳过）
bash scripts/check      477 个源码仓库文档链接通过
git diff --check        通过
```

任务相关自动测试包括 `task-store.test.ts` 的存储与锁测试、`task.test.ts` 的真实启动器与 SIGKILL 崩溃点测试，以及 `task-owner.test.ts` 的在进程内接管测试；仓库提交 `b9d5071` 还记录了对事故 008 两个场景的失败复现与修复后重跑。真实模型实测记录在源码仓库 `docs/evaluation.md` 与提交消息中：`packages/cli/test/task.live.ts` 使用 `opencode-go/deepseek-v4.1-flash` 完成三行文件的保存任务，最后一次运行 3 次请求、2 次工具调用、4,186 token、12.4 秒；默认模型运行示例也在 3 次请求、2 次工具调用后退出 0，Ctrl+C 中断后 `resume` 能继续并完成。本次文档更新没有重新发起付费模型请求。

## 局限与未验证部分

- 任务只在启动它的命令行前台执行；后台 worker、任务队列、工作线委派、外部编码代理和定时跟进仍是后续步骤。任务完成不等于无人值守执行。
- owner 存活判断读取 Linux `/proc`，任务锁和文件锁的接管行为只在本地 Linux 文件系统上测试；共享文件系统、PID namespace、断电或其他操作系统未验证。
- 文件证据读取与外部程序写入之间没有强制互斥：Rill 自己的锁只协调 Rill 进程。恢复报告描述的是读取时的内容，之后仍可能被外部程序修改。
- 取消正在运行的 attempt 依赖最多 500 ms 的轮询和任务锁检查；文件系统挂起或进程停止响应时，不能保证立即停止。取消后任务为终态，不能恢复。
- `task.live.ts` 只覆盖一个真实模型和一个合成任务；没有对多种模型、长时间任务或真实故障注入做统计性验证。

## 留下来的经验

1. **记录意图和结果，但由文件本身作证。** 在写入前保存旧内容哈希、写入后保存 `saved`；崩溃后只在能重新读到文件时才下结论，读不到就是 `unknown`，不用“应该已经写了”猜测。
2. **锁的顺序决定证据是否过期。** 读取文件必须发生等锁、清理和检查之后，并在同一把任务锁内用于判定、追加记录和会话修复（事故 008）。
3. **所有权检查要能识别“同一 attempt 的旧进程”。** 只比较 attempt 编号和结束状态会漏掉取消、接管等页面变化；每次追加前比较当前记录状态，并在会话写入前再检查一次。
4. **记录文件保持可推导，命令保持可拒绝。** 状态从不直接写入文件，所有命令都能从追加日志重建；损坏、未知格式、残缺尾部和不匹配的 request ID 都明确拒绝，而不是尽力清理。
5. **复用 harness，而不是并行实现第二套。** 任务 attempt 直接调用 `executeTurn()`、现有工具和会话，只通过可选钩子（`WriteHooks`、`ToolJournal`、`onOpen`、`beforeSessionWrite`）接入记录，普通终端行为保持不变。

继续阅读：[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[快速开始](../getting-started.md)、[工具循环如何工作](../walkthrough/tool-loop.md)、[如何验证当前实现](../engineering/testing.md) 和 [终端布局与模型管理日志](./phase-2-terminal-and-identity.md)。
