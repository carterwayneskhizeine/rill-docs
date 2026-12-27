---
title: Phase 2 · 第四步：本地 MCP 工具
---

源码基线：[`d26e8d8`](https://github.com/carterwayneskhizeine/rill-agent/tree/d26e8d8625b986fa57247e63ef4103936109af19)。

第四步让 `rill model` 和 `rill chat` 使用显式配置的本地 stdio MCP 服务器。每个回合启动一个服务器进程，只把配置中 `allowedTools` 列出的工具暴露给模型；协议和进程清理复用 `@earendil-works/pi-mcp`，配置信任、Schema 子集、超时、输出限制、错误语义和会话边界由 Rill 自己决定。

## 已完成

- **配置与客户端**：新增 [`packages/agent/src/mcp.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/packages/agent/src/mcp.ts)，依赖新增 `@earendil-works/pi-mcp`，测试开发依赖新增 `@modelcontextprotocol/sdk`。`readMcpConfig()` 要求绝对路径、普通单链接文件、最多 32 KiB、恰好一个 stdio 服务器、绝对 `command`、可选绝对 `cwd`、字面 `env` 和 1–24 个唯一精确 `allowedTools`（禁止 `*`）；`timeout` 为 0.1–60 秒，默认 15。配置不合法在联系模型前以退出码 2 拒绝。
- **连接与发现**：`connectMcp()` 使用 `McpClient` 和 `StdioTransport`（`inheritEnv: false`，固定 `PATH` 与 `LANG`，只加配置中的字面 `env`），连接与发现共用 5 秒截止时间；拒绝无状态协议版本和无 `tools` 能力的服务器；分页发现受 8 页、128 个工具和 8 KiB 单工具声明限制；`createMcpToolName()` 生成如 `mcp__demo__lookup` 的别名；重复、缺失、Schema 超集和 `taskSupport: "required"` 都按失败关闭。
- **工具适配与回合规则**：`adapt()` 设置 `constrainedSampling: false`、`replay: "never"`，按配置的 `timeout` 与取消信号调用 `callTool()`；只保留文本内容、把 `structuredContent` 转为 JSON 文本、省略图片和资源链接，并用 `limitMcpContent()` 限制约 20 KiB。执行前 `checkBatch()` 拒绝超过 16 KiB 的参数。取消、超时、协议错误或连接丢失返回 `Outcome unknown`，`details.unknown` 让 `runTurn()` 停止循环并以错误结束，从不自动重试。连接失败返回退出码 1。
- **共享入口与聊天界面**：`execute.ts` 在发出 `start` 前连接 MCP，工具顺序为 `echo`、工作区工具、`skill`、MCP 工具；`TurnEvent` 新增 `mcp` 事件携带状态和声明，`TurnReport` 增加 `mcp` 状态。报告和工具结果带 `detail`。`rill model` 和 `rill chat` 接受 `--mcp-config FILE`；聊天状态栏显示 `MCP: server · state · N tools`，`/mcp` 显示已发现工具或启动时未验证的授权名单。每回合重新连接，回合结束关闭进程；恢复会话不沿用 MCP 授权。
- **测试**：新增 [`tests/mcp.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/tests/mcp.test.ts)（8 个测试，含 1 个 tmux 场景）、真实 stdio 测试服务器 [`tests/mcp-server.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/tests/mcp-server.ts)、辅助文件 [`tests/mcp-fixture.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/tests/mcp-fixture.ts) 和需要真实密钥的 [`tests/mcp.live.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/tests/mcp.live.ts)。同时修正 `chat-work.test.ts` 的工作区聊天场景，等待 `Ready` 后再读取会话 ID，因为流式文本可能早于会话保存出现。

## 验证记录

提交 `d26e8d8` 的记录：在 `ab572a5` 上应用改动后运行 `npm run typecheck`、`npm test`（104 个测试通过）、`bash scripts/check`（345 个链接）、`git diff --check`、`git diff --cached --check`，并渲染了运行流程图 SVG；记录了重复运行时发现聊天提前断言与换行会话 ID 的问题，修正等待条件后定向与完整测试通过。

2026-12-27 运行 `node --test tests/mcp.live.ts`（`opencode-go/deepseek-v4.1-flash`、合成服务器和 ledger）：验证 5 次供应商请求、1 条合成 ledger 记录、被中断的 `wait` 调用、服务器进程退出以及无授权恢复；随后用 `strace` 检查脚本化和实时启动都没有访问 Pi CLI 或 Pi 配置。未运行：实时聊天中的 MCP、其他供应商、远程服务器，也没有连接任何个人或生产工具数据。

本次手册更新在独立解包提交 `d26e8d8` 的干净副本上重新运行：

```text
npm run typecheck        通过
bash scripts/check       345 个链接通过
git diff --check         通过
npm test                 104 个测试一次性全部通过（0 失败，0 跳过）
```

其中测试文件分布为：`model` 22、`session` 13、`chat` 5、`chat-work` 9、`chat-resources` 6、`interface` 7、`execute` 1、`mcp` 8、`resources-cli` 9、`resources` 6、`agent-loop` 6、`tools` 12。这次验证没有发起付费模型请求，也没有重跑 `tests/chat.live.ts`、`tests/resources.live.ts` 或 `tests/mcp.live.ts`；包含 tmux 伪终端的测试仍依赖终端时序，改变测试环境或并行负载时可能需要单独重跑。

## 留下来的经验

1. **外部程序是单独的安全边界。** MCP 服务器以用户身份在 Rill 的工作区和 Bash 沙箱之外运行；配置必须显式指定单个绝对路径程序、字面环境和精确工具授权。界面应持续说明这一点，不能因为工作区是 `Read-only` 就让用户误以为服务器也没有权限。
2. **发现阶段就失败关闭。** 不支持的分页、过多工具、重复名字、过大的声明和不支持的 Schema 都在发请求前拒绝；否则模型可能看到一个本地校验无法一致执行的工具。
3. **不确定的结果必须停下。** 取消、超时、连接断开或协议错误都可能发生在服务器已经产生副作用之后。返回 `Outcome unknown` 并停止循环，比自动重试更安全；恢复会话也不会重放旧调用。
4. **每个回合一个进程。** 新进程换取简单的取消、清理和授权生命周期；代价是每回合都有握手和发现开销，跨回合不保留服务器状态。
5. **测试使用真实协议实现。** 测试服务器通过官方 SDK 走真实 stdio 管道，才能覆盖进程启动、分页、协议错误、进程组关闭和挂起的调用；脚本化测试仍不能证明任意真实服务器的行为和权限范围。

## 下一步

Phase 2 第五步的 Harness 效率优化正在 [第五步日志](./phase-2-step-5.md) 中记录，当前只完成了显式启用的实验；个人记忆、后台任务和其他客户端也尚未实现。MCP 实现细节见 [本地 MCP 工具](../walkthrough/mcp-tools.md)，测试限制见 [如何验证当前实现](../engineering/testing.md)。
