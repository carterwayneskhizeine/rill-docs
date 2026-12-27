---
title: Phase 2 · 第一步：交互终端
---

源码基线：[`92fed63`](https://github.com/carterwayneskhizeine/rill-agent/tree/92fed633b702cc52c63563ff0df984fd0aa67c31)。

第一步让 Rill 有了持续对话的终端客户端 `rill chat`，并让 `rill model` 和 `rill chat` 统一提交到同一个回合入口。两个客户端共享模型适配、Agent Loop、会话锁、上下文压缩和工作区工具；交互界面只通过 `@earendil-works/pi-tui` 的公开导出构建，不启动 Pi CLI，也不加载 Pi 的交互模式或 `~/.pi`。

## 已完成

- **共享回合入口**：新增 [`packages/agent/src/execute.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/packages/agent/src/execute.ts)，提供 `executeTurn()`、`prepareWorkspace()`、`selectModel()`、`modelProvider()`、`contextWindowLimit()` 和 `workspacePath()`。它负责打开会话、检查保存的模型提供方是否与聊天客户端预期一致、选择模型、调用 `runTurn()`、保存回合结果并关闭会话锁。`terminal.ts` 改为只消费共享事件。
- **事件流**：[`turn.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/packages/agent/src/turn.ts) 的 `runTurn()` 从文本回调改为发出 `TurnProgress` 事件：文本增量、回复结束、工具状态（`checking` / `running` / `ok` / `error` / `blocked`、退出码和拒绝标记）、用量和压缩进度。`executeTurn()` 增加 `start`、`finish` 和 `rejected` 回合事件。
- **交互式终端**：新增 [`packages/cli/src/chat.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/packages/cli/src/chat.ts) 和 [`chat-view.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/packages/cli/src/chat-view.ts)。`rill` 启动器新增 `chat` 子命令，要求 TTY 和 `--workspace`。聊天会自动保存会话，并用工作区的解析后真实路径作为会话的 `cwd` 和 `workspace`，因此可以从任意目录打开该工作区的会话。支持多行输入与粘贴、中文输入、上下键历史、斜杠命令补全、`/new`、`/resume`、`/model`（切换供应商前确认）、`/help` 和 `/exit`；工具结果显示成功、失败和拒绝状态，压缩进度显示在对话区。
- **会话视图与并发保护**：[`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/packages/agent/src/session.ts) 增加 `SessionLocation`、`SessionState`、`SessionView`、`readSession()`、`sessionErrorMessage()` 和 `sessionHistory()`；`listSessions()` 支持按位置和取消信号列出会话。每次回合开始时比较会话 `revision`，另一个进程推进会话后会先刷新屏幕历史；保存的供应商被其他进程改变时拒绝发送并提示先 `/resume`。
- **取消与终端恢复**：Esc 或 Ctrl+C 取消当前回合，空闲时 Ctrl+C 退出；SIGINT、SIGHUP、SIGTERM、SIGQUIT 和未捕获异常都会在退出前停止加载、停止屏幕、恢复 raw 模式、等待活动回合与后台任务并移除信号监听器。
- **测试**：新增 [`tests/execute.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/tests/execute.test.ts)、[`tests/chat.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/tests/chat.test.ts)、调试辅助 [`tests/chat-pty.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/tests/chat-pty.ts) 和 [`tests/chat-fetch.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/92fed633b702cc52c63563ff0df984fd0aa67c31/tests/chat-fetch.ts)；`tests/chat.live.ts` 提供显式运行的真实模型测试。

## 验证记录

提交 `92fed63` 的记录：在 `12a61d9` 上应用本次改动后运行 `npm run typecheck`、`npm test`（59 个测试，0 失败）、`bash scripts/check` 和 `git diff --check`。新增测试通过 tmux 伪终端从其他工作目录启动绝对路径的 `./rill chat`，覆盖共享入口事件顺序、三回合对话、多行与中文输入、窗口调整、工具状态、token 合计、切换供应商确认、新建/恢复/隔离会话、强制压缩、取消、会话竞争和终端模式恢复。

2026-12-27 的 OpenCode Go 实测（`tests/chat.live.ts`）通过四个回合、六次模型请求和两次读取，回合用量为 1,146 / 1,458 / 862 / 901 token；两次跟踪启动都没有访问 Pi 配置文件或 Pi 可执行文件。真实测试只覆盖该供应商、该 Linux 终端和合成文件；其他终端模拟器、交互式中文输入法组合和长时间会话没有运行。

## 留下来的经验

1. **共享入口比复制规则可靠。** 两个客户端如果各自实现会话打开、模型选择和错误处理，压缩、锁和权限规则迟早会分叉；`executeTurn()` 用同一套事件和结果服务流式输出与交互界面。
2. **屏幕状态要以磁盘会话为准。** 另一个进程可能在聊天空闲时追加回合或切换模型；`start` 事件携带最新 `session` 视图，`revision` 和 `expectedProvider` 检查让界面不会基于过期状态继续发送历史。
3. **终端清理必须等待回合收尾。** 取消回合不等于释放会话锁；先中止请求，再等 `session.finish()` 和锁释放，最后才允许下一次提交，避免把不完整的会话当作已完成。
4. **测试要经过真实入口。** tmux 伪终端检查的是真实键盘输入、渲染、调整大小、信号退出和 `stty -g` 前后的模式，而不是直接调用视图函数。

## 下一步

Phase 2 第二步在同一终端上增加启动时的工作区授权、状态栏细化、品牌画面和建议下一条消息，见 [第二步：授权工作区与终端完善](./phase-2-step-2.md)。交互实现细节见 [交互式终端 `rill chat`](../walkthrough/interactive-chat.md)。
