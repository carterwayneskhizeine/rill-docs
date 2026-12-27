---
title: Phase 1 · 第二步：有界工具循环
---

源码基线：[`9c874f5`](https://github.com/carterwayneskhizeine/rill-agent/tree/9c874f541ad490fa22a66b34138d25f2032905a1)。

第二步在独立终端中加入工具循环：通过 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop` 调度消息和工具，用 `@earendil-works/pi-schema` 校验参数，并由 Rill 的 `runTurn` 决定什么时候继续、阻断或停止。

## 已完成

- **接入公开 Agent Loop**：[`packages/agent/src/turn.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/turn.ts#L28-L182) 把系统消息、用户消息、工具和模型流交给 `runAgentLoop()`；Rill 固定 `toolExecution: "sequential"`，在流函数中检查取消并统计模型请求次数。
- **内置 `echo` 与工具参数校验**：`echo` 始终启用，参数是 `{ value: string }`；`validators` 用 `pi-schema` 的 `compile()` 为每个工具生成校验器，在派发前检查模型给出的原始 JSON。
- **整批检查**：`checkBatch`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/turn.ts#L56-L80)）在助手消息结束、任何工具启动之前检查整条消息：不完整或截断的工具请求、次数上限、重复调用 ID、未启用工具、参数 Schema 不合法，以及重复的工具名和参数。`write` 或 `edit` 之后会清除之前的 `read` 和 `bash` 记录，允许重新读取和重新检查。
- **次数上限**：没有工作区工具时最多 4 次模型请求和 4 次工具调用；有工作区工具时最多 8 次，最后的上限保留给最终回答。
- **失败与取消配对**：`beforeToolCall` 在整批被阻断或前一个工具失败后跳过剩余调用；`missingToolError` 返回固定的拒绝说明；`finishTurn` 在取消时让 Pi 为批次中剩余调用补齐 `blocked` 结果，再结束循环。
- **结果过滤与脱敏**：`convertToLlm` 只允许 `system`、`user`、`assistant`、`toolResult` 消息进入请求，过滤 Pi 声明的 CLI 专用消息；Schema 校验失败时 Pi 可能在错误文本里回显原始参数，Rill 按 `toolCallId` 在发送和保存工具结果时替换成自己的固定拒绝说明。
- **结果统计与退出码**：`tool_execution_end` 被记录为 `ok`、`blocked`（未执行）或 `error`（执行失败）；只要存在非 `ok` 的工具结果，即使模型正常停止，回合也返回错误。正常停止返回 0，取消返回 130，其他失败返回 1。

## 验证记录

本次记录在 `9c874f5` 上运行 `npm run typecheck` 和 `npm test`：44 个测试全部通过，没有跳过；没有发起付费模型请求。相关脚本化测试覆盖：

- `packages/agent/test/agent-loop.test.ts` 前三个测试适配自 Pi 的公开测试（保留 MIT 许可），验证工具结果、截断保护和顺序批次取消；末尾参数化测试使用真实 `runTurn` 验证取消、重复 ID 和超过预算时的停止规则，以及通过 `onMessage` 记录的消息。
- `tests/model.test.ts` 覆盖 `echo` 回合的两次请求和用量累计，以及 `repeat`、`limit`、`truncated`、`invalid`、`interrupt` 场景在启动另一个工具前停止。
- 截断消息中的工具调用即使 JSON 看起来完整也不会执行。

## 留下来的经验

1. **先检查整批，再执行第一个调用。** 模型生成的参数可能部分完整、部分损坏；部分执行会让副作用难以解释。把校验放在派发之前，错误路径只需要描述“未执行”。
2. **工具调用和结果必须按 ID 配对。** 只靠文本顺序或值匹配会让重试、取消和错误结果难以对应。脚本化 `fetch` 会检查 `tool_call_id` 和结果内容。
3. **循环必须有硬上限。** 真实模型可能重复同一调用；次数限制和重复检测是代码规则，不能只靠提示词要求模型停止。
4. **取消也要保持批次完整。** 取消时先让 Pi 补齐批次内每个调用的错误结果，再停止下一次模型请求，避免留下无法解释的半截工具调用。
5. **不要回显库的原始校验错误。** Pi 的 Schema 拒绝文本可能包含模型给出的原始参数，统一替换成固定说明能避免敏感内容进入请求或会话文件。

## 下一步

进入 [第三步：工作区工具与按次授权](./phase-1-step-3.md)。完整源码导读见 [工具循环如何工作](../walkthrough/tool-loop.md)。
