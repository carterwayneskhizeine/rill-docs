---
title: ModelAdapter
---

源码：[`packages/ai/src/model.ts` @ `b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/src/model.ts#L3-L57)，实现见 [`packages/ai/src/pi-model.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/src/pi-model.ts#L12-L59)，本地密钥存储与掩码辅助见 [`packages/ai/src/auth.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/src/auth.ts)。

## 类型

```ts
interface ModelRequest {
  model: string;
  sessionId: string;
  prompt: string;
  signal: AbortSignal;
}

interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  total: number;
}

type ModelResult = {
  reason: "stop" | "length" | "toolUse" | "deferred" | "aborted" | "error";
  usage?: TokenUsage;
  error?: string;
};

interface ModelConnection {
  selected: Model<Api>;
  reasoning?: Exclude<AssistantMessage["thinkingLevel"], "off">;
  stream(context: TranscriptContext, options?: {
    maxTokens: number;
    cacheRetention?: "none";
  }): AssistantMessageEventStream;
}

interface ModelCapabilities {
  name?: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  thinkingLevels: string[];
}

interface ModelAdapter {
  list(): string[];
  capabilities?(model: string): ModelCapabilities | undefined;
  open(request: ModelRequest): { error: string } | ModelConnection;
}
```

其中 `Model<Api>`、`TranscriptContext` 和 `AssistantMessageEventStream` 来自 `@earendil-works/pi-ai`。`toTokenUsage(usage)` 把 Pi 的 `totalTokens` 转成 Rill 使用的 `total`，并保留可选的 `reasoning`。`ModelConnection.reasoning` 是已规范化且非 `off` 的推理档位，`runTurn` 把它传给 `runAgentLoop` 并写入请求（[事故 006](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/006-thinking-level.md)）。`ModelCapabilities.name` 供聊天页脚显示模型名称而不是整个 `provider/id`。`runTurn` 接收的 `TurnRequest` 在 `ModelRequest` 和 `ContextOptions` 基础上还可带 `systemPrompt`、`maxCalls`、`session`、`windowLimit`、保存消息时的 `onMessage` 和可选的 `toolJournal`；`ModelAdapter.open()` 只读取 `model`、`sessionId` 和 `signal`，这些额外字段不传给适配器。`systemPrompt` 由 `executeTurn()` 通过 [`system-prompt.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/system-prompt.ts#L11-L33) 组合（Rill 身份与简短介绍规则、仅被询问时回答的模型 ID、当前 `RILL_SYSTEM_PROMPT` 附加说明、工作区路径与权限、项目指令、Skill 目录和选中的 Skill 正文），由 Agent Loop 作为第一条 `system` 消息放进传给 `stream()` 的转录；会话的 `history`（包括可能存在的旧摘要，且旧 `history` 与 `skill` 工具结果已替换为省略提示）由 `convertToLlm` 通过 `context.ts` 的 `budget.prepare` 插在系统消息之后。工具声明则来自 `executeTurn()` 组装的工作区、`skill`、默认关闭的实验性 `history` 和 MCP 工具。

## 字段与行为

- `list()`：返回所有内置 `provider/id`，按字符串排序。CLI 的 `--list` 直接使用这个结果。
- `capabilities?(model)`：可选方法。`piAdapter()` 从 Pi AI 的模型目录读取 `name`、`contextWindow`、`maxTokens`、`reasoning`，并通过 Pi 的 `getSupportedThinkingLevels()` 得到 `thinkingLevels`；未知模型返回 `undefined`。`rill chat` 用它显示模型名称、推理档位和上下文预算，且只有存在该能力时才调用 `contextSnapshot()`；`rill model` 通过 `runTurn` 的 `connection.selected` 读取窗口，不要求适配器实现这个方法。
- `ModelRequest.model`：`provider/id` 形式。
- `ModelRequest.sessionId`：使用 `--new-session`、`--session` 或 `rill chat` 时是保存的会话 ID，否则是本次回合的 UUID；`piAdapter()` 原样传给 Pi AI，用于供应商会话相关请求头（测试中检查了 OpenCode 的 `x-opencode-session`）。建议请求使用独立的 `${sessionId}:suggestion:${turnId}` ID，与对话回合分开。
- `ModelRequest.prompt`：命令行、stdin 或聊天输入传入的提示词。当前 `runTurn` 会把它作为初始 user 消息放进 Agent Loop，而不是直接传给 `stream()`；建议请求直接构造自己的提示词发送。
- `TurnRequest.systemPrompt`：由 `executeTurn()` 的 `buildTurnSystemPrompt()` 组合：Rill 身份与简短介绍规则、仅被询问时回答的模型 ID、可选的 `RILL_SYSTEM_PROMPT`（`Additional instructions:`）、工作区路径与文件权限说明、项目指令、Skill 目录和选中的 Skill 正文；没有资源时仍包含身份和模型 ID 规则，不会变成空字符串。恢复会话时不会复用旧系统提示或旧项目规则。
- `TurnRequest.session`：使用保存会话时由 `session.ts` 提供，包含投影历史、`append`、`planCompaction` 和 `historyTools`；`context.ts` 从它取历史和压缩计划，`executeTurn()` 把符合条件的 `historyTools` 加入本轮工具表。历史中之前回合的 `history` 结果替换为 `Earlier history lookup omitted.`，成功的 `skill` 结果替换为固定省略提示，保留工具调用配对，但不会把之前回合的 Skill 正文发送给模型。摘要输入还会给用户消息加条目 ID，并只把成功的大 `read` 结果保留首尾，见 [上下文预算与压缩](../walkthrough/context-compaction.md)。
- `TurnRequest.maxCalls`：可选正整数，由 `RILL_MAX_CALLS` 读入；缺省时 `runTurn` 使用 `Infinity`，不设置固定上限。非法非正整数会在打开模型连接前以 `RILL_MAX_CALLS must be a positive integer.` 失败；摘要请求也计入同一个上限。
- `TurnRequest.windowLimit`：来自校验后的 `RILL_CONTEXT_WINDOW`，只能降低窗口，不能放大模型目录中的 `contextWindow`。`rill model` 和 `rill chat` 都经 `executeTurn()` 传入。
- `ModelRequest.signal`：取消信号；取消时 `reason` 为 `aborted`，`rill model` 退出码为 130；摘要请求也会响应这个信号。
- `open(request)`：同步校验模型、供应商密钥支持和推理档位，再读取当前供应商凭据；成功时返回所选 `Model`、规范化后的 `reasoning` 和绑定好密钥的 `stream` 函数，失败时返回 `{ error: string }` 而不是抛异常。
- `stream(context, options?)`：接收 `TranscriptContext`（包含系统消息、历史消息和工具声明）以及可选的 `maxTokens`、`cacheRetention`，调用 Pi AI 的 `models.streamSimple()`。`piAdapter()` 把 `options` 展开到参数中，并固定传入连接时的 `reasoning`、`apiKey`、`maxRetries: 0` 和 `identity: { client: "rill" }`。正常回复传入 `{ maxTokens: budget.report.outputLimit }`；摘要传入 `{ maxTokens: summaryLimit, cacheRetention: "none" }`；建议请求使用 `cacheRetention: "none"`。
- `ModelResult.reason`：来自助手消息的 `stopReason` 或 Rill 的错误/取消结果。`toolUse` 表示模型请求调用工具；`length` 表示输出达到长度限制。

## 密钥规则

供应商环境变量名由 `provider` 转成大写、连字符替换为下划线再加 `_API_KEY`。例如：

| 模型前缀 | 环境变量 |
|---|---|
| `deepseek` | `DEEPSEEK_API_KEY` |
| `opencode-go` | `OPENCODE_GO_API_KEY` |
| `zai-coding-cn` | `ZAI_CODING_CN_API_KEY` |

`piAdapter(thinking?)` 只列出 Pi 目录中有 API Key 登录支持的供应商；`/model` 的目录标注每个供应商当前是本地密钥、环境变量还是未配置。凭据由 [auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/src/auth.ts) 管理：

- `credential(provider)` 和 `sources(providers)` 解析密钥时优先使用 `~/.rill/auth.json` 的本地值，其次才读对应环境变量；本地值存在且格式有效时 `source` 为 `local`，否则为环境变量名。`open()` 缺少两者时返回 `Set <VAR> or use /login in chat.`；供应商不在支持列表时返回 `Choose a provider with API key support.`。
- 本地文件只接受字符串键映射到 `^[!-~]{1,8192}$` 的非空可打印 ASCII 值。`/login` 写入或替换，`/logout` 删除本机配置并回退到环境变量；`updateKey()` 拒绝空值、空白和控制字符。两个命令在聊天中交互输入，不回显密钥，终端历史中不留下密钥文本。
- 文件位于固定真实主目录下的 `.rill/auth.json`：目录 `0700`、文件 `0600`，使用目录描述符、`O_NOFOLLOW`、属主/硬链接/权限/大小检查，并通过 `proper-lockfile` 加锁、临时文件加 `fsync`、原子 `rename` 和目录 `fsync` 完成更新。损坏、权限不对、链接或并发冲突统一返回 `Cannot access ~/.rill/auth.json. Check ownership, permissions, file format and concurrent updates.`。`checkWorkspace()` 则拒绝把等于或包含 `~/.rill` 的路径作为工作区。
- 密钥在回合开始时读取并闭包在 `stream` 中；打开后即使环境变量或 `auth.json` 被改写，本回合仍使用打开时的值。摘要和正常回复复用本回合打开的 `stream`，不会切换到另一个供应商；聊天建议重新调用 `adapter.open()`，但同样按当前模型选择供应商密钥，并使用独立的 session ID。聊天切换供应商或登出当前供应商的密钥需要重新打开适配器并让用户确认。

显示层另有 `credentialFilter()`：每回合或回放时收集当前环境变量中名称匹配 `(API_KEY|TOKEN|SECRET|PASSWORD)$` 的值、本地 `auth.json` 的值（读取失败时显示 `[Cannot check local credentials]`），按长度从长到短替换为 `[hidden]`。它只过滤终端显示，不改变发给模型的请求或会话文件；工具块还会遮罩字段、私钥和 bearer token 样式。相关测试见 [packages/cli/test/providers.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/providers.test.ts#L24-L138)。

## 最小使用示例

```ts
import { piAdapter } from "./packages/ai/src/pi-model.ts";

const adapter = piAdapter(); // 也可传 "high" 等推理档位；运行时可用 adapter.setThinking()
const model = "deepseek/deepseek-flash";
const capabilities = adapter.capabilities?.(model);
const connection = adapter.open({
  model,
  sessionId: crypto.randomUUID(),
  prompt: "Reply with exactly RILL_OK.",
  signal: new AbortController().signal,
});
if ("error" in connection) throw new Error(connection.error);

// connection.stream(context, options) 交给 Agent Loop，由它发送消息并处理工具调用；
// context.ts 也会通过同一连接发送压缩摘要，并显式传入 maxTokens。
// capabilities 可用于页脚和 /status 显示模型名称、推理档位与上下文预算。
```

传给 `stream()` 的 `TranscriptContext` 由 `@earendil-works/pi-agent-core` 根据本轮消息和工具声明构造。`runTurn` 在 `convertToLlm` 中过滤掉 `pi-coding-agent` 会声明的 CLI 专用消息、替换被阻断工具的结果文本，并调用 `budget.prepare`：它把会话历史或上一份摘要插在当前系统消息之后，按所选模型窗口检查预算，必要时通过同一个 `stream` 发起摘要。系统消息始终包含 Rill 身份和当前模型 ID 说明，并按需包含附加说明、工作区说明、项目指令、Skill 目录和选中的 Skill 正文；工具声明可能包含 `skill`、实验性 `history` 和 MCP 工具；它们都由调用方组装，适配器只负责透传推理档位、密钥和请求。Pi AI 的 `normalizeContext` 与工具声明逻辑继续负责把系统消息、历史消息和工具定义整理成供应商请求。测试 [packages/ai/test/model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/test/model.test.ts#L11-L41) 会直接传入 `systemPrompt`、两条历史消息和工具声明，验证它们实际出现在请求体中。

## 当前边界

接口是多轮和工具调用的形态，系统提示词包含 Rill 身份、模型 ID 说明以及按需的 `RILL_SYSTEM_PROMPT` 附加说明；一般介绍不主动展开模型或运行时细节。默认情况下 `runTurn` 每次只启动一条新的 user 消息，不读取历史，也不保存会话；不设置 `RILL_MAX_CALLS` 时模型/工具调用次数不设固定上限。使用 `--new-session`、`--session` 或 `rill chat` 时，`session.ts` 通过会话投影提供历史（或最新摘要），并追加用户消息、助手回复、工具结果和回合结果。`rill model`、`rill chat` 和 `rill task` 共用 `executeTurn()`，后者负责打开会话、按优先级选择模型、读取项目指令与 Skills、加载选中的 Skill、连接本轮 MCP 服务器并检查聊天恢复时的供应商变化；任务 attempt 额外传入会话钩子和 `toolJournal`，使用本次命令行授权且不继承会话保存的模型，然后调用 `session.finish()` 保存结果、用量和指标。`convertToLlm` 把历史插在当前系统消息之后，旧工具调用 ID 不参与本回合的预算和拒绝检查；系统指令、项目规则、Skill 内容和工具授权始终以当前调用或当前聊天启动参数为准，历史中的工具调用不构成当前授权，模型请求当前未启用的工具会被拒绝。会话中之前回合的 `history` 结果和成功的 `skill` 工具结果在投影时只保留配对和省略提示，不把旧检索结果或 Skill 正文发给模型或摘要。会话已有摘要且进程设置 `RILL_HISTORY=1` 时，`executeTurn()` 会把 `history` 加入工具表；它只返回带权限提醒前缀的过去用户文本，默认关闭，失败会让回合以错误结束。保存会话超限时，`context.ts` 会检查预算、通过 `onCompaction` 上报状态、使用包含 180 词目标和用户条目 ID 的摘要指令生成摘要并记录 `compaction`；摘要输入只给用户消息标注条目 ID，并缩短成功的大 `read` 结果，原始记录不变。没有会话或当前回合本身超限时停止，不截断当前回合。MCP 工具声明和结果同样计入预算，`Outcome unknown` 由 `runTurn` 直接结束回合并拒绝自动重试。思考档位不写入会话，只在当前进程用于 `open()` 和流请求；`RILL_MAX_CALLS` 也不写入会话。完整规则见 [上下文预算与压缩](../walkthrough/context-compaction.md)、[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md) 和 [本地 MCP 工具](../walkthrough/mcp-tools.md)。

供应商异常会被 `runTurn` 包装成通用错误，避免把响应正文或凭据写入输出；`ContextError` 的预算和摘要错误会保留消息；会话保存失败则会抛出固定的 `Could not save the session.`，由终端或聊天提示检查会话和工作区。聊天建议失败时静默忽略，不把供应商错误显示给用户。真实模型验收验证了同一保存会话在 `deepseek/deepseek-flash` 与 `opencode-go/deepseek-v4.1-flash` 之间的切换、取消和重启恢复，见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)；项目指令与 Skills、本地 MCP 和第五步实验的验证记录见 [Phase 2 第三步日志](../journal/phase-2-step-3.md)、[Phase 2 第四步日志](../journal/phase-2-step-4.md) 和 [Phase 2 第五步日志](../journal/phase-2-step-5.md)；终端布局、模型密钥、思考档位与身份提示词见 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)；交互式终端的完整行为见 [交互式终端 `rill chat`](../walkthrough/interactive-chat.md)。当前提交 `b9d5071` 上 `npm test` 共 181 个测试通过，其中 `packages/cli/test/providers.test.ts` 5 个；需要真实密钥的 `packages/cli/test/identity.live.ts` 和 `packages/cli/test/thinking.live.ts` 不包含在默认测试中。
