---
title: 如何验证当前实现
---

源码基线：[`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/tree/23b6c69b0e853c29d20278d4e88ccbc48d747e40)。

在 Rill 仓库执行：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

`npm test` 运行三组测试文件：

```text
tests/model.test.ts
packages/agent/test/agent-loop.test.ts
packages/tools/test/tools.test.ts
```

2026-12-27 在 Linux、Node 26.15.1、存在 `/usr/bin/bwrap` 的环境中，`npm run typecheck` 通过，`npm test` 运行 40 个测试，全部通过，没有跳过。没有 Bubblewrap 的环境会自动跳过依赖沙箱的测试；测试仍然会运行，但无法证明 `bash` 沙箱在该环境可用。

## 1. 终端与适配器测试：`tests/model.test.ts`

这一组测试用独立子进程运行真实的 [./rill](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/rill) 启动器：

- 在临时目录创建假的 `HOME` 和 `PATH`，只放入 Node 链接，避免找到真实的 Pi 或系统工具；
- 通过 `NODE_OPTIONS=--import=.../tests/model-fetch.ts` 注入脚本化 `fetch`，不访问网络；
- 设置 `DEEPSEEK_API_KEY` 和 `OPENCODE_GO_API_KEY` 为测试假值，最后断言 stdout/stderr 不包含密钥、私有提示词、系统提示或工作区内容；
- 用 `RILL_SYSTEM_PROMPT` 为 `echo` 场景注入合成系统指令，并在 fake fetch 中检查每次请求的第一条消息都是该系统消息；
- 在需要工作区的场景中创建 `work` 目录并传入 `--workspace`。

覆盖场景：

| 场景 | 断言内容 |
|---|---|
| 适配器边界（进程内） | `open()` 绑定打开时的密钥；调用方传入的系统提示词、两条历史消息和工具声明都进入发往供应商的请求体；即使之后环境变量被改写，Authorization 仍是打开时的密钥 |
| 纯文本回复的两个供应商 | 文本流、用量、`modelCalls: 1`、`reason: "stop"`，且不依赖 Pi CLI 或记忆存储 |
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
- 在 `workspace` 场景检查 `read` 的 `parameters.required` 只有 `path`、`bash` 只有 `command`。这是事故 002 的回归检查：如果把 `constrainedSampling` 恢复成 Pi 默认值，可选数值参数会重新变成必填 `null`，这个测试就会失败。

这样如果参数配对、消息顺序或请求 Schema 出 bug，测试会在 fake fetch 中就失败。

## 2. Agent Loop 测试：`packages/agent/test/agent-loop.test.ts`

这一组测试直接导入 `@earendil-works/pi-agent-core` 的公开 `agentLoop` 和 Rill 的 `runTurn`，不经过真实模型：

- 前三个测试适配自 Pi 的对应测试（保留 [MIT 许可](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/agent/LICENSE)）：工具调用会被执行、生成带 `toolCallId` 的工具结果、`afterToolCall` 可以覆盖工具结果中的 `usage`；`stopReason: "length"` 的助手消息不会执行其中的工具调用，而是让模型有机会重发完整调用；顺序批次执行到一半时取消，第一个工具被执行并报错，批次中剩余调用不会执行，但每个调用都会得到 `Operation aborted` 的结果消息和对应的 `tool_execution_start`/`tool_execution_end` 事件。
- 最后一组参数化测试使用真实 `runTurn`，分别模拟取消、重复 ID 和超过预算：都只发起一次模型请求；取消时只执行第一个工具，其余调用得到 `blocked`；重复 ID 和超预算时一个工具都不执行；错误输出不包含工具抛出的私有文本。

## 3. 工作区工具测试：`packages/tools/test/tools.test.ts`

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

## 4. 测试不能证明什么

- **真实供应商行为。** 所有模型响应都来自脚本化 `fetch`；测试不能证明某个真实供应商的流格式、错误码或用量的实际表现。真实模型验收需要单独配置凭据运行，不要在文档或日志里记录密钥。
- **其他平台与内核配置。** 工作区工具在非 Linux 上会主动报错；其他 Linux 发行版的内核命名空间策略、Bubblewrap 版本或挂载权限可能不同。
- **所有可能的恶意输入。** 沙箱测试覆盖了环境变量清除、只读挂载、网络隔离参数和输出限制，但不能替代对宿主机安全配置、Bubblewrap 版本或具体内核的审计。并发修改测试也说明检查与 `rename` 之间仍有无法锁住的窗口。
- **提交说明里的历史验收。** 提交 `23b6c69` 的说明记录了作者完成的验证：`npm run typecheck`、`npm test`（40 个通过，无跳过）、`bash scripts/check`、`git diff --cached --check`、`./rill --help` 和 `./rill model --list`；一次带脚本化工作区回合的 `strace` 显示没有访问 Pi profile；第二次真实 DeepSeek Flash 回合通过写入、读取、编辑和 Bash，并由独立字节比较确认文件。提交说明注明没有运行其他真实供应商、真实中断测试或其他平台。本次文档更新在当前提交上重新运行了 `npm run typecheck` 和 `npm test`（40 个通过，无跳过），没有发起付费模型请求。
- **事故记录不等于可重复验证。** [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/postmortem/002-optional-tool-arguments.md) 记录了第一次真实回合失败和修复后的第二次真实回合成功，但原始模型参数没有被保存。现在的回归测试验证的是发往供应商的工具声明和 Rill 的本地校验一致。

测试能检查确定性的程序行为，但不能替代真实工作区里的独立验证。不要仅凭模型回复、页面文字或测试文件名声称测试通过。

版本更新时应检查文档中指向的源文件、函数、命令、测试以及 Mermaid 的行为描述是否仍准确。
