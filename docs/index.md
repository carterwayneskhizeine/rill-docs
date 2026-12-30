---
title: Rill Developer Handbook
slug: /
description: 从真实代码学习 Agentic AI Systems
---

# Rill Developer Handbook

通过自己开发的 Rill Agent，理解一个 AI Agent 从模型调用到自主执行任务的整个过程。

这不只是使用手册。它记录实际实现、设计取舍、源码入口、调试方法和可重复的实验。每次开发完成一个功能，再把对应知识补充到手册中。

## 从哪里开始

| 栏目 | 你会学到什么 |
|---|---|
| [快速开始](./getting-started.md) | 发送独立模型请求、会话、工作区工具、聊天、任务和后台派发 |
| [Agentic AI Systems](./learn/agent-harness.md) | 模型、Agent Loop 与 Harness 的区别，以及 Rill 当前边界 |
| [系统架构](./architecture/overview.md) | 从终端客户端、共享运行时到 Pi Durable、SQLite 和工具的模块分工 |
| [一次模型请求如何完成](./walkthrough/model-request.md) | `rill model` 的内存路径与运行时路径、Durable 提交和模型流包装 |
| [工具循环如何工作](./walkthrough/tool-loop.md) | Durable 任务调度、整批检查、`defineTool()` 包装与失败规则 |
| [工作区工具与权限隔离](./walkthrough/workspace-tools.md) | 文件读写、编辑和 Bash 检查的权限与隔离实现 |
| [权限模式与审批](./walkthrough/permissions.md) | 全局 `rill` 入口、四种交互式权限模式、审批对话框、后台继承与工作区 Bash 沙箱 |
| [会话保存与恢复](./walkthrough/saved-sessions.md) | 本地运行时、`runtime.sqlite`、对话打开、历史投影与旧 JSONL 归档 |
| [上下文预算与压缩](./walkthrough/context-compaction.md) | 模型窗口预算、Durable 原生压缩、当前回合保护与摘要用量 |
| [交互式终端 rill chat](./walkthrough/interactive-chat.md) | TUI 事件、`/status`、斜杠命令、`/tasks` 与终端清理 |
| [建议消息如何生成](./walkthrough/suggestions.md) | 受限建议请求、超时取消、Tab 接受与独立用量 |
| [项目指令与 Skills](./walkthrough/project-instructions-and-skills.md) | 信任边界、`AGENTS.md`、Skill 发现、渐进披露与历史过滤 |
| [本地 MCP 工具](./walkthrough/mcp-tools.md) | 显式配置、协议发现、Schema 子集、`Outcome unknown` 与授权边界 |
| [保存的任务与崩溃恢复](./walkthrough/saved-tasks.md) | `rill task` 的 Durable 生命周期、证据日记、崩溃恢复、取消与退出码 |
| [后台任务、工作线与委派](./walkthrough/background-tasks.md) | `delegate`、`rill task dispatch`、独立 worker conversation、结果交付与 `/tasks` |
| [Midi Rill：启动器、补丁、托管插件与升级](./walkthrough/midi-rill.md) | `rill midi` 私有 profile、Pi Roam 1.12.0 补丁与 `PI_ROAM_DISCOVERY`、共享身份和主对话、托管 Coordinator 插件、项目指令/Skills/MCP、独立升级与回滚 |
| [Pi Roam Coordinator 源码研究](./references/pi-roam-coordinator.md) | 协调器工作区、线程与报告调用链、存储结构、权限边界以及与 Midi Rill 的兼容性 |
| [工程实践](./engineering/testing.md) | 脚本化测试、真实启动器、tmux 与测试边界 |
| [Harness 验收](./engineering/harness-acceptance.md) | Phase 1 的真实模型验收、脚本化回归与验证边界 |
| [参考项目](./references/index.md) | Pi、Pi Durable、Pi Roam、MiniMax Code、Orca、Batty 等，以及 Rill 实际借鉴的部分 |
| [开发日志](./journal/cli-permissions-and-upgrades.md) | Phase 1、Phase 2、Phase 3、Roam 接入、权限模式与 Midi 升级的实现与验收记录 |
| [API 参考](./api/model-adapter.md) | ModelAdapter、AgentTool、工具参数、事件与终端输出格式 |

:::info 当前进度
Phase 1 的六个步骤已经完成：独立终端可以完成单次模型请求、工具循环、显式授权的工作区工具、可保存和恢复的会话、上下文预算与压缩，并通过真实模型、跨重启编码任务和失败恢复的 [Harness 验收](./engineering/harness-acceptance.md)。

Phase 2 的第 1–4 步、终端布局与模型管理已经完成：[`rill chat`](./walkthrough/interactive-chat.md) 提供 Linux 终端或 tmux 中的持续对话，按工作区自动保存会话；全局 `rill` 命令不带子命令时从当前目录打开聊天；交互式[权限模式与审批](./walkthrough/permissions.md)提供 Ask for approval、Approve for me、Full Access 和 Read Only，旧 `--allow-write`、精确 `--allow-bash` 和 `--allow-all`（Full Access 旧写法）保持兼容，Bash 在只读或工作区 Bubblewrap 沙箱中执行；还支持实时状态栏、`/status`、`/copy`、`/permissions`、可选的[建议下一条消息](./walkthrough/suggestions.md)、可选的[项目指令与 Skills](./walkthrough/project-instructions-and-skills.md)（`--trust-project`、`RILL_SKILLS_DIRS`、`skill` 工具、`/skills`、`/skill`）、[本地 MCP 工具](./walkthrough/mcp-tools.md)（`--mcp-config`、精确 `allowedTools`、`/mcp`）、本地密钥 `~/.rill/auth.json` 与 `/login`、`/logout`、`/thinking`、`/model`，以及默认展开的可见思考和工具区块显示。Phase 2 第五步 Harness 效率仍在进行，实验性 `history` 默认关闭（`RILL_HISTORY=1` 且会话已有摘要时启用）。

