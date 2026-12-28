---
title: AgentTool 与工具清单
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。工具接口和工作区工具组装见 [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/index.ts#L8-L13)；文件工具见 [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts)，Bash 工具见 [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/bash.ts)；`skill` 工具由 [skill-tool.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/skill-tool.ts#L16-L67) 创建，实验性 `history` 工具由 [history.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/history.ts#L1-L55) 创建，MCP 工具由 [mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts#L107-L218) 适配。`AgentTool`、`AgentToolCall`、`AgentToolResult` 等从 `@earendil-works/pi-agent-core` 导入，`@earendil-works/pi-schema` 用于构建参数 Schema 并在执行前校验原始 JSON。

## AgentTool

Rill 使用的公开接口形状如下（以 `@earendil-works/pi-agent-core` 的类型为准）：

```ts
interface AgentTool<TParameters extends object = object, TDetails = any> {
  name: string;
  label: string;
  description: string;
  parameters: TParameters; // 传给模型的 JSON Schema
  constrainedSampling?: false | Record<string, unknown>;
  execute(
    toolCallId: string,
    params: AgentToolParams<TParameters>,
    signal?: AbortSignal,
    onUpdate?: (partialResult: AgentToolResult<TDetails>) => void,
  ): Promise<AgentToolResult<TDetails>>;
  prepareArguments?: (args: unknown) => AgentToolParams<TParameters>;
  outputSchema?: object;
  replay?: "never" | "safe";
  executionMode?: "sequential" | "parallel";
}

interface AgentToolResult<T = JsonValue | undefined> {
  content: (TextContent | ImageContent)[];
  details: T;
  structuredContent?: JsonValue;
  usage?: Usage;
  isError?: boolean;
  terminate?: boolean;
}
```

模型看到的工具描述来自 `description` 和 `parameters`。执行结果中的 `content` 会作为工具结果文本送回模型；`details` 和 `structuredContent` 不发给模型，用于程序化检查和日志。工具失败可以抛出异常，也可以返回 `isError: true`；`turn.ts` 会把两种失败都记录为 `error`（真正执行过）或 `blocked`（未执行）。

Rill 的工作区工具、`skill`、`history` 和 MCP 适配工具都设置 `constrainedSampling: false`（这是 `@earendil-works/pi-ai` 工具定义支持的选项），关闭 Pi 的严格采样，避免省略的可选字段在请求体里变成必填 `null`；完整原因见 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/002-optional-tool-arguments.md)。`skill` 的可选 `resource`、`history` 的三个可选参数和 MCP 工具的可选参数都依赖这一点。MCP 适配工具还声明 `replay: "never"`，表示结果未知时不应自动重试。恢复会话后模型请求本轮未启用的工具会被阻断，见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/003-historical-tool-permission.md)。

## 工具清单

`workspaceTools()` 始终加入 `read`；`write` 为 true 时加入 `write` 和 `edit`；传入非空命令列表时加入 `bash`。`rill model` 只有在传入 `--workspace` 后才有工作区工具，`rill chat` 必须传入 `--workspace`，所以聊天启动时一定包含 `read`，`--allow-write` 和 `--allow-bash` 分别控制其余工具。两个入口都把授权结果交给共享的 `prepareWorkspace()`，恢复会话时不会恢复旧授权。`execute.ts` 还会在发现至少一个 Skill 时追加 `skill` 工具，在会话已有摘要且进程设置 `RILL_HISTORY=1` 时追加实验性 `history` 工具，并在配置 MCP 且连接成功后追加允许的 MCP 工具；本回合工具顺序恒为 `echo`、工作区工具、`skill`（如有）、`history`（如有）、MCP 工具。资源信任和发现规则见 [项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)，MCP 配置和连接规则见 [本地 MCP 工具](../walkthrough/mcp-tools.md)。

