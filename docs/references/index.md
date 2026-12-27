---
title: 参考项目
---

| 项目 | 推荐阅读重点 |
|---|---|
| [Pi](https://github.com/earendil-works/pi) | 模型适配、Agent Loop、Session、Tool、上下文压缩 |
| [Letta Code](https://github.com/letta-ai/letta-code) | 如何使用独立 Pi AI 库而拥有自己的 Harness |
| [OpenClaw](https://github.com/openclaw/openclaw) | 从嵌入 Pi 到内部运行时、工具与编排 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | 工具、Skill、Agent 运行及文档系统 |
| [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) | 终端细化、建议消息、程序化工具调用与工作协调参考 |
| [Alma](https://github.com/yetone/alma) | Harness、工作流与工程实践 |

## Rill 实际使用的部分

在当前 Phase 1、Phase 2 前四步以及第五步进行中的实现中，Rill 直接使用 Pi 的六个 npm 包，并通过公开导出的选项和 operations 保留自己的策略边界。Phase 1 已通过[真实模型 Harness 验收](../engineering/harness-acceptance.md)，Phase 2 的记录见[第二步日志](../journal/phase-2-step-2.md)、[第三步日志](../journal/phase-2-step-3.md)、[第四步日志](../journal/phase-2-step-4.md)和[第五步日志](../journal/phase-2-step-5.md)：

- **模型访问**：依赖 `@earendil-works/pi-ai`，由 Rill 的 [`ModelAdapter`](../api/model-adapter.md) 包装模型发现、模型能力、凭据绑定、会话 ID、流式事件和取消；系统提示词、历史消息和工具声明由调用方传入。
- **Agent Loop**：依赖 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop`；Rill 的 [`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/turn.ts) 传入系统消息与工具，负责整批参数校验、调用上限、取消时的配对、结果脱敏、事件输出和失败判定。
- **工作区工具与会话**：依赖 `@earendil-works/pi-coding-agent` 的公开 `createReadTool`、`createWriteTool`、`createEditTool`、`createBashTool` 工厂，以及 `SessionManager` 的会话发现、JSONL 写入、模型选择历史、`buildSessionProjection()` 重建和上下文编辑接口；Rill 通过 `operations` 注入目录描述符路径检查、原子写入、唯一字面匹配和 Bubblewrap 沙箱，并在 [`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/session.ts) 中决定存储目录、权限、完整性检查、历史过滤、旧 `skill` 结果省略、压缩切点和回合结果记录。跨进程锁使用独立的 `proper-lockfile` 包。
- **上下文预算与压缩**：使用 `@earendil-works/pi-ai/utils/estimate` 的公开估算函数（`estimateMessageTokens`、`estimateContextTokens`、`estimateTextTokens`），以及 `@earendil-works/pi-coding-agent` 的 `DEFAULT_COMPACTION_SETTINGS`、`generateSummaryWithUsage`、`findCutPoint`、`convertToLlm` 和 `SessionManager.appendCompaction()`；Rill 在 [`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/context.ts) 中决定输入/输出预算、摘要指令、摘要时机和输出上限，并向聊天状态栏提供同一套上下文估算，在 [`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/session.ts) 中按用户边界选择保留历史、只向摘要输入缩短旧的大 `read` 结果，并用 [`history.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/history.ts) 提供默认关闭的实验性 `history` 检索。
- **项目指令与 Skills**：使用 `@earendil-works/pi-coding-agent` 导出的 `parseFrontmatter()` 拆分 Skill 的 YAML frontmatter，复用 `Skill`/`SkillFrontmatter` 类型；Rill 在 [`resources.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/resources.ts) 和 [`skill-tool.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/skill-tool.ts) 中自己做信任检查、作用域发现、大小/数量上限、固定描述符逐段读取、渐进披露、`skill` 工具执行和系统提示词组装，不加载 `~/.pi` 或 Pi 的扩展、记忆与 UI。
- **本地 MCP**：依赖 `@earendil-works/pi-mcp` 的公开 `McpClient`、`StdioTransport`、名称生成、Schema 规范化和内容限制辅助函数；Rill 在 [`mcp.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/mcp.ts) 中决定配置校验、显式 `allowedTools`、Schema 子集、分页和工具上限、环境清理、超时、输出边界与 `Outcome unknown` 语义。测试开发依赖 `@modelcontextprotocol/sdk` 搭建真实 stdio 测试服务器。
- **交互式终端**：依赖 `@earendil-works/pi-tui` 的公开导出（`ProcessTerminal`、`TuiMainScreen`、`Editor`、`CombinedAutocompleteProvider`、`SelectList`、`Input`、`Markdown`、`Loader` 等）实现 `rill chat` 的输入、选择框、对话渲染、窗口调整和终端清理；Rill 在 [`chat.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat.ts)、[`chat-view.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat-view.ts)、[`status.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/status.ts) 和 [`brand.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/brand.ts) 中决定命令、状态呈现、启动授权和取消行为，不调用 Pi 的交互模式。
- **参数 Schema**：依赖 `@earendil-works/pi-schema` 的 `compile`、`equal` 等公开接口生成和执行工具参数校验。
- **保留的适配与许可**：`packages/agent/test/agent-loop.test.ts` 与 `packages/tools/test/tools.test.ts` 包含适配自 Pi 的测试，保留 [agent LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/LICENSE) 和 [tools LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/tools/LICENSE)。`pi-coding-agent` 包内也包含 Pi 可执行文件，但 Rill 不启动它，不加载 `~/.pi`，也不使用其扩展宿主、UI 或记忆功能。
- **尚未使用的部分**：扩展系统、个人记忆、后台任务、其他客户端和远程 MCP 仍属于后续路线，不能把 Pi 或参考项目的对应能力当成 Rill 已经实现。

earendil-works 组织和 Pi 包的入口、所在仓库与源目录汇总见 [earendil-works 与 Pi 包](./earendil-works.md)；MiniMax Code 的参考笔记见 [MiniMax Code](./minimax-code.md)。这些页面列出可供后续 Harness 工作的现成能力或参考，不代表 Rill 已选择其中每一个包或功能。

事故记录见 [postmortem/002](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/002-optional-tool-arguments.md)（可选工具参数 Schema 回归）、[postmortem/003](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/003-historical-tool-permission.md)（模型把历史写入误当成当前权限）、[postmortem/004](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/004-skill-history-and-paths.md)（旧 Skill 结果跨回合保留与祖先目录路径逃逸）和 [postmortem/005](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/005-context-recovery.md)（重复读取返回过期答案与 `history` 检索耗尽预算）。

详细的既有源码调查仍留在 [rill-agent/docs/reference](https://github.com/carterwayneskhizeine/rill-agent/tree/f5e3ab5036c0e21c52913f71e062b66af0c99697/docs/reference)，避免维护两份同样的研究报告。Rill 的 [docs/cli.md](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/docs/cli.md) 记录了当前终端的可运行命令、会话、上下文压缩、项目指令与 Skills、MCP 和权限。

学习时区分参考项目的实际实现、Rill 已实现的功能和未来计划。
