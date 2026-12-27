---
title: 参考项目
---

| 项目 | 推荐阅读重点 |
|---|---|
| [Pi](https://github.com/earendil-works/pi) | 模型适配、Agent Loop、Session、Tool、上下文压缩 |
| [Letta Code](https://github.com/letta-ai/letta-code) | 如何使用独立 Pi AI 库而拥有自己的 Harness |
| [OpenClaw](https://github.com/openclaw/openclaw) | 从嵌入 Pi 到内部运行时、工具与编排 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | 工具、Skill、Agent 运行及文档系统 |
| [Alma](https://github.com/yetone/alma) | Harness、工作流与工程实践 |

## Rill 实际借鉴的部分

在当前 Phase 1 实现中，Rill 实际依赖和适配的上游代码只有 Pi 的 MIT 许可部分：

- **模型访问**：直接使用 `@earendil-works/pi-ai` 库，并由 Rill 的 [`ModelAdapter`](../api/model-adapter.md) 包装模型发现、凭据、会话 ID、流式事件和取消。
- **Agent Loop**：[`packages/agent/src/agent-loop.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts) 和 [`types.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/types.ts) 适配自 Pi 的 `packages/agent`，保留 [MIT 许可](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/LICENSE)，并在 Rill 的 `runTurn` 中增加工具检查和次数限制。
- **文件与 Bash 工具**：[`packages/tools/src`](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src) 适配自 Pi coding-agent 的 `read`、`write`、`edit` 和 Bash 工具及对应测试，保留 [MIT 许可](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/LICENSE)，并增加了 Rill 的显式授权、路径检查和 Bubblewrap 沙箱。
- **尚未借鉴的部分**：Session 持久化、上下文组装与压缩、扩展系统、Skill、MCP、记忆和后台任务仍在后续步骤中，不能把 Pi 的对应能力当成 Rill 已经实现。

详细的既有源码调查仍留在 [rill-agent/docs/reference](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a/docs/reference)，避免维护两份同样的研究报告。Rill 的 [docs/cli.md](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/docs/cli.md) 记录了当前终端的可运行命令和权限。

学习时区分参考项目的实际实现、Rill 已实现的功能和未来计划。
