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
| [工程实践](./engineering/testing.md) | 取消、错误处理、脚本化测试与测试边界 |
| [参考项目](./references/index.md) | Pi、Letta Code、OpenClaw、Hermes 等，以及 Rill 实际借鉴的部分 |
| [开发日志](./journal/phase-1-step-3.md) | Phase 1 已完成步骤、npm 包迁移、验证记录和历史教训 |
| [API 参考](./api/model-adapter.md) | ModelAdapter、AgentTool、工具参数与终端输出格式 |

:::info 当前进度
Phase 1 的第 1–3 步已经实现：独立终端可以完成单次模型请求、有界工具循环（默认提供 `echo`）以及显式授权的工作区工具（`read`、`write`、`edit`、`bash`）。不再需要旧的 Pi CLI 和记忆实验。

第 1–3 步现在直接使用 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-schema` 的 npm 公开接口；Rill 自己保留系统提示词、整批检查、权限边界、回合上限和失败判定。2026-12-27 的三次迁移提交删除了之前复制的 Agent Loop、类型定义和工具源码，细节见 [npm 包迁移记录](./journal/phase-1-npm-packages.md)。

第 4–6 步尚未实现：会话持久化与恢复、上下文组装与压缩、完整的 Harness 验收。当前每次调用都是一个全新回合，进程结束后不保留会话。
:::

手册对应的源码版本：[`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/tree/23b6c69b0e853c29d20278d4e88ccbc48d747e40)。在这个提交上，Linux、Node 26.15.1 环境运行 `npm run typecheck` 通过，`npm test` 的 40 个测试全部通过（含 Bubblewrap 沙箱测试）。工程设计以 [rill-agent](https://github.com/carterwayneskhizeine/rill-agent) 仓库为准。
