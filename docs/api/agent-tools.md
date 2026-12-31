---
title: AgentTool 与工具清单
---

源码基线：[`520fdbf`](https://github.com/carterwayneskhizeine/rill-agent/tree/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0)。工作区工具组装见 [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/tools/src/index.ts#L9-L15)，文件工具见 [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/tools/src/files.ts)，Bash 见 [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/tools/src/bash.ts)，`skill` 工具由 [skill-tool.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/skill-tool.ts#L16-L67) 创建，实验性 `history` 由 [history.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/history.ts) 创建，MCP 工具由 [mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/mcp.ts#L107-L145) 适配，四种交互式权限模式与审批门禁见 [permissions.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/tools/src/permissions.ts#L63-L160)，`delegate` 和 `task_status` 定义在 [system-prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/system-prompt.ts#L28-L46)。对话适配器 [conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/conversation.ts#L308-L564) 把每个 `AgentTool` 包装成 Durable 的 `defineTool()`，注册和执行前整批检查在每回合临时 extension 中完成。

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

模型看到的工具描述来自 `description` 和 `parameters`；`content` 作为工具结果文本送回模型；`details` 和 `structuredContent` 不发给模型，用于程序化检查和日志。工具失败可以抛异常或返回 `isError: true`；`completedTool()` 把它们记为 `error`（真正执行过）或 `blocked`（未执行）。对话适配器注册 Durable 工具时固定 `replay: "unsafe"`，重启后不自动重放未完成的调用；`AgentTool.replay: "never"` 是 MCP 适配器在自身类型上的声明。

Rill 的工作区工具、`skill`、`history` 和 MCP 适配工具都设置 `constrainedSampling: false`，关闭 Pi 的严格采样，避免省略的可选字段在请求体中变成必填 `null`（[事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/postmortem/002-optional-tool-arguments.md)）。`skill` 的可选 `resource`、`history` 的三个可选参数和 MCP 工具的可选参数都依赖这一点。恢复对话后模型请求本轮未启用的工具会被整批阻断（[事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/postmortem/003-historical-tool-permission.md)）。

## 工具清单与启用条件

工具组装在 `conversation.run()` 中按当前请求进行。顺序为 `echo`、工作区工具、`skill`（发现至少一个 Skill）、实验性 `history`（`RILL_HISTORY=1` 且恢复历史已有摘要）、MCP 工具（本次 `--mcp-config` 连接成功）、`delegate` 和 `task_status`（仅保存对话的 `turn` 操作；`task_status` 只在 `SessionView.hasTasks` 为真时加入）。普通 `rill model` 必须传入 `--workspace` 才有工作区工具；`rill chat` 必须传入 `--workspace`，并用 `--permissions` 或 `/permissions` 选择模式，旧 `--allow-write` / `--allow-bash` 仍可用；任务阶段按自身 `TaskGrants`（含后台 worker 继承的 `permissionMode`）准备基础工作区工具，再追加 `skill`、`history`、MCP，但不会得到 `delegate`。恢复会话不恢复旧授权或权限模式。`createPermissionGate()` 在工具执行前检查模式：Read Only 只暴露 `read` 并拒绝其他副作用；Ask for approval 每次写/编辑/Bash/MCP 发起审批；Approve for me 自动允许工作区写入和通过显式规则的 Bash，其余询问；Full Access 放行工作区工具和 MCP。模式详情见[权限模式与审批](../walkthrough/permissions.md)。

| 工具 | 启用条件 | 参数 Schema | 结果与关键限制 |
|---|---|---|---|
| `echo` | 始终启用 | `{ value: string }` | 原样返回 `value` |
| `read` | 有工作区授权 | `{ path: string; offset?: integer≥1; limit?: integer≥1 }`，禁止额外字段 | Pi `createReadTool`；只读 UTF-8 文本，校验被读文件全部字节；最多 2,000 行或 50 KiB，附 `offset` 续读提示；首行超过 50 KiB 报错 |
| `write` | `--workspace` 且（旧 `--allow-write` 或 Ask/Approve/Full 模式） | `{ path: string; content: string }` | `createWriteTool`；模式路径中 Ask 每次审批，Approve 自动放行工作区内路径，Full 直接放行；Read Only 不暴露；自动创建父目录；文本上限 8 MiB；同目录临时文件，检查并发修改后原子替换并回读校验 |
| `edit` | `--workspace` 且（旧 `--allow-write` 或 Ask/Approve/Full 模式） | `{ path: string; edits: [{ oldText: string; newText: string }] }`，至少一项，`oldText` 非空 | `createEditTool`；权限规则同 `write`；每个 `oldText` 必须唯一字面匹配；保留 BOM 和换行风格；重叠、缺失、歧义或无变化拒绝 |
| `bash` | `--workspace` 且（至少一条精确 `--allow-bash CMD` 或 Ask/Approve/Full 模式） | `{ command: string; timeout?: number >0 且 ≤60 }` | `createBashTool`；旧路径要求命令精确匹配，在只读 Bubblewrap `/work` 运行；Ask/Approve/Full 使用可写工作区沙箱，保留网络、私有 `/tmp`、清空环境并丢弃 capability；Ask 每次审批，Approve 按 `classifyBash()` 规则决定，Full 直接运行；默认超时 30 秒；只保留尾部 2,000 行或 50 KiB，不写宿主机临时文件；非零退出设置 `isError` 和 `details.exitCode` |
| `skill` | 发现至少一个 Skill | `{ name: string; resource?: string }` | `createSkillTool`；按目录精确名字加载正文和资源清单；同回合重复加载只返回提示；附件要求已加载或已手动选中；拒绝 `..`、绝对路径、链接、硬链接、非普通文件、非 UTF-8、>32 KiB；不自动执行脚本 |
| `history` | 会话已有摘要且 `RILL_HISTORY=1` | `{ keyword?: string(1–64); id?: string(8 位小写十六进制); offset?: integer 0–65535 }` | 实验性；读取最近 512 条活跃条目，跳过被上下文编辑排除的 ID，只搜索字符串用户消息前 65,536 UTF-16 单元；最多返回 5 个命中；按 ID 分页 768 字符；单实例最多 4 次调用；失败让回合以 `History lookup failed.` 结束；旧结果在后续投影中省略 |
| MCP 工具 | `--mcp-config` 且连接成功、工具在 `allowedTools` 中，且模式允许或用户批准 | 规范化后的对象 Schema，仅支持可一致声明的 JSON Schema 子集 | 名称 `mcp__...`；Read Only 拒绝，Ask/Approve 每次审批，Full 放行白名单；声明不超过 8 KiB，参数不超过 16 KiB；超时 0.1–60 秒，默认 15；只返回文本，非文本替换为省略标记，输出经 `limitMcpContent()` 限制；超时、断线、取消或协议失败返回 `Outcome unknown...` 并设 `details.unknown` |
| `delegate` | 保存对话的运行时 `turn` 操作（非 worker、非未保存内存回合） | `{ goal: string(1–16000); workline?: string(1–80); readOnly?: boolean; expect?: [{ path, content }] }`，`expect` 最多 16 项 | 每个 turn+call ID 生成独立 request ID；派发时读取当前权限模式并复制到 worker 的 `TaskGrants.permissionMode`；`readOnly` 在所有 resume 中清空写、Bash、MCP 并强制只读；返回 `Background task <id> · <state>...`；详见[后台任务、工作线与委派](../walkthrough/background-tasks.md) |
| `task_status` | 保存对话的 `turn` 操作且该会话曾有任务（`hasTasks`） | `{ workline?: string(1–80) }` | 只读查询当前会话或命名工作线最近 16 个任务/工作线的当前状态和有界回答；旧查询结果在后续历史投影中替换为 `Earlier task snapshot omitted. Check current task status.`；详见[后台任务、工作线与委派](../walkthrough/background-tasks.md) |

`read`、`write`、`edit` 的 `path` 必须是不含 `..`、`file://` 或 `~` 的相对路径；符号链接、硬链接、非普通文件、绝对路径和越界路径都被拒绝。项目指令和 Skill 文件由 `resources.ts` 用同样的固定描述符和逐段打开规则读取，但不属于可写工具。

## 整批检查、执行与事件

[`conversation.run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/conversation.ts#L308-L564) 在每回合安装名为 `rill-turn-<turn>` 的 Durable extension：

- **`GenerationTask.afterResponse`**：检查输出长度截断的工具响应、缺失调用 ID、`argumentsError`、工具是否本轮启用、MCP 参数是否超过 16 KiB、Rill Schema 是否通过、重复调用 ID/工具名加参数、以及 `RILL_MAX_CALLS`。任一失败整批阻止；截断、重复或超限还会设置 `halt` 使回合失败。出现 `write`/`edit` 调用后允许再次使用相同的 `read`/`bash` 参数。
- **`ToolTask.beforeTool/afterTool`**：`beforeTool` 在 `block`、`halt` 或前一个调用失败时返回阻止；`afterTool` 在失败时标记整批失败，必要时补发一个 `blocked` 事件，并把被阻止调用的输出替换为固定原因，清除 Pi 原始诊断。
- **`defineTool().execute`**：合并客户端信号和 Durable 工具取消信号；发出 `tool running`；检查 `executedCalls` 防止同一调用 ID 重复运行；调用 `gate.authorize()`，其中 Read Only 拒绝、Ask/Approve 通过运行时 `Channel` 发出审批帧，Full Access 与旧授权路径直接放行；任务回合调用 `journal.beforeCall()`；执行原工具并捕获异常；用 `completedTool()` 计算状态、diff、退出码、`denied`、`unknown` 和 `detail`；任务回合调用 `journal.afterCall()`；MCP 未知结果设置 halt；统计成功调用并发出完成事件；返回 Durable 用于配对的结果。
- **`CompactionTask.beforeCompact`**：拒绝切到当前回合内部的压缩，并用同一回复投影记录 `tokensBefore`。

`completedTool()` 生成的事件形状见 [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/turn.ts#L73-L88)。`TurnProgress` 包含：

- `text`、`thinking`（非 `redacted` 的思考增量，带当前助手消息）、`thinking_end`；
- `reply_end`（完整助手消息，包含请求的 `thinkingLevel`）；
- `tool`（`status: checking | running | ok | error | blocked`，可带 `args`、`output`、`diff`、`durationMs`、`unknown`、`exitCode`、`denied`、`detail`）；
- `usage`（累计 TokenUsage）和 `compaction`（`running | complete | error` 及报告）。

`conversation.run()` 还发出 `mcp`（状态和声明）、`start`（模型和可选会话视图）、`finish`（报告和可选会话视图）和 `rejected`（错误与退出码）。终端只把 `text` 写到 stdout；聊天消费同一套事件显示思考块、流式回复、工具块、压缩提示、页脚、`/status`、MCP 状态和任务计数。`detail` 显示 Skill 名称/来源/资源路径或 MCP 的 `server/tool` 标签；工具状态中的 `denied` 只标记非 MCP 工具错误文本包含 `Denied.` 的未成功结果。

## 系统提示词与终端输出 JSON

`conversation.run()` 在连接 MCP 和提交输入前调用 `loadTurnResources()`，再用 `buildTurnSystemPrompt()` 组合系统提示词：Rill 身份与简短介绍规则、被询问时的模型 ID、非空 `RILL_SYSTEM_PROMPT`（`Additional instructions:`）、工作区路径与读写权限、按信任状态加载的 `AGENTS.md`/`CLAUDE.md`、`<available_skills>` 目录，以及选中的 `<selected_skill>` 正文。保存对话的 `turn` 操作还会追加 `delegationInstructions`，存在已保存结果时追加最近 5 条后台报告的有界数据并声明不可作为指令。没有资源时提示词仍包含 Rill 身份和询问时的模型 ID 规则。

保存对话中的系统提示词、项目指令和 Skill 文本不写入历史；恢复时以本次参数和文件为准。历史投影中的旧成功 `skill` 结果被替换为省略提示，旧 `history` 结果替换为固定说明，旧 `task_status` 结果替换为 `Earlier task snapshot omitted. Check current task status.`，长度截断的助手消息中的未执行 `toolCall` 片段被移除。当前回合保留完整工具结果。实现见[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)、[上下文预算与压缩](../walkthrough/context-compaction.md) 和[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)。

实验性 `history` 工具不属于默认能力，不提供文件、跨会话或权限能力。它的 4 次调用限制独立于整回合 `maxCalls`；`maxCalls` 默认未设置（无固定限制），只有 `RILL_MAX_CALLS` 提供正整数时限制整回合模型请求数和请求的工具数，摘要也计入。

`rill model` 在收到 `finish` 时把报告写到 stderr（一行 JSON），包含：

```json
{
  "turn": "UUID",
  "sessionId": "42",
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
  "usage": {"input": 10, "output": 5, "cacheRead": 0, "cacheWrite": 0, "total": 15},
  "context": {
    "window": 32768,
    "outputLimit": 8192,
    "margin": 3277,
    "inputLimit": 21299,
    "estimates": [320, 410]
  },
  "reason": "stop"
}
```

- `sessionId`：仅保存路径出现，是当前 SQLite 数值 conversation ID 的字符串形式；未保存内存回合的 `sessionId` 被剥掉。`rill chat` 的事件和视图也使用同一数值 ID。`turn` 是本轮 UUID，也用于输入 request ID。
- `modelCalls`：本回合实际模型请求数，包括压缩摘要请求；`toolCalls` 只计 `status: "ok"` 的调用。
- `toolResults`：按执行顺序列出结果；`status` 为 `ok`、`blocked`（未执行或批中被停止）或 `error`（执行失败或超时）。`bash` 可带 `exitCode`；`skill` 和 MCP 可带 `detail`。`ok` 只说明当时执行成功，后续失败或重启不会自动重放。
- `resources`：项目指令状态与文件/字节数、Skill 名称和来源、项目 Skills 是否跳过、可选选中 Skill 和脱敏诊断；不含正文。
- `mcp`：只有配置并连接过 MCP 时出现，含 `server`、最后一次 `state`、别名到原始工具名的 `tools` 映射和可选 `error`。
- `usage`：跨正常请求和摘要请求累计的 token；没有收到用量时可能省略。
- `context`：模型窗口、输出上限、误差余量和输入上限，以及依次追加的估算；压缩后的估算也加入 `estimates`。
- `compaction`：发生压缩尝试时出现，含 `tokensBefore`、`tokensAfter?`、`modelCalls`、`inputTokens?`、`outputLimit`、`usage?`、`error?`。
- `reason`：`stop`、`length`、`toolUse`、`deferred`、`aborted` 或 `error`。
- `error`：失败时出现。供应商错误使用固定消息；上下文预算与摘要错误保留具体说明；工具失败/阻止给出 `A tool failed or its result is unknown.`；MCP 未知给出 `An MCP call may have run without returning a result.`；截断或非法工具请求分别给出 `Incomplete tool request.` / `Invalid tool arguments. Check the tool schema.`；`history` 失败为 `History lookup failed.`。

`--list-sessions` 向 stdout 输出 JSON 数组，每项 `{ id, modified, messageCount }`，不需要 API 密钥；运行时或数据库访问失败退出 1，参数不合法退出 2。旧 UUID JSONL 会话不在此列表中，打开会提示已归档。

退出码：

- `rill model`：正常 `stop` 为 0；取消（包括取消摘要）为 130；其他回合错误为 1；命令行参数、模型、工作区、`--session`、MCP 配置、选中 Skill 或 `RILL_CONTEXT_WINDOW` 无效为 2。缺少密钥通过 `finish` 报告为 1；缺少或不可用的选中 Skill 是运行前拒绝，退出 2。
- `rill chat`：启动参数、MCP 配置、工作区或初始会话无效退出 2；回合失败在界面显示并继续等待输入；信号 `SIGINT` 130、`SIGHUP` 129、`SIGTERM` 143、`SIGQUIT` 131，未捕获异常 1，并在 `finally` 恢复终端。空闲 Ctrl+C 保持聊天打开，离开用 `/exit`。
- `rill task`：见[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md#退出码)；`dispatch`、后台 `resume`、`list --workline` 和 `wait` 在请求成功后退出 0（`wait` 的退出码只表示等待返回，任务状态在返回 JSON 中读取）。

测试清单和边界见[如何验证当前实现](../engineering/testing.md)。本次文档更新在干净的源码基线 `520fdbf` 上运行了完整离线测试套件，174 个测试全部通过（0 失败、0 跳过），其中 33 个是 Midi 测试。

继续阅读：[系统架构](../architecture/overview.md)、[工具循环如何工作](../walkthrough/tool-loop.md)、[一次模型请求如何完成](../walkthrough/model-request.md)、[工作区工具与权限隔离](../walkthrough/workspace-tools.md)、[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)、[本地 MCP 工具](../walkthrough/mcp-tools.md) 和[后台任务、工作线与委派](../walkthrough/background-tasks.md)。
