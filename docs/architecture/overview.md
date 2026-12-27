---
title: 当前架构
---

源码基线：[`f5e3ab5`](https://github.com/carterwayneskhizeine/rill-agent/tree/f5e3ab5036c0e21c52913f71e062b66af0c99697)。

当前仓库由两个 Rill 终端客户端（`rill model` 和 `rill chat`）及它们共享的库组成。`package.json` 的运行时依赖是 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp`、`@earendil-works/pi-schema`、`@earendil-works/pi-tui` 和 `proper-lockfile`；包版本采用日期形式 `YY.MMDD.N`（当前为 `26.1227.1`）。入口、包和测试各自负责一段职责：

```mermaid
flowchart TD
    A["./rill model ..."] --> B["rill 启动器"]
    C["./rill chat ..."] --> B
    B --> D["packages/cli/src/terminal.ts"]
    B --> V["packages/cli/src/chat.ts"]
    V --> CV["chat-view.ts / status.ts / brand.ts"]
    CV --> PT["@earendil-works/pi-tui"]
    D --> E["executeTurn() packages/agent/src/execute.ts"]
    V --> E
    E --> R["resources.ts: loadTurnResources / buildTurnSystemPrompt"]
    R --> RF["AGENTS.md、.agents/skills、RILL_SKILLS_DIRS、~/.agents/skills"]
    E --> SK["skill-tool.ts: createSkillTool()"]
    SK --> R
    E --> W["prepareWorkspace() / workspacePath()"]
    W --> WO["packages/tools/src/workspace.ts openWorkspace"]
    E --> MC["mcp.ts: readMcpConfig / connectMcp"]
    MC --> PM["@earendil-works/pi-mcp McpClient + StdioTransport"]
    PM --> MS["本地 stdio MCP 服务器（每回合一个进程）"]
    E --> M["selectModel() / piAdapter().open() packages/ai/src/pi-model.ts"]
    M --> F["@earendil-works/pi-ai streamSimple"]
    F --> G["模型供应商 API"]
    E --> S["openSession / readSession packages/agent/src/session.ts"]
    S --> SX["history.ts: historyTools（需已有摘要与 RILL_HISTORY=1）"]
    S --> SM["Pi coding-agent SessionManager"]
    S --> LK["proper-lockfile 跨进程锁"]
    SM --> SJ["~/.rill/sessions JSONL"]
    E --> K["runTurn() packages/agent/src/turn.ts"]
    K -->|"session / windowLimit"| CX["context.ts: createContext / prepare / contextSnapshot"]
    CX -->|"history / planCompaction / compaction"| S
    CX -->|"Pi AI 估算 + Pi generateSummaryWithUsage"| PC["Pi AI estimate / Pi coding-agent compaction"]
    CX -->|"摘要请求与 maxTokens"| M
    K --> L["runAgentLoop() @earendil-works/pi-agent-core"]
    L --> F
    L --> T["echo + 工作区工具 + skill + history + MCP 工具"]
    T --> I["files.ts: Pi coding-agent 文件工厂 + Rill operations"]
    T --> J["bash.ts: Pi coding-agent Bash 工厂 + Bubblewrap"]
    T --> SK
    T --> MC
    I --> N["/proc/self/fd 逐段路径解析与原子写入"]
    J --> O["/usr/bin/bwrap 只读 /work"]
    L -->|"TurnProgress 事件"| K
    K -->|"finish 报告"| E
    E -->|"text / 统计 JSON"| D
    E -->|"完整事件流"| V
    D --> Q["stdout 文本 / stderr 统计 JSON / 退出码"]
    V -->|"实验性 history 声明"| SX
    V -->|"回合完成后"| SG["suggestion.ts: suggestNextMessage()"]
    SG --> M
    SG -->|"建议文本，不写会话"| CV
```

| 路径 | 职责 |
|---|---|
| [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/rill) | Bash 启动器：识别 `model` 和 `chat` 子命令，分别用 `exec node` 启动对应 CLI；`chat` 分支清除 Pi TUI 调试变量 |
| [packages/cli/src/terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/terminal.ts#L25-L121) | 单回合客户端：解析参数、列出模型或会话、校验工作区授权、`--trust-project`、`--skill`、`--mcp-config` 和 `RILL_CONTEXT_WINDOW`、准备并关闭工作区、把 `text` 写 stdout、把 `rejected` 和 `finish` 转成 stderr 与退出码 |
| [packages/cli/src/chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat.ts#L69-L502) | 交互式客户端：校验终端和工作区参数、启动 TUI、维护当前会话/模型/提交状态、斜杠命令（含 `/mcp`、`/skills`、`/skill`）与按键、取消和进程信号、触发并作废建议、退出时恢复终端 |
| [packages/cli/src/chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/chat-view.ts#L126-L359) | 交互视图：用 `@earendil-works/pi-tui` 渲染对话区、Markdown 回复、工具状态行、加载提示、输入编辑器（含建议占位）和模型会话选择框，并根据 `details` 显示 Skill/MCP 行 |
| [packages/cli/src/status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/status.ts#L18-L148) | 状态栏格式化：工作区路径缩写、只读 git 分支查询、权限摘要、模型推理支持、上下文百分比、回合指标与速度、项目指令状态、Skill 数量、MCP 状态和选中 Skill |
| [packages/cli/src/brand.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/cli/src/brand.ts#L7-L97) | 启动画面：读取根 `package.json` 版本，绘制宽/窄字标与快捷键，按 `NO_COLOR` 和 `TERM` 关闭颜色 |
| [packages/agent/src/execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/execute.ts#L86-L163) | 共享回合入口：打开会话、检查提供方变化、选择模型、加载项目指令和 Skills、解析选中 Skill、连接并关闭 MCP、准备并记录工作区授权、调用 `runTurn()`、保存结果与指标、统一输出 `TurnEvent`（含 `mcp` 事件） |
| [packages/agent/src/resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/resources.ts#L1-L683) | 资源层：按信任状态加载项目指令，发现并按优先级去重 Skills，限制大小、数量、路径和链接，生成系统提示词的指令/目录/选中块，提供服务端读取正文与附件的受控函数和 `resourceSummary()` |
| [packages/agent/src/skill-tool.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/skill-tool.ts#L16-L67) | `skill` 工具：按名字加载正文并列出附件，或在本回合已加载时读取一个相对路径文本附件；按回合去重，拒绝未加载资源的直接读取 |
| [packages/agent/src/mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/mcp.ts#L27-L218) | 本地 MCP：严格解析单个服务器配置，用 Pi MCP 建立 stdio 会话、发现分页目录、限制数量与 Schema 子集，适配为 `AgentTool`，执行超时/取消/未知结果处理与状态回调 |
| [packages/agent/src/turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/turn.ts#L71-L262) | Rill 的回合策略：系统消息、`echo` 工具、工作区/Skill/history/MCP 工具注入、整批检查（含 MCP 16 KiB 参数限制）、调用上限、未知结果和 history 失败终止、用量累计、结果过滤与脱敏、消息保存、失败判定、`TurnProgress` 事件；通过 `convertToLlm` 调用 `budget.prepare`，并把摘要和回复的 `maxTokens` 交给模型流 |
| [packages/agent/src/history.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/history.ts#L1-L55) | 实验性 `history` 工具：只有会话已有摘要且进程设置 `RILL_HISTORY=1` 时启用；只搜索最近 512 条会话条目中的用户字符串文本，跳过被上下文编辑排除的条目，提供最多 5 个 `id offset` 命中结果和 768 字符分页，单次工具实例最多 4 次调用 |
| [packages/agent/src/suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/suggestion.ts#L7-L167) | 建议消息：裁剪近期用户/助手文本、扣除输入估算空间、通过现有适配器发一次无工具请求、限制输出与超时、清洗和控制答案长度、拒绝重复与异常结果 |
| [packages/ai/src/model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/ai/src/model.ts#L3-L55) | Rill 自己的 `ModelAdapter`、`ModelRequest`、`ModelConnection`、`ModelResult`、`ModelCapabilities` 和 `TokenUsage` 类型，引用 Pi AI 的 `TranscriptContext` 与流类型 |
| [packages/ai/src/pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/ai/src/pi-model.ts#L11-L41) | 使用 Pi AI 列出模型和读取模型能力；`open()` 校验模型和环境变量中的密钥，并把密钥绑定到本回合的流式函数；把可选的 `maxTokens`、`cacheRetention` 透传给 `streamSimple` |
| [packages/agent/src/context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/context.ts#L6-L149) | 上下文策略：按模型窗口和 `RILL_CONTEXT_WINDOW` 计算输入/输出预算，估算消息、工具声明和本轮 live usage，在每次请求前决定直接发送或调用 Pi 生成摘要，检查摘要与压缩后的预算，记录 `context` / `compaction` 报告，并通过 `contextLimits()` / `contextSnapshot()` 向状态栏提供同一套估算 |
| [packages/agent/src/session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/src/session.ts#L46-L260) | 会话目录与文件权限检查、按位置列出会话、`proper-lockfile` 跨进程锁、恢复前完整性检查、通过 Pi `SessionManager` 的 `buildSessionProjection()` 重建投影历史、过滤旧 Skill 和 history 工具结果、仅向摘要缩短旧的大 `read` 结果并标注用户条目 ID、构建 `SessionView`、按用户边界规划压缩切点、追加消息与压缩条目、排除未回答用户消息 |
| [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/tools/src/index.ts#L8-L13) | 根据本轮授权从 `files.ts` 和 `bash.ts` 选取 `read`、`write`、`edit`、`bash` 工具 |
| [packages/tools/src/files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/tools/src/files.ts) | 调用 Pi coding-agent 的 `createReadTool`、`createWriteTool`、`createEditTool`，通过 operations 接入 Rill 的路径、读取、写入和精确匹配检查 |
| [packages/tools/src/workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/tools/src/workspace.ts) | 通过打开的目录描述符逐级解析相对路径，拒绝链接、硬链接、非普通文件和越界路径；原子写入、并发修改检查和回读校验 |
| [packages/tools/src/bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/tools/src/bash.ts) | 调用 Pi coding-agent 的 `createBashTool`，通过 operations 只运行精确授权命令，并在只读 Bubblewrap 中执行、限制输出、超时和取消 |
| [packages/tools/LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/tools/LICENSE)、[packages/agent/LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/LICENSE) | 保留适配测试与 Pi 上游代码的 MIT 许可说明 |
| [tests/model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/model.test.ts) | 通过真实启动器和脚本化网络响应验证 `rill model`、供应商适配、工具循环与权限 |
| [tests/session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/session.test.ts)、[packages/agent/test/history.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/test/history.test.ts) | 重启启动器，验证会话保存与恢复、模型切换、历史隔离、错误与未完成调用不进入下一请求、写入后失败/中断不重放、历史工具未重新授权被配对拒绝，以及忙碌、损坏和链接会话的拒绝；同时验证上下文预算、摘要失败、压缩切点、多次压缩后的条目 ID 保留、摘要输入中的旧 read 缩短、history 分页和来源限制，以及重启恢复 |
| [tests/chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat.test.ts)、[tests/chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat-work.test.ts)、[tests/chat-resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat-resources.test.ts) | 通过 tmux 伪终端验证交互式聊天、共享入口、输入与渲染、窗口调整、会话与模型切换、压缩显示、工作区授权、状态栏、建议消息、项目指令与 Skills、失败取消、并发会话和终端模式恢复 |
| [tests/resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/resources.test.ts)、[tests/resources-cli.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/resources-cli.test.ts) | 验证项目指令的信任与边界、Skill 发现/优先级/诊断/大小限制、资源路径与链接拒绝、`skill` 工具去重、替换祖先目录的回归，以及真实启动器下的请求体、压缩和 `~/.pi` 隔离 |
| [tests/mcp.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/mcp.test.ts)、[tests/mcp-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/mcp-server.ts)、[tests/mcp-fixture.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/mcp-fixture.ts) | 使用官方 SDK 驱动的真实 stdio 测试服务器，验证配置校验、分页与命名、失败关闭、输出限制、预算、未知结果不重试和聊天状态 |
| [tests/execute.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/execute.test.ts)、[tests/interface.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/interface.test.ts) | 验证共享回合事件顺序、保存后解锁，以及品牌、状态栏、上下文快照、项目指令格式化、建议模块和 git 分支工具的单元行为 |
| [packages/agent/test/agent-loop.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/agent/test/agent-loop.test.ts) | 使用 `@earendil-works/pi-agent-core` 的公开 `agentLoop` 测试工具派发、截断与顺序批次取消，并验证 Rill 的整批停止规则 |
| [packages/tools/test/tools.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/packages/tools/test/tools.test.ts) | 在真实临时目录和进程中验证文件工具、并发修改检查与 Bubblewrap 沙箱 |
| [tests/chat-pty.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat-pty.ts)、[tests/chat-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat-fetch.ts)、[tests/resources-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/resources-fetch.ts)、[tests/chat.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/chat.live.ts)、[tests/resources.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/resources.live.ts)、[tests/mcp.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/tests/mcp.live.ts) | 交互与资源测试的 tmux、脚本化网络助手，以及需要 `OPENCODE_GO_API_KEY` 显式运行的真实模型测试 |
| [postmortem/002-optional-tool-arguments.md](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/002-optional-tool-arguments.md)、[postmortem/003-historical-tool-permission.md](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/003-historical-tool-permission.md)、[postmortem/004-skill-history-and-paths.md](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/004-skill-history-and-paths.md) | 记录可选参数严格采样、历史写入权限误判、Skill 历史残留与祖先目录逃逸的事故和回归 |
| [docs/harness-acceptance.md](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/docs/harness-acceptance.md) | Phase 1 真实模型验收场景、用量和证据边界 |

## 模块边界与设计取舍

- **Rill 拥有策略，npm 包提供机制。** Rill 决定模型、系统提示词、项目规则、Skill 目录与加载策略、MCP 配置信任、工具集合、权限、上下文预算与压缩策略、保留哪些消息、存储位置、界面的状态呈现以及回合何时成功或失败。模型访问和 token 估算使用 `pi-ai`，Agent Loop 使用 `pi-agent-core` 的 `runAgentLoop`，摘要生成、文件/Bash 工具、frontmatter 解析与会话存储使用 `pi-coding-agent` 的工厂、`generateSummaryWithUsage`、`parseFrontmatter` 和 `SessionManager`，MCP 协议与进程清理使用 `pi-mcp`，参数 Schema 使用 `pi-schema`，终端输入和渲染使用 `pi-tui` 的公开组件，跨进程会话锁使用 `proper-lockfile`。Rill 不启动 Pi CLI，不加载 `~/.pi` 的个人配置、扩展、Skill 或记忆。
- **两个客户端共用一个回合入口。** `rill model` 与 `rill chat` 都通过 `executeTurn()` 打开会话、选择模型、加载资源和 MCP、调用 `runTurn()`、保存结果并关闭会话与服务器。`terminal.ts` 只负责把事件格式化成 stdout/stderr；`chat.ts` 把同一组事件交给 `chat-view.ts` 显示。这样会话锁、模型提供方变化检查、上下文压缩、资源信任、MCP 权限和错误脱敏不会在两个入口出现差异。
- **Model Adapter 与 Agent Loop 分离。** `pi-model.ts` 只负责选模型、取密钥、透传输出选项、读取模型能力并调用 Pi AI；它不知道工具的权限和消息历史。Agent Loop 决定何时把工具结果送回模型。`ModelAdapter` 可以替换，而不用改工具代码或建议模块。
- **交互终端的界面只消费事件和状态。** `chat.ts` 维护当前会话、模型覆盖、提交状态、取消控制器、项目资源、选中 Skill、MCP 状态和轮次指标；`chat-view.ts` 不直接读写会话或调用模型，只绘制传进来的状态。状态栏中的权限来自 `prepareWorkspace()` 返回的真实 `write`/`commands`，上下文百分比来自 `context.ts` 的共享估算函数，项目指令和 Skill 数量来自当前 `TurnResources`，MCP 状态来自 `mcp` 事件；git 分支只通过固定的只读 `git` 命令查询，不会取得工具授权。
- **资源在每回合重新读取，信任不随会话保存。** `resources.ts` 只在 `--trust-project` 时加载工作区根 `AGENTS.md`（缺失时回退 `CLAUDE.md`）和项目 Skills；`RILL_SKILLS_DIRS` 与 `~/.agents/skills` 提供额外目录。项目指令、Skill 目录元数据和手动选中的 Skill 正文进入当前系统提示词和同一上下文预算，但不写入历史消息；保存的会话不记录系统提示词、项目指令、选中正文或信任状态。旧回合成功的 `skill` 工具结果保留在本地 JSONL 和调用配对中，在模型和压缩投影中替换为省略提示，详见 [项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)。
- **Skill 渐进披露，读取路径逐段固定。** 系统提示词只列 Skill 名字、描述和来源；`skill` 工具按需返回正文和有界附件路径，资源读取要求同回合已加载该 Skill，且拒绝绝对路径、`..`、`file://`、`~`、链接、硬链接、非普通文件和非法 UTF-8。每次打开都从固定目录描述符沿 `/proc/self/fd` 逐段使用 `O_NOFOLLOW`，发现之后替换祖先目录也不能逃出作用域。参见 [事故 004](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/004-skill-history-and-paths.md)。
- **MCP 是独立的信任边界。** 本地服务器以用户身份在工作区与 Bubblewrap 之外运行；Rill 只在 `--mcp-config` 指定单个绝对程序时启动它，父进程只传固定 `PATH`/`LANG` 和配置里的字面 `env`。连接和发现受 5 秒共用截止时间、分页和工具数量限制，Schema 只接受可声明且能本地校验的子集。每次调用有独立超时和取消，参数最多 16 KiB；取消、超时、协议错误和丢失回复都返回 `Outcome unknown` 并终止回合，不自动重试。每回合新建进程，恢复会话不沿用 MCP 授权，详见 [本地 MCP 工具](../walkthrough/mcp-tools.md)。
- **建议消息是独立、可丢弃的辅助请求。** `suggestion.ts` 只在正常结束且已释放会话锁的回合后运行一次，发送最近三轮用户和助手文本，无工具、无系统提示，输入和输出都有上限并受超时控制；结果只进入编辑器，不保存到会话，用量单独统计。新回合、游离输入、切换会话或模型、关闭开关都会取消并拒绝迟到结果。
- **会话是可选的持久化记录。** `rill model` 默认调用既不读取也不写入会话，使用 `--new-session` 或 `--session ID` 时才保存；`rill chat` 会自动保存当前会话。`session.ts` 先检查专用私有目录和其中所有 `.jsonl` 文件没有链接、权限过宽或非普通文件，再用 `proper-lockfile` 锁住会话文件，直到最后一次追加完成才释放。恢复前要求文件以换行结束、条目组成一条连续的历史链，并且最后一条是 `rill.turn` 结果记录；未完成的回合一概拒绝继续，因为其中的工具可能已经改变工作区。每个用户消息、经过脱敏的助手请求回复、配对的工具结果和正常完成的回复都会实时保存；未得到回答的用户消息会在结束时从模型上下文排除，但原始记录保留。写入成功后即使下一请求失败或中断，已保存的调用与结果仍是一对，重启不会自动重放。`SessionManager.buildSessionProjection()` 提供应用了上下文编辑和已有压缩的消息投影，Rill 用它组装历史和规划压缩切点，并在恢复和压缩时保留原始条目 ID。
- **会话与工作区绑定，但不与授权绑定。** `rill chat` 用工作区解析后的真实路径作为 `SessionLocation` 的 `cwd` 和 `workspace`，因此从任意目录启动都能列出并打开该工作区的会话。启动时传入的 `--allow-write`、`--allow-bash`、`--trust-project`、`--mcp-config` 和通过 `/skill` 选中的 Skill 只属于当前进程或当前消息，不写入会话记录，恢复会话不会恢复它们。回合开始时 `executeTurn()` 比较会话 `revision`，另一个进程推进会话后会刷新界面；如果保存的模型提供方被改变，则要求先用 `/resume` 重新确认再发送历史。
- **每次请求都检查上下文预算。** `context.ts` 在 `convertToLlm` 阶段接收当前消息，按当前系统指令、项目指令、Skill 目录或选中正文、工具声明、恢复历史和本轮消息估算 token；`RILL_CONTEXT_WINDOW` 只能降低模型窗口。超限且存在会话时，Rill 在本回合最多发起一次摘要，摘要把更早的完整回合压缩成检查点，当前回合保持完整。摘要请求不带工具，使用同一个模型连接，计入 `modelCalls` 和 `usage`；摘要请求放不下、输出超限、取消、失败，或压缩后仍超出输入预算时，回合停止且不写入压缩条目。详见 [上下文预算与压缩](../walkthrough/context-compaction.md)。
- **系统指令由 Rill 提供并随每轮请求保留。** `execute.ts` 读取 `RILL_SYSTEM_PROMPT`，与加载的项目指令、Skill 目录和选中 Skill 一起由 `buildTurnSystemPrompt()` 组合，再传给 `runTurn`；`runTurn` 把结果作为第一条 `system` 消息交给 `runAgentLoop`。提示词和 Skill 本身都不授予工具权限。恢复已保存的会话时，系统指令、项目指令、Skill 目录和工具授权都以当前调用为准，不会从历史恢复；摘要只作为历史，不会成为当前系统指令。
- **密钥绑定到整个回合。** `adapter.open()` 在回合开始时读取所选供应商的 `<PROVIDER>_API_KEY`，并把它闭包在返回的 `stream` 函数里。请求中不能切换到另一个供应商，也不会在缺少某个供应商密钥时回退到另一个供应商的密钥。摘要、正常回复和建议请求各自通过 `adapter.open()` 使用所选供应商的密钥。MCP 子进程不继承这个环境变量。
- **整批检查先于执行。** `runTurn` 在 `runAgentLoop` 派发工具前，用 `checkBatch` 检查整条助手消息：调用 ID 是否齐全、是否有重复、参数 JSON 是否符合工具 Schema（MCP 参数额外限制 16 KiB）、工具是否本轮启用、是否重复调用相同工具和参数。一个批量中任一调用不可用或格式错误，整批都不会执行。
- **过滤内部消息并脱敏校验错误。** `pi-coding-agent` 会声明一些只供 CLI 使用的消息类型；`runTurn` 的 `convertToLlm` 只允许 `system`、`user`、`assistant`、`toolResult` 进入模型请求，并把恢复的历史插在当前系统消息之后、本轮消息之前，随后调用 `budget.prepare`。Pi 可能在 `beforeToolCall` 之前就因 Schema 失败并把原始参数写进错误文本，所以 Rill 按 `toolCallId` 记录自己的拒绝原因，在发送和保存 `toolResult` 时都替换为 Rill 的固定拒绝说明。
- **保存失败不可静默忽略。** 保存会话消息时如果追加失败，`runTurn` 会抛出固定的 `Could not save the session.`，不会被通用的供应商错误包装吞掉；`executeTurn()` 捕获后向客户端发出 `rejected` 事件，提示 `Turn interrupted. Check the session and workspace before retrying.` 并以非零退出码结束。
- **工具顺序执行。** Rill 在配置中固定使用 `toolExecution: "sequential"`。文件修改、检查和后续读取按模型给出的顺序发生，便于解释状态和失败原因；某一调用执行失败后，同一批剩余调用标记为 `blocked` 并被跳过。取消时 `finishTurn` 让 Pi 先为批次中每个调用补齐配对结果，再结束循环；MCP 结果不确定时同样停止循环。
- **权限由代码执行，不靠提示词。** 工作区路径每次启动或调用重新授权；Rill 在把路径交给 Pi 之前先用目录描述符逐段解析，并在 operations 内只操作已检查的文件句柄。Pi 的 `edit` 允许模糊匹配、Bash 默认会把超长输出写入宿主机临时文件，所以 Rill 在 Pi 计算差异前要求唯一字面匹配，并在传给 Pi 的输出处理器之前只保留受限的尾部输出。项目指令、Skills 和 MCP 工具描述中的文字都不能扩大工具表或改变沙箱。`rill chat` 的授权作用于整个进程，但工具工厂和操作限制与 `rill model` 完全相同。
- **历史工具请求不是当前授权。** 恢复会话时，模型能从历史看到过去的 `write`、`bash`、`skill` 或 MCP 调用，仍可能请求本轮没有启用的工具；`checkBatch` 按当前工具表阻止该批调用，配对拒绝结果，未知工具名在 `toolResults` 中记为 `unknown`，回合以失败结束。模型可能在收到拒绝前把错误权限说明写到 stdout，终端输出必须结合退出码、stderr JSON、工具行和实际文件判断。详见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/003-historical-tool-permission.md)。
- **结果必须可验证。** `write` 和 `edit` 在重命名临时文件前检查原文件是否被并发修改（编辑会比较原文，写入会比较 inode 和 `ctimeNs`），完成后回读校验；这不能锁住最后一个检查到 `rename` 之间的另一个进程，但能发现执行期间的并发替换。回合结束时只要存在 `blocked` 或 `error` 的工具结果，即使模型最后正常 `stop`，回合也按错误处理并返回非零退出码；MCP 工具不确定结果也直接让回合失败。
- **可选参数保持可选。** Pi 的严格采样（strict sampling）会把 `read` 的 `offset`、`limit`、`bash` 的 `timeout` 和 `skill` 的 `resource` 等可选字段变成请求中必填且接受 `null` 的字段，与 Rill 对省略字段的校验不一致。Rill 在这些工具上设置 `constrainedSampling: false`，并保留本地严格校验；`tests/model-fetch.ts` 检查发出请求的 `required` 列表，`tests/chat-fetch.ts` 同样记录请求体，防止回归。详见 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/f5e3ab5036c0e21c52913f71e062b66af0c99697/postmortem/002-optional-tool-arguments.md)。
- **公开接口不足时使用最小适配层。** 只有当公开 API 缺少必须保留的安全行为时，才在 Rill 中保留薄包装，并记录原因。比如 `packages/tools/src/files.ts` 中的 `queueRoot()` 用一个位于非目录下的虚拟路径作为 Pi 变更队列的键，防止 Pi 在解析队列键时跟随工作区里的用户软链接；实际 I/O 仍只使用 `withFile` 固定住的描述符。终端界面也只使用 `pi-tui` 的公开导出，不依赖 Pi 的交互模式源码；Skill 读取复用 Pi 的 frontmatter 解析，但目录遍历和校验由 Rill 自己完成。
- **版本号按日期发布。** `package.json` 使用 `YY.MMDD.N` 形式，例如 `26.1227.1`：两位年份、月日以及当天从 1 开始的发布序号。启动画面显示 `v` 前缀的该版本；当天首次发布用 1，同日再次发布递增，发布之间的提交或内部构建不修改版本号。

