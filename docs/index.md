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
| [快速开始](./getting-started.md) | 发送第一条独立模型请求，并完成一次带工作区工具的工具回合 |
| [Agentic AI Systems](./learn/agent-harness.md) | 模型、Agent Loop 与 Harness 的区别 |
| [系统架构](./architecture/overview.md) | 从命令入口到模型请求、工具执行和结果校验的模块分工 |
| [源码导读](./walkthrough/model-request.md) | 沿着真实 TypeScript 代码读一次模型请求 |
| [工具循环导读](./walkthrough/tool-loop.md) | 工具调用怎样被检查、执行、配对并送回模型 |
| [工作区工具导读](./walkthrough/workspace-tools.md) | 文件读写、编辑和 Bash 检查的权限与隔离实现 |
| [会话保存与恢复导读](./walkthrough/saved-sessions.md) | 会话目录、跨进程锁、完整性检查与历史重建 |
| [上下文预算与压缩导读](./walkthrough/context-compaction.md) | 模型窗口预算、Pi 摘要、会话投影与压缩失败处理 |
| [交互式终端导读](./walkthrough/interactive-chat.md) | `rill chat` 的共享回合入口、TUI 事件、会话绑定与终端清理 |
| [建议消息导读](./walkthrough/suggestions.md) | 建议下一条消息的输入边界、超时取消、Tab 接受与独立用量 |
| [项目指令与 Skills 导读](./walkthrough/project-instructions-and-skills.md) | 信任边界、`AGENTS.md` 加载、Skill 发现、渐进披露与会话历史过滤 |
| [本地 MCP 工具导读](./walkthrough/mcp-tools.md) | 显式配置、协议发现、Schema 子集、`Outcome unknown` 与会话授权边界 |
| [保存的任务与崩溃恢复导读](./walkthrough/saved-tasks.md) | `rill task` 的 Pi Durable 任务数据库、单写者锁、写入钩子、崩溃恢复、会话修复与取消 |
| [工程实践](./engineering/testing.md) | 取消、错误处理、脚本化测试与测试边界 |
| [Harness 验收](./engineering/harness-acceptance.md) | Phase 1 的真实模型验收、脚本化回归与验证边界 |
| [参考项目](./references/index.md) | Pi、Letta Code、OpenClaw、Hermes、MiniMax Code、Pi Durable、Orca 等，以及 Rill 实际借鉴的部分 |
| [开发日志](./journal/phase-3-step-1.md) | Phase 1 第 1–6 步、Phase 2 各步骤、Phase 3 第一步的实现和验收记录 |
| [API 参考](./api/model-adapter.md) | ModelAdapter、AgentTool、工具参数与终端输出格式 |

:::info 当前进度
Phase 1 的六个步骤已经完成：独立终端可以完成单次模型请求、有界工具循环（默认提供 `echo`）、显式授权的工作区工具（`read`、`write`、`edit`、`bash`）、可保存和恢复的会话（`--new-session`、`--session`、`--list-sessions`）、按模型窗口计算的上下文预算与压缩（`RILL_CONTEXT_WINDOW`、摘要早期回合并保存压缩检查点），并通过真实模型、跨重启编码任务和失败恢复的 [Harness 验收](./engineering/harness-acceptance.md)。

