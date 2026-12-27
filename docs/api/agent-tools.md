---
title: AgentTool 与工作区工具
---

源码基线：[`12a61d9`](https://github.com/carterwayneskhizeine/rill-agent/tree/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45)。工具接口和工作区工具组装见 [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/tools/src/index.ts#L8-L13)；文件工具见 [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/tools/src/files.ts)，Bash 工具见 [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/tools/src/bash.ts)。`AgentTool`、`AgentToolCall`、`AgentToolResult` 等从 `@earendil-works/pi-agent-core` 导入，`@earendil-works/pi-schema` 用于构建参数 Schema 并在执行前校验原始 JSON。

## AgentTool

Rill 使用的公开接口形状如下（以 `@earendil-works/pi-agent-core` 的类型为准）：

```ts
interface AgentTool<TParameters extends object = object, TDetails = any> {
  name: string;
  label: string;
  description: string;
  parameters: TParameters; // 传给模型的 JSON Schema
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

Rill 的 `read` 和 `bash` 包装对象设置了 `constrainedSampling: false`（这是 `@earendil-works/pi-coding-agent` 工具定义支持的选项），关闭 Pi 的严格采样，避免省略的可选字段在请求体里变成必填 `null`；完整原因见 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/postmortem/002-optional-tool-arguments.md)；恢复会话后模型请求本轮未启用的工具会被阻断，见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/postmortem/003-historical-tool-permission.md)。

## 内置工具一览

| 工具 | 启用条件 | 参数 Schema | 结果与关键限制 |
|---|---|---|---|
| `echo` | 始终启用 | `{ value: string }` | 原样返回 `value` |
| `read` | 传入 `--workspace` | `{ path: string; offset?: integer≥1; limit?: integer≥1 }`，不允许额外字段 | 由 Pi coding-agent 的 `createReadTool` 实现；Rill 只提供 UTF-8 文本读取，校验被读文件的全部字节；最多 2,000 行或 50 KiB；超出时附带 `offset` 续读提示；首行超过 50 KiB 报错 |
| `write` | `--workspace` 且 `--allow-write` | `{ path: string; content: string }`，不允许额外字段 | 由 `createWriteTool` 实现；自动创建父目录；文本上限 8 MiB；先写同目录临时文件，检查并发修改后原子替换并回读校验；成功后返回 `Successfully wrote to <path>` |
| `edit` | `--workspace` 且 `--allow-write` | `{ path: string; edits: [{ oldText: string; newText: string }] }`，至少一项，`oldText` 非空，不允许额外字段 | 由 `createEditTool` 实现；Rill 在 Pi 应用修改前要求每个 `oldText` 唯一字面匹配；重叠、缺失、歧义或无变化会被拒绝；保留 BOM 和原换行风格；返回 `Successfully replaced N block(s) in <path>.` |
| `bash` | `--workspace` 且至少一个 `--allow-bash CMD` | `{ command: string; timeout?: number >0 且 ≤60 }`，不允许额外字段 | 由 `createBashTool` 实现；`command` 必须与某个授权字符串完全相等；Rill 在只读 Bubblewrap `/work` 中执行；默认超时 30 秒；输出只保留尾部 2,000 行或 50 KiB 且不写宿主机临时文件；非零退出设置 `isError: true`，`details.exitCode` 保存退出码 |

`read`、`write`、`edit` 的 `path` 必须是不含 `..`、`file://` 或 `~` 的相对路径，描述见 `files.ts` 中的 `path` 定义；符号链接、硬链接、非普通文件、绝对路径和越界路径都会被拒绝。详细实现见 [工作区工具导读](../walkthrough/workspace-tools.md)。

## 系统提示词与终端输出 JSON

`terminal.ts` 从环境变量 `RILL_SYSTEM_PROMPT` 读取本回合的可选系统指令，传给 `runTurn` 后作为第一条 `system` 消息进入 Pi agent-core 的循环。未设置时内容是空字符串；每次模型请求都会带上它，但提示词不能授予工具权限。恢复已保存的会话时，系统指令和工具授权仍以本次调用为准，不会从历史恢复；历史中的旧工具调用 ID 也不参与当前回合的预算和拒绝检查。

`RILL_CONTEXT_WINDOW` 是正的安全整数时用来降低本次调用的模型上下文窗口，非法值在联系模型前以退出码 2 结束。每次模型请求前，Rill 根据模型窗口、系统指令、工具声明、恢复历史和本轮消息检查输入预算；保存会话超出预算时最多发起一次不带工具的摘要请求。摘要和压缩检查的详细规则见 [上下文预算与压缩](../walkthrough/context-compaction.md)。

`sessionId` 只在上面说明的条件下出现在摘要 JSON 中；普通调用只有 `turn`。`terminal.ts` 在回合结束时向 stderr 输出一行 JSON（`runTurn` 的返回值和终端字段合并）：

```json
{
  "turn": "UUID",
  "sessionId": "UUID",
  "model": "deepseek/deepseek-flash",
  "elapsedMs": 1234,
  "modelCalls": 2,
  "toolCalls": 1,
  "toolResults": [
    {"name": "bash", "status": "ok", "exitCode": 0}
  ],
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

- `sessionId`：使用 `--new-session` 或 `--session` 且本回合实际调用了模型时出现，对应会话的完整 ID；压缩摘要调用也计入 `modelCalls`。
- `modelCalls`：本回合实际发起的模型请求数，包括压缩摘要请求。
- `toolCalls`：状态为 `ok` 的工具数；被阻止或执行失败的调用不计入。
- `toolResults`：按执行顺序列出每个工具结果。`name` 通常是工具名；如果模型请求了本轮未启用的工具，事件统计会把它记为 `unknown`。`status` 为 `ok`、`blocked`（未执行，例如参数无效、工具未启用或前一个工具失败）或 `error`（执行后失败或超时）；`bash` 的结果带 `exitCode`。`ok` 只说明当时执行成功，后续请求失败或重启不会自动重放工具，也不能说明文件此后没有被独立修改。
- `usage`：跨多次模型请求累计的 token 用量，包含摘要请求和正常回复；没有收到用量时可能省略。
- `context`：模型窗口和输入/输出预算，以及按顺序记录的正常回复请求输入估算；发生压缩时压缩后的估算也会加入 `estimates`。模型适配器打开失败时可能没有该字段。
- `compaction`：只有发生压缩尝试时出现。字段包括 `tokensBefore`、`tokensAfter?`、`modelCalls`、`inputTokens?`、`outputLimit`、`usage?` 和 `error?`；摘要失败或取消时 `error` 给出原因，没有写入压缩条目。
- `reason`：`stop`、`length`、`toolUse`、`deferred`、`aborted` 或 `error`。
- `error`：错误时出现；供应商异常使用脱敏后的通用说明，预算与摘要相关的 `ContextError` 会保留具体原因。

`--list-sessions` 直接向 stdout 输出会话数组，每项包含 `id`、`modified` 和 `messageCount`；它不需要 API 密钥，失败时返回退出码 1，参数不合法时返回 2。会话文件中保存的工具结果已经替换掉 Pi Schema 错误可能包含的原始参数，用户消息和正常完成的助手回复也会实时追加；恢复时使用 `SessionManager.buildSessionProjection()` 的投影和最新摘要。保存失败时终端提示检查会话和工作区并以退出码 1 结束。

退出码：`0` 表示正常结束且没有失败或被阻止的工具；`130` 表示取消（包括取消摘要）；`1` 表示其他错误（包括上下文超限、摘要失败、工具失败或未启用、会话保存失败）；`2` 表示命令行参数、模型、工作区、会话或 `RILL_CONTEXT_WINDOW` 无效。

真实模型、重启和失败路径的验收记录见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)。
