---
title: Rill Developer Handbook
slug: /
description: 从真实代码学习 Agentic AI Systems
---

# Rill Developer Handbook

通过自己开发的 Rill Agent，理解一个 AI Agent 从模型调用到自主执行任务的整个过程。

这不只是使用手册。它将记录实际实现、设计取舍、源代码入口、调试方法和可重复的实验。每次开发完成一个功能，再把对应知识补充到手册中。

## 从哪里开始

| 栏目 | 你会学到什么 |
|---|---|
| [快速开始](./getting-started.md) | 在终端发送第一条独立模型请求 |
| [Agentic AI Systems](./learn/agent-harness.md) | 模型、Agent Loop 与 Harness 的区别 |
| [系统架构](./architecture/overview.md) | 从用户输入到模型流式输出的数据流 |
| [源码导读](./walkthrough/model-request.md) | 阅读真实 TypeScript 代码及运行顺序 |
| [工程实践](./engineering/testing.md) | 取消、错误处理、测试和隐私 |
| [参考项目](./references/index.md) | Pi、Letta Code、OpenClaw、Hermes 等 |
| [开发日志](./journal/phase-1-step-1.md) | 已实现内容与未来学习顺序 |
| [API 参考](./api/model-adapter.md) | 模型适配器接口 |

:::info 当前进度
第一步已经实现一个不依赖 Pi CLI 的单次模型请求终端。独立 Agent Loop、工具执行、多轮会话及上下文压缩仍待实现。旧版 Pi 终端作为对照保留。
:::

手册对应的源码版本：[`9803ab1`](https://github.com/carterwayneskhizeine/rill-agent/tree/9803ab1184b2205469f138d79996aabd6e795664)。工程设计以 [rill-agent](https://github.com/carterwayneskhizeine/rill-agent) 仓库为准。