Phase 2 的第 1–4 步已经完成：[`rill chat`](./walkthrough/interactive-chat.md) 提供 Linux 终端或 tmux 中的持续对话，自动按工作区保存会话，共享同一个回合入口；它支持启动时授予 `--allow-write` 和精确的 `--allow-bash` 命令、实时状态栏（工作区、git 分支、权限、模型与 Effort、上下文输入预算）、可选的[建议下一条消息](./walkthrough/suggestions.md)、可选的[项目指令与 Skills](./walkthrough/project-instructions-and-skills.md)（`--trust-project`、`RILL_SKILLS_DIRS`、`skill` 工具、`/skills`、`/skill`）以及[本地 MCP 工具](./walkthrough/mcp-tools.md)（`--mcp-config`、精确 `allowedTools`、`/mcp`）。终端布局与模型管理也已实现：两个客户端从同一份默认 Rill 身份和当前工作区提示词开始；聊天支持在窄终端中重排状态栏，用 `/login`、`/logout` 在 `~/.rill/auth.json` 管理供应商密钥，用 `/thinking` 或 `rill model --thinking` 选择模型支持的推理档位，用 `/model` 从已配置的模型中选择，用 `/status` 查看完整状态；消息中的可见思考与工具结果通过 Pi 组件分别显示，可点击或按 `Ctrl+O` 展开，`Page Up`/`Page Down` 滚动。每回合的模型和工具调用默认不设固定上限，只有设置 `RILL_MAX_CALLS` 时才限制。Phase 3 的第一步已经完成：[`rill task`](./walkthrough/saved-tasks.md) 可以创建、列出、查看、运行、恢复和取消保存的任务。每个任务保存在 `~/.rill/tasks/` 下独立的 SQLite 数据库中，由已发布的 Pi Durable 管理任务阶段、信号、等待和终态，Rill 用自己的 Linux `flock` 保证单写者，并继续负责命令行授权、写入与工具钩子、文件证据、会话修复和取消请求。一次尝试结束后，Rill 重新读取文件并运行检查，把结果连同 attempt 证据提交到 Durable；崩溃后的 `resume` 在等待会话锁并重新运行已授权检查之后判定 `applied`、`not-applied` 或 `unknown`，并在同一份证据上修复链接会话。任务由 Rill 自己的检查（`--expect` 与再次授权的 `--check` 命令）决定是否完成，模型文本不参与判定；任务只在启动它的命令行前台执行，恢复使用本次命令行重新授予的权限和模型。两个客户端的系统提示词也改为更简短的身份介绍：一般问候只报名字和几项帮助，模型、供应商、运行时与 Orca 只在被明确询问或真实工具提供访问时提及。测试已迁移到各 package 的 `test/` 目录。

尚未实现的部分保持不变：Phase 2 第五步 Harness 效率仍在进行，实验性 `history` 默认关闭（`RILL_HISTORY=1` 且会话已有摘要时才启用）；后台 worker、工作线与委派、外部编码代理、定时跟进、个人记忆和其他客户端仍是后续计划。

模型访问、Agent Loop、工具、token 估算、摘要生成、会话存储、MCP 协议和保存任务的生命周期使用 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp`、`@earendil-works/pi-schema`、`@earendil-works/pi-tui`、`@earendil-works/pi-durable` 和 `@earendil-works/chord` 的 npm 公开接口；Rill 自己保留默认身份与系统提示词组装、本地密钥文件和密钥优先级、推理档位校验、整批检查、权限边界、MCP 配置与信任、可选的回合调用上限、失败判定、预算与压缩策略、终端渲染与状态摘要、会话目录与跨进程锁，以及任务命令、输入校验、request ID 去重、单写者 `flock`、写入和 MCP 证据、文件比较与会话修复、取消请求和退出码。跨进程会话锁使用 `proper-lockfile`，任务数据库使用 Linux `flock`。

`rill model` 默认调用仍然既不读取历史，也不保存会话；只有传入 `--new-session` 或 `--session ID` 才会保存会话并在后续回合恢复历史或执行压缩。`rill chat` 会自动保存会话，但它和 `rill model` 一样不会从会话恢复之前的系统指令、项目指令、选中 Skill 或工具授权；这些都在每个回合按当前文件和当前参数重新加载。`rill task` 也从不把保存的任务当成授权，链接的会话只提供对话历史。
:::

手册对应的源码版本：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。在这个提交上，Linux、Node 26.15.1 环境运行 `npm run typecheck` 通过，`npm test` 的 171 个测试全部通过（0 失败，0 跳过，含 tmux 伪终端、Bubblewrap 沙箱、本地密钥存储、任务数据库与崩溃恢复和 MCP 真实 stdio 进程测试）。工程设计以 [rill-agent](https://github.com/carterwayneskhizeine/rill-agent) 仓库为准。
