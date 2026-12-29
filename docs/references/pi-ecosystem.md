---
title: Pi 生态与派生 Harness 调研
---

源码基线：[`6c0a677`](https://github.com/carterwayneskhizeine/rill-agent/tree/6c0a677f8f3d461b69a3492ab121d3548d594ca5)。调研记录在 2026-12-28 完成，源码文档位于 [rill-agent/docs/reference](https://github.com/carterwayneskhizeine/rill-agent/tree/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference)，汇总页为 [pi-ecosystem/README.md](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/pi-ecosystem/README.md)。这些项目是静态源码阅读：调研自身没有安装、构建或运行它们；Phase 3 随后采用了已发布的 `@earendil-works/pi-durable` 与 `@earendil-works/chord`，并把 Durable 扩展到保存对话、工具循环和后台 worker；其余项目仍未被 Rill 依赖。参考项目的能力不等于 Rill 已实现。

## 1. 项目关系分类

| 关系 | 项目 | 源码笔记 | 阅读重点 |
|---|---|---|---|
| Pi 上游 | Pi、Pi Durable | [pi](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/pi/README.md)、[pi-durable](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/pi-durable/README.md) | `@earendil-works/*` 包；Pi Durable 用 `pi-ai` 和 Chord 实现持久对话、任务与文档运行时 |
| 进程内库消费者 | Rill、Letta Code、harness-pi、PI-Desktop、EasyMint | [letta-code](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/letta-code/README.md)、[harness-pi](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/harness-pi/README.md)、[pi-desktop](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/pi-desktop/README.md)、[easymint](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/easymint/README.md) | Rill 用七个 Pi 包和 Chord；harness-pi 只用 `pi-ai` 自写循环；其余各自有自己的宿主或权限层 |
| Fork 或内嵌 Pi | oh-my-pi、MiniMax Code、GSD Pi、Prime Agent（后改为 Rust，无 Pi 运行时依赖） | [oh-my-pi](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/oh-my-pi/README.md)、[minimax-code](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/minimax-code/README.md)、[gsd-pi](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/gsd-pi/README.md)、[prime-agent](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/prime-agent/README.md) | 展示内嵌或 fork 后的维护成本、SQLite 工作流和验证证据 |
| 外部进程包装与控制面 | Pi-Harness、pi-agent-harness、Orca、OpenClaw（只保留 `pi-tui`） | [pi-harness](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/pi-harness/README.md)、[pi-agent-harness](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/pi-agent-harness/README.md)、[orca/current-reading](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/orca/current-reading.md)、[openclaw](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/openclaw/README.md) | 通过 RPC/SDK 或重新实现运行时控制 Agent；任务、派发、恢复与收据记录 |
| 部署示例 | code-offline | [code-offline](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/code-offline/README.md) | 把旧 Pi CLI 和 llama.cpp 打在一起的 Docker 示例 |
| 相邻助手与协调器 | Hermes Agent、Alma、Batty、Orca | [hermes-agent](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/hermes-agent/README.md)、[alma](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/alma/README.md)、[batty](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/batty/README.md) | 记忆、定时、委派、持久任务和用户确认规则；Batty 构建在 Pi Durable 上 |

## 2. 与 Rill 当前实现相关的机制

调研比较了各项目的循环、会话、上下文压缩、工具/MCP/Skills、任务协调和记忆。与 Rill 当前实现直接相关的是任务、后台 worker 与持久对话：

| 机制 | 主要参考 | Rill 的实现 |
|---|---|---|
| 在效果前后保存意图与结果（effect sandwich） | Pi Durable、Batty | `writeText()` 在写临时文件前记录旧/新内容哈希，替换前检查信号，回读后记录 `saved`；Bash/MCP 在派发前记录意图和指纹，崩溃后由 `resume` 读文件判定 `applied`、`not-applied` 或 `unknown`，见[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)。 |
| 任务、attempt 与未知结果分离 | Orca、GSD Pi | 每个保存任务是一个 Durable `rill.task`，attempt 结果存入 `EvidenceDoc`；无法确定时不猜测，保持 `unknown`，只有 `--accept-unknown` 才继续。 |
| 用 request ID 与内容比较实现幂等创建 | Pi Durable、Orca | 源会话通过 `submissionByRequest()` 查找 `rill.task-*` 准入收据并用完整内容比较去重；后台结果收据使用稳定的 `rill.worker-result:<task>:<attempt>:<outcome>` request ID。 |
| 单 owner 与迟到写入防护 | Orca、GSD Pi | 本地运行时进程用 `runtime.lock` 的 Linux `flock` 保证唯一可写 Harness；客户端经 socket 共享连接，没有活动 launch 请求无法调用模型或工具，重启时中止失去权限的原生运行。 |
| 由宿主检查完成，而不是模型报告 | GSD Pi、Orca | Rill 自己比较 `--expect` 文件并运行被授权的 `--check` 命令；模型文本不决定任务完成。 |
| 独立 worker conversation | Batty | 后台任务拥有自己的空 transcript、模型历史和授权工具，只接收任务提示词；结果以有界被动条目写回源会话，不复制 worker transcript，见[后台任务、工作线与委派](../walkthrough/background-tasks.md)。 |
| 工作线父任务与并发队列 | Batty、MiniMax Code、Orca | 命名 `workline` 用 `rill.workline` 父任务和原生 `allSettled` 等待子任务；运行时最多两个后台 worker 同时执行，其余进入可取消队列；`readOnly` 限制跨恢复保留，`task_status` 返回当前状态，`Displayed` 确认已显示通知。 |
| 每回合工具与压缩钩子 | Pi Durable | `GenerationTask`、`ToolTask`、`CompactionTask` 钩子在 Durable 循环上施加 Rill 的整批检查、工具停止、预算和当前回合压缩保护。 |

仍在开放的研究方向包括前置摘要或只改视图的压缩、缓存稳定的 Skill/MCP 目录、流完整性检测和循环保护（Phase 2 第五步效率测量）；外部编码代理（MiniMax SDK/ACP 候选）和持久化定时跟进属于 Phase 3 后续步骤；工作线在第三步已经实现。这些方向在路线中仍是计划或候选，不能当成当前功能。

## 3. 当前不建议引入的技术

- **fork 或内嵌 Pi。** oh-my-pi、MiniMax Code、GSD Pi 和 OpenClaw 展示了维护补丁、运行时副本和版本偏移的成本；Rill 保持公开 npm 导出边界，使用 Pi Durable 的公开 `Harness`、extension/工具 hooks、文档、任务和事务 API。
- **把 Durable 当作可以不经包装直接暴露给用户的安全边界。** Durable 假定单写者且 API 仍标注实验性；Rill 仍需要运行时进程锁、私有目录权限、每回合内存 launch 授权、工作区隔离、文件证据、密钥和终端策略，并固定测试过的依赖版本。
- **完整的 Rust/Python 守护进程栈或桌面平台。** Prime Agent、PI-Desktop、EasyMint、Pi-Harness、OpenClaw 和 Orca 的 Electron、移动端、中继、通道与多用户状态远超 Rill 当前的单机终端范围。
- **AGPL 或带额外限制的代码。** Pi-Harness 及其插件 SDK 是 AGPL-3.0-only 并附带 README 附加限制，不能直接复制进 MIT 的 Rill。
- **在当前工具规模下引入 Tool Search、程序化工具调用或 JavaScript 沙箱。** Rill 只有一个本地 MCP 服务器和少量工具，应先测量再决定。
- **在记忆设计完成前加入向量数据库或自动 Skill 写入器。** Alma、Hermes、OpenClaw 和 Letta Code 的生命周期设计可作为未来参考；Rill 当前 `skill` 工具是只读的，自动学习属于后续工作。

## 4. 阅读建议

先读汇总的 [Pi ecosystem survey](https://github.com/carterwayneskhizeine/rill-agent/blob/6c0a677f8f3d461b69a3492ab121d3548d594ca5/docs/reference/pi-ecosystem/README.md)，再按当前问题选择项目笔记；对照本手册的[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[后台任务、工作线与委派](../walkthrough/background-tasks.md)、[Phase 3 第二步日志](../journal/phase-3-step-2.md)、[第三步日志](../journal/phase-3-step-3.md)、[本地 MCP 工具](../walkthrough/mcp-tools.md)和[工具循环如何工作](../walkthrough/tool-loop.md)，区分三类事实：参考项目源码里观察到什么、Rill 实际实现了什么、路线中仍只是计划什么。MiniMax Code 与 Pi 包入口的单独整理见 [MiniMax Code](./minimax-code.md) 和 [earendil-works 与 Pi 包](./earendil-works.md)。

调研本身的限制：所有项目均为 2026-12-28 的静态阅读，没有执行项目测试、基准或崩溃实验；MiniMax 报告中的性能数字是作者结果，笔记只核对机制和能看到的常量。具体阅读提交、日期、许可证和限制记录在各项目笔记顶部。