## 当前尚未具备的能力

Phase 1 的六个步骤和 Phase 2 的前四步已经完成，并通过了 [Harness 验收](../engineering/harness-acceptance.md)、[Phase 2 第二步日志](../journal/phase-2-step-2.md) 及后续日志中记录的真实模型运行。Phase 2 第五步的 Harness 效率仍在进行：当前提交加入由 `RILL_HISTORY=1` 显式启用的实验性 `history` 工具、更短的摘要指令和只用于摘要输入的旧 `read` 缩短；`history` 只在会话已有摘要时出现，默认关闭，不是完整的效率优化或默认检索策略。`rill model` 默认仍从一条新的 user 消息开始，不读取历史，也不保存会话；会话功能是可选的 JSONL 记录，包含上下文预算检查、Pi 摘要、压缩切点和恢复；原始记录保留在 JSONL 中，后续请求使用最新摘要与近期完整历史，摘要不是事实来源。`rill chat` 自动保存共享工作区会话并提供交互式终端，但不从会话恢复工具授权、项目信任或选中 Skill。两个客户端都能加载受信任的项目指令与 Skills，并连接一个显式授权的本地 stdio MCP 服务器；自动 Skill 学习、个人记忆、后台任务、远程 MCP 服务器和其他客户端仍是后续计划，尚未实现。详见 [Phase 2 第三步日志](../journal/phase-2-step-3.md)、[Phase 2 第四步日志](../journal/phase-2-step-4.md)、[Phase 2 第五步日志](../journal/phase-2-step-5.md)、[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md) 和 [本地 MCP 工具](../walkthrough/mcp-tools.md)。
