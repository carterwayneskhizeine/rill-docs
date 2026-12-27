---
title: Phase 1 · 第五步：上下文预算与压缩
---

源码基线：[`50b6561`](https://github.com/carterwayneskhizeine/rill-agent/tree/50b65610b80a03e8586939943010827c4db3356b)。

第五步让独立终端在每次模型请求前检查上下文预算：当前指令、工具声明、恢复的历史和本轮消息必须落在所选模型的窗口内；保存会话超限时，使用 Pi coding-agent 的公开压缩能力摘要更早的回合，并保留当前回合和近期历史。

## 已完成

- **模型窗口与预算计算**：新增 [`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/50b65610b80a03e8586939943010827c4db3356b/packages/agent/src/context.ts#L21-L42)，用 `RILL_CONTEXT_WINDOW` 可降低窗口，按 `min(model.maxTokens, floor(window / 4))` 保留回复输出，再留窗口 10% 的估算余量得到输入预算。`terminal.ts` 校验 `RILL_CONTEXT_WINDOW` 必须是正整数，并把数值传给 `runTurn`。
- **按请求估算与检查**：`runTurn` 的 `convertToLlm` 先过滤和脱敏当前消息，再调用 `budget.prepare(current, maxCalls - counts.modelCalls)`；每次正常回复和工具批次后的下一次请求都会检查。估算使用 Pi AI 的 `estimateMessageTokens` 和 `estimateContextTokens`，重新统计实际组装的内容，只让本次回合同一前缀的 live usage 抬高估算。
- **会话投影与压缩切点**：[`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/50b65610b80a03e8586939943010827c4db3356b/packages/agent/src/session.ts#L97-L136) 改用 `SessionManager.buildSessionProjection()`，保留原始条目 ID 并应用已有上下文编辑和压缩摘要。`planCompaction()` 使用 Pi 的 `findCutPoint`，再推进到 `user` 消息边界，保留当前回合和近期完整回合；`preview()` 只做预算检查，`save()` 通过 `appendCompaction` 落盘。
- **通过同一连接生成摘要**：[`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/50b65610b80a03e8586939943010827c4db3356b/packages/agent/src/context.ts#L62-L106) 使用 Pi 的 `generateSummaryWithUsage` 和 `DEFAULT_COMPACTION_SETTINGS`，摘要请求不带工具，最多输出 `min(outputLimit, floor(window / 8), 2048)`，使用 `cacheRetention: "none"`，并在发送前检查摘要请求本身是否放得下。摘要调用经过 `runTurn` 的 `stream` 包装，计入 `modelCalls` 和 `usage`。
- **失败与取消保护**：摘要失败、取消、长度截断、空摘要或压缩后仍超出预算时，抛出带原因的 `ContextError`，不替换内存中的历史，也不写入压缩条目；当前回合单独超限、没有会话、已有一次压缩尝试或调用预算不足时不开始压缩。会话 `finish()` 把 `compaction` 报告记录到 `rill.turn`，并用 `answered` 标志保证即使压缩条目是最后一条，未回答用户消息仍从后续上下文中排除。
- **诊断字段与测试**：结果 JSON 新增 `context`（有效窗口、输入/输出预算、已发送回复请求的估算列表）和可选的 `compaction`（摘要调用数、估算输入、输出上限、用量、错误及压缩前后估算）。`tests/session.test.ts` 新增 6 个测试，`tests/model-fetch.ts` 捕获 `maxTokens`、工具声明和摘要请求，检查发往线路的估算与预算。

## 验证记录

提交 `50b6561` 的记录说明：在 `9c874f5` 上以暂存树 `dbaf1d9` 运行了 `npm run typecheck`、`npm test`（基线 44 个、最终 50 个通过，无跳过）、`bash scripts/check`（288 个链接）、`git diff --check`、`git diff --cached --check` 和 `./rill --help`；用 `strace` 追踪了四次脚本化 CLI 调用，没有访问 Pi profile。还进行了两次使用合成记录和一次性工作区的 `deepseek/deepseek-flash` 实测：在 8192 token 窗口下，回复估算分别从 5558 降到 461 和 636；每个压缩回合各发起两次请求（总计 3846 和 4114 token，其中摘要分别为 3221 和 3355）；重启后各用一次请求（651 和 786 token）恢复，且没有重新授权工具就找回了代码和文件颜色。每次会话中保留原始记录和一条摘要。

本次文档更新在当前提交 `50b6561` 上重新运行了 `npm run typecheck` 和 `npm test`：50 个测试全部通过，没有跳过；没有发起付费模型请求。

提交说明明确没有运行：其他真实供应商、真实故障注入、接近真实规模的压力测试和第六步 Harness 验收；模型切换和失败路径由脚本化 HTTP 验证。

## 留下来的经验

1. **预算要按每次实际请求计算。** 同一回合经过工具调用后上下文会增长，恢复会话时系统指令和工具授权也会改变；只在回合开始算一次或复用旧 usage，都可能漏掉新增内容。
2. **当前回合不能被压缩掉。** 摘要只处理先前保存的历史，用户当前目标、工具调用和未解决的调用结果必须保持完整；`preview()` 先检查压缩结果是否放得下，再决定是否保存检查点。
3. **库的估算和上限语义要核对。** 摘要预留参数不会替调用方限制生成长度，Pi 的切点也可能落在回合中间；Rill 自己检查输出文本和 token、自己的进程内预算，并把切点推进到用户消息边界。
4. **一次辅助请求也是回合资源。** 摘要会消耗 token 和模型调用次数，也可能被取消或失败；把它计入 `modelCalls`/`usage`，失败时保留旧历史，才能让失败可解释且可重试。
5. **压缩记录之外仍保留原始证据。** 摘要可能遗漏约束或产生错误，原始 JSONL 消息不能被摘要覆盖；恢复时使用的是最新摘要和近期条目，需要核实时应查看原记录。

## 下一步

第六步 Harness acceptance 已经完成，见 [第六步：Harness 验收](./phase-1-step-6.md) 和 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)。实现细节见 [上下文预算与压缩](../walkthrough/context-compaction.md)、[会话保存与恢复](../walkthrough/saved-sessions.md) 和 [如何验证当前实现](../engineering/testing.md)。
