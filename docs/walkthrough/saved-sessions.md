---
title: 会话保存与恢复
---

源码基线：[`9c874f5`](https://github.com/carterwayneskhizeine/rill-agent/tree/9c874f541ad490fa22a66b34138d25f2032905a1)。

默认的 `./rill model` 不读取历史，也不保存记录。传入 `--new-session` 后，Rill 把这段对话保存为私有 JSONL 文件；之后在同一工作目录使用 `--session ID` 继续，每次调用仍然是独立进程和新的 `turn`。本页从命令行入口读到 `session.ts` 的目录检查、跨进程锁和恢复规则，再看 `runTurn` 怎样把历史放进请求、把新消息追加回会话，以及测试如何验证重启和拒绝继续的条件。

## 1. 命令行入口

[terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/cli/src/terminal.ts#L27-L115) 在参数解析阶段识别三个会话选项：

- `--new-session`：创建并保存一段新会话。
- `--session ID`：恢复一个已有会话，必须提供 `--list-sessions` 返回的完整 UUID。
- `--list-sessions`：打印当前工作目录的会话清单。

`--new-session` 与 `--session` 不能同时使用；`--list-sessions` 不能和位置参数或其他选项组合，冲突时返回 2。`--list-sessions` 在创建 `piAdapter()` 之前处理，动态导入 `session.ts` 的 `listSessions()`，把 JSON 数组写到 stdout 后退出，因此不需要 API 密钥。清单只包含 `id`、`modified` 和 `messageCount`，不输出提示词内容；列目录或权限失败时返回 1。

会话打开发生在 `openWorkspace()` 之后、模型选择之前（[terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/cli/src/terminal.ts#L88-L104)）。打开失败会以退出码 2 结束：

- `SessionError` 输出具体原因，例如未知会话、目录权限不对或恢复前完整性检查失败；
- `proper-lockfile` 报告 `ELOCKED` 时提示 `Session is busy. Wait for the current turn to finish.`；
- 其他异常输出通用的会话打开失败提示，不泄露内部细节。

模型按 `--model`、会话保存的模型、`RILL_MODEL`、默认模型的顺序选择。`--session` 恢复的会话会带上历史消息和保存的模型；显式 `--model` 优先，并在新回合的第一条用户消息写入会话时记录模型变更。

调用 `runTurn` 时，`terminal.ts` 把会话 ID 作为 `sessionId`，并把 `history` 和 `onMessage` 一并传入；每个进程仍会生成本次调用的新 `turn` UUID。回合结束后调用 `session.finish(turn, result.reason)`，摘要 JSON 只在使用了会话且本回合实际调用过模型时写入 `sessionId`。`finally` 中关闭工作区并调用 `session.close()` 释放锁。

## 2. 目录与文件边界

会话目录在 [`directory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/session.ts#L23-L48) 中确定和检查：

1. 默认路径是 `~/.rill/sessions`；设置 `RILL_SESSION_DIR` 时必须是绝对路径。
2. 如果同时提供了工作区，会话目录不能位于工作区内部，工作区也不能位于会话目录内部。`terminal.ts` 传入的是工作区目录描述符解析出的真实路径，避免符号链接绕过比较。
3. `mkdirSync` 之前先找到已存在的最近父目录，要求它的 `realpath` 与路径本身相同，防止创建目录时跟随链接进入别处。
4. 目录创建为 `0700`，随后用 `lstat` 检查它是目录、不是链接、属于当前用户，并且组和其他用户没有任何权限位。
5. 遍历目录下所有 `.jsonl` 文件，要求每个都是普通文件、硬链接数为 1、属于同一用户且没有组/其他用户权限位（正常为 `0600`）。这一步针对的是 Pi 的发现逻辑：它可能先读取文件头再按 ID 过滤，所以进入目录前不能有链接或 FIFO 之类的特殊文件。

这些检查失败时抛出 `SessionError`，终端只输出准备好的中文提示，不透露宿主机具体路径。会话文件是明文 JSONL，会包含提示词、工具结果甚至文件内容，因此目录必须与工作区分离并保持私有权限。

## 3. 加锁与恢复前检查

[`openSession()`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/session.ts#L84-L124) 先用 `SessionManager.create()` 新建会话，或用 `SessionManager.findById()` 查找已有会话文件；找不到时报 `Unknown session`。

在读取活动叶节点之前，Rill 调用 `lockfile.lock(file, { realpath: false })` 取得 `proper-lockfile` 跨进程锁，并一直持有到 `close()`，覆盖从重建上下文到最后一次追加的整段过程。这样第二个进程无法同时恢复并写入同一个会话；如果打开过程中途失败，`catch` 会先释放锁再抛出错误。

恢复已有会话时，[`resume()`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/session.ts#L56-L82) 在 `SessionManager.open()` 之外补做三项检查：

- **文件末尾必须是换行。** 它打开文件，读取最后一个字节并确认是 `0x0a`。Pi 接受不完整的行并会跳过格式错误的 JSON，Rill 不想在截断的行后面继续追加。
- **最后一条必须是回合结果。** 叶节点的类型和自定义类型必须是 `rill.turn`，并且文件内的会话 ID 与请求的 ID 一致。缺少它说明上一次回合没有正常收尾。
- **历史必须是一条连续链。** 遍历 `getEntries()`，每一项的 `parentId` 都必须等于上一项的 ID，并且 `getEntry(id)` 返回同一个条目；分叉或断开的记录会被拒绝。

最后一项尤其重要：上次回合可能已经执行了写文件或 Bash 工具，然后进程被中断。此时 Rill 不知道工作区被改到什么程度，因此不会自动继续或重试那个未完成的回合；错误消息要求先检查会话记录和实际工作区，再决定下一步。

```mermaid
flowchart TD
    A["terminal: --new-session / --session ID"] --> B["directory(): 绝对路径、与工作区分离、无链接、0700、文件 0600"]
    B --> C{"传入会话 ID?"}
    C -->|"否"| D["SessionManager.create()"]
    C -->|"是"| E["SessionManager.findById()"]
    D --> F["proper-lockfile.lock(file)"]
    E --> F
    F --> G{"恢复已有会话?"}
    G -->|"是"| H["resume(): 换行结尾、rill.turn 结果、连续历史链"]
    G -->|"否"| I["新会话"]
    H --> J["buildSessionContext(): 过滤历史、读取保存的模型"]
    I --> J
    J --> K["runTurn: 当前系统消息 + 历史 + 本轮用户消息"]
    K --> L["message_end 追加消息；finish 追加结果条目"]
    L --> M["close() 释放跨进程锁"]
```

## 4. 历史重建、模型选择与追加

`openSession()` 取得锁后，在 [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/session.ts#L95-L118) 中调用 `manager.buildSessionContext()`：

- `history` 只保留 `user`、`assistant` 和 `toolResult` 消息，去掉保存过的 `system` 消息。当前系统指令来自本次调用的 `RILL_SYSTEM_PROMPT`，不会从历史恢复。
- `savedModel` 由保存的模型记录的 `provider` 和 `modelId` 拼成 `provider/id`。
- `append(message, selected)` 在追加用户消息时检查当前所选模型是否与保存的模型不同；不同就先调用 `appendModelChange(provider, id)`，再调用 `appendMessage(message)`，并记住这次用户消息的条目 ID。其他消息直接追加。
- `finish(turn, reason)` 如果本次回合有用户消息，并且它仍是当前叶节点（也就是没有得到回答），就调用 `appendContextEdit(userId, null)`，把这条未回答的请求从后续模型上下文中排除，但保留原始记录。最后追加一条 `custom` 类型的 `rill.turn` 条目，内容为 `{ turn, reason }`，放在模型上下文之外。

这种做法的结果是：恢复请求时能收到之前的用户消息、助手工具调用和工具结果，模型选择也能沿用；但系统指令、工具授权和未回答的用户请求不会被当成当前回合的有效输入。

## 5. 回合如何写入和带回历史

[`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/turn.ts#L28-L182) 的请求类型在 `ModelRequest` 上增加了 `history` 和 `onMessage`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/turn.ts#L7-L11)），并且做了两件事：

1. **恢复历史进入模型请求。** [convertToLlm](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/turn.ts#L111-L118) 先过滤当前消息为四类合法角色并做拒绝文本脱敏，然后返回 `[current[0], ...(request.history ?? []), ...current.slice(1)]`。历史因此位于本次系统消息之后、本轮用户消息和工具事件之前。历史里的工具调用 ID 不加入本回合的 `ids`、`previous` 或 `refusals`，也不会占用本回合的模型请求和工具预算。
2. **新消息实时保存。** 事件回调在 `message_end` 时保存用户消息和经过同一个 `toolResult()` 脱敏的工具结果；助手消息只有在 `stopReason` 为 `stop` 或 `toolUse` 时才保存，并去掉 `diagnostics` 和 `errorMessage`。保存函数包住 `onMessage`，追加失败时抛出固定的 `Could not save the session.`，`runTurn` 的 `catch` 会把这条错误继续抛出而不是替换成通用模型错误；终端因此输出 `Turn interrupted. Check the session and workspace before retrying.` 并以退出码 1 结束。

保存失败不会静默继续，因为继续对话会产生一个不完整的会话文件。即使回合因取消、供应商错误或工具失败而结束，终端仍会调用 `session.finish()` 记录 `rill.turn` 结果；未回答的用户消息由上下文编辑排除，下一次恢复不会把它误当成新的用户指令。

## 6. 验证方式

会话测试在 [tests/session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/tests/session.test.ts)，用独立子进程运行真实的 `./rill` 启动器，并在脚本化 `fetch` 中记录发往供应商的请求体，不需要真实 API Key：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

四个会话测试覆盖：

- 重启后恢复正确的历史消息、工具调用与结果和模型选择；新会话不继承旧历史、系统指令或工作区授权；`--list-sessions` 返回会话和消息数；切换会话不会串入另一段对话。
- 供应商错误和写入未完成的回合不会把失败提示词或半截工具调用带入下一次请求。
- 参数不合法被拒绝的调用，其原始参数不会出现在保存文件中；恢复后工具调用与拒绝结果仍然成对。
- 会话被锁、ID 缺失或非法、目录与工作区重叠、文件末尾截断、缺少回合结果、历史链断裂以及符号链接文件等情况，会在发出请求或追加内容之前失败。

也可以用真实命令观察默认不保存与显式保存的区别：

```sh
./rill model 'Reply with only DONE.'
./rill model --new-session 'Call echo once with RILL_42. Reply only with DONE.'
./rill model --list-sessions
./rill model --session <完整ID> 'What did the echo tool return?'
```

更完整的测试清单与限制见 [如何验证当前实现](../engineering/testing.md)。目前没有上下文压缩，恢复长会话会把完整保留的历史发给供应商，可能超过上下文限制；个人记忆和其他后续能力仍未实现。

## 7. 自己阅读与思考

- [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/session.ts#L23-L124)：对照 `directory()`、`resume()`、`openSession()` 的每一项文件系统检查和锁的范围。
- [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/cli/src/terminal.ts#L41-L124)：看会话参数、模型优先级、会话关闭和错误提示怎样接入命令行流程。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/turn.ts#L89-L175)：看历史插入、消息保存、脱敏和保存失败如何影响回合结果。
- [session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/tests/session.test.ts#L46-L149)：看测试怎样重启启动器并检查实际请求。
- [agent-tools.md](../api/agent-tools.md)：确认会话相关参数和 stderr JSON 字段。

思考题：

1. 为什么 Rill 要在打开会话文件之前就持有 `proper-lockfile` 锁，并一直保持到 `finish()` 之后才释放？如果只在追加时加锁，会发生什么？
2. 为什么恢复时要检查文件的最后一个字节是换行，而 Pi 自己接受不完整的行？如果跳过这项检查，下一次追加可能产生什么记录？
3. 未得到回答的用户消息为什么要用上下文编辑排除，而不是直接从 JSONL 文件里删掉？这两种做法分别保留了哪些信息？
4. 如果恢复的会话包含过去的 `write` 工具调用和结果，为什么下一次请求不需要重新授予 `--allow-write`？为什么模型知道文件已经被写过，却不能再次写入？
5. 一个回合在使用工具修改工作区后进程被杀死，没有写入 `rill.turn` 结果。Rill 为什么选择拒绝继续，而不是让模型“接着做”？
