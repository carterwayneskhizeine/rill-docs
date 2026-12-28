---
title: 会话保存与恢复
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。

`./rill model` 默认不读取历史，也不保存记录；传入 `--new-session` 后，Rill 把这段对话保存为私有 JSONL 文件；之后在同一工作目录使用 `--session ID` 继续，每次调用仍然是独立进程和新的 `turn`。`rill chat` 会自动保存对话，并把会话与工作区真实路径绑定。两条入口都通过共享的 `executeTurn()` 打开会话、写入结果并释放锁。本页从命令行入口读到 `session.ts` 的目录检查、跨进程锁、历史投影、视图和恢复规则，再看 `runTurn` 怎样把历史放进请求、把新消息追加回会话，以及测试如何验证重启、压缩和拒绝继续的条件。预算计算、摘要生成和压缩失败路径见 [上下文预算与压缩](./context-compaction.md)。

## 1. 命令行入口与共享回合入口

[terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/terminal.ts#L26-L120) 在参数解析阶段识别三个会话选项：

- `--new-session`：创建并保存一段新会话。
- `--session ID`：恢复一个已有会话，必须提供完整 UUID。
- `--list-sessions`：打印当前工作目录的会话清单。

`--new-session` 与 `--session` 不能同时使用；`--list-sessions` 不能和位置参数或其他选项组合，冲突时返回 2。`--list-sessions` 在创建 `piAdapter()` 之前处理，动态导入 `session.ts` 的 `listSessions()`，把 JSON 数组写到 stdout 后退出，因此不需要 API 密钥。清单只包含 `id`、`modified` 和 `messageCount`，不输出提示词内容；列目录或权限失败时返回 1。

`rill chat` 的会话入口在 [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/chat.ts#L584-L650)：启动时可选 `--session ID`，用 `readSession(id, { cwd: path, workspace: path })` 读取初始视图；不传时第一个回合通过 `executeTurn()` 的 `session: { id: undefined, cwd: path, expectedProvider }` 创建新会话。`/resume` 使用 `listSessions({ cwd: path, workspace: path }, shutdown.signal)` 列出同一个工作区的会话，选中后再用 `readSession()` 打开（命令处理见 [`chooseSession()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/chat.ts#L267-L300) 和 [`submit()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/chat.ts#L448-L480)）。聊天中的每次发送都携带 `session`，所以每个回合都会保存。恢复会话会带回保存的模型选择、历史、摘要和项目指令等资源文件；工作区写入/Bash/MCP 授权、项目指令信任、手动选中的 Skill 和思考档位都不写入会话，也不会在恢复时自动恢复，启动后仍是本次命令行的默认值。

`RILL_CONTEXT_WINDOW` 也在入口处校验（`execute.ts` 的 [`contextWindowLimit()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L85-L92)）：它必须是正的安全整数，否则以退出码 2 结束，不会打开工作区、会话或联系模型。`RILL_MAX_CALLS` 同理是可选正整数，但它在 `execute()` 交给 `runTurn` 时传入，由回合在打开模型连接之前校验。

会话打开发生在 [`execute()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L111-L234) 中（外部入口 [`executeTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L230-L235) 负责把意外异常归一化为中断错误）：先根据请求动态导入 `session.ts` 并调用 `openSession()`。失败时返回 `{ type: "rejected", error: sessionErrorMessage(error), exitCode: 2 }`，不会发起模型请求：

- `SessionError` 输出具体原因，例如未知会话、目录权限不对或恢复前完整性检查失败；
- `proper-lockfile` 报告 `ELOCKED` 时提示 `Session is busy. Wait for the current turn to finish.`；
- 其他异常输出通用的会话打开失败提示，不泄露内部细节。

`rill chat` 还会在打开后检查 `expectedProvider`：如果请求期望的模型提供方与刚恢复的 `session.view.savedModel` 不同，就返回 `The saved session changed provider. Use /resume before sending again.`。这样另一个进程在聊天空闲时切换供应商后，旧聊天不会把历史发给新供应商。

模型按 `--model`、会话保存的模型、`RILL_MODEL`、默认模型的顺序选择。`--session` 恢复的会话会带上投影后的历史消息和保存的模型，但不会恢复思考档位；`--thinking` 只影响当前进程。显式 `--model` 优先，并在新回合的第一条用户消息写入会话时记录模型变更。

调用 `runTurn` 时，`execute.ts` 把会话 ID 作为 `sessionId`，并把打开的 `session` 对象和 `windowLimit` 一并传入；每个回合仍会生成新的 `turn` UUID。回合结束后调用 `session.finish(turn, result.reason, result.compaction, result.usage, { elapsedMs, modelCalls, toolCalls })`，把结果、用量和指标记录到回合结果中。`TurnReport` 只在使用了会话且本回合实际调用过模型时写入 `sessionId`；摘要请求也计入 `modelCalls`，不会产生没有模型调用的 `sessionId`。`execute()` 的 `finally` 调用 `session.close()` 释放锁，然后才把 `finish` 事件返回给客户端。

## 2. 目录与文件边界

会话目录在 [`directory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L127-L150) 中确定和检查：

1. 默认路径是 `~/.rill/sessions`；设置 `RILL_SESSION_DIR` 时必须是绝对路径。
2. 如果同时提供了工作区，会话目录不能位于工作区内部，工作区也不能位于会话目录内部。两个客户端传入的都是工作区目录描述符解析出的真实路径，避免符号链接绕过比较。
3. 工作区本身也不能等于或包含 `~/.rill`：`prepareWorkspace()` 在打开目录后调用 [`checkWorkspace()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/auth.ts#L13-L18)，拿真实的主目录 `.rill` 路径比较；工作区是其父目录时 `read`、`write` 或 `bash` 会直接触达 `~/.rill/auth.json` 和会话目录，因此报 `Keep ~/.rill outside the workspace.` 并关闭目录句柄。这比只检查默认 `sessions` 子目录更严格，也覆盖通过 `RILL_SESSION_DIR` 放到别处的情况。
4. `mkdirSync` 之前先找到已存在的最近父目录，要求它的 `realpath` 与路径本身相同，防止创建目录时跟随链接进入别处。
5. 目录创建为 `0700`，随后用 `lstat` 检查它是目录、不是链接、属于当前用户，并且组和其他用户没有任何权限位。
6. 遍历目录下所有 `.jsonl` 文件，要求每个都是普通文件、硬链接数为 1、属于同一用户且没有组/其他用户权限位（正常为 `0600`）。这一步针对的是 Pi 的发现逻辑：它可能先读取文件头再按 ID 过滤，所以进入目录前不能有链接或 FIFO 之类的特殊文件。

这些检查失败时抛出 `SessionError`，终端只输出准备好的提示，不透露宿主机具体路径。会话文件是明文 JSONL，会包含提示词、工具结果甚至文件内容，因此目录必须与工作区分离并保持私有权限。

`listSessions({ cwd, workspace }, signal)` 和 `openSession(id, { cwd, workspace })` 把位置作为参数，默认 `cwd = process.cwd()`。`rill chat` 把工作区真实路径同时作为 `cwd` 和 `workspace`，所以从任意目录启动聊天都能列出从该工作区创建或聊天创建的会话；`rill model --list-sessions` 仍使用启动进程的当前工作目录，与 `--workspace` 无关。

## 3. 加锁与恢复前检查

[`openSession()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L316-L413) 先用 `SessionManager.create()` 新建会话，或用 `SessionManager.findById()` 查找已有会话文件；找不到时报 `Unknown session`。

在读取活动叶节点之前，Rill 调用 `lockfile.lock(file, { realpath: false })` 取得 `proper-lockfile` 跨进程锁，并一直持有到 `close()`，覆盖从重建投影上下文、压缩、最后追加消息到写入回合结果的整段过程。这样第二个进程无法同时恢复、压缩并写入同一个会话；如果打开过程中途失败，`catch` 会先释放锁再抛出错误。

恢复已有会话时，[`checkedHistory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L160-L198) 在 `SessionManager.open()` 之外补做三项检查；普通 `openSession()` 以 `interrupted = false` 调用，要求最后一条必须是回合结果：

- **文件末尾必须是换行。** 它打开文件，读取最后一个字节并确认是 `0x0a`。Pi 接受不完整的行并会跳过格式错误的 JSON，Rill 不想在截断的行后面继续追加。
- **最后一条必须是回合结果。** 普通客户端要求叶节点的类型和自定义类型是 `rill.turn`，并且文件内的会话 ID 与请求的 ID 一致；缺少它说明上一次回合没有正常收尾。只有任务修复入口传入 `interrupted = true`，允许未收尾的历史交给修复逻辑处理。
- **历史必须是一条连续链。** 遍历 `getEntries()`，每一项的 `parentId` 都必须等于上一项的 ID，并且 `getEntry(id)` 返回同一个条目；分叉或断开的记录会被拒绝。

最后一项尤其重要：上次回合可能已经执行了写文件或 Bash 工具，然后进程被中断。此时 Rill 不知道工作区被改到什么程度，因此不会自动继续或重试那个未完成的回合；错误消息要求先检查会话记录和实际工作区，再决定下一步。

### 任务恢复时的会话锁与修复

普通客户端遇到未收尾的会话仍然拒绝继续，但 `rill task resume` 需要接手被 SIGKILL 的进程留下的会话。为此 `session.ts` 提供三个专门入口，普通 `openSession()` 的检查规则不变：

- **锁文件系统视图 `lockFs`。** `proper-lockfile` 释放锁时会删除锁目录，包括进程退出时。如果旧进程被暂停后另一进程接管了锁，旧进程恢复退出时可能删掉新 owner 的锁目录。`lockFs` 记录本进程最后为每个锁目录设置的修改时间；只有目录时间仍与记录一致时才允许删除，过期的（本进程从未刷新过的）目录仍按库的过期规则清理。
- **`waitForSessionLock(file, requireCurrent)`** 在等待被终止进程的锁过期时每 250 ms 重试一次，最多约 12 秒；每次重试前调用 `requireCurrent` 检查写锁仍有效且没有取消请求，发现异常就立即停止。活着的持锁进程会持续刷新锁，重试最终以 `ELOCKED` 失败并报告忙碌，不会抢走活锁。`openSession()` 接受 `waitForLock`，任务恢复新开 attempt 时使用同样的等待逻辑。
- **`hasSessionFile(id, location)`** 检查会话 ID 对应的 `.jsonl` 是否真的存在：进程可能在会话打开、记录 session ID 之后、写入第一条消息之前退出，只留下一个无法打开的 ID；新 attempt 此时改为新开会话。
- **`withSessionRepair(id, location, requireCurrent, use)`** 在持有会话锁后进入 `use` 回调，回调里调用 `repairInterruptedSession()`：以 `interrupted = true` 打开历史，如果最后一条已经是 `rill.turn` 则不动；否则给每个没有结果的 `toolCall` 补一条 `toolResult`（文本由任务证据模块根据恢复时观察到的文件内容提供；已经到达文件的 `toolResult` 通过调用状态跳过；未知结果标记 `isError: true`），对没有得到任何回复的用户消息用 `appendContextEdit(userId, null)` 排除，最后追加一条 `reason: "error"`、`interrupted: true` 的 `rill.turn`。会话修复和读取文件在同一回调中完成，随后才由 Durable 提交包含同一观察结果的证据；会话修复失败时不会提交任务证据。顺序和崩溃点见[保存的任务与崩溃恢复](./saved-tasks.md)。

`executeTurn()` 的 `ExecuteSession` 还可以传 `beforeSessionWrite`：每次会话 `append`、`finish` 和压缩 `save` 之前，任务 runner 检查数据库写锁的 inode 未被替换、没有 `.cancel` 标记并且回合未中止；检查失败会拒绝本次写入并结束回合，从而不会把迟到的回复写进会话。`onOpen` 则在会话打开后、第一次模型请求前保存 session ID，并再次检查同一组条件。

```mermaid
flowchart TD
    A["terminal: --new-session / --session ID<br/>chat: 启动 --session 或每次发送"] --> B["execute: openSession(id, {cwd, workspace})"]
    B --> C["directory(workspace): 绝对路径、与工作区分离、无链接、0700、文件 0600"]
    C --> D{"传入会话 ID?"}
    D -->|"否"| E["SessionManager.create()"]
    D -->|"是"| F["SessionManager.findById()"]
    E --> G["proper-lockfile.lock(file)"]
    F --> G
    G --> H{"恢复已有会话?"}
    H -->|"是"| I["checkedHistory(): 换行结尾、rill.turn 结果、连续历史链"]
    H -->|"否"| J["新会话"]
    I --> K["buildSessionProjection(): 投影历史、读取保存的模型和上一回合指标"]
    J --> K
    K --> L["runTurn: 当前系统消息 + 投影历史/摘要 + 本轮用户消息"]
    L --> M["超预算时 planCompaction: findCutPoint + 摘要 + appendCompaction"]
    M --> N["message_end 追加消息；finish 追加结果含 usage 和 metrics"]
    N --> O["finish 返回 SessionView；close() 释放锁"]
```

## 4. 历史投影、模型选择、视图与压缩切点

`openSession()` 取得锁后，在 [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L331-L358) 中定义并调用 `build()`，它基于 `manager.buildSessionProjection()`：

- 投影返回 `entries`、`messages` 和 `model`。`entries` 的每一项包含原始 `sourceEntry` 和它投影出的消息；Rill 保留 `sourceEntry`，因此历史条目仍有可引用的原始 ID，并且已经应用上下文编辑和已有压缩。
- `history` 只收集 `sourceEntry.type === "message"` 产生的 `user`、`assistant` 和 `toolResult` 消息，并把消息投影到一个 `active` 数组。旧 `system` 消息不进入历史；项目指令、Skill 目录、手动选中的 Skill 正文和 MCP 工具声明都在每回合开始时重新生成，只进入本次调用的系统提示词或工具表，不写入会话。这样恢复会话不会沿用已经修改或删除的旧规则，也不会继承旧工作区授权或 MCP 进程。
- 投影后 [historicalMessage()](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L46-L57) 会先跳过**之前回合**的所有 `history` 工具结果并替换为固定文本 `Earlier history lookup omitted.`，不论结果是否出错；随后把成功的 `skill` 工具结果替换为 `Skill content from an earlier turn is omitted. Load the current Skill again if needed.`，工具调用与结果的 ID 配对保持不变。原始 JSONL 仍保留完整结果供本机查看，但模型请求和压缩摘要看不到旧 `history` 结果、旧 Skill 正文或附件文本；[`sessionHistory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L71-L77) 也做同样的替换，聊天页脚与 `/status` 的上下文估算因此与实际历史形态一致。
- 投影中的第一条 `compactionSummary` 被单独找出。返回给 `runTurn` 的 `history` 是 `convertToLlm(previous ? [previous, ...active] : active)`；有旧摘要时，Pi 会把摘要转换成一条带分隔说明的 `user` 消息放在活跃历史之前，否则直接返回 `active`。
- `savedModel` 由投影的 `model` 记录拼成 `provider/id`。没有保存模型时它为空，继续按 `RILL_MODEL` 和默认模型选择。
- `view` 是 `SessionView`：`id`、`revision`（当前叶节点 ID）、`savedModel`、`messages`、`summary`，以及从最后一条 `rill.turn` 自定义条目读取的 `usage`、`reason`、`elapsedMs`、`modelCalls`、`toolCalls`。`finish()` 会重新调用 `build()` 返回更新后的视图；`readSession()` 则在打开、读取视图后立即关闭锁。
- `sessionHistory(view)` 是给聊天页脚、`/status` 和上下文估算复用的纯函数：它把可选的 `summary` 转成 `compactionSummary` 再调用 `convertToLlm`，与 `runTurn` 使用的历史形态一致，并同样省略旧 `history` 与旧 Skill 结果，因此显示能反映压缩摘要和当前实际的请求形态。
- 会话对象还返回 `historyTools`：调用 [`historyTools(view.summary, () => manager.getEntries())`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/history.ts#L11-L55)，只有本次视图已有摘要且进程设置 `RILL_HISTORY=1` 时才返回一个 `history` 工具，否则是空数组。该工具读取锁内快照的最近 512 条会话条目，具体检索边界见 [上下文预算与压缩](./context-compaction.md#4-摘要请求如何受约束) 与 [API 工具清单](../api/agent-tools.md)。

[`planCompaction(keepRecentTokens)`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L369-L388) 只在 `context.ts` 判定需要压缩时被调用。它使用本次 `openSession()` 时的投影快照，不把本轮之后追加的消息混入旧历史：

1. 如果没有本回合写入的用户消息 ID，或 `history` 为空，返回 `undefined`，表示没有可压缩的早期回合。
2. 用 Pi 的 `findCutPoint(history, 0, history.length, keepRecentTokens)` 找到第一个保留条目索引 `cut`；Pi 的切点可能落在某个回合中间，Rill 循环 `cut++`，直到 `history[cut].message.role === "user"` 为止，使保留的历史从完整的用户回合开始。
3. `firstKeptId` 取 `history[cut]?.id ?? userId`。如果所有旧历史都在 `earlier` 里，就让 Pi 的压缩条目把当前回合的用户消息保留下来。
4. `earlier` 是 `history.slice(0, cut).map(summaryMessage)`，`previousSummary` 是旧摘要文本；两者交给 Pi 生成或更新摘要。`summaryMessage()` 只在摘要输入中给字符串用户消息加上 `[entry <id>]` 前缀，并把成功且超过 2,000 UTF-16 单元的单个文本 `read` 结果改写成“会话条目 ID + 前 192 个字符 + `[Middle omitted]` + 后 192 个字符”，避免 Pi 默认只保留开头而丢掉最后一行；原始 JSONL、普通模型请求和其他工具结果都不变。
5. `preview(summary, tokensBefore)` 用新的 `compactionSummary` 加 `active.slice(cut)` 构造 `convertToLlm` 之后的近期历史，供 `context.ts` 在保存前检查压缩结果是否放得下。
6. `save(summary, tokensBefore, usage)` 调用 `manager.appendCompaction(summary, firstKeptId, tokensBefore, undefined, false, usage)`，把摘要作为一条 `compaction` 条目追加到 JSONL，原始消息不被删除。

`append()`（[session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L389-L398)）在追加用户消息时检查当前所选模型是否与投影时保存的模型不同；不同就先调用 `appendModelChange(provider, id)`，再调用 `appendMessage(message)`，并记住这次用户消息的条目 ID。其他消息直接追加，并设置 `answered = true`。会话只保存模型选择和消息；思考档位没有对应的会话条目，不会随会话恢复或跨进程保留。

[`finish()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L400-L408) 的行为是：

- 如果本回合没有写入用户消息，直接返回 `undefined`。
- 如果 `answered` 仍为 false，调用 `appendContextEdit(userId, null)`，把这条未回答的用户请求从后续模型上下文中排除，但保留原始记录。这里不能只看当前叶节点是否等于 `userId`，因为压缩条目可能已经追加在用户消息之后。
- 追加一条 `custom` 类型的 `rill.turn` 条目，内容为 `{ turn, reason, compaction, usage, elapsedMs, modelCalls, toolCalls }`，放在模型上下文之外，供恢复前完整性检查、状态栏和事后诊断。
- 重新调用 `build()` 返回新的 `SessionView`，包含新叶节点 ID 作为 `revision`。

## 5. 回合如何写入和带回历史

[`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381) 的请求类型 `TurnRequest` 继承 `ModelRequest` 和 `ContextOptions`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L12-L23)）。除了 `model`、`sessionId`、`prompt`、`signal`，它还可以带 `systemPrompt`、`maxCalls`、`session`、`windowLimit` 和 `onMessage`；`runTurn` 同时接收可选的 `workspaceTools` 与 `harnessTools`（`skill`、`history` 和 MCP 工具），它们按顺序追加到本回合工具表，详见 [工具循环如何工作](./tool-loop.md)。会话的 `history`、`append` 和 `planCompaction` 都通过 `session` 访问：

1. **恢复历史进入模型请求。** [`convertToLlm`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L252) 先过滤当前消息为四类合法角色并做拒绝文本脱敏，再调用 `budget.prepare(current, maxCalls - counts.modelCalls)`。`context.ts` 把 `session.history`（包含可能存在的旧摘要，以及已省略旧 Skill 结果的投影）插在 `current[0]` 系统消息之后、`current[1..]` 本轮消息之前，并按预算决定是否需要压缩。`maxCalls` 默认是 `Infinity`，历史里的工具调用 ID 不加入本回合的 `ids`、`previous` 或 `refusals`，也不会占用本回合的工具预算。详见 [上下文预算与压缩](./context-compaction.md)。
2. **新消息实时保存。** 事件回调在 `message_end` 时保存用户消息和经过同一个 `toolResult()` 脱敏的工具结果；助手消息只有在 `stopReason` 为 `stop` 或 `toolUse` 时才保存，并去掉 `diagnostics` 和 `errorMessage`。保存函数使用 `request.session?.append ?? request.onMessage`，追加失败时抛出固定的 `Could not save the session.`，`runTurn` 的 `catch` 会把这条错误继续抛出而不是替换成通用模型错误；`executeTurn()` 捕获后返回固定提示并以退出码 1 结束。

保存失败不会静默继续，因为继续对话会产生一个不完整的会话文件。即使回合因取消、供应商错误、上下文超限或工具失败而结束，`executeTurn()` 仍会调用 `session.finish()` 记录 `rill.turn` 结果（并带上 `compaction`、用量和指标）；未回答的用户消息由上下文编辑排除，下一次恢复不会把它误当成新的用户指令。

### 失败回合和旧工具请求怎样恢复

消息在 `message_end` 时已经追加，不会等整个回合成功才落盘。一次 `write` 成功、下一次模型请求返回 503 或流在回复中途断开时，会话里已经保存了写入调用和配对的成功结果。重启后的请求会带上这对历史，但不会自动重放写入；即使调用者后来独立修改了文件，恢复请求也不会覆盖它。这里的“成功”只说明当时执行过，不能说明文件现在仍未变化。

恢复时工具表完全按本次调用或本次聊天启动的授权重新建立：没有 Skills 或 MCP 配置时通常只有 `echo`（聊天还有 `read`）；有 Skills 时追加 `skill`，已有摘要且进程设置 `RILL_HISTORY=1` 时在 `skill` 后加入实验性 `history`，配置 MCP 时在连接后追加允许的 MCP 工具。`history` 只能搜索本会话的用户文本，不能读文件、跨会话取条目或恢复授权；早先回合的 `history` 结果在后续请求中只显示省略提示。如果模型从历史推断之前的 `write` 权限仍然有效并发出调用，`checkBatch` 会按当前工具表阻断整批调用，Rill 返回配对的拒绝结果。因为 `write` 不在本轮的校验器集合中，`rill model` 的 `toolResults` 记为 `{"name":"unknown","status":"blocked"}`，`toolCalls` 不增加，回合以错误结束；`rill chat` 会把这条结果显示为 `Tool write · Denied`。模型可能在收到拒绝前就在流式文本中声称自己有写权限，所以不能只看 stdout 或回复文字；应检查退出码、stderr JSON、工具行和实际文件。旧 `skill` 工具结果在恢复投影中被替换为固定占位文本，模型不能把上一回合的 Skill 正文当成当前指令；要使用 Skill 必须在本回合重新加载或由用户重新选中。事故经过见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/003-historical-tool-permission.md) 和 [事故 004](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/004-skill-history-and-paths.md)。

### 聊天中的并发会话

`SessionView.revision` 让聊天可以判断自己看到的会话是否已经过期。每次发送都重新打开会话并取得锁，`start` 事件携带最新的 `session` 视图；如果 `revision` 与本地不同，`chat.ts` 先刷新屏幕上的历史再提交当前提示词。另一个进程正在写入时当前回合直接收到 `Session is busy` 提示；等锁释放后再次提交，聊天会看到对方新增的消息。`packages/cli/test/chat.test.ts` 的竞争场景验证了这套行为。

## 6. 验证方式

会话测试在 [packages/agent/test/session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/session.test.ts)，用独立子进程运行真实的 `./rill` 启动器，并在脚本化 `fetch` 中记录发往供应商的请求体，不需要真实 API Key。交互式终端的会话行为在 [packages/cli/test/chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/chat.test.ts) 和 [packages/cli/test/chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/chat-work.test.ts) 中用 tmux 伪终端验证；项目指令、Skills 和 MCP 的恢复边界还分别在 `packages/cli/test/resources-cli.test.ts`、`packages/cli/test/chat-resources.test.ts` 和 `packages/cli/test/mcp.test.ts` 中覆盖：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

会话语义相关的测试包括：

- 重启后恢复正确的历史消息、工具调用与结果和模型选择；新会话不继承旧历史、系统指令或工作区授权；`--list-sessions` 返回会话和消息数；切换会话不会串入另一段对话。
- 写入成功后下一次模型请求返回 503，或回复流在文本中途结束：回合以退出码 1 结束，已经保存的写入调用与成功结果保持配对；重启后即使再次授予写权限也不调用工具，外部独立修改的文件保持不变。
- 恢复时不重新授予工作区，模型仍请求历史中的 `write`：两次请求的工具列表都只有 `echo`，结果记录为 `unknown`/`blocked`，调用和拒绝结果按 ID 配对，下一次恢复仍能看到拒绝，文件内容不变。
- 供应商错误和写入未完成的回合不会把失败提示词或半截工具调用带入下一次请求。
- 参数不合法被拒绝的调用，其原始参数不会出现在保存文件中；恢复后工具调用与拒绝结果仍然成对。
- 会话被锁、ID 缺失或非法、目录与工作区重叠、文件末尾截断、缺少回合结果、历史链断裂以及符号链接文件等情况，会在发出请求或追加内容之前失败。
- 已保存会话超限时，只压缩更早的完整回合；摘要请求没有工具，不带未回答或当前回合内容；重启后恢复摘要、保留的近期工具调用对、模型选择和模型切换后的历史一致性。
- 工具读取大文件后再次请求时触发压缩，当前工具批次和工具结果保持完整；当前回合单独超限或工具输出过大时停止，不发送后续请求。
- 摘要请求失败、取消、长度截断、空文本或压缩后仍超限时，不写入压缩条目、不替换原历史，下一次调用仍能从原记录继续。
- 摘要请求本身放不下时在发送前拒绝；`RILL_CONTEXT_WINDOW` 非法时在联系模型前退出码 2；切换到目录中窗口更小的模型即使覆盖值更大也会触发压缩。
- 第二次压缩基于当前活跃历史更新旧摘要，并在显式设置 `RILL_MAX_CALLS=4` 时验证调用上限。
- 连续三次压缩后原始用户条目保持不变；未设置 `RILL_HISTORY=1` 时工具表只有 `echo`，设置后已有摘要才加入 `history`；检索只接受本会话未被上下文编辑排除的用户条目，非法 ID 或失败检索让回合以 `History lookup failed.` 结束，且只发一次模型请求。
- 大 `read` 结果只在摘要输入中被缩短，摘要请求带原始条目 ID，并保留开头和末尾文本；原 JSONL 和第一次请求仍包含完整内容。
- 聊天自动创建会话，`/new` 隔离历史，`/resume` 和 `--session` 恢复同一会话；另一个进程推进会话后刷新历史，切换供应商后拒绝直接发送并要求 `/resume`；恢复会话不继承写入授权。
- 恢复会话不会保留之前进程的 `RILL_SYSTEM_PROMPT`、项目指令、手动选中的 Skill 或 MCP 权限；当前规则在下一回合重新读取文件，`skill` 工具结果只在本回合有效，后续请求和压缩摘要只看到省略提示；MCP 工具不会从历史恢复授权。工作区等于或包含 `~/.rill` 时，工作区准备阶段拒绝打开。

这些测试不需要真实模型或真实 API Key，验证了会话目录、锁、投影历史、压缩切点、失败回滚、“不继承旧指令与旧授权”、写入后失败不重放、历史工具请求被拒绝、实验性 `history` 的来源与分页边界和并发会话刷新等边界。当前提交 `265a373` 上，`npm run typecheck` 通过，`npm test` 的 171 个测试全部通过，0 跳过（其中 `packages/agent/test/session.test.ts` 15 个）。真实模型、重启、压缩和上下文恢复发布任务的验收结果见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)，Phase 2 的项目指令与 Skills、MCP、第五步实验记录见 [第三步日志](../journal/phase-2-step-3.md)、[第四步日志](../journal/phase-2-step-4.md) 和 [第五步日志](../journal/phase-2-step-5.md)，终端布局、身份提示词与密钥管理的当前实现见 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)。