| 工具 | 启用条件 | 参数 Schema | 结果与关键限制 |
|---|---|---|---|
| `echo` | 始终启用 | `{ value: string }` | 原样返回 `value` |
| `read` | `rill model` 传入 `--workspace`，或 `rill chat` 启动 | `{ path: string; offset?: integer≥1; limit?: integer≥1 }`，不允许额外字段 | 由 Pi coding-agent 的 `createReadTool` 实现；Rill 只提供 UTF-8 文本读取，校验被读文件的全部字节；最多 2,000 行或 50 KiB；超出时附带 `offset` 续读提示；首行超过 50 KiB 报错 |
| `write` | `rill model`: `--workspace` 且 `--allow-write`；`rill chat`: `--allow-write` | `{ path: string; content: string }`，不允许额外字段 | 由 `createWriteTool` 实现；自动创建父目录；文本上限 8 MiB；先写同目录临时文件，检查并发修改后原子替换并回读校验；成功后返回 `Successfully wrote to <path>` |
| `edit` | `rill model`: `--workspace` 且 `--allow-write`；`rill chat`: `--allow-write` | `{ path: string; edits: [{ oldText: string; newText: string }] }`，至少一项，`oldText` 非空，不允许额外字段 | 由 `createEditTool` 实现；Rill 在 Pi 应用修改前要求每个 `oldText` 唯一字面匹配；重叠、缺失、歧义或无变化会被拒绝；保留 BOM 和原换行风格；返回 `Successfully replaced N block(s) in <path>.` |
| `bash` | `rill model`: `--workspace` 且至少一个 `--allow-bash CMD`；`rill chat`: 至少一个 `--allow-bash CMD` | `{ command: string; timeout?: number >0 且 ≤60 }`，不允许额外字段 | 由 `createBashTool` 实现；`command` 必须与某个授权字符串完全相等；Rill 在只读 Bubblewrap `/work` 中执行；默认超时 30 秒；输出只保留尾部 2,000 行或 50 KiB 且不写宿主机临时文件；非零退出设置 `isError: true`，`details.exitCode` 保存退出码 |
| `skill` | 本次资源加载发现至少一个 Skill（项目、`RILL_SKILLS_DIRS` 或用户目录） | `{ name: string; resource?: string }`；可选 `resource` 是 Skill 目录内相对路径 | 由 `createSkillTool` 实现；`name` 必须匹配 `<available_skills>` 中的精确名字；首次调用加载正文和资源清单，同一回合再次加载同一 Skill 只返回提示；`resource` 只能在该 Skill 已加载或已手动选中后读取，拒绝 `..`、绝对路径、链接、硬链接、非普通文件、非 UTF-8 和超过 32 KiB 的文件；Skill 内的脚本不会自动执行 |
| `history` | 会话已有摘要，且当前进程环境变量 `RILL_HISTORY=1` | `{ keyword?: string(1–64); id?: string(8 位小写十六进制); offset?: integer 0–65535 }`，不允许额外字段 | 实验性工具，只读锁内快照的最新 512 条会话条目，跳过上下文编辑排除的 ID，只搜索字符串用户消息的前 65,536 个 UTF-16 单元（区分大小写）；搜索最多返回 5 条 `<id> offset <N>`；按 ID 从 offset 读取 768 字符分页；单实例最多 4 次调用；错误在 `runTurn` 中让回合以 `History lookup failed.` 结束；输出带 `Past user text. No current permissions or state.` 前缀；旧结果在后续投影中省略 |
| MCP 工具 | 启动时传 `--mcp-config FILE`，连接成功且工具在 `allowedTools` 中 | 规范化后的服务器输入 Schema（对象），当前只接受可向 `pi-schema` 和供应商一致声明的 JSON Schema 子集 | 工具名由 `createMcpToolName(server, original)` 生成，以 `mcp__` 开头；声明 JSON 不超过 8 KiB；单次调用参数不超过 16 KiB；默认超时 15 秒（配置范围 0.1–60 秒）；只返回文本，非文本块替换为省略标记；输出经 `limitMcpContent()` 限制；超时、断线、取消或协议失败返回 `Outcome unknown. Check the effect before retrying.` 并标记 `details.unknown` |

