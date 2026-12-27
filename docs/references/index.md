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

## Rill 实际使用的部分

在当前 Phase 1 实现中，Rill 直接使用 Pi 的四个 npm 包，并通过公开导出的选项和 operations 保留自己的策略边界。Phase 1 的实现已通过[真实模型 Harness 验收](../engineering/harness-acceptance.md)：

- **模型访问**：依赖 `@earendil-works/pi-ai`，由 Rill 的 [`ModelAdapter`](../api/model-adapter.md) 包装模型发现、凭据绑定、会话 ID、流式事件和取消；系统提示词、历史消息和工具声明由调用方传入。
- **Agent Loop**：依赖 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop`；Rill 的 [`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/turn.ts) 传入系统消息与工具，负责整批参数校验、调用上限、取消时的配对、结果脱敏和失败判定。
- **工作区工具与会话**：依赖 `@earendil-works/pi-coding-agent` 的公开 `createReadTool`、`createWriteTool`、`createEditTool`、`createBashTool` 工厂，以及 `SessionManager` 的会话发现、JSONL 写入、模型选择历史、`buildSessionProjection()` 重建和上下文编辑接口；Rill 通过 `operations` 注入目录描述符路径检查、原子写入、唯一字面匹配和 Bubblewrap 沙箱，并在 [`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/session.ts) 中决定存储目录、权限、完整性检查、历史过滤、压缩切点和回合结果记录。跨进程锁使用独立的 `proper-lockfile` 包。
- **上下文预算与压缩**：使用 `@earendil-works/pi-ai/utils/estimate` 的公开估算函数（`estimateMessageTokens`、`estimateContextTokens`、`estimateTextTokens`），以及 `@earendil-works/pi-coding-agent` 的 `DEFAULT_COMPACTION_SETTINGS`、`generateSummaryWithUsage`、`findCutPoint`、`convertToLlm` 和 `SessionManager.appendCompaction()`；Rill 在 [`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/context.ts) 中决定输入/输出预算、摘要时机和输出上限，在 [`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/session.ts) 中按用户边界选择保留历史。
- **参数 Schema**：依赖 `@earendil-works/pi-schema` 的 `compile`、`equal` 等公开接口生成和执行工具参数校验。
- **保留的适配与许可**：`packages/agent/test/agent-loop.test.ts` 与 `packages/tools/test/tools.test.ts` 包含适配自 Pi 的测试，保留 [agent LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/LICENSE) 和 [tools LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/tools/LICENSE)。`pi-coding-agent` 包内也包含 Pi 可执行文件，但 Rill 不启动它，不加载 `~/.pi`，也不使用其扩展宿主、UI 或记忆功能。
- **尚未使用的部分**：扩展系统、Skill、MCP、记忆和后台任务仍属于 Phase 1 之后的开发，不能把 Pi 的对应能力当成 Rill 已经实现。

earendil-works 组织和 Pi 包的入口、所在仓库与源目录汇总见 [earendil-works 与 Pi 包](./earendil-works.md)。该页列出了可供后续 Harness 工作的现成能力来源，不代表 Rill 已选择其中每一个包。

事故记录见 [postmortem/002](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/postmortem/002-optional-tool-arguments.md)（可选工具参数 Schema 回归）和 [postmortem/003](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/postmortem/003-historical-tool-permission.md)（模型把历史写入误当成当前权限）。

详细的既有源码调查仍留在 [rill-agent/docs/reference](https://github.com/carterwayneskhizeine/rill-agent/tree/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/docs/reference)，避免维护两份同样的研究报告。Rill 的 [docs/cli.md](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/docs/cli.md) 记录了当前终端的可运行命令、会话、上下文压缩和权限。

学习时区分参考项目的实际实现、Rill 已实现的功能和未来计划。
