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
| [权限模式与审批](./walkthrough/permissions.md) | 全局 `rill` 入口、四种交互式权限模式、审批对话框、后台继承与 Bash 宿主机执行 |
| [会话保存与恢复](./walkthrough/saved-sessions.md) | 本地运行时、`runtime.sqlite`、对话打开、历史投影与旧 JSONL 归档 |
| [上下文预算与压缩](./walkthrough/context-compaction.md) | 模型窗口预算、Durable 原生压缩、当前回合保护与摘要用量 |
| [交互式终端 rill chat](./walkthrough/interactive-chat.md) | TUI 事件、`/session`、`@` 文件引用、会话命名/分支/导出、`/tasks` 与终端清理 |
| [建议消息如何生成](./walkthrough/suggestions.md) | 受限建议请求、超时取消、Tab 接受与独立用量 |
| [项目指令与 Skills](./walkthrough/project-instructions-and-skills.md) | 信任边界、`AGENTS.md`、Skill 发现、渐进披露与历史过滤 |
| [本地 MCP 工具](./walkthrough/mcp-tools.md) | 显式配置、协议发现、Schema 子集、`Outcome unknown` 与授权边界 |
| [保存的任务与崩溃恢复](./walkthrough/saved-tasks.md) | `rill task` 的 Durable 生命周期、证据日记、崩溃恢复、取消与退出码 |
| [后台任务、工作线与委派](./walkthrough/background-tasks.md) | `delegate`、`rill task dispatch`、独立 worker conversation、结果交付与 `/tasks` |
| [Midi Rill：启动器、原生插件与升级](./walkthrough/midi-rill.md) | `rill midi` 私有 profile 与环境继承、版本无关适配规则与 `PI_ROAM_DISCOVERY`、共享身份和主对话、原生插件管理、项目指令/Skills/MCP、独立升级与回滚 |
| [工程实践](./engineering/testing.md) | 脚本化测试、真实启动器、tmux 与测试边界 |
| [Harness 验收](./engineering/harness-acceptance.md) | Phase 1 的真实模型验收、脚本化回归与验证边界 |
| [参考项目](./references/index.md) | Pi、Pi Durable、Pi Roam、MiniMax Code、Orca、Batty 等，以及 Rill 实际借鉴的部分 |
| [长时记忆研究](./references/long-term-memory.md) | 个人记忆调研（Route C）、MemFS v2 布局、借鉴与设计边界 |
| [记忆 API](./api/memory.md) | memory/recall/learning/memory-worker 远程契约、模型可见记忆工具 |
| [开发日志](./journal/cli-permissions-and-upgrades.md) | Phase 1、Phase 2、Phase 3、Roam 接入、权限模式与 Midi 原生插件和升级的实现与验收记录 |
| [API 参考](./api/model-adapter.md) | ModelAdapter、AgentTool、工具参数、事件与终端输出格式 |

:::info 当前进度
Phase 1 的六个步骤已经完成：独立终端可以完成单次模型请求、工具循环、显式授权的工作区工具、可保存和恢复的会话、上下文预算与压缩，并通过真实模型、跨重启编码任务和失败恢复的 [Harness 验收](./engineering/harness-acceptance.md)。

Phase 2 的第 1–4 步、终端布局与模型管理已经完成：[`rill chat`](./walkthrough/interactive-chat.md) 提供 Linux 终端或 tmux 中的持续对话，按工作区自动保存会话；全局 `rill` 命令不带子命令时从当前目录打开聊天；交互式[权限模式与审批](./walkthrough/permissions.md)提供 Ask for approval、Approve for me、Full Access 和 Read Only，旧 `--allow-write`、精确 `--allow-bash` 和 `--allow-all`（Full Access 旧写法）保持兼容，Bash 在只读或宿主机执行；还支持实时状态栏、`/session`、`/copy`、`/permissions`、`@` 工作区文件引用，会话命名、分支浏览、历史导出、手动压缩与持久化项目信任（`/name`、`/rename`、`/tree`、`/fork`、`/clone`、`/export`、`/compact`、`/trust`、`/reload`、`/settings`、`/changelog`），可选的[建议下一条消息](./walkthrough/suggestions.md)、可选的[项目指令与 Skills](./walkthrough/project-instructions-and-skills.md)（`--trust-project`、`RILL_SKILLS_DIRS`、`skill` 工具、`/skills`、`/skill`）、[本地 MCP 工具](./walkthrough/mcp-tools.md)（`--mcp-config`、精确 `allowedTools`、`/mcp`）、本地密钥 `~/.rill/auth.json` 与 `/login`、`/logout`、`/thinking`、`/model`，以及默认展开的可见思考和工具区块显示。Phase 2 第五步 Harness 效率仍在进行，实验性 `history` 默认关闭（`RILL_HISTORY=1` 且会话已有摘要时启用）。

