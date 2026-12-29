---
title: Phase 3 · 第 2 步：共享运行时与后台任务
---

源码基线：[`ac3be91`](https://github.com/carterwayneskhizeine/rill-agent/tree/ac3be91735e3b56d169923a2e8c5ca7ee84963d9)。

这一步把 Rill 从“每个客户端自己运行一个回合，保存任务使用单独的任务数据库”改成“一个本地运行时、一个共享 Pi Durable `Harness`，保存对话和任务都在同一个 SQLite 数据库中调度”。在共享运行时上，后台工作允许保存对话把一个任务交给独立 worker conversation，自己继续回答，并在 worker 停止时把有界结果和证据写回源会话。相关提交：

- [`49520e3`](https://github.com/carterwayneskhizeine/rill-agent/tree/49520e3d42ef61c47d53df046e9ac0f64ea435fd)：共享 Pi Durable 运行时、`conversation.ts` 对话适配器、`runtime-server.ts`/`runtime-client.ts`、`runtime.sqlite`、`/tasks` 之外的会话与证据迁移基础。
- [`f4d3fa2`](https://github.com/carterwayneskhizeine/rill-agent/tree/f4d3fa2ea150f8f4dc4b72fdd4e6ae3b28a0f65d)：`delegate`、`rill task dispatch`、worker conversation、结果交付、聊天 `/tasks` 和后台结果通知。
- [`ac3be91`](https://github.com/carterwayneskhizeine/rill-agent/tree/ac3be91735e3b56d169923a2e8c5ca7ee84963d9)：修复共享运行时迁移后的预算/压缩报告、摘要用量恢复、思考档位事件、截断和非法工具请求、保存会话回归，并恢复 118 个测试全部通过的基线。

实现细节分别见[系统架构](../architecture/overview.md)、[会话保存与恢复](../walkthrough/saved-sessions.md)、[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[后台任务、工作线与委派](../walkthrough/background-tasks.md)和[上下文预算与压缩](../walkthrough/context-compaction.md)。

## 实现

### 共享本地运行时

- 三个终端客户端之外增加 `rill runtime` 命令。`runtime-server.ts` 打开 `~/.rill/runtime.sqlite`，用 `runtime.lock` 的 Linux `flock` 保证单写者，监听 `~/.rill/runtime.sock`；客户端通过按行 JSON socket 发送 `{ op, args }`，运行时回传 `event`、`result` 或带 `kind` 的 `error`，并支持客户端写 `cancel` 中止连接上的请求。自动启动的分离运行时过滤环境中的密钥变量；密钥由客户端随请求发送并留在内存中。
- `openConversations()` 成为 `rill model` 保存回合、`rill chat` 和任务的共享适配器。它打开 Durable `Harness`，为每个会话维护 `Location`（`cwd`、`workspace`、`main`/`chat`/`worker` 角色），把第一个工作区绑定到根会话，为其他工作区创建稳定的独立默认会话，`/new` 创建新会话。旧 JSONL UUID 会话被识别为归档并拒绝打开；旧任务记录由 `archive.ts` 标为 `legacy` 并保留 request ID。
- Durable 原生管理生成、工具和压缩任务。`conversation.run()` 每回合安装临时 extension：`GenerationTask` 做整批参数/权限/重复/截断/调用上限检查，`ToolTask` 做工具前后停止，`CompactionTask` 拒绝切到当前回合的压缩；工具通过 `defineTool({ replay: "unsafe" })` 注册。Rill 替换 `streamSimple`/`completeSimple`，按 `providerSessionId` 绑定当前内存 launch 的密钥、系统提示词、预算、事件和错误脱敏。
- 普通不带会话参数的 `rill model` 仍在客户端进程用 `MemoryStorage` 打开同一适配器，不连接共享运行时，也不留下记录。授权、密钥、MCP 配置和模型覆盖只存在于当前请求和内存 launch；运行时启动时用 `Harness.inspect()` 中止失去 launch 的原生 `pi.*` 运行，并排除未回答输入。

### 后台 worker 与结果交付

- 保存对话的 `turn` 操作注入 `delegate` 工具。调用捕获当前工作区、写入/命令授权、项目信任、模型/推理档位、本轮密钥和实际 MCP 工具子集，通过 `createTask()` 的单个事务创建 `background: true` 的任务、独立 worker conversation、`Location`、`EvidenceDoc`、`rill.task-admission` 条目和被动 submission 收据。
- worker 从空 transcript 开始，只收到任务目标和旧 attempt 摘要组成的提示词；没有 `delegate`，工具限于源工作的授权，默认 `maxCalls: 24`，模型选择存入 `EvidenceDoc.worker`。Durable 的 background 边界把 worker 排除在源回合取消与空闲等待之外。
- attempt 结束时，`finish()` 在同一个事务里记录 `EvidenceDoc`、调用 `origin.admit()` 写入被动 `rill.task-result` 条目（request ID 为 `rill.worker-result:<task>:<attempt>:<outcome>`）并提交终态或休眠。报告只含 outcome、最多 4,000 字符且脱敏的回答、验证原因、文件路径和剩余事项；不会复制 worker transcript 或触发源会话的模型请求。后续保存回合最多带入最近 5 条报告摘录，并声明为不可执行的数据。
- 聊天每秒以及每次回合/命令后调用 `activity`，刷新页脚运行任务数和未读结果通知；`/tasks`、`/tasks ID`、`/tasks cancel ID`、`/tasks resume ID` 通过运行时操作管理当前会话的后台任务。`rill task dispatch` 从脚本向工作区默认保存对话发起同样的任务；`resume` 对 worker 立即返回，不阻塞脚本。
- 缺少 API 密钥或之前用过 MCP 而后台启动未提供新配置时，worker 会在 `EvidenceDoc.waiting` 写入原因并休眠，等用户显式 `resume` 重新授权。重启后证据与结果仍在，但不会自动联系模型。

### 任务证据与恢复调整

- 每个任务仍有 `rill.task` v1 的 `start`/`recover` 阶段和 `Continue` 信号，但任务与 worker conversation 都在共享数据库中，不再有按任务 SQLite 文件、按任务 `flock`、只读快照或 `.cancel` 标记。永久取消使用 `Harness.abortTask()`，Ctrl+C 通过连接取消中止当前 attempt。
- `EvidenceDoc` 改为会话作用域的文档族，按原生 task ID 索引，`checkpointWhen` 每 16 个 delta 压缩。原因是 Durable 在任务终态结算时回收 task 作用域文档（[事故 010](https://github.com/carterwayneskhizeine/rill-agent/blob/ac3be91735e3b56d169923a2e8c5ca7ee84963d9/postmortem/010-shared-task-evidence.md)）；放在会话文档族后任务结束仍能读证据。
- Bash 调用在派发前保存意图和命令指纹，结果未知或进程重启时仍为 `started` 的调用记为 `unknown`；后续 attempt 换调用 ID 或超时也不能重放同一成功命令（[事故 011](https://github.com/carterwayneskhizeine/rill-agent/blob/ac3be91735e3b56d169923a2e8c5ca7ee84963d9/postmortem/011-task-shell-intent.md)）。写入效果仍用 `intent`/`beforeReplace`/`saved` 钩子，MCP 仍按 `[name, args]` 指纹阻止成功操作重放。
- `verify()` 在运行重新授权的检查命令/`--expect` 之后读取一次目标文件，比较当前哈希与预期或旧哈希，判定 `applied`、`not-applied`、`unknown`；旧 attempt 已 `saved` 的文件后来变化也判 `unknown`。检查通过且旧 attempt 没有结论或为 `interrupted` 时可直接完成并交付结果，不联系模型。

### 共享运行时回归修复

`ac3be91` 修复了迁移后在 `f4d3fa2` 仍失败的 22 个测试和几处真实行为问题，源码仓库 `docs/evaluation.md` 记录了逐项对照：

- 压缩前后使用同一个回复上下文投影估算，摘要输入单独报告；`SummaryUsage` 文档随会话保存摘要调用统计和用量，重开会话后上一回合统计一致（[事故 012](https://github.com/carterwayneskhizeine/rill-agent/blob/ac3be91735e3b56d169923a2e8c5ca7ee84963d9/postmortem/012-durable-context-reporting.md)）。
- 预检上下文预算拒绝仍发出包含 `context`、`resources` 和 `mcp` 的 `finish` 报告，不丢失项目指令截断等诊断。
- 输出长度截断包含 `toolCall` 时报告 `Incomplete tool request.` 且不派发工具；历史投影去掉未执行的调用片段，避免孤立调用进入下一请求（[事故 013](https://github.com/carterwayneskhizeine/rill-agent/blob/ac3be91735e3b56d169923a2e8c5ca7ee84963d9/postmortem/013-truncated-tool-request.md)）。非法参数与缺失调用 ID 分开诊断。
- 终端 `reply_end` 使用本次请求的 `thinkingLevel`，避免 Durable 保存的消息在事件发出时还未标注档位；MCP 超时/取消/协议错误在工具和回合报告中都保留未知说明；保存对话、MCP 和资源测试改用当前数值会话 ID、Durable 工具结果和脚本化请求体断言。

## 验证记录

源码提交记录（基于 `ac3be91`，Linux、Node 26.15.1、tmux、Bubblewrap、`strace`，临时 HOME、合成工作区和脚本化 provider/MCP）：

```text
npm run typecheck       通过
npm test                118 个测试通过（0 失败，0 跳过）
bash scripts/check      通过
git diff --check        通过
```

`f4d3fa2` 上的实时验证使用 `opencode-go/deepseek-v4.1-flash` 和合成清单项目：主回合两次模型请求返回后台任务 ID，下一回合回答无关算术题 `5`；worker 在独立对话读取源码、写出并重读报告，用四次模型请求和三次工具调用；Rill 独立比较报告字节并在源会话找到一条已结算交付收据，worker 回合耗时 6,234 ms、6,388 token。该实时运行不在本次离线测试中，本次文档更新没有重新发起付费模型请求。文档更新本身运行了文档仓库的 `npm run typecheck`、候选生产构建和页面检查。

## 局限与未验证部分

- 后台任务交付的是最终结果和文件/调用证据，没有持续进度流、工作线协调器或定时调度器；工作线、外部编码代理和定时跟进仍是后续步骤。
- 后台 `--check` 命令不支持，只支持精确文件 `--expect`。未知 Bash/MCP 效果必须检查后由 CLI `--accept-unknown` 显式接受；聊天 `/tasks resume` 不提供该开关。
- 自动启动的运行时依赖 Linux `flock` 和 Unix socket；长时间服务、SSH 会话管理器终止分离进程、网络文件系统、断电和跨机器场景没有验证。
- 新版本不自动导入旧 JSONL 会话或旧任务数据库；归档保留在原位置。每个客户端重新打开会话时会重放保存的结果条目，当前没有跨进程持久化的“已读”标记。
- 数据库保存可能敏感的对话、工具结果和 MCP 数据；`~/.rill` 的权限和本机同账号进程边界是当前信任模型。

## 留下来的经验

1. **让持久运行时管理所有生命周期，Rill 只保留策略和边界。** 共享 `Harness` 后，会话、任务、提交、文档和结果可以放进同一个事务和调度器；客户端协议、授权和密钥留在内存，避免把一次性能力写进数据库。
2. **文档作用域要和读取者的寿命匹配。** 任务终态会回收 task 作用域文档；需要终态后查看的证据应放在会话文档族，而不是临时 task 文档。事故 010 说明了只测试“运行中读取”会漏掉的问题。
3. **结果交付必须和 outcome 同事务、带稳定 request ID。** 被动 `admit` 加唯一 request ID 既不打断源回合，也让重启、重试和并发提交不会产生重复收据；报告要有界，并在进入后续模型提示词时标明是数据。
4. **迁移后要重新检查真实行为，不只为适配旧断言。** 回归修复中发现了投影口径不同、摘要用量丢失、截断片段进入下一请求和结构化预算拒绝丢失资源诊断，这些都在脚本化请求体测试中落地。
5. **重启后授权必须消失。** 没有活动 launch 的原生运行要被中止，任务要停在可恢复状态并等待新授权；文件和 MCP 的未知结果不能因为进程能重新打开数据库就自动重试。

继续阅读：[后台任务、工作线与委派](../walkthrough/background-tasks.md)、[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[会话保存与恢复](../walkthrough/saved-sessions.md)、[系统架构](../architecture/overview.md)、[快速开始](../getting-started.md) 和 [如何验证当前实现](../engineering/testing.md)。
