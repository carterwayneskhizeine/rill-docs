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
| [工程实践](./engineering/testing.md) | 取消、错误处理、脚本化测试与测试边界 |
| [Harness 验收](./engineering/harness-acceptance.md) | Phase 1 的真实模型验收、脚本化回归与验证边界 |
| [参考项目](./references/index.md) | Pi、Letta Code、OpenClaw、Hermes 等，以及 Rill 实际借鉴的部分 |
| [开发日志](./journal/phase-1-step-6.md) | Phase 1 第 1–6 步实现、验收记录和经验 |
| [API 参考](./api/model-adapter.md) | ModelAdapter、AgentTool、工具参数与终端输出格式 |

:::info 当前进度
Phase 1 的六个步骤已经完成：独立终端可以完成单次模型请求、有界工具循环（默认提供 `echo`）、显式授权的工作区工具（`read`、`write`、`edit`、`bash`）、可保存和恢复的会话（`--new-session`、`--session`、`--list-sessions`）、按模型窗口计算的上下文预算与压缩（`RILL_CONTEXT_WINDOW`、摘要早期回合并保存压缩检查点），并通过真实模型、跨重启编码任务和失败恢复的 [Harness 验收](./engineering/harness-acceptance.md)。

模型访问、Agent Loop、工具、token 估算、摘要生成和会话存储使用 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-schema` 的 npm 公开接口；Rill 自己保留系统提示词、整批检查、权限边界、回合上限、失败判定、预算与压缩策略，以及会话目录、跨进程锁、完整性检查、切点选择和历史组装。跨进程锁使用 `proper-lockfile`。

默认调用仍然既不读取历史，也不保存会话；只有传入 `--new-session` 或 `--session ID` 才会保存会话并在此后的回合中恢复历史或执行压缩。Skills、MCP、个人记忆和后台任务尚未实现。
:::

手册对应的源码版本：[`12a61d9`](https://github.com/carterwayneskhizeine/rill-agent/tree/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45)。在这个提交上，Linux、Node 26.15.1 环境运行 `npm run typecheck` 通过，`npm test` 的 53 个测试全部通过（含 Bubblewrap 沙箱测试）。工程设计以 [rill-agent](https://github.com/carterwayneskhizeine/rill-agent) 仓库为准。