Phase 3 的第 1–3 步已经完成。当前使用一个常驻的本地运行时和共享的 Pi Durable `Harness`，通过 Unix socket 为 `rill model` 保存会话、`rill chat`、[`rill task`](./walkthrough/saved-tasks.md) 和后台 worker 服务；对话、任务、提交、文档和证据都保存在 `~/.rill/runtime.sqlite`。`rill model` 不带会话参数时在客户端内存中使用同一套对话适配器，不留下记录。保存任务由 Durable 管理 `rill.task`、`Continue` 信号和原生模型运行，Rill 用内存 launch 保存当前授权，用 `write`/编辑效果、Bash/MCP 意图和指纹、文件检查和重新授权的命令决定 `passed`、`failed`、`unverified`、`unknown` 或 `cancelled`；崩溃后 `resume` 重新验证文件，不重复已完成写入。后台工作通过保存对话里的 `delegate` 工具或 `rill task dispatch` 创建独立 worker conversation，结果在提交 outcome 的同一事务中写成源会话的被动 `rill.task-result` 条目，不触发额外模型请求；聊天显示运行任务数并通过 `/tasks` 查看、取消或恢复。第三步加入工作线：同回合可委派多个独立目标，`workline` 把它们归到一个 Durable 后台父任务下；运行时最多两个后台 worker 同时执行，其余显示 `queued`，`readOnly` 任务恢复时仍只读；报告按当前任务/attempt 匹配，取消时清空旧回答，聊天用 `Displayed` 游标确认已显示通知；模型可用 `task_status` 查最近 16 个任务状态，CLI 支持 `rill task list --workline` 和 `rill task wait`。旧 JSONL 会话和旧按任务数据库只作为归档保留，不自动迁移。详细实现见[Phase 3 第二步日志](./journal/phase-3-step-2.md) 和 [第三步日志](./journal/phase-3-step-3.md)。

仓库还维护第二个产品 Midi Rill：`rill midi` 在 `~/.rill/roam/` 私有 profile 中运行单独安装的官方 `@earendil-works/pi-roam` 1.12.0，使用版本无关的[适配规则](./walkthrough/midi-rill.md)在发现路径前应用 `PI_ROAM_DISCOVERY`，并通过一个 Roam 插件提供与 CLI 共用的 Rill 身份、当前模型区段和固定 Rill 主对话入口（普通会话列表之外的 **Main chat** 条目），以及私有个人记忆（MemFS v2 文件树、`human.md`、`persona.md`、`MEMORY.md` 和外部文件夹、本地 Git 仓库和 Memory 页面）。已完成的接入步骤包括安装与隔离启动、owner 登录、原生模型会话、身份插件、项目指令/Skills/MCP 访问、独立升级和恢复（`rill midi upgrade --check`、带 SQLite 快照和 vault key 的备份切换、失败自动恢复与 `rollback`）、环境继承与 Tavily 配置复用、Pi Roam 原生插件管理与版本无关适配。真实生产服务已经通过升级路径部署版本无关适配；没有高于 1.12.0 的真实官方发布可用于跨版本数据库迁移。

尚未实现的部分：自动 Skill 安装、嵌入向量检索与语义搜索、外部编码代理适配器、定时跟进、远程 MCP、其他设备客户端，以及终端侧的持续进度流和跨会话协调器；Midi 侧的 Automation、外部代理和跨界面交接仍是后续步骤。它们在路线中仍是后续步骤。
:::

模型访问、Agent Loop 调度、工具、token 估算、会话/任务/文档事务、MCP 协议和终端组件使用 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp`、`@earendil-works/pi-schema`、`@earendil-works/pi-tui`、`@earendil-works/pi-durable` 和 `@earendil-works/chord` 的 npm 公开接口。Rill 自己保留默认身份与系统提示词组装、本地密钥和密钥优先级、推理档位校验、整批工具检查、权限边界、MCP 配置与信任、可选的调用上限、失败判定、预算与压缩策略、终端渲染与状态摘要、本地运行时进程锁与 socket、任务准入与 worker 结果交付、写入/Bash/MCP 证据、文件比较与恢复判定，以及取消和退出码。

`rill model` 默认调用既不读取历史也不保存会话；只有 `--new-session` 或 `--session ID` 才保存并通过共享运行时恢复历史或压缩。`rill chat` 自动保存会话，但和 `rill model` 一样不会从保存对话恢复系统指令、项目指令、选中 Skill、工具授权、权限模式、MCP 授权或推理档位；这些都在每个回合按当前文件和当前参数重新加载。`rill task` 也从不把保存的任务当成授权。

手册对应的源码版本：[`555cfe1`](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c)。本次文档更新在干净的源码基线上实际运行了完整离线 `npm test`：228 个测试全部通过（0 失败、0 跳过，耗时 387.1 秒，结果见[如何验证当前实现](./engineering/testing.md)），并运行了文档仓库的 `npm run typecheck` 与生产构建；源码仓库另记录了真实模型和 Midi 升级验收。工程设计以 [rill-agent](https://github.com/carterwayneskhizeine/rill-agent) 仓库为准。
