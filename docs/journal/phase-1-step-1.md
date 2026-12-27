---
title: Phase 1 · 第一步：模型访问
---

源码基线：[`9c874f5`](https://github.com/carterwayneskhizeine/rill-agent/tree/9c874f541ad490fa22a66b34138d25f2032905a1)。

第一步让独立的 Rill 终端通过 `@earendil-works/pi-ai` 的公开接口访问模型：列出目录中的模型、按供应商读取密钥、流式读取文本、累计用量、处理取消和错误，不启动 Pi CLI，也不读取 `~/.pi`。

## 已完成

- **独立模型适配层**：[`packages/ai/src/model.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/ai/src/model.ts#L3-L31) 定义 `ModelAdapter`、`ModelRequest`、`ModelResult` 和 `TokenUsage`；[`pi-model.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/ai/src/pi-model.ts#L4-L27) 用 `builtinModels()` 列出模型，并用 `streamSimple()` 建立流式请求。
- **模型和密钥选择**：命令行支持 `--model provider/id` 和 `RILL_MODEL`，默认模型是 `deepseek/deepseek-flash`。`open()` 根据供应商名称生成 `<PROVIDER>_API_KEY` 环境变量名，只读取当前供应商的密钥；缺少或空白时直接返回错误，不回退到其他供应商。密钥在 `open()` 时绑定到本回合的 `stream` 闭包。
- **请求与取消**：`piAdapter()` 传入 `maxRetries: 0`、`identity: { client: "rill" }` 和会话 ID；提示词由上层作为 user 消息传入，系统提示词通过 `RILL_SYSTEM_PROMPT` 进入模型请求。按 Ctrl+C 触发 `AbortSignal`，取消的回合退出码为 130。
- **错误与输出**：模型文本流写入 stdout，回合统计 JSON 写入 stderr；供应商异常被包装成通用错误，避免泄露响应正文或凭据。参数、模型或密钥无效时返回非零退出码。
- **脚本化测试**：`tests/model.test.ts` 用脚本化 `fetch` 验证 `open()` 绑定密钥、调用方的系统提示词/历史消息/工具声明进入请求体、两个供应商的流式文本与用量、取消、供应商错误脱敏，以及缺少或空白密钥时不回退到其他供应商。

## 验证记录

本次记录在 `9c874f5` 上运行 `npm run typecheck` 和 `npm test`：44 个测试全部通过，没有跳过；所有模型响应都来自脚本化 `fetch`，没有发起付费模型请求。真实的其他供应商、真实故障注入和其他平台没有在本记录中验证。

## 留下来的经验

1. **密钥在回合开始时就绑定。** 打开后即使环境变量被改写，本回合仍使用同一个密钥，也不会在缺少某个供应商密钥时借用另一个供应商的密钥。
2. **关闭库的自动重试。** `maxRetries: 0` 把是否再次请求的决定留给 Rill，避免在未明确授权时重复产生模型费用。
3. **异常信息要脱敏。** 供应商异常可能包含请求正文和凭据，输出统一错误说明比原样打印响应更安全。
4. **模型适配层不承担权限判断。** 选模型、取密钥和发起流式请求属于这一层；工具授权和回合策略由后续步骤中的 `runTurn` 负责。

## 下一步

进入 [第二步：有界工具循环](./phase-1-step-2.md)。完整源码导读见 [一次模型请求如何完成](../walkthrough/model-request.md)。
