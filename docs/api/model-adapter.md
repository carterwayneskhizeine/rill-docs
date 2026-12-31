---
title: ModelAdapter
---

源码：[`packages/ai/src/model.ts` @ `b67370d`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/src/model.ts#L1-L57)，实现见 [`packages/ai/src/pi-model.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/src/pi-model.ts#L8-L59)，本地密钥存储与显示掩码见 [`packages/ai/src/auth.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/src/auth.ts)。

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

`Model<Api>`、`TranscriptContext`、`AssistantMessageEventStream` 来自 `@earendil-works/pi-ai`。`toTokenUsage()` 把 Pi 的 `totalTokens` 转为 `total` 并保留可选 `reasoning`。

## 当前用法：客户端目录与独立请求

主对话回合现在由共享对话适配器 [`conversation.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts) 通过 Pi Durable 和 `builtinModels()` 直接运行：Durable 选择模型并调用被 Rill 替换的 `streamSimple` / `completeSimple`，Rill 用 `sessionId` 找到当前内存 launch，绑定密钥、预算、系统提示词、事件和错误脱敏。`ModelAdapter.open()` 不负责这个主回合循环，它仍用于：

- **命令行与聊天目录**：`rill model --list` 和聊天 `/model` 用 `list()` 列出所有内置 `provider/id`，用 `capabilities()` 读取显示名、窗口、最大输出、推理支持和思考档位；
- **密钥管理与显示**：`piAdapter()` 暴露支持的供应商集合（`providers`）、当前推理档位 `thinking()` 和进程内设置 `setThinking()`；`/login`、`/logout`、`/session` 和页脚使用 `auth.ts` 的 `sources()` / `updateKey()` / `credentialFilter()`；
- **建议消息**：聊天在回合结束后调用 [`suggestNextMessage()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/suggestion.ts#L122-L167)，通过 `adapter.open()` 发一次无工具、无系统提示的受限请求。

`ModelRequest.prompt` 保留在类型中并随建议请求传入；`piAdapter.open()` 实际只读取 `model`、`sessionId`、`signal`，用 `sessionId` 作为 Pi AI 的供应商会话标识（测试检查 OpenCode 请求头）。建议请求使用 `${sessionId}:suggestion:${turnId}`，与主对话的 `ProviderDoc.sessionId` 分开。

主回合的模型选择和事件处理不在 `ModelAdapter` 中，而是在 `conversation.run()` 和 `streamSimple` 包装中：

- 普通回合按 `request.model ?? savedModel ?? settings.model ?? "deepseek/deepseek-flash"` 选择；任务使用 `request.model` 或不读取 `savedModel`。模型必须存在于 Pi AI 目录且供应商支持 API 密钥。
- `--thinking` 或聊天当前档位必须为模型支持的档位；不支持的模型重置并提示（聊天）。
- 每次请求的 `maxTokens` 来自 Rill 计算的 `outputLimit`，`maxRetries` 固定为 `0`，密钥绑定当前 `Active`，`reasoning` 进入 `reply_end` 事件和 Pi 请求。
- 供应商以 `error` 停止时，Rill 返回固定消息 `Model request failed. Check credentials, connectivity and provider availability.` 并去掉原始 `diagnostics` 和错误正文，避免响应内容进入终端或历史。

## 字段与行为

- `list()`：返回所有内置 `provider/id`，按字符串排序。
- `capabilities(model)`：从 Pi AI 目录读取 `name`、`contextWindow`、`maxTokens`、`reasoning`，通过 `getSupportedThinkingLevels()` 获取 `thinkingLevels`；未知模型返回 `undefined`。聊天用它决定显示名、`Effort` 和是否显示推理档位；上下文预算在客户端用 `contextSnapshot()` 计算。
- `ModelRequest.model`：`provider/id` 形式。
- `ModelRequest.sessionId`：对建议请求是 `${对话 ID}:suggestion:${turnId}`；对主回合由 Durable 的 `ProviderDoc.sessionId` 提供，`conversation.ts` 用它关联内存 launch。
- `ModelRequest.prompt`：当前只由建议请求构造；主回合的提示词通过 Durable 输入提交保存。
- `ModelRequest.signal`：取消信号；`stream` 和 `result()` 随之中止，取消的回合 `reason: "aborted"`，客户端退出码 130。
- `open(request)`：同步校验模型存在、供应商支持 API 密钥、思考档位有效，再读取当前供应商凭据。成功返回 `{ selected, reasoning, stream }`，其中 `stream` 闭包绑定所选模型、规范化后的 `reasoning`、`apiKey`、`sessionId`、`signal`、`maxRetries: 0` 和 `identity: { client: "rill" }`。失败返回 `{ error: string }` 而不是抛异常。
- `stream(context, options?)`：接收 `TranscriptContext` 和 `{ maxTokens, cacheRetention? }`，调用 Pi AI 的 `models.streamSimple()`。`reasoning` 为 `"off"` 时不传；建议请求传 `cacheRetention: "none"`。主回合的模型流由共享运行时直接调用被包装的 `streamSimple`，不经过 `open()`。

## 密钥规则

供应商环境变量名由 `provider` 转成大写、连字符替换为下划线再加 `_API_KEY`：

| 模型前缀 | 环境变量 |
|---|---|
| `deepseek` | `DEEPSEEK_API_KEY` |
| `opencode-go` | `OPENCODE_GO_API_KEY` |
| `zai-coding-cn` | `ZAI_CODING_CN_API_KEY` |

`piAdapter(thinking?)` 只列出 Pi 目录中有 API 密钥登录支持的供应商；聊天 `/model` 标注每个供应商是本地密钥、环境变量还是未配置。凭据由 [auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/src/auth.ts) 管理：

- `resolveKey()`：本地 `~/.rill/auth.json` 的值优先，其次使用显式传入的 `launchKey` 或环境变量。`source` 是 `local` 或 `<VAR>`。`conversation.run()` 在运行时调用 `credential(provider, settings.keys[provider] ?? "")`，因此保存会话可以读取共享 HOME 的本地密钥和客户端随请求发来的环境密钥；自动启动的运行时进程本身不会从环境继承密钥。
- `open()` 缺少可用密钥时返回 `Set <VAR> or use /login in chat.`；供应商不支持时返回 `Choose a provider with API key support.`。主回合缺少密钥由 `conversation.run()` 返回同样说明的 `finish` 报告（`modelCalls: 0`）。
- 本地文件只接受映射到 `^[!-~]{1,8192}$` 非空可打印 ASCII 值的供应商键。`/login` 写入或替换，`/logout` 删除并回退到环境变量；`updateKey()` 拒绝空值、空白和控制字符。聊天用隐藏输入框接收密钥。
- 文件位于固定真实主目录的 `.rill/auth.json`：目录 `0700`、文件 `0600`，使用目录描述符、`O_NOFOLLOW`、属主/硬链接/权限/大小检查，通过 `proper-lockfile` 加锁、临时文件 `fsync`、原子 `rename` 和目录 `fsync` 更新。损坏、权限不对、链接或并发冲突统一返回 `Cannot access ~/.rill/auth.json. Check ownership, permissions, file format and concurrent updates.`。`checkWorkspace()` 拒绝把等于或包含 `~/.rill` 的路径作为工作区。
- 聊天建议重新调用 `adapter.open()`，按当前模型选择供应商；主回合在 `Active` 中绑定一次密钥，摘要和正常回复复用，不会在回合中切换供应商。
- 思考档位不持久保存；聊天进程内 `/thinking` 修改 adapter 的 `thinking`，回合请求把当前值作为 `thinking` 传给运行时。模型切换不支持当前档位时自动重置并提示。

显示层 `credentialFilter()` 收集名称匹配 `(API_KEY|TOKEN|SECRET|PASSWORD)$` 的环境变量和本地 `auth.json` 的值，按长度从长到短替换为 `[hidden]`；工具块还遮罩字段、私钥和 bearer token 样式。它只过滤终端显示，不改变请求或数据库内容。

## 最小使用示例

```ts
import { piAdapter } from "./packages/ai/src/pi-model.ts";
import { normalizeContext } from "@earendil-works/pi-ai";

const adapter = piAdapter(); // 可传 "high" 等档位；聊天进程用 adapter.setThinking() 更新
const model = "deepseek/deepseek-flash";
const capabilities = adapter.capabilities?.(model);
const connection = adapter.open({
  model,
  sessionId: crypto.randomUUID(),
  prompt: "Reply with exactly RILL_OK.",
  signal: new AbortController().signal,
});
if ("error" in connection) throw new Error(connection.error);

const context = normalizeContext({
  messages: [{ role: "user", content: "Reply with exactly RILL_OK.", timestamp: Date.now() }],
});
const stream = connection.stream(context, { maxTokens: 256, cacheRetention: "none" });
const result = await stream.result();
```

这个最小示例只覆盖独立模型请求；要运行带工具、会话、预算和持久化提交的主回合，使用 `conversation.ts` 的 `openConversations()` / `run()` 或客户端入口。

## 当前边界

`ModelAdapter` 不保存会话、不执行工具、不做上下文压缩、不决定权限或重试策略。主回合的策略都在 `conversation.ts`、`context.ts`、`execute.ts` 和任务证据模块中：整批工具检查、MCP 参数限制、历史投影、预算与压缩、错误脱敏、取消、持久化和授权都按当前 launch 重新建立。

测试见 [packages/ai/test/model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/test/model.test.ts)：适配器密钥绑定和请求透传、两个供应商的流式/取消/错误脱敏、缺少密钥不回退、系统指令持续存在、截断/非法工具请求、工作区工具链和权限失败；[providers.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/providers.test.ts) 验证本地密钥存储、登录/登出、推理档位和重启。需要真实密钥的 `identity.live.ts`、`thinking.live.ts` 等不在默认测试中；离线测试清单见[如何验证当前实现](../engineering/testing.md)。