Phase 3 的第 1–3 步已经完成。当前使用一个常驻的本地运行时和共享的 Pi Durable `Harness`，通过 Unix socket 为 `rill model` 保存会话、`rill chat`、[`rill task`](./walkthrough/saved-tasks.md) 和后台 worker 服务；对话、任务、提交、文档和证据都保存在 `~/.rill/runtime.sqlite`。`rill model` 不带会话参数时在客户端内存中使用同一套对话适配器，不留下记录。保存任务由 Durable 管理 `rill.task`、`Continue` 信号和原生模型运行，Rill 用内存 launch 保存当前授权，用 `write`/编辑效果、Bash/MCP 意图和指纹、文件检查和重新授权的命令决定 `passed`、`failed`、`unverified`、`unknown` 或 `cancelled`；崩溃后 `resume` 重新验证文件，不重复已完成写入。后台工作通过保存对话里的 `delegate` 工具或 `rill task dispatch` 创建独立 worker conversation，结果在提交 outcome 的同一事务中写成源会话的被动 `rill.task-result` 条目，不触发额外模型请求；聊天显示运行任务数并通过 `/tasks` 查看、取消或恢复。第三步加入工作线：同回合可委派多个独立目标，`workline` 把它们归到一个 Durable 后台父任务下；运行时最多两个后台 worker 同时执行，其余显示 `queued`，`readOnly` 任务恢复时仍只读；报告按当前任务/attempt 匹配，取消时清空旧回答，聊天用 `Displayed` 游标确认已显示通知；模型可用 `task_status` 查最近 16 个任务状态，CLI 支持 `rill task list --workline` 和 `rill task wait`。旧 JSONL 会话和旧按任务数据库只作为归档保留，不自动迁移。详细实现见[Phase 3 第二步日志](./journal/phase-3-step-2.md) 和 [第三步日志](./journal/phase-3-step-3.md)。

仓库还维护第二个产品 Midi Rill：`rill midi` 在 `~/.rill/roam/` 私有 profile 中运行单独安装的官方 `@earendil-works/pi-roam` 1.12.0，使用仓库的 [1.12.0 补丁](./walkthrough/midi-rill.md) 在发现路径前应用 `PI_ROAM_DISCOVERY`，并通过一个 Roam 插件提供与 CLI 共用的 Rill 身份、当前模型区段和主对话星标。已完成的接入步骤包括安装与隔离启动、owner 登录、原生模型会话、身份插件、项目指令/Skills/MCP 访问、独立升级和恢复（`rill midi upgrade --check`、带 SQLite 快照和 vault key 的备份切换、失败自动恢复与 `rollback`），以及步骤 2.1 的[托管 Coordinator 插件](./journal/coordinator-plugin.md)：按允许列表通过 Roam 原生插件源安装、开关、备份恢复和更新 `badlogic.coordinator`，并把已安装插件纳入候选兼容检查和演练。Coordinator 的 worker 协作与 Activity 扩展、Automation、外部代理、个人记忆和跨界面交接尚未实现；真实生产升级、跨版本数据库迁移和 Coordinator 模型运行仍未执行。源码研究见 [Pi Roam Coordinator 源码研究](./references/pi-roam-coordinator.md)。

尚未实现的部分：外部编码代理适配器、定时跟进、个人记忆、自动 Skill 学习、远程 MCP、其他设备客户端，以及终端侧的持续进度流和跨会话协调器；Midi 侧已托管 Coordinator 插件，但其 worker 协作和 Activity 扩展仍在后续步骤。它们在路线中仍是后续步骤。
:::

模型访问、Agent Loop 调度、工具、token 估算、会话/任务/文档事务、MCP 协议和终端组件使用 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp`、`@earendil-works/pi-schema`、`@earendil-works/pi-tui`、`@earendil-works/pi-durable` 和 `@earendil-works/chord` 的 npm 公开接口。Rill 自己保留默认身份与系统提示词组装、本地密钥和密钥优先级、推理档位校验、整批工具检查、权限边界、MCP 配置与信任、可选的调用上限、失败判定、预算与压缩策略、终端渲染与状态摘要、本地运行时进程锁与 socket、任务准入与 worker 结果交付、写入/Bash/MCP 证据、文件比较与恢复判定，以及取消和退出码。

`rill model` 默认调用既不读取历史也不保存会话；只有 `--new-session` 或 `--session ID` 才保存并通过共享运行时恢复历史或压缩。`rill chat` 自动保存会话，但和 `rill model` 一样不会从保存对话恢复系统指令、项目指令、选中 Skill、工具授权、权限模式、MCP 授权或推理档位；这些都在每个回合按当前文件和当前参数重新加载。`rill task` 也从不把保存的任务当成授权。

手册对应的源码版本：[`da31b7a`](https://github.com/carterwayneskhizeine/rill-agent/tree/da31b7ae74602996d83bfa963095383486f2734a)。本次文档更新在干净的源码基线上实际运行了完整离线 `npm test`（结果见[如何验证当前实现](./engineering/testing.md)），并运行了文档仓库的 `npm run typecheck` 与生产构建；源码仓库另记录了真实模型和 Midi 升级验收。工程设计以 [rill-agent](https://github.com/carterwayneskhizeine/rill-agent) 仓库为准。
