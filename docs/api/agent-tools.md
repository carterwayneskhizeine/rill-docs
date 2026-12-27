---
title: AgentTool 与工作区工具
---

源码基线：[`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/tree/23b6c69b0e853c29d20278d4e88ccbc48d747e40)。工具接口和工作区工具组装见 [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/index.ts#L8-L13)；文件工具见 [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/files.ts)，Bash 工具见 [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/bash.ts)。类型不再由 Rill 本地复制，`AgentTool`、`AgentToolCall`、`AgentToolResult` 等从 `@earendil-works/pi-agent-core` 导入，`@earendil-works/pi-schema` 用于构建参数 Schema 并在执行前校验原始 JSON。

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

Rill 的 `read` 和 `bash` 包装对象设置了 `constrainedSampling: false`（这是 `@earendil-works/pi-coding-agent` 工具定义支持的选项），关闭 Pi 的严格采样，避免省略的可选字段在请求体里变成必填 `null`；完整原因见 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/postmortem/002-optional-tool-arguments.md)。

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

`terminal.ts` 从环境变量 `RILL_SYSTEM_PROMPT` 读取本回合的可选系统指令，传给 `runTurn` 后作为第一条 `system` 消息进入 Pi agent-core 的循环。未设置时内容是空字符串；每次模型请求都会带上它，但提示词不能授予工具权限。

`terminal.ts` 在回合结束时向 stderr 输出一行 JSON（`runTurn` 的返回值和终端字段合并）：

```json
{
  "turn": "UUID",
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
  "reason": "stop"
}
```

- `modelCalls`：本回合实际发起的模型请求数。
- `toolCalls`：状态为 `ok` 的工具数；被阻止或执行失败的调用不计入。
- `toolResults`：按执行顺序列出每个工具结果。`status` 为 `ok`、`blocked`（未执行，例如参数无效或前一个工具失败）或 `error`（执行后失败或超时）；`bash` 的结果带 `exitCode`。
- `usage`：跨多次模型请求累计的 token 用量；没有收到用量时可能省略。
- `reason`：`stop`、`length`、`toolUse`、`deferred`、`aborted` 或 `error`。
- `error`：错误时出现，内容经过脱敏。

退出码：`0` 表示正常结束且没有失败或被阻止的工具；`130` 表示取消；`1` 表示其他错误；`2` 表示命令行参数、模型或工作区无效。
