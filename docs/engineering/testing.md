---
title: 如何验证当前实现
---

源码基线：[`b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/tree/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2)。

在 Rill 仓库执行：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

`npm test` 运行 17 组测试文件：

```text
packages/agent/test/agent-loop.test.ts
packages/agent/test/execute.test.ts
packages/agent/test/history.test.ts
packages/agent/test/interface.test.ts
packages/agent/test/resources.test.ts
packages/agent/test/session.test.ts
packages/agent/test/task-store.test.ts
packages/ai/test/model.test.ts
packages/cli/test/chat-resources.test.ts
packages/cli/test/chat-work.test.ts
packages/cli/test/chat.test.ts
packages/cli/test/mcp.test.ts
packages/cli/test/providers.test.ts
packages/cli/test/resources-cli.test.ts
packages/cli/test/task-owner.test.ts
packages/cli/test/task.test.ts
packages/tools/test/tools.test.ts
```

2026-12-28 在 Linux、Node 26.15.1、tmux 3.6、`/usr/bin/bwrap` 和 `strace` 6.19 的环境中，针对提交 `b9d5071` 运行验证：`npm run typecheck` 通过，`npm test` 运行 181 个测试，全部通过，0 跳过，0 失败。没有 tmux 或 Bubblewrap 的环境会跳过相应测试；测试仍然会运行，但无法证明交互终端或 `bash` 沙箱在该环境可用。各个 `*.live.ts` 都不在 `npm test` 中，需要真实密钥时显式运行，详见第 12 节。

## 1. 终端与适配器测试：`packages/ai/test/model.test.ts`

这一组测试有 22 个（包含参数化场景），用独立子进程运行真实的 [./rill](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/rill) 启动器：

- 在临时目录创建假的 `HOME` 和 `PATH`，只放入 Node 链接，避免找到真实的 Pi 或系统工具；
- 通过 `NODE_OPTIONS=--import=.../packages/ai/test/model-fetch.ts` 注入脚本化 `fetch`，不访问网络；
- 设置 `DEEPSEEK_API_KEY` 和 `OPENCODE_GO_API_KEY` 为测试假值，最后断言 stdout/stderr 不包含密钥、私有提示词、系统提示或工作区内容；
- 用 `RILL_SYSTEM_PROMPT` 为 `echo` 场景注入合成系统指令，并在 fake fetch 中检查每次请求的第一条消息都包含该附加说明；没有附加说明时仍检查 Rill 身份；
- 在需要工作区的场景中创建 `work` 目录并传入 `--workspace`。

覆盖场景：

| 场景 | 断言内容 |
|---|---|
| 适配器边界（进程内） | `open()` 绑定打开时的密钥；调用方传入的系统提示词、两条历史消息和工具声明都进入发往供应商的请求体；即使之后环境变量被改写，Authorization 仍是打开时的密钥 |
| 纯文本回复的两个供应商 | 文本流、用量、`modelCalls: 1`、`reason: "stop"` |
| Ctrl+C 取消 | 收到首个文本增量后发 SIGINT，输出保留首段，退出码 130，`reason: "aborted"` |
| provider 错误 | 401 响应包含假密钥和提示词，但 stderr 中只能看到通用错误，退出码 1 |
| 缺少或空白密钥 | 不回退到另一个供应商的密钥也不使用本地文件，输出包含 `Set <PROVIDER>_API_KEY or use /login in chat.`，不发起请求 |
| 系统指令与 `echo` 工具循环 | 系统消息跨两次模型请求保持（包含身份与合成附加说明）；第二轮请求带配对的工具结果，`modelCalls: 2`、`toolCalls: 1`、用量累计 |
| `repeat`、`limit`、`truncated`、`invalid`、`interrupt` | 在启动另一个工具前停止，`reason: "error"`，并检查错误诊断；`limit` 场景显式设置 `RILL_MAX_CALLS=4` |
| 截断消息中的完整 write 参数 | `stopReason: "length"` 时即使 JSON 看起来完整也不执行写入 |
| 工作区完整链路 | 6 次模型请求、5 个工具：`write → read → edit → read → bash`，最后检查真实文件是 `green`，`toolResults` 最后一项是 `bash` 且 `exitCode: 0` |
| `denied`、`traversal`、`malformed`、`invalidTimeout`、`invalidEdit`、`invalidRange`、`unauthorized`、`failed` | 返回配对错误、不产生成功写入、状态为 `blocked`/`error`，`failed` 中 `exitCode: 7`，后续调用 `blocked` |
| 缺少工作区的写/命令授权 | 在联系模型前以退出码 2 拒绝 |

`packages/ai/test/model-fetch.ts` 不仅返回脚本化响应，还会检查请求本身：

- 供应商认证头、OpenCode 的 `x-opencode-session` 头、首条系统消息、用户消息内容；
- 下一轮 `tool` 消息的 `tool_call_id`、工具名和结果内容是否与脚本一致，并拒绝出现 Pi 校验错误中的 `Received arguments:` 文本；
- 在 `workspace` 场景检查 `read` 的 `parameters.required` 只有 `path`、`bash` 只有 `command`。这是事故 002 的回归检查：如果把 `constrainedSampling` 恢复成 Pi 默认值，可选数值参数会重新变成必填 `null`，这个测试就会失败；
- `errorAfterWrite` 在成功写入后的下一次请求返回 503；`interruptAfterWrite` 在首个文本块后关闭流且不发送 `finish_reason`；`staleWrite` 期望一次 `write` 调用收到 `Denied. Tool not enabled for this turn.`；
- 在设置 `CAPTURE` 时记录 `messages`、实际 `maxTokens`、工具声明和工具名、`session` 请求头；摘要请求通过请求中没有工具来识别，其他脚本化场景不把摘要计入普通回复序号。

这样如果参数配对、消息顺序、请求 Schema 或输出预算出 bug，测试会在 fake fetch 中就失败。

## 2. 会话、上下文和压缩测试：`packages/agent/test/session.test.ts`

这一组测试有 15 个，同样启动真实的 `./rill` 启动器，把临时目录当作 `HOME` 和工作目录，并在 `packages/ai/test/model-fetch.ts` 中额外用 `CAPTURE` 记录每次发往供应商的请求体。测试断言 stdout/stderr 不包含密钥、私有提示词、旧系统指令、摘要中的合成标记或工作区内容，并确认没有创建 `~/.pi`：

| 场景 | 断言内容 |
|---|---|
| 重启、切换会话和切换供应商 | `--new-session` 配合工作区写入后，文件确实写入；会话目录权限 `0700`、文件 `0600`；保存的 JSONL 不含系统提示词、密钥、授权命令或 Pi 的内部字段；新开会话不继承历史，只带当前 system 指令和工具 `echo`；旧会话重启后仍用保存的模型，历史消息角色依次是 system、user、assistant、tool、assistant、user，新 system 指令替换旧指令，`--workspace` 和 `--allow-write` 不会随会话恢复，当前请求只有 `echo`；`--list-sessions` 返回两个会话及其消息数；切换会话不会带入另一个会话的文件名或对话内容；显式 `--model` 会持久化到下一次恢复 |
| 写入后失败或中断 | `errorAfterWrite` 和 `interruptAfterWrite` 在成功写入后的下一次请求返回 503 或让流在文本中途结束；回合退出码为 1、`modelCalls` 为 2、`toolResults` 记录一次成功 `write`；保存的 JSONL 保留写入调用与配对结果，不保存密钥、私有提示、旧系统指令或未完成文本；重启时再次授予写入权限也不调用工具，预先独立改动的文件不会被覆盖 |
| 历史工具未重新授权 | 恢复会话时不传 `--workspace`，两次发往供应商的请求工具列表都只有 `echo`；模型仍请求 `write`，结果是 `{"name":"unknown","status":"blocked"}`，`toolCalls` 为 0、`reason` 为 `error`，调用与拒绝结果按 ID 配对；下一次恢复仍能看到拒绝，文件内容不变 |
| 供应商错误与不完整工具调用 | 失败回合不会把失败提示词或未完成的写入工具调用带入下一次请求；保存文件含 `"reason":"error"`，不含密钥或工作区内容；下一次恢复请求只包含当前系统指令、成功回合的消息与新一轮提示词 |
| 拒绝与恢复后的配对 | 参数不合法的调用在保存文件中不包含 Pi 的原始参数回显；恢复后这两个调用仍有配对的拒绝结果，新回合有自己的结果记录 |
| 忙碌、缺失、链接和损坏会话 | 会话路径穿越、未知 ID、同时传 `--new-session` 与 `--session`、工作区等于会话目录、其他进程持有 `proper-lockfile` 锁、最后一行不完整、缺少回合结果、历史链断裂、目录中出现符号链接文件等情况，都在发起模型请求或追加内容之前以退出码 2 失败；原文件保持不变 |
| 压缩旧回合并重启恢复 | 已保存会话超过窗口时，先摘要更早的回合；摘要请求没有工具，不带未回答的旧提示、当前目标或当前系统指令；摘要调用和回复调用分别计数，摘要 usage 单独记录在 `compaction.usage`，`tokensAfter` 与发送回复前的估算一致；重启后仍恢复摘要、保留的近期工具调用与结果配对、模型选择和文件状态；新会话与摘要隔离 |
| 工具读取后的压缩 | 保存会话的超长历史先让首次工具回合放得下；工具读取大文件后，下一次请求超出预算时压缩旧历史，当前用户消息、读取结果和调用 ID 配对保持完整；当前请求仍超过预算时停止，不发送请求 |
| 摘要失败与取消 | `summaryError`、`summaryCancel`、`summaryLength`、`summaryLong`、`summaryFull` 分别覆盖供应商错误、取消、长度截断、摘要文本超限和压缩后仍超出预算；失败时记录 `compaction.error`，不写入 `"type":"compaction"` 条目，不替换原历史；之后可继续从原记录恢复，未回答提示不进入下一次请求 |
| 发送前拒绝超限输入 | 摘要请求本身放不下时在发送前失败，摘要调用数和模型调用数都为 0；没有会话的默认调用超限时直接失败；`RILL_CONTEXT_WINDOW=invalid` 以退出码 2 拒绝，不发起请求 |
| 切换到更小窗口的模型 | `RILL_CONTEXT_WINDOW` 大于新模型目录窗口时仍使用模型的较小窗口，并在切换模型后触发压缩，旧历史不出现在请求中 |
| 第二次压缩与调用上限 | 第二次压缩只摘要当前活跃历史并包含上一份摘要标记；测试显式设置 `RILL_MAX_CALLS=4`，摘要请求计入 `modelCalls` 并与工具回合共享上限；重启后只保留最新摘要和保留的近期条目 |
| 三次压缩与 `history` 边界 | 连续三次压缩后原 JSONL 中的用户条目保持原样；未设置 `RILL_HISTORY=1` 时工具表只有 `echo`，设置后只有已有摘要才加入 `history`；检索返回原始条目 ID 和分页，拒绝其他会话或被上下文编辑排除的条目，失败的一轮只发一次请求并以 `History lookup failed.` 结束 |
| 只对摘要缩短旧读取 | 第一次请求和原 JSONL 保留完整大 `read` 结果；压缩摘要请求收到带原始条目 ID 的缩短文本，同时保留开头 `WORK_RESULT` 和末尾 `FINAL_VALUE`，中间不重复全文 |

`terminal()` 辅助函数的 `checkBudget()` 会读取捕获的请求，独立估算线路上的 `messages` 与 `tools` 声明，并断言 `input + maxTokens <= window`，验证 Rill 的预算不仅约束了消息估算，也把实际工具声明和输出预留纳入窗口。

这些测试不需要真实模型或真实 API Key，验证了会话目录、锁、投影历史、压缩切点、失败回滚、“不继承旧指令与旧授权”等边界。项目指令、Skills 和 MCP 在恢复时的行为分别由第 5、6、8 节的测试补充。

[`packages/agent/test/history.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/history.test.ts#L10-L29) 另有 1 个进程内测试：构造超过 512 条条目的会话，验证 `historyTool()` 只搜索最近窗口内的用户文本，不搜索工具结果或文件路径；只返回最多 5 个 `id offset` 命中结果；按 768 字符分页，拒绝快照窗口外、非用户消息和格式非法的 ID，并在同一个工具实例第 5 次调用时抛出限额错误。

## 3. 交互式终端测试：`packages/cli/test/chat.test.ts`

这一组测试有 6 个，使用 [packages/cli/test/chat-pty.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-pty.ts#L15-L113) 在临时目录启动 tmux 服务器，外层 bash 记录命令前后的 `stty -g`，再从其他工作目录用绝对路径调用 `./rill chat --workspace ...`。脚本化网络来自 [packages/cli/test/chat-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-fetch.ts#L1-L156)，它会记录每次请求的模型、消息、工具名、`session` 头，并区分 `turn`、`suggestion` 和 `summary` 请求。

覆盖场景：

- 需要 `--workspace` 和 TTY，非法选项或空白命令返回 2；
- 三回合对话、中文和多行粘贴输入、窗口调整、工具块、token 合计、模型切换前的供应商确认、`/new` 隔离、`/resume`、`/exit` 和退出时的终端模式恢复；
- 强制压缩显示、使用保存的摘要进入下一回合、退出再启动恢复同一会话；
- 恢复会话不继承写入授权、历史工具被拒绝、读取失败、供应商错误脱敏、Esc/Ctrl+C 取消不重放写入、另一个进程持锁时提示忙碌并在之后重载历史、另一个进程切换提供方后要求 `/resume`；
- SIGTERM 和未捕获异常后终端模式恢复、没有遗留 `.lock` 文件，错误输出不含内部异常细节；
- 可见思考文本和工具详情在流式过程中出现，`Ctrl+O` 折叠/展开，`PageUp`/`PageDown` 滚动和会话重放保持显示；`/exit` 后通过 tmux 检查备用屏幕与终端模式恢复。这几项在 tmux 伪终端中验证，不代表已在真实手机终端、SSH 客户端或 Windows Terminal 上验证。

这些场景用 `/exit` 结束聊天；空闲状态按键盘 `Ctrl+C` 只显示提示并保持聊天打开，已有专门的 tmux 场景检查这一点。

## 4. 界面与建议测试：`packages/cli/test/chat-work.test.ts`

这一组测试有 9 个，同样通过 tmux 伪终端从真实入口运行，覆盖 Phase 2 第二步及后续终端调整：

- 宽屏与窄屏（手机宽度）启动画面的 `Rill` 拼写、紧凑标记、真实版本号、`NO_COLOR` 纯文本、中文输入、页脚内容和 `~` 路径缩写；
- git 分支、detached HEAD、启动授权、允许命令列表和不同模型的推理档位；`/model` 切换供应商需要确认且不产生额外请求，`/status` 显示会话、模型、思考档位、完整权限、工具、项目指令、Skills 和 MCP；
- 压缩后、`/new` 后和恢复后的上下文页脚百分比与上一回合指标；空态 `Ctrl+C` 保持聊天打开并提示使用 `/exit`；
- 建议消息出现、请求只含最近用户与助手文本且 `tools: []`、`Tab` 只填编辑器不发送、输入和选择框让位、斜杠命令补全、`/suggestions on/off/status`；
- 建议失败、超时、工具式回答、终端转义字符、超长和过期结果保持静默、不修改文件；新回合、`/new` 或 `/model` 后迟到结果被丢弃；
- 授权编辑文件并运行精确命令，独立 Node 进程重新验证文件；不带授权的新进程恢复后拒绝写入和 Bash；失败检查显示退出码、拒绝显示 `Denied`、写入后供应商失败或取消不重放。

## 5. 聊天中的项目指令与 Skills 测试：`packages/cli/test/chat-resources.test.ts`

这一组测试有 8 个，使用 [packages/cli/test/resources-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/resources-fetch.ts#L1-L131) 记录发往供应商的请求体，在临时工作区创建 `AGENTS.md`、项目 Skills 和用户 Skill：

- headless 与聊天在相同配置下发送相同的 Rill 身份和按顺序拼接的附加说明、工作区权限、项目指令、Skill 目录和选中的 Skill 正文；无资源的 headless 请求仍包含 Rill 身份和排除可选块的断言；
- `/status` 显示 `Project instructions: AGENTS.md loaded (...)` 和 `Skills: 3`；`/skills` 列出作用域、路径、描述和诊断，`/skill NAME` 手动选择后显示在 `/status`，随后编辑规则会重新读取，`/new` 或恢复会话会清除或刷新选择；
- 模型自动调用 `skill` 工具时工具行显示 Skill 名称与来源，恢复会话时重放已保存的工具详情，但普通回合不把旧 Skill 正文放进请求；
- 未传 `--trust-project` 时 `/status` 提示项目指令未加载且不提供项目 Skills；
- 手动选择 Skill 的回合被取消后，不保留该 Skill 或额外权限，也不写入会话；
- 压缩时当前项目指令和选中的 Skill 正文只出现在当前系统提示词来源中，不写入保存的回合历史或摘要请求；
- 选中的 Skill 正文过长导致上下文预算无法容纳时，界面显示预算错误，不向供应商发起请求。

## 6. 本地 MCP 测试：`packages/cli/test/mcp.test.ts`

这一组测试有 8 个（含 1 个 tmux 场景），通过 [packages/cli/test/mcp-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/mcp-server.ts) 和 [packages/cli/test/mcp-fixture.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/mcp-fixture.ts) 启动真实 stdio MCP 服务器，服务器使用开发依赖 `@modelcontextprotocol/sdk`；模型请求仍由 `resources-fetch.ts` 脚本化：

- `readMcpConfig()` 与 CLI 校验：路径相对、缺少 `allowedTools`、`*`、多个服务器、远程 URL、相对命令/`cwd`、非法环境变量、重复工具或越界 `timeout` 都以退出码 2 拒绝，不创建服务器进程；
- 分页发现与工具过滤：只暴露 `allowedTools` 中的精确工具并生成 `mcp__demo__...` 别名；`cwd` 固定为 `/`，子进程环境只有固定 `PATH`、`LANG` 加字面 `FIXTURE`；恢复会话时不传 `--mcp-config`，请求工具列表只有 `echo`，历史中的 MCP 调用被拒绝；
- 不可用工具名、参数不合法或参数超过 16 KiB 时在派发前被阻断，服务器没有收到调用记录；
- 缺失命令、无状态协议、分页/工具数超限、重复工具、未知 Schema 关键字、`taskSupport: "required"`、过大声明等错误路径按失败关闭处理；
- 超长输出被限制在约 20 KiB 内、错误结果作为工具数据返回、非文本块被省略、图片/资源链接不泄露隐藏内容；
- MCP 工具声明和工具结果都计入输入预算：窗口过小时发不出请求，足够窗口时可以完成调用；
- 超时、协议错误、取消或完成副作用后连接丢失都返回 `Outcome unknown`，回合以错误结束且不重试；恢复时不重放调用，服务器进程已退出；
- tmux 场景检查页脚权限标签、`/status` 的 `MCP: ...`、`/mcp` 输出、工具块标签、取消、恢复和切换会话。

## 7. 共享入口与界面单元测试：`packages/agent/test/execute.test.ts`、`packages/agent/test/interface.test.ts`

[`packages/agent/test/execute.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/execute.test.ts) 有 4 个测试，使用 `executeTurn()` 和模拟适配器检查：

- 事件顺序为 `start, text, usage, reply_end, tool(checking/running/ok), text, usage, reply_end, finish`，并确认收到 `finish` 时立即读取保存会话可以看到模型、累计用量、用户/助手/工具结果消息和脱敏后的结果内容；
- 任务记录钩子在整批检查通过后、工具执行前被调用，失败的记录写入会结束回合、返回 `Could not update the task record. Check the task file and workspace.`，并让会话仍为每个调用保留一条配对结果；
- `beforeSessionWrite` 在每次会话写入前执行，包括消息、回合结束和压缩保存；它抛错后会话保持原样；
- 被任务记录检查拒绝的调用得到该拒绝原因作为工具结果，而模型原始参数不会进入记录或请求。

[`packages/agent/test/interface.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/interface.test.ts#L22-L238) 有 7 个测试，覆盖：

- 品牌宽/窄/紧凑模式、`Rill` 拼写、真实版本号格式 `YY.MMDD.N` 和颜色开关；
- 页脚和 `/status` 的路径缩写、权限摘要、推理摘要、只在可信条件下显示的速度、`unknown` 上下文、窄宽度换行；
- `contextLimits()` 和 `contextSnapshot()` 的窗口、输出预留、10% 余量和百分比计算；
- `suggestionPrompt()` 的轮次/字符/token 裁剪，确保不包含工具结果；
- 使用模拟适配器验证建议请求的输出上限、独立会话 ID、ANSI 清洗，以及错误、超长、工具调用、长度截断、重复、超时和取消时保持静默；
- git 分支、detached HEAD 和非 git 目录的行为。

### 7.1 密钥、登录与终端布局测试：`packages/cli/test/providers.test.ts`

[`packages/cli/test/providers.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/providers.test.ts#L24-L195) 有 5 个测试（其中 4 个使用 tmux）：

- 本地 `~/.rill/auth.json` 拒绝把包含 `.rill` 的路径当工作区，拒绝符号链接、硬链接、权限/所有者错误、损坏 JSON、非法密钥、超限文件、未授权并发写和损坏文件，并保留原文件或干净地失败；
- 聊天 `/login` 输入新密钥、替换、`/thinking` 设置档位、`/model` 切换供应商、重启后 `--thinking` 显式档位进入请求、`/logout` 回退到环境变量或报告缺少密钥；检查 `auth.json` 权限为 `0600`、目录 `0700`，请求日志和会话文件不含合成明文密钥；
- 无已配置供应商时 `/model` 的提示、模型不支持思考档位时的拒绝，以及删除当前供应商最后一个本地密钥后的提示和不会发起请求的行为；
- 手机宽度与桌面宽度的标志、用户消息色带、Skills 和页脚重排，使用 Pi TUI 组件且窄屏退回紧凑字符标记；`/status` 保留完整信息；
- `NO_COLOR` 或纯文本终端不显示彩色用户色带，但仍可交互和输出内容。

真实系统登录和 `~/.rill/auth.json` 的真实密钥写入/覆盖没有在自动化测试中使用真实供应商凭据；测试使用隔离的主目录和合成值。

## 8. 项目指令与 Skills 测试：`packages/agent/test/resources.test.ts`、`packages/cli/test/resources-cli.test.ts`

[`packages/agent/test/resources.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/resources.test.ts#L57-L379) 有 6 个进程内单元测试，在临时目录中直接验证：

- 项目指令只在信任时加载，编辑后重新读取，`AGENTS.md` 优先于 `CLAUDE.md`，32 KiB 截断与链接/硬链接/NUL/非法 UTF-8 拒绝；
- Skill 发现的作用域顺序（项目需要信任、`RILL_SKILLS_DIRS` 绝对路径、用户目录）、重名碰撞先到先得、损坏条目和额外目录的诊断；
- Skill 正文、资源文件、目录元数据、工具执行、重复加载、集合大小、资源列表和过期文件校验；
- 发现上限：正文大小、100 个 Skill、约 16 KiB 目录、资源列表限制和 32 KiB 资源；
- 被替换的祖先目录不能诱导 Skill 读取逃出允许目录，验证逐段 `O_NOFOLLOW` 遍历；
- 复用 Pi `parseFrontmatter()` 时仍要求 `name`、`description` 为显式字符串，不能依赖类型宽松转换。

[`packages/cli/test/resources-cli.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/resources-cli.test.ts#L103-L466) 有 9 个 CLI 场景，启动真实 `./rill model`，用临时 `HOME`/工作区、`resources-fetch.ts` 和部分 `strace` 断言：

- 不传 `--trust-project` 不加载项目指令，编辑后重新加载，恢复会话使用当前规则而不是旧规则；
- 只有请求的 Skill 正文和资源按需进入请求；Skill 文件被删除、修改或尝试路径逃逸时在请求前拒绝；
- 项目指令和 Skill 要求增加权限或工具不会改变本轮权限；
- 压缩历史时当前指令和选中的 Skill 正文不写入保存回合；
- 上下文预算会计入项目指令和未选中的长 Skill 目录；
- 选中的 Skill 生效，取消的回合不保留该 Skill，下一次仍使用当前规则；
- 用 `strace` 确认没有访问 `~/.pi` 或启动 Pi CLI；
- 压缩摘要请求不包含更早回合的 Skill 正文或资源结果；
- 一次发现加一次正文加载加一次资源读取只打开 `SKILL.md` 三次。

## 9. Agent Loop 测试：`packages/agent/test/agent-loop.test.ts`

这一组测试有 7 个，直接导入 `@earendil-works/pi-agent-core` 的公开 `agentLoop` 和 Rill 的 `runTurn`，不经过真实模型：

- 前三个测试适配自 Pi 的对应测试（保留 [MIT 许可](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/LICENSE)）：工具调用会被执行、生成带 `toolCallId` 的工具结果、`afterToolCall` 可以覆盖工具结果中的 `usage`；`stopReason: "length"` 的助手消息不会执行其中的工具调用，而是让模型有机会重发完整调用；顺序批次执行到一半时取消，第一个工具被执行并报错，批次中剩余调用不会执行，但每个调用都会得到 `Operation aborted` 的结果消息和对应的 `tool_execution_start`/`tool_execution_end` 事件。
- 参数化测试有 3 个场景（取消、重复 ID、超过预算），使用真实 `runTurn`：取消时只执行第一个工具，其余调用得到 `blocked`；重复 ID 和显式 `maxCalls: 8` 超预算时一个工具都不执行；错误输出不包含工具抛出的私有文本。测试同时通过 `onMessage` 检查保存的消息：取消场景保存 user、assistant 和三个配对的 toolResult，重复 ID/超预算场景只保存 user 消息。
- 最后一个测试不传 `maxCalls`：模型连续完成 10 次不同的文件检查，经过 11 次请求才回答，验证默认不设调用次数上限，同时仍能在工具结果中看到每次检查的输出。

## 10. 工作区工具测试：`packages/tools/test/tools.test.ts`

这一组测试有 14 个，在真实临时目录和真实子进程中验证文件与命令工具：

- `write` 自动创建父目录；`read` 正确处理 `offset`、`limit`、2,000 行截断和超过首行字节限制的错误；
- 无效文本（含 NUL）或已取消的 `write` 不会创建父目录；
- `edit` 对不相交编辑保留 BOM 和混合换行（CRLF/LF）；缺失、重叠、歧义或无变化的编辑不会改动文件且不遗留临时文件；
- 绝对路径、`..`、`file://`、`~/`、目录符号链接、文件符号链接和硬链接都不能读写工作区外内容；
- `bash` 只接受精确授权命令，拒绝 0、负数、超过 60 或 `NaN` 的超时；沙箱内 `HOME`、`DEEPSEEK_API_KEY` 为空，`/root` 不可访问，工作区只读，输出受尾部截断限制且结果中没有 `full_output_path`，非零退出设置 `isError` 和 `exitCode`；
- 超时和取消会终止子进程，即使后台进程仍占用管道；
- `read` 即使只请求前几行，也会拒绝选中范围之外的二进制字节和非法 UTF-8；
- 原子替换不会影响已经打开旧文件的读者，替换后的新打开者看到新内容；
- 参数化的 `write` 和 `edit` 并发修改测试验证 Rill 报 `File changed`，保留独立写入的新内容并清理临时文件；
- 写入钩子在创建临时文件前收到预期内容、旧内容哈希和临时文件名，回读成功后才调用 `saved`；失败的 `edit` 只触发 `intent`，不触发 `saved`。

沙箱测试使用 `skip: !existsSync("/usr/bin/bwrap")` 条件跳过。

## 11. 任务存储与启动器测试：`task-store`、`task`、`task-owner`

可以单独运行：

```bash
node --test packages/agent/test/task-store.test.ts packages/cli/test/task.test.ts packages/cli/test/task-owner.test.ts
```

[`packages/agent/test/task-store.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/task-store.test.ts) 有 21 个进程内测试，使用临时 `HOME` 直接调用存储函数，没有模型、工具或子进程：

- 任务文件权限、目录检查、追加记录与折叠出的状态；`list` 把损坏文件标为 `damaged` 并给出路径和原因；
- request ID 去重：相同内容返回已有任务，相同 ID 配不同内容或无工作区任务属于另一目录时拒绝且不写文件；记录字段超限、非法 `--expect` 等在写入前拒绝；
- 目录锁的并发、过期清理、token 校验和接管；二十个并发领取只有一个成功；文件末尾残缺记录的等待、另存 `.torn-` 文件和继续追加；格式 0/2 拒绝、旧格式升级、备份冲突和失败的升级不改变文件；
- owner 存活判断；取消记录、已结束 attempt 的取消和终态拒绝。

[`packages/cli/test/task.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task.test.ts) 有 38 个测试（含 6 个文件比较子测试），启动真实的 `./rill task`，用 [task-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task-fetch.ts) 预加载和 [task-provider.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task-provider.ts) 脚本化模型；预加载可在 rename 前后、`saved` 记录后或在测试等待会话锁时发出信号，也可让除自身外的进程看起来已经退出：

- 跨进程保存与读取、重复提交、错位选项拒绝、`run`/`resume` 状态限制、一个 owner 和在 `cancel` 后退出 130；
- 第一次模型请求前 SIGKILL、`intent` 后 rename 前 SIGKILL（临时文件被清理，记录 `not-applied`，下一 attempt 完成）、rename 后 `saved` 前 SIGKILL（记录 `applied`，检查通过时无新模型请求直接 `complete`）、`saved` 后和 turn 结束后 SIGKILL；
- 恢复等待会话锁期间外部程序改写文件：最终证据在等锁和检查之后读取，任务以 `unknown` 退出 1、文件检查失败、修复后的会话报告同样的不确定；重复 `resume` 不改文件也不发模型请求；竞争 `resume` 只产生一个新 attempt；等待期间取消已结束的 attempt 阻止新 attempt；
- 不可读的目标文件与不可读的旧内容，覆盖六种比较组合（当前不可读记录 `unknown` 和 `null` 观察值；旧内容不可读但当前匹配预期仍为 `applied`；目标不存在且以前也不存在或匹配旧哈希为 `not-applied`）；
- 旧 owner 被接管后的迟到写入既不追加任务记录也不写会话，退出时不会删除新 owner 的会话锁；恢复不继承 `--allow-write` 或会话保存的模型；记录过 session ID 但会话文件未创建时开新会话；
- MCP 调用被 SIGKILL、超时、跳过批次和无结果结算；模型绕过工具错误并写对文件时由检查决定结果；`unknown` 需要 `--accept-unknown`。

[`packages/cli/test/task-owner.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task-owner.test.ts) 有 1 个进程内测试：在两次模型请求之间由另一进程结束 attempt 1 并开始 attempt 2，迟到的模型回复到达旧进程后，会话和任务文件都保持接管时的字节不变，旧命令输出 `Rill no longer owns this task attempt. Stop and inspect rill task show.` 并按 130 退出。

## 12. 真实模型测试：`packages/cli/test/*.live.ts`

以下测试都不在默认 `npm test` 中，都需要 `OPENCODE_GO_API_KEY`，使用 `opencode-go/deepseek-v4.1-flash`、临时合成工作区、临时 `HOME`、真实 tmux 或 `./rill` 进程，并在系统有 `strace` 时检查没有访问 Pi 配置或可执行文件：

```bash
cd /root/Code/rill-agent
OPENCODE_GO_API_KEY=... node --test packages/cli/test/chat.live.ts
OPENCODE_GO_API_KEY=... node --test packages/cli/test/resources.live.ts
OPENCODE_GO_API_KEY=... node --test packages/cli/test/mcp.live.ts
OPENCODE_GO_API_KEY=... node --test packages/cli/test/context.live.ts
RILL_HISTORY=1 OPENCODE_GO_API_KEY=... node --test packages/cli/test/context.live.ts
OPENCODE_GO_API_KEY=... node --test packages/cli/test/identity.live.ts
OPENCODE_GO_API_KEY=... node --test packages/cli/test/thinking.live.ts
OPENCODE_GO_API_KEY=... node --test packages/cli/test/task.live.ts
```

- [packages/cli/test/chat.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat.live.ts#L33-L263) 有 2 个测试：一份回忆测试创建两份合成 Markdown 记录，读取、删除后在重启前后追问其中的值；一份工作区与建议测试在 `--allow-write --allow-bash 'node check.mjs'` 下让模型把 `sample.txt` 从 blue 改为 green 并运行检查，按 `Tab` 接受建议但不发送，再关闭建议追问、退出，在不带授权的新进程中恢复并再次请求写入和 Bash，确认文件保持 green 且新增文件不存在。实测记录见 [Phase 2 第二步日志](../journal/phase-2-step-2.md#验证记录)。
- [packages/cli/test/resources.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/resources.live.ts#L32-L207) 有 1 个测试，覆盖项目规则、自动选择 Skill、读取 `references/format.md`、编辑文件、规则编辑后重载和无写授权恢复；验证初始请求不含 Skill 正文，且没有访问 `~/.pi`、诱饵 Skill、真实家目录私人目录或 Pi 可执行文件。2026-12-27 的实测为 7 次模型请求、5 次工具调用、13,074 token，记录见 [Phase 2 第三步日志](../journal/phase-2-step-3.md#验证记录)。
- [packages/cli/test/mcp.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/mcp.live.ts#L11-L66) 有 1 个测试，使用合成 MCP 服务器和 ledger：查询并记录回执、启动被中断的 `wait` 调用、确认 `Outcome unknown` 和服务器进程退出，再在无 MCP 授权恢复后回答之前回执而不重放动作。2026-12-27 的实测为 5 次供应商请求、1 条合成 ledger 记录，记录见 [Phase 2 第四步日志](../journal/phase-2-step-4.md#验证记录)。
- [packages/cli/test/context.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/context.live.ts#L10-L86) 有 1 个测试，需要在 `OPENCODE_GO_API_KEY` 下显式运行，默认场景与 `RILL_HISTORY=1` 场景各跑一次。它用八个独立 CLI 进程、三次强制摘要、每次变化的文件代码和只写一次的合成 MCP 服务器检查发布任务：服务端副作用恰好一次、最终编辑为 `safe-jade`、答案包含原决策/探针/ledger 边界；开启 `RILL_HISTORY=1` 时还断言 `history` 声明只出现在最后一轮、检索原始 ORCHID 条目 ID 并返回用户原文。2026-12-27 的对照结果为 Step 4 基线 17 次模型调用/8 次工具调用/51,982 token，较短摘要 17/8/49,324，带检索 18/9/50,979；每次配置只测量一次，宿主与供应商缓存条件未控制，不能据此声称已普遍解决老化历史或重复读取问题。记录和失败试验见 [Phase 2 第五步日志](../journal/phase-2-step-5.md) 与 [事故 005](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/005-context-recovery.md)。
- [packages/cli/test/identity.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/identity.live.ts#L11-L60) 有 1 个测试，在真实聊天里让模型区分 Rill、底层模型和模拟的 Orca 集成；需要 tmux 和密钥。它只验证这一合成提示和当前模型，不能证明所有模型会稳定维持相同身份表述。
- [packages/cli/test/thinking.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/thinking.live.ts#L7-L44) 有 1 个测试，用 OpenCode Go DeepSeek 的推理请求检查显式档位进入请求和可见思考事件流；不证明其他供应商或所有思考档位。当前两次提交中的终端布局与思考测试只在 Linux tmux 环境验证。
- [packages/cli/test/task.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/task.live.ts) 有 1 个测试：在临时家目录和工作区创建 `checklist.md` 的三行 `--expect` 任务，用 `opencode-go/deepseek-v4.1-flash` 执行并独立读取文件。源码仓库 `docs/evaluation.md` 记录 2026-12-28 的运行为退出 0、状态 `complete`，最后一次 3 次模型请求、2 次工具调用、4,186 token、12.4 秒；默认模型示例也以 3 次请求、2 次工具调用完成；Ctrl+C 中断后 `resume` 用第二个 attempt 完成。本次文档更新没有重新运行实时测试。

这些实时测试只覆盖一个供应商、一个模型、Linux 终端和合成文件/服务器，不代表所有真实服务器、所有提示词或生产工具。

## 13. 测试不能证明什么

- **真实供应商行为。** 脚本化 `fetch` 测试能确定地验证请求格式、配对和失败路径，但不能证明某个真实供应商的流格式、错误码、用量或模型行为。真实模型验收单独记录在 [Phase 1 Harness 验收](./harness-acceptance.md)、[Phase 2 第二步日志](../journal/phase-2-step-2.md)（OpenCode Go 聊天与建议）、[第三步日志](../journal/phase-2-step-3.md)（项目指令与 Skill）、[第四步日志](../journal/phase-2-step-4.md)（本地 MCP）、[第五步日志](../journal/phase-2-step-5.md)（上下文恢复发布任务）和 [Phase 3 第一步日志](../journal/phase-3-step-1.md)（保存任务与恢复）；它们仍只代表对应端点、模型、小型合成 fixture 和该 Linux 环境，不能证明其他供应商、其他终端模拟器、真实故障注入或全窗口压力。
- **其他平台与内核配置。** 工作区工具在非 Linux 上会主动报错；其他 Linux 发行版的内核命名空间策略、Bubblewrap 版本或挂载权限可能不同。会话测试使用本地临时目录和 `proper-lockfile`，任务测试使用自己的目录锁和 Linux `/proc` 存活判断，不能证明真实多进程竞争、共享文件系统、PID namespace、断电或文件系统故障下的行为。交互测试使用 tmux 的伪终端，不能替代真实桌面终端或 SSH 会话中的所有行为。MCP 测试使用本地 stdio 测试服务器，不证明任何远程传输、真实第三方服务器或跨主机行为。
- **所有可能的恶意输入。** 资源测试覆盖了固定根描述符、逐段 `O_NOFOLLOW`、硬链接、逃逸和大小限制，但不能替代对具体内核、文件系统或完整攻击面的安全审计。沙箱测试覆盖了环境变量清除、只读挂载、网络隔离参数和输出限制，但不能替代对宿主机安全配置、Bubblewrap 版本或具体内核的审计。MCP 服务器是工作在 Bubblewrap 沙箱之外的受信任本地进程；测试验证的是 Rill 的配置、协议限制和生命周期，而不是服务器自身行为。并发修改测试也说明检查与 `rename` 之间仍有无法锁住的窗口；任务恢复报告只描述读取时的文件，外部程序之后仍可修改文件；建议消息对模型输出的清洗只针对终端控制序列和长度，不等于内容审核。
- **本次离线验证记录。** 当前提交 `b9d5071` 有 181 个测试。本次在 Linux、Node 26.15.1 环境运行了 `npm run typecheck` 和 `npm test`（181 个通过，0 跳过，0 失败）；没有发起付费模型请求，也没有运行 `packages/cli/test/chat.live.ts`、`packages/cli/test/resources.live.ts`、`packages/cli/test/mcp.live.ts`、`packages/cli/test/context.live.ts`、`packages/cli/test/identity.live.ts`、`packages/cli/test/thinking.live.ts` 或 `packages/cli/test/task.live.ts`。真实模型结果引用仓库中的验收报告和开发日志，而不是本次文档构建产生的数据。
- **事故记录不等于可重复验证。** [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/002-optional-tool-arguments.md) 记录了第一次真实回合失败和修复后的第二次真实回合成功，但原始模型参数没有被保存；现在的回归测试验证的是发往供应商的工具声明和 Rill 的本地校验一致。[事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/003-historical-tool-permission.md) 记录模型把历史写入误当当前权限；`staleWrite` 和聊天相关回归测试固定了工具列表、配对拒绝和独立文件修改，但不能保证真实模型会用正确措辞解释拒绝。[事故 004](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/004-skill-history-and-paths.md) 记录了旧 Skill 结果跨回合泄漏和祖先目录被替换的路径逃逸；回归测试验证了投影、配对和逐段目录打开，但仍不能覆盖所有文件系统竞态。[事故 005](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/005-context-recovery.md) 记录了模型在文件改变后仍回答旧代码、`history` 检索与重复读取耗尽预算以及最终报告遗漏不确定操作；发布任务测试固定了这些场景，但歧义请求和更一般的过期历史行为仍开放。[事故 006](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/006-thinking-level.md) 记录了显式推理档位没有进入 Pi 请求且被记录为 `off`；测试检查请求中的推理参数和 `thinkingLevel`，但未逐一验证所有供应商的推理模型。[事故 007](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/007-assistant-identity.md) 记录了系统提示为空时模型把回答归因于底层供应商；当前测试检查非空身份提示和模型 ID，但不能保证每个真实模型在任意上下文都稳定区分身份。[事故 008](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/008-task-recovery.md) 记录了任务恢复在会话锁等待前读取旧文件证据，以及取消已失败的 attempt 时错误领取新 attempt；`task.test.ts` 用保留原锁时间的 SIGKILL 场景和并发取消场景固定了这些路径，但不能证明共享文件系统或真实断电下的行为。

测试能检查确定性的程序行为，但不能替代真实工作区里的独立验证。不要仅凭模型回复、页面文字或测试文件名声称测试通过。

版本更新时应检查文档中指向的源文件、函数、命令、测试以及 Mermaid 的行为描述是否仍准确。