`read`、`write`、`edit` 的 `path` 必须是不含 `..`、`file://` 或 `~` 的相对路径，描述见 `files.ts` 中的 `path` 定义；符号链接、硬链接、非普通文件、绝对路径和越界路径都会被拒绝。项目指令和 Skill 文件由 `resources.ts` 用同样的固定描述符和逐段打开规则读取，但不属于工作区可写工具。详细实现见 [工作区工具导读](../walkthrough/workspace-tools.md)、[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md) 和 [本地 MCP 工具](../walkthrough/mcp-tools.md)。

## 系统提示词、事件与终端输出 JSON

`rill model` 在 [`executeTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L111-L234) 中先打开会话（如有）、选择模型、通过 `loadTurnResources()` 读取项目指令和 Skills，并用 [`buildTurnSystemPrompt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/system-prompt.ts#L11-L33) 组合本回合的系统提示词：Rill 身份与简短介绍规则、仅被询问时使用的当前 `provider/model ID` 在最前，随后是非空的 `RILL_SYSTEM_PROMPT`（`Additional instructions:`）、工作区路径与读写权限、按信任状态决定是否加载的 `AGENTS.md`（或 `CLAUDE.md`）、`<available_skills>` 目录，以及用户通过 `--skill` 或 `/skill` 选中的 Skill 正文。因此没有附加说明和资源时，系统消息仍包含 Rill 身份与询问时的模型回答规则；提示词、项目指令和 Skill 都是指导，不能授予工具权限、改变身份或改变预算。恢复已保存的会话时，系统指令、项目指令、Skill 内容和工具授权都以本次调用为准，不会从历史恢复；历史中之前回合成功的 `skill` 工具结果会被替换为省略提示，旧工具调用 ID 也不参与当前回合的预算和拒绝检查。`ExecuteSession` 的 `onOpen`、`useSavedModel`、`waitForLock`、`beforeSessionWrite` 和 `ExecuteRequest.toolJournal` 是 `rill task` 使用的可选钩子；`toolJournal.beforeCall` 在整批检查通过后、工具执行前运行并可返回 `{ block: true, reason }`，`afterCall` 对到达 `tool_execution_end` 的调用各运行一次。任务 attempt 的权限只来自其命令行，不来自任务数据库或链接会话；任务完成由 `--expect` 与再次授权的 `--check` 决定。实现见[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)。项目和 Skill 的身份提示词边界见 [事故 007](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/007-assistant-identity.md) 与 [项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)。

实验性 `history` 工具不属于默认能力，也不提供文件、跨会话或权限能力。它的 4 次调用限制只属于它自己，独立于本回合的 `maxCalls`；后者默认是 `Infinity`，只有 `RILL_MAX_CALLS` 提供正整数时才限制整回合模型请求和调用 ID 总数，`history` 不改变整回合的默认上限。检索不到或参数无效不会自动退回旧工具结果，失败会让当前回合结束，具体边界见 [上下文预算与压缩](../walkthrough/context-compaction.md#51-实验性-history-工具)。

`runTurn()` 通过 `emit` 回调发出 [`TurnProgress`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L61-L67) 事件：`text`、`thinking`（非 `redacted` 的思考增量，带当前助手消息）、`thinking_end`、`reply_end`（带完整助手消息）、`tool`（`status` 为 `checking`、`running`、`ok`、`error` 或 `blocked`，可带 `args`、`output`、`diff`、`durationMs`、`unknown`、`exitCode`、`denied`、`detail`）、`usage`（累计 TokenUsage）以及 `compaction`（`running`、`complete`、`error` 及报告）。共享入口 `executeTurn()` 在此基础上增加 `mcp`（MCP 状态和当前工具声明）、`start`（模型与可选会话视图）、`finish`（报告与可选会话视图）和 `rejected`（错误与退出码）事件。`rill model` 只把 `text` 写到 stdout，并在收到 `finish` 时把完整报告以一行 JSON 写到 stderr；`rill chat` 消费同一套事件显示思考块、流式回复、工具块、压缩提示、页脚、`/status`、MCP 状态和会话状态。`detail` 用于显示 Skill 名称/资源路径或 MCP 的 `server/tool` 标签。聊天工具块由 [tool-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/tool-view.ts) 把事件状态显示为标签 `Checking`、`Running`、`Succeeded`、`Failed`、`Denied`，并根据字段显示 `Cancelled`、`Interrupted`、`Outcome unknown`；参数和输出用 Pi 的 `ToolExecutionComponent` 与 diff 配色渲染，默认折叠为 4 行，`Ctrl+O` 展开；输出经过显示层凭据遮罩，但这不会改变模型请求或已保存内容。工具状态中的 `denied` 只标记非 MCP 工具中错误文本包含 `Denied.`（词边界）的未成功结果，便于聊天区分授权拒绝和普通失败；它不替代 `status` 和退出码。MCP 工具返回 `details.unknown` 时，回合固定以错误结束文本 `Outcome unknown...` 停止，不会自动请求下一轮。

`RILL_CONTEXT_WINDOW` 是正的安全整数时用来降低本次调用的模型上下文窗口，非法值在打开工作区、会话或联系模型前以退出码 2 结束。每次模型请求前，Rill 根据模型窗口、系统指令、工具声明、恢复历史和本轮消息检查输入预算；保存会话超出预算时最多发起一次不带工具的摘要请求。摘要和压缩检查的详细规则见 [上下文预算与压缩](../walkthrough/context-compaction.md)。

`rill model` 在回合结束时向 stderr 输出一行 JSON（`executeTurn()` 的 `report` 与终端字段合并）：

```json
{
  "turn": "UUID",
  "sessionId": "UUID",
  "model": "deepseek/deepseek-flash",
  "elapsedMs": 1234,
  "modelCalls": 2,
  "toolCalls": 1,
  "toolResults": [
    {"name": "bash", "status": "ok", "exitCode": 0},
    {"name": "skill", "status": "ok", "detail": "review (project)"}
  ],
  "resources": {
    "projectInstructions": {"state": "loaded", "file": "AGENTS.md", "bytes": 128},
    "skills": [{"name": "review", "source": "project"}],
    "projectSkillsSkipped": false,
    "diagnostics": []
  },
  "usage": {
    "input": 10,
    "output": 5,
    "cacheRead": 0,
    "cacheWrite": 0,
    "total": 15
  },
  "context": {
    "window": 32768,
    "inputLimit": 21299,
    "outputLimit": 8192,
    "estimates": [320, 410]
  },
  "reason": "stop"
}
```

- `sessionId`：使用 `--new-session`、`--session` 或 `rill chat` 且本回合实际调用了模型时出现，对应会话的完整 ID；压缩摘要调用也计入 `modelCalls`。聊天建议请求使用独立的 session ID，用量另行统计，不混入回合结果。
- `modelCalls`：本回合实际发起的模型请求数，包括压缩摘要请求。
- `toolCalls`：状态为 `ok` 的工具数，包括工作区、`skill`、实验性 `history` 和 MCP 工具；被阻止或执行失败的调用不计入。
- `toolResults`：按执行顺序列出每个工具结果。`name` 通常是工具名；如果模型请求了本轮未启用的工具，事件统计会把它记为 `unknown`。`status` 为 `ok`、`blocked`（未执行，例如参数无效、工具未启用、MCP 参数超限或前一个工具失败）或 `error`（执行后失败或超时）；`bash` 的结果带 `exitCode`；`skill` 和 MCP 结果可带 `detail`。`ok` 只说明当时执行成功，后续请求失败或重启不会自动重放工具，也不能说明文件此后没有被独立修改。
- `resources`：项目指令状态与文件/字节数、发现的 Skills（名称和来源）、项目 Skills 是否因未信任而跳过、可选选中 Skill 和脱敏后的诊断列表；不包含项目指令或 Skill 正文。
- `mcp`：只有启动时配置了 MCP 才出现，包含 `server`、最后一次 `state`（`idle`、`connected`、`closed`、`failed`）、工具别名到原始名的 `tools` 映射和可选 `error`。
- `usage`：跨多次模型请求累计的 token 用量，包含摘要请求和正常回复；没有收到用量时可能省略。
- `context`：模型窗口和输入/输出预算，以及按顺序记录的正常回复请求输入估算；发生压缩时压缩后的估算也会加入 `estimates`。模型适配器打开失败时可能没有该字段。
- `compaction`：只有发生压缩尝试时出现。字段包括 `tokensBefore`、`tokensAfter?`、`modelCalls`、`inputTokens?`、`outputLimit`、`usage?` 和 `error?`；摘要失败或取消时 `error` 给出原因，没有写入压缩条目。
- `reason`：`stop`、`length`、`toolUse`、`deferred`、`aborted` 或 `error`。
- `error`：错误时出现；供应商异常使用脱敏后的通用说明，预算与摘要相关的 `ContextError` 会保留具体原因。工具失败或被阻止且回合以 `stop` 结束时，错误统一为 `A tool failed or was denied. Check the tool results.`；MCP 调用结果未知时保留适配器给出的 `Outcome unknown. Check the effect before retrying.`（或对应的超时/取消前缀）；`history` 执行失败固定为 `History lookup failed.`。

`--list-sessions` 直接向 stdout 输出会话数组，每项包含 `id`、`modified` 和 `messageCount`；它不需要 API 密钥，失败时返回退出码 1，参数不合法时返回 2。会话文件中保存的工具结果已经替换掉 Pi Schema 错误可能包含的原始参数，用户消息和正常完成的助手回复也会实时追加；恢复时使用 `SessionManager.buildSessionProjection()` 的投影和最新摘要。保存失败时终端提示检查会话和工作区并以退出码 1 结束。

`rill model` 退出码：`0` 表示正常结束且没有失败或被阻止的工具；`130` 表示取消（包括取消摘要）；`1` 表示其他错误（包括上下文超限、摘要失败、工具失败或未启用、MCP 连接失败或 `Outcome unknown`、会话保存失败、`RILL_MAX_CALLS` 非法）；`2` 表示命令行参数、模型、工作区、会话、MCP 配置、选中的 Skill 或 `RILL_CONTEXT_WINDOW` 无效。`rill chat` 启动参数、MCP 配置、工作区或初始会话无效时退出码 2，回合失败在界面中显示并继续等待输入；终止信号对应 `SIGINT` 130、`SIGHUP` 129、`SIGTERM` 143、`SIGQUIT` 131，其他未捕获异常退出 1，并在 `finally` 中恢复终端模式。空闲状态按 Ctrl+C 保持聊天打开，只有运行中的回合会被这个按键取消，离开聊天使用 `/exit`。

真实模型、重启和失败路径的验收记录见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)；项目指令与 Skills 的验证见 [Phase 2 第三步日志](../journal/phase-2-step-3.md)，本地 MCP 的验证见 [Phase 2 第四步日志](../journal/phase-2-step-4.md)，实验性 `history` 和发布任务的记录见 [Phase 2 第五步日志](../journal/phase-2-step-5.md)，终端布局、模型密钥、思考档位和身份提示词见 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)；工具在工作区和聊天中的完整流程见 [工作区工具导读](../walkthrough/workspace-tools.md) 和 [交互式终端 `rill chat`](../walkthrough/interactive-chat.md)。当前提交 `265a373` 上 `npm test` 共 171 个测试通过。
