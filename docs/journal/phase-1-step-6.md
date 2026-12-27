---
title: Phase 1 · 第六步：Harness 验收
---

源码基线：[`12a61d9`](https://github.com/carterwayneskhizeine/rill-agent/tree/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45)。

第六步通过独立的 `./rill model` 入口验收整个 Phase 1：不调用 Pi 可执行文件，不加载个人配置或记忆，检查终端能否在真实模型、重启、压缩和失败路径下保持 Rill 自己的权限与结果规则。提交 `12a61d9` 没有改动运行时实现（与 `50b6561` 相同），新增了验收报告、3 个会话回归测试和事故 003。

## 已完成

- **真实模型验收报告**：新增 [`docs/harness-acceptance.md`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/docs/harness-acceptance.md)，记录 2026-12-27 在 Linux 上的四个验收场景：保存会话中的真实模型切换与取消、跨重启的小型编码任务、`RILL_CONTEXT_WINDOW=8192` 下的压缩恢复、失败与权限检查，以及逐回合模型调用和 token 用量。
- **独立验证证据**：每次真实回合启动全新进程，使用临时 `HOME`、合成提示词、当前供应商的密钥和独立工作区；对照退出码、stdout、stderr JSON、会话记录和实际文件。六次调用用 `strace -f -e trace=%file` 检查，没有访问 Pi 可执行文件或 `~/.pi`，输出和会话不含 API Key。
- **写入后失败与中断的回归**：`tests/session.test.ts` 新增 `errorAfterWrite` 和 `interruptAfterWrite` 两个场景。写入成功后的下一次请求返回 503，或流在回复中途结束，回合以退出码 1 结束；保存会话保留成功写入的调用与配对结果，不保存密钥、私有提示或未完成文本。重启并重新授权写入也不会重放旧工具调用，独立修改的文件保持不变。
- **历史工具权限的回归**：新增 `staleWrite` 场景和 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/postmortem/003-historical-tool-permission.md)。恢复会话时不重新授权工作区，模型仍可能从历史推断自己可以写入并请求 `write`；Rill 按当前工具表拒绝，返回配对拒绝结果，`toolResults` 记录 `{"name":"unknown","status":"blocked"}`，文件内容不变。模型在收到拒绝前可能已把错误说法写到 stdout。
- **文档更新**：源码文档改写 Phase 1 状态为完成，并补充读取结果的注意事项；本手册新增验收页和本日志，更新测试、会话、架构和示例页面。

## 验证记录

验收报告记录：基线 50 个测试、最终 53 个测试全部通过，没有跳过或取消；`npm run typecheck`、`bash scripts/check`（当时 306 个链接）和 `git diff --check` 通过。真实模型部分共 27 个回合：49 次模型请求、19 个成功工具、26,152 输入 token、48,512 cache read、2,029 输出 token，合计 76,693 token；模型切换覆盖 DeepSeek 与 OpenCode Go 的 DeepSeek 端点，编码与压缩覆盖直接 DeepSeek 端点。

本次文档更新在当前提交 `12a61d9` 上重新运行了：

- `npm run typecheck`；
- `npm test`：53 个测试全部通过，没有跳过；
- `bash scripts/check`：306 个链接通过；
- `git diff --check`。

本次文档更新没有重新发起付费模型请求；真实模型结果来自仓库中的验收报告。

## 留下来的经验

1. **验收必须走真实入口。** 脚本化测试能固定失败路径，但不能证明命令行参数、进程边界、会话锁、真实流式响应和模型行为能一起工作；验收同时记录并区分真实与脚本化结果。
2. **模型会误读历史中的权限。** 旧的 `write` 调用仍在对话里，不代表本次调用有写权限；模型可能请求未声明的工具。可靠的边界仍是当前回合的工具表和 `checkBatch`，而不是提示词或模型解释。
3. **流式文本只是暂定内容。** 模型可能在拒绝前输出“可以写入”，也可能生成长回复后中途断开。调用者必须看最终退出码、stderr JSON 和实际文件，再决定下一步。
4. **失败回合可能已经改变工作区。** 写入工具成功、后续请求失败时，调用与结果已经成对保存；重启不能重放旧写入，也不能把“当时成功”当成文件现在仍未变化。验证文件要比较字节、inode、修改时间和 change time，不能只看时间戳。
5. **授权范围按目录和命令整体生效。** `--allow-write` 覆盖整个工作区，提示词里“只改实现、不要改测试”的请求不限制权限；独立检查时必须重新核对测试文件和实际命令结果。
6. **证据要写清边界。** 这次验收只覆盖特定 Linux 环境、小型合成文件和两个端点，不能外推到所有供应商、全窗口压力或摘要准确性。

## 下一步

Phase 1 的六个步骤已经完成。后续候选能力包括 Skills、MCP 集成和个人记忆；个人记忆需要单独的设计与验收计划。验收细节见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)，测试方法见 [如何验证当前实现](../engineering/testing.md)，实现细节见 [当前架构](../architecture/overview.md)。
