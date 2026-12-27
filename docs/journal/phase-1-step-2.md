---
title: Phase 1 · 第二步：有界工具循环
---

本阶段最终代码基线：[`303a156`](https://github.com/carterwayneskhizeine/rill-agent/tree/303a156f7285d260f6d934cbcd63b8d0bbfd3cf2)。主要实现提交是 [`62122e7`](https://github.com/carterwayneskhizeine/rill-agent/commit/62122e7d5fca7b9ac57eaa938b6baf89fe6e723a)，随后 `303a156` 清理了旧的 Pi CLI、扩展、记忆存储和实验代码。

:::note 历史记录
本页保留当时的实现方式：`agent-loop.ts` 和 `types.ts` 后来已在 [`1a39e00`](https://github.com/carterwayneskhizeine/rill-agent/commit/1a39e00907f6f6657bc450535935936bbc32656e) 中删除，第 2 步改用 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop`。当前实现见 [npm 包迁移记录](./phase-1-npm-packages.md)。
:::

## 已完成

- **独立包结构**：`packages/ai` 放模型适配，`packages/agent` 放 Agent Loop 与回合逻辑，`packages/cli` 放终端入口；启动器 `rill` 只保留 `model` 命令。
- **适配 Pi agent-core**：从 Pi 引入 `agent-loop.ts`、`types.ts` 及对应测试，保留 [MIT 许可](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/LICENSE)。Rill 在流函数中标识 `client: "rill"`，在配置中固定顺序执行工具。
- **有界工具循环**：`runTurn` 提供内置 `echo` 工具，最多允许 4 次模型请求和 4 个工具调用。它先检查完整批次，再交给 Agent Loop 执行：
  - 没有工具调用却声明 `toolUse`，或有调用但 `stopReason` 不是 `toolUse`，报 `Incomplete tool request.`；
  - 超过次数上限报 `Call limit reached.`；
  - `echo` 请求必须只有合法的 `value` 字段，ID 或 `value` 重复都会被拒绝；
  - 工具执行失败时通过 `finishTurn` 提前结束并返回错误。
- **配对与取消**：工具结果带 `toolCallId` 返回下一次模型请求；取消信号贯穿模型流和工具执行；供应商异常被包装成通用错误，不泄露请求正文或密钥。
- **清理旧实验**：`303a156` 移除了 Pi CLI 启动路径、记忆存储、扩展、重建命令和相关测试，README 与设计文档改为只描述独立终端与独立 Pi 库。

## 验证记录

提交说明记录：在 `303a156` 上运行了 `npm run typecheck`、`npm test`（13 个）、`bash scripts/check`（255 个链接）、`./rill --help`、`./rill model --list` 和 `./rill rebuild`（预期退出码 2）。当时没有在清理后重新运行真实供应商请求；脚本化测试覆盖取消、错误和第二个供应商。`62122e7` 的提交说明还记录了一次真实 DeepSeek Flash 验收：直接请求和一次 `echo` 工具调用都成功，环境中没有 Pi 可执行文件；没有运行真实取消、故障注入或其他供应商。

## 留下来的经验

1. **先检查整批，再执行第一个调用。** 模型生成的参数可能部分完整、部分损坏；部分执行会让副作用难以解释。把校验放在派发之前，错误路径只需要描述“未执行”。
2. **工具调用和结果必须按 ID 配对。** 只靠文本顺序或值匹配会让重试、取消和错误结果难以对应。测试里 fake fetch 会检查 `tool_call_id` 和结果内容。
3. **循环必须有硬上限。** 真实模型可能重复同一调用；次数限制和重复检测是代码规则，不能只靠提示词要求模型停止。
4. **清理不再需要的实验比保留“对照实现”更便宜。** 旧代码会继续出现在搜索、启动路径和文档里，增加读者误以为它属于当前 Harness 的机会。

## 下一步

进入 [第三步](./phase-1-step-3.md)：引入受授权的工作区文件工具和 Bash 检查工具，并让工具失败在回合结果中保持可见。
