---
title: ModelAdapter
---

源码：[`packages/ai/src/model.ts` @ a512927](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/model.ts#L3-L31)，实现见 [`packages/ai/src/pi-model.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/pi-model.ts#L4-L27)。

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

interface ModelAdapter {
  list(): string[];
  open(request: ModelRequest): { error: string } | {
    selected: Model<Api>;
    stream(context: TranscriptContext): AssistantMessageEventStream;
  };
}
```

## 字段与行为

- `list()`：返回所有内置 `provider/id`，按字符串排序。CLI 的 `--list` 直接使用这个结果。
- `ModelRequest.model`：`provider/id` 形式。
- `ModelRequest.sessionId`：本次回合的 UUID；`piAdapter()` 原样传给 Pi AI，用于供应商会话相关请求头（测试中检查了 OpenCode 的 `x-opencode-session`）。
- `ModelRequest.prompt`：命令行或 stdin 传入的提示词。当前 `runTurn` 会把它作为初始 user 消息放进 Agent Loop，而不是直接传给 `stream()`。
- `ModelRequest.signal`：取消信号；取消时 `reason` 为 `aborted`，CLI 退出码为 130。
- `open(request)`：同步校验模型和环境变量；成功时返回所选 `Model` 和绑定好密钥的 `stream` 函数，失败时返回 `{ error: string }` 而不是抛异常。
- `stream(context)`：接收 `TranscriptContext`（包含本轮消息和系统消息中的工具声明），调用 Pi AI 的 `models.streamSimple()`。`piAdapter()` 固定传入 `maxRetries: 0` 和 `identity: { client: "rill" }`。
- `ModelResult.reason`：来自助手消息的 `stopReason` 或 Rill 的错误/取消结果。`toolUse` 表示模型请求调用工具；`length` 表示输出达到长度限制。

## 密钥规则

供应商环境变量名由 `provider` 转成大写、连字符替换为下划线再加 `_API_KEY`。例如：

| 模型前缀 | 环境变量 |
|---|---|
| `deepseek` | `DEEPSEEK_API_KEY` |
| `opencode-go` | `OPENCODE_GO_API_KEY` |
| `zai-coding-cn` | `ZAI_CODING_CN_API_KEY` |

`open()` 只读取当前所选供应商的变量，不会在缺少密钥时尝试另一个供应商的密钥。密钥在回合开始时读取并闭包在 `stream` 中，整个回合使用同一供应商和同一凭据。

## 最小使用示例

```ts
import { piAdapter } from "./packages/ai/src/pi-model.ts";

const adapter = piAdapter();
const model = "deepseek/deepseek-flash";
const connection = adapter.open({
  model,
  sessionId: crypto.randomUUID(),
  prompt: "Reply with exactly RILL_OK.",
  signal: new AbortController().signal,
});
if ("error" in connection) throw new Error(connection.error);

// connection.stream(context) 交给 Agent Loop，由它发送消息并处理工具调用。
```

传给 `stream()` 的 `TranscriptContext` 应满足 `packages/agent/src/types.ts` 中 `StreamFn` 的约定：系统提示和工具声明由 transcript 中的 system 消息携带，而不是放在 `context.systemPrompt`/`context.tools`。当前 `runTurn` 通过 `convertToLlm: messages => messages` 直接传递消息数组，由 Pi agent-core 的 `normalizeContext` 和工具声明逻辑补齐格式。

## 当前边界

接口已经是多轮和工具调用的形态，但当前 `runTurn` 每次只启动一条新的 user 消息，没有跨调用会话，也没有上下文压缩。供应商异常会被 `runTurn` 包装成通用错误，避免把响应正文或凭据写入输出。