也可以用真实命令观察默认不保存与显式保存的区别：

```sh
./rill model 'Reply with only DONE.'
./rill model --new-session 'Call echo once with RILL_42. Reply only with DONE.'
./rill model --list-sessions
./rill model --session <完整ID> 'What did the echo tool return?'
RILL_CONTEXT_WINDOW=8192 ./rill model --session <完整ID> 'What did we verify?'
./rill chat --session <完整ID> --workspace <工作区目录>
```

更完整的测试清单与限制见 [如何验证当前实现](../engineering/testing.md)。压缩会在保存会话超出输入预算时自动发生，摘要和压缩报告保存在 `compaction` 字段；`rill model` 没有会话的调用仍然只处理当前回合。Phase 1 的 Harness 验收已经完成，Phase 2 的上下文预算与压缩、交互式聊天与建议、项目指令与 Skills、本地 MCP 工具已经实现；Phase 3 第一步的保存任务与恢复也已实现，见[保存的任务与崩溃恢复](./saved-tasks.md)。第五步 Harness 效率仍在进行，实验性 `history` 默认关闭，个人记忆、后台 worker 和其他客户端仍未实现。

## 7. 自己阅读与思考

- [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/session.ts#L1-L413)：对照 `historicalMessage()`、`summaryMessage()`、`sessionHistory()`、`directory()`、`checkedHistory()`、`openSession()`、`build()`、`planCompaction()` 和 `finish()` 的文件系统检查、投影、视图和压缩切点。
- [history.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/history.ts#L1-L55)：看 `historyTools()` 为什么要求摘要和 `RILL_HISTORY=1`，以及快照、编辑排除、5 条命中结果、768 字符分页和 4 次调用上限怎样限制检索。
- [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L111-L234)：看会话参数、模型优先级、资源加载、MCP 连接、提供方检查、`session.finish()` 和锁释放怎样接入共享流程。
- [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/terminal.ts#L26-L120) 与 [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/chat.ts#L72-L650)：比较两个客户端如何选择、恢复和显示会话。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381)：看历史插入、预算调用、消息保存、脱敏、`completedTool()` 和保存失败如何影响回合结果。
- [session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/test/session.test.ts#L58-L445)：看测试怎样重启启动器、检查请求体并验证压缩、失败恢复、历史工具拒绝、三次压缩后的 `history` 边界和摘要输入的旧读取缩短。
- [chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/chat.test.ts#L182-L253)：看两个进程如何竞争同一会话、刷新版本以及在切换供应商后阻止发送。
- [postmortem/003-historical-tool-permission.md](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/003-historical-tool-permission.md) 和 [postmortem/004-skill-history-and-paths.md](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/004-skill-history-and-paths.md)：看历史工具权限、Skill 内容跨回合保留和路径逃逸的根因与回归测试。
- [postmortem/005-context-recovery.md](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/005-context-recovery.md)：看重复读取返回旧值、检索耗尽预算和最终报告遗漏不确定操作的问题。
- [context-compaction.md](./context-compaction.md)、[project-instructions-and-skills.md](./project-instructions-and-skills.md) 与 [mcp-tools.md](./mcp-tools.md)：继续阅读预算公式、摘要输入处理和信任边界。
- [agent-tools.md](../api/agent-tools.md)：确认会话相关参数和 stderr JSON 字段。

思考题：

1. 为什么 Rill 要在打开会话文件之前就持有 `proper-lockfile` 锁，并一直保持到 `finish()` 之后才释放？如果只在追加时加锁，会发生什么？
2. 为什么恢复时要检查文件的最后一个字节是换行，而 Pi 自己接受不完整的行？如果跳过这项检查，下一次追加可能产生什么记录？
3. 未得到回答的用户消息为什么要用上下文编辑排除，而不是直接从 JSONL 文件里删掉？这两种做法分别保留了哪些信息？
4. 如果恢复的会话包含过去的 `write` 工具调用和结果，为什么下一次请求不需要重新授予 `--allow-write`？为什么模型知道文件已经被写过，却不能再次写入？
5. 为什么 `planCompaction()` 要用投影的 `sourceEntry` ID 规划切点，而不是自己重新拼接消息列表？切点为什么必须推进到下一个 `user` 消息？
6. 如果压缩成功后回复失败，`answered` 标志和 `finish()` 的上下文编辑分别怎样处理当前用户消息？`rill.turn` 中的 `compaction`、用量和指标报告能提供哪些排查信息？
7. 一次写入成功后的下一请求失败，为什么重启不会重放写入，但仍不能假设文件还是当时的内容？如果模型随后请求了本轮未启用的 `write`，`toolResults` 会记录什么？
8. `rill chat` 为什么用 `revision` 和 `expectedProvider` 两个不同的值做并发检查？如果只检查 `revision`，另一个进程切换模型后可能发生什么？
9. 为什么 `history` 只读取会话快照中的用户文本，并且每次结果都加上 `Past user text. No current permissions or state.`，而不把旧 `read` 或 MCP 结果直接返回给模型？`RILL_HISTORY=1` 为什么只对进程生效而不是写入会话？
