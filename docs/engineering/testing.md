---
title: 如何验证当前实现
---

源码基线：[`50b6561`](https://github.com/carterwayneskhizeine/rill-agent/tree/50b65610b80a03e8586939943010827c4db3356b)。

在 Rill 仓库执行：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

`npm test` 运行四组测试文件：

```text
tests/model.test.ts
tests/session.test.ts
packages/agent/test/agent-loop.test.ts
packages/tools/test/tools.test.ts
```

2026-12-27 在 Linux、Node 26.15.1、存在 `/usr/bin/bwrap` 的环境中，`npm run typecheck` 通过，`npm test` 运行 50 个测试，全部通过，没有跳过。没有 Bubblewrap 的环境会自动跳过依赖沙箱的测试；测试仍然会运行，但无法证明 `bash` 沙箱在该环境可用。

## 1. 终端与适配器测试：`tests/model.test.ts`

这一组测试用独立子进程运行真实的 [./rill](https://github.com/carterwayneskhizeine/rill-agent/blob/50b65610b80a03e8586939943010827c4db3356b/rill) 启动器：

- 在临时目录创建假的 `HOME` 和 `PATH`，只放入 Node 链接，避免找到真实的 Pi 或系统工具；
- 通过 `NODE_OPTIONS=--import=.../tests/model-fetch.ts` 注入脚本化 `fetch`，不访问网络；
- 设置 `DEEPSEEK_API_KEY` 和 `OPENCODE_GO_API_KEY` 为测试假值，最后断言 stdout/stderr 不包含密钥、私有提示词、系统提示或工作区内容；
- 用 `RILL_SYSTEM_PROMPT` 为 `echo` 场景注入合成系统指令，并在 fake fetch 中检查每次请求的第一条消息都是该系统消息；
- 在需要工作区的场景中创建 `work` 目录并传入 `--workspace`。

覆盖场景：

| 场景 | 断言内容 |
|---|---|
| 适配器边界（进程内） | `open()` 绑定打开时的密钥；调用方传入的系统提示词、两条历史消息和工具声明都进入发往供应商的请求体；即使之后环境变量被改写，Authorization 仍是打开时的密钥 |
| 纯文本回复的两个供应商 | 文本流、用量、`modelCalls: 1`、`reason: "stop"` |
| Ctrl+C 取消 | 收到首个文本增量后发 SIGINT，输出保留首段，退出码 130，`reason: "aborted"` |
| provider 错误 | 401 响应包含假密钥和提示词，但 stderr 中只能看到通用错误，退出码 1 |
| 缺少或空白密钥 | 不会回退到另一个供应商的密钥，输出 `Set <PROVIDER>_API_KEY`，不发起请求 |
| 系统指令与 `echo` 工具循环 | 系统消息跨两次模型请求保持；第二轮请求带配对的工具结果，`modelCalls: 2`、`toolCalls: 1`、用量累计 |
| `repeat`、`limit`、`truncated`、`invalid`、`interrupt` | 在启动另一个工具前停止，`reason: "error"`，并检查错误诊断 |
| 截断消息中的完整 write 参数 | `stopReason: "length"` 时即使 JSON 看起来完整也不执行写入 |
| 工作区完整链路 | 6 次模型请求、5 个工具：`write → read → edit → read → bash`，最后检查真实文件是 `green`，`toolResults` 最后一项是 `bash` 且 `exitCode: 0` |
| `denied`、`traversal`、`malformed`、`invalidTimeout`、`invalidEdit`、`invalidRange`、`unauthorized`、`failed` | 返回配对错误、不产生成功写入、状态为 `blocked`/`error`，`failed` 中 `exitCode: 7`，后续调用 `blocked` |
| 缺少工作区的写/命令授权 | 在联系模型前以退出码 2 拒绝 |

`tests/model-fetch.ts` 不仅返回脚本化响应，还会检查请求本身：

- 供应商认证头、OpenCode 的 `x-opencode-session` 头、首条系统消息、用户消息内容；
- 下一轮 `tool` 消息的 `tool_call_id`、工具名和结果内容是否与脚本一致，并拒绝出现 Pi 校验错误中的 `Received arguments:` 文本；
- 在 `workspace` 场景检查 `read` 的 `parameters.required` 只有 `path`、`bash` 只有 `command`。这是事故 002 的回归检查：如果把 `constrainedSampling` 恢复成 Pi 默认值，可选数值参数会重新变成必填 `null`，这个测试就会失败；
- 在设置 `CAPTURE` 时记录 `messages`、实际 `maxTokens`、工具声明和工具名、`session` 请求头；摘要请求通过请求中没有工具来识别，其他脚本化场景不把摘要计入普通回复序号。

这样如果参数配对、消息顺序、请求 Schema 或输出预算出 bug，测试会在 fake fetch 中就失败。

## 2. 会话、上下文和压缩测试：`tests/session.test.ts`

这一组测试同样启动真实的 `./rill` 启动器，把临时目录当作 `HOME` 和工作目录，并在 `tests/model-fetch.ts` 中额外用 `CAPTURE` 记录每次发往供应商的请求体。测试断言 stdout/stderr 不包含密钥、私有提示词、旧系统指令、摘要中的合成标记或工作区内容，并确认没有创建 `~/.pi`。共 10 个测试：

| 场景 | 断言内容 |
|---|---|
| 重启、切换会话和切换供应商 | `--new-session` 配合工作区写入后，文件确实写入；会话目录权限 `0700`、文件 `0600`；保存的 JSONL 不含系统提示词、密钥、授权命令或 Pi 的内部字段；新开会话不继承历史，只带当前 system 指令和工具 `echo`；旧会话重启后仍用保存的模型，历史消息角色依次是 system、user、assistant、tool、assistant、user，新 system 指令替换旧指令，`--workspace` 和 `--allow-write` 不会随会话恢复，当前请求只有 `echo`；`--list-sessions` 返回两个会话及其消息数；切换会话不会带入另一个会话的文件名或对话内容；显式 `--model` 会持久化到下一次恢复 |
| 供应商错误与不完整工具调用 | 失败回合不会把失败提示词或未完成的写入工具调用带入下一次请求；保存文件含 `"reason":"error"`，不含密钥或工作区内容；下一次恢复请求只包含当前系统指令、成功回合的消息与新一轮提示词 |
| 拒绝与恢复后的配对 | 参数不合法的调用在保存文件中不包含 Pi 的原始参数回显；恢复后这两个调用仍有配对的拒绝结果，新回合有自己的结果记录 |
| 忙碌、缺失、链接和损坏会话 | 会话路径穿越、未知 ID、同时传 `--new-session` 与 `--session`、工作区等于会话目录、其他进程持有 `proper-lockfile` 锁、最后一行不完整、缺少回合结果、历史链断裂、目录中出现符号链接文件等情况，都在发起模型请求或追加内容之前以退出码 2 失败；原文件保持不变 |
| 压缩旧回合并重启恢复 | 已保存会话超过窗口时，先摘要更早的回合；摘要请求没有工具，不带未回答的旧提示、当前目标或当前系统指令；摘要调用和回复调用分别计数，摘要 usage 单独记录在 `compaction.usage`，`tokensAfter` 与发送回复前的估算一致；重启后仍恢复摘要、保留的近期工具调用与结果配对、模型选择和文件状态；新会话与摘要隔离 |
| 工具读取后的压缩 | 保存会话的超长历史先让首次工具回合放得下；工具读取大文件后，下一次请求超出预算时压缩旧历史，当前用户消息、读取结果和调用 ID 配对保持完整；当前请求仍超过预算时停止，不再发送请求 |
| 摘要失败与取消 | `summaryError`、`summaryCancel`、`summaryLength`、`summaryLong`、`summaryFull` 分别覆盖供应商错误、取消、长度截断、摘要文本超限和压缩后仍超出预算；失败时记录 `compaction.error`，不写入 `"type":"compaction"` 条目，不替换原历史；之后可继续从原记录恢复，未回答提示不进入下一次请求 |
| 发送前拒绝超限输入 | 摘要请求本身放不下时在发送前失败，摘要调用数和模型调用数都为 0；没有会话的默认调用超限时直接失败；`RILL_CONTEXT_WINDOW=invalid` 以退出码 2 拒绝，不发起请求 |
| 切换到更小窗口的模型 | `RILL_CONTEXT_WINDOW` 大于新模型目录窗口时仍使用模型的较小窗口，并在切换模型后触发压缩，旧历史不再出现在请求中 |
| 第二次压缩与调用上限 | 第二次压缩只摘要当前活跃历史并包含上一份摘要标记；摘要请求计入 `modelCalls`，连同工具回合一起遵守上限；重启后只保留最新摘要和保留的近期条目 |

`terminal()` 辅助函数的 `checkBudget()` 会读取捕获的请求，独立估算线路上的 `messages` 与 `tools` 声明，并断言 `input + maxTokens <= window`，验证 Rill 的预算不仅约束了消息估算，也把实际工具声明和输出预留纳入窗口。

这些测试不需要真实模型或真实 API Key，验证了会话目录、锁、投影历史、压缩切点、失败回滚、“不继承旧指令与旧授权”等边界。

## 3. Agent Loop 测试：`packages/agent/test/agent-loop.test.ts`

这一组测试直接导入 `@earendil-works/pi-agent-core` 的公开 `agentLoop` 和 Rill 的 `runTurn`，不经过真实模型：

- 前三个测试适配自 Pi 的对应测试（保留 [MIT 许可](https://github.com/carterwayneskhizeine/rill-agent/blob/50b65610b80a03e8586939943010827c4db3356b/packages/agent/LICENSE)）：工具调用会被执行、生成带 `toolCallId` 的工具结果、`afterToolCall` 可以覆盖工具结果中的 `usage`；`stopReason: "length"` 的助手消息不会执行其中的工具调用，而是让模型有机会重发完整调用；顺序批次执行到一半时取消，第一个工具被执行并报错，批次中剩余调用不会执行，但每个调用都会得到 `Operation aborted` 的结果消息和对应的 `tool_execution_start`/`tool_execution_end` 事件。
- 最后一组参数化测试使用真实 `runTurn`，分别模拟取消、重复 ID 和超过预算：都只发起一次模型请求；取消时只执行第一个工具，其余调用得到 `blocked`；重复 ID 和超预算时一个工具都不执行；错误输出不包含工具抛出的私有文本。测试同时通过 `onMessage` 检查保存的消息：取消场景保存 user、assistant 和三个配对的 toolResult，重复 ID/超预算场景只保存 user 消息。

## 4. 工作区工具测试：`packages/tools/test/tools.test.ts`

这一组测试在真实临时目录和真实子进程中验证文件与命令工具：

- `write` 自动创建父目录；`read` 正确处理 `offset`、`limit`、2,000 行截断和超过首行字节限制的错误；
- 无效文本（含 NUL）或已取消的 `write` 不会创建父目录；
- `edit` 对不相交编辑保留 BOM 和混合换行（CRLF/LF）；缺失、重叠、歧义或无变化的编辑不会改动文件且不遗留临时文件；
- 绝对路径、`..`、`file://`、`~/`、目录符号链接、文件符号链接和硬链接都不能读写工作区外内容；
- `bash` 只接受精确授权命令，拒绝 0、负数、超过 60 或 `NaN` 的超时；沙箱内 `HOME`、`DEEPSEEK_API_KEY` 为空，`/root` 不可访问，工作区只读，输出受尾部截断限制且结果中没有 `full_output_path`，非零退出设置 `isError` 和 `exitCode`；
- 超时和取消会终止子进程，即使后台进程仍占用管道；
- `read` 即使只请求前几行，也会拒绝选中范围之外的二进制字节和非法 UTF-8；
- 原子替换不会影响已经打开旧文件的读者，替换后的新打开者看到新内容；
- 并发修改写入或编辑期间的目标文件时，Rill 报 `File changed`，保留独立写入的新内容，并清理临时文件。

沙箱测试使用 `skip: !existsSync("/usr/bin/bwrap")` 条件跳过。

## 5. 测试不能证明什么

- **真实供应商行为。** 所有模型响应都来自脚本化 `fetch`；测试不能证明某个真实供应商的流格式、错误码或用量的实际表现。真实模型验收需要单独配置凭据运行，不要在文档或日志里记录密钥。当前提交的两次脚本化以外实测只使用了 `deepseek/deepseek-flash` 的合成会话，见下一节。
- **其他平台与内核配置。** 工作区工具在非 Linux 上会主动报错；其他 Linux 发行版的内核命名空间策略、Bubblewrap 版本或挂载权限可能不同。会话测试使用本地临时目录和 `proper-lockfile`，不能证明真实多进程竞争、断电或文件系统故障下的行为。
- **所有可能的恶意输入。** 沙箱测试覆盖了环境变量清除、只读挂载、网络隔离参数和输出限制，但不能替代对宿主机安全配置、Bubblewrap 版本或具体内核的审计。并发修改测试也说明检查与 `rename` 之间仍有无法锁住的窗口。
- **提交说明里的历史验收。** 提交 `50b6561` 的说明记录：在 `9c874f5` 上以暂存树 `dbaf1d9` 运行了 `npm run typecheck`、`npm test`（基线 44 个、最终 50 个通过，无跳过）、`bash scripts/check`（288 个链接）、`git diff --check`、`git diff --cached --check` 和 `./rill --help`；用 `strace` 追踪了四次脚本化调用，未访问 Pi profile。两次真实 `deepseek/deepseek-flash` 实测使用合成记录和一次性工作区，在 8192 token 窗口下把回复估算从 5558 降到 461 和 636，每个压缩回合计两次请求（总计 3846 和 4114 token，其中摘要分别 3221 和 3355），重启各用一次请求（651 和 786 token）并找回代码和文件颜色，且没有重新授权工具；每次会话保存了原始记录和一条摘要。提交说明明确没有运行其他真实供应商、线上故障注入、全尺寸上下文压力测试和第六步 Harness 验收；模型切换和失败路径由脚本化 HTTP 验证。本次文档更新在当前提交 `50b6561` 上重新运行了 `npm run typecheck` 和 `npm test`（50 个通过，无跳过），没有发起付费模型请求。
- **事故记录不等于可重复验证。** [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/50b65610b80a03e8586939943010827c4db3356b/postmortem/002-optional-tool-arguments.md) 记录了第一次真实回合失败和修复后的第二次真实回合成功，但原始模型参数没有被保存。现在的回归测试验证的是发往供应商的工具声明和 Rill 的本地校验一致。

测试能检查确定性的程序行为，但不能替代真实工作区里的独立验证。不要仅凭模型回复、页面文字或测试文件名声称测试通过。

版本更新时应检查文档中指向的源文件、函数、命令、测试以及 Mermaid 的行为描述是否仍准确。
