---
title: 如何验证当前实现
---

源码基线：[`a512927`](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a)。

在 Rill 仓库执行：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

`npm test` 运行四组测试：

```text
tests/model.test.ts
packages/agent/test/agent-loop.test.ts
packages/tools/test/tools.test.ts
```

2026-12-27 在 Linux、Node 26.15.1、存在 `/usr/bin/bwrap` 的环境中，`npm run typecheck` 通过，`npm test` 运行 28 个测试，全部通过，没有跳过。没有 Bubblewrap 的环境会自动跳过依赖沙箱的测试；测试仍然会运行，但无法证明 `bash` 沙箱在该环境可用。

## 1. 终端集成测试：`tests/model.test.ts`

这一组测试用独立子进程运行真实的 [./rill](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/rill) 启动器：

- 在临时目录创建假的 `HOME` 和 `PATH`，只放入 Node 链接，避免找到真实的 Pi 或系统工具；
- 通过 `NODE_OPTIONS=--import=.../tests/model-fetch.ts` 注入脚本化 `fetch`，不访问网络；
- 设置 `DEEPSEEK_API_KEY` 和 `OPENCODE_GO_API_KEY` 为测试假值，最后断言 stdout/stderr 不包含密钥、私有提示词或工作区内容；
- 在需要工作区的场景中创建 `work` 目录并传入 `--workspace`。

覆盖场景：

| 场景 | 断言内容 |
|---|---|
| 纯文本回复的两个供应商 | 文本流、用量、`modelCalls: 1`、`reason: "stop"`，且不依赖 Pi CLI 或记忆存储 |
| Ctrl+C 取消 | 收到首个文本增量后发 SIGINT，输出保留首段，退出码 130，`reason: "aborted"` |
| provider 错误 | 401 响应包含假密钥和提示词，但 stderr 中只能看到通用错误，退出码 1 |
| 缺少 DeepSeek 密钥 | 不会回退到另一个供应商的密钥，输出 `Set DEEPSEEK_API_KEY` |
| `echo` 工具循环 | 第二轮请求带配对的工具结果，`modelCalls: 2`、`toolCalls: 1`、用量累计 |
| `repeat`、`limit`、`truncated`、`invalid`、`interrupt` | 在启动另一个工具前停止，`reason: "error"`，并检查错误诊断 |
| 截断消息中的完整 write 参数 | `stopReason: "length"` 时即使 JSON 看起来完整也不执行写入 |
| 工作区完整链路 | `write → read → edit → read → bash`，最后检查真实文件是 `green`，`toolResults` 最后一项是 `bash` 且 `exitCode: 0` |
| `denied`、`traversal`、`malformed`、`failed` | 返回配对错误、不产生成功写入、状态为 `blocked`/`error`，`failed` 中 `exitCode: 7`，后续调用 `blocked` |
| 缺少工作区的写/命令授权 | 在联系模型前以退出码 2 拒绝 |

`tests/model-fetch.ts` 不仅返回脚本化响应，还会检查请求本身：供应商认证头、OpenCode 的 `x-opencode-session` 头、首条用户消息内容，以及下一轮 `tool` 消息的 `tool_call_id`、工具名和结果内容是否与脚本一致。这样如果参数配对或消息顺序出 bug，测试会在 fake fetch 中就失败。

## 2. Agent Loop 测试：`packages/agent/test/agent-loop.test.ts`

这一组测试从 Pi 的对应测试适配，直接使用 `agentLoop` 和自定义的 `StreamFn`，不经过真实模型：

- 工具调用会被执行，生成带 `toolCallId` 的工具结果，`afterToolCall` 可以覆盖工具结果中的 `usage`；
- `stopReason: "length"` 的助手消息不会执行其中的工具调用，而是让模型有机会重发完整调用；
- 顺序批次执行到一半时取消：第一个工具被执行并报错，批次中剩余调用不会执行，但每个调用都会得到 `Operation aborted` 的结果消息和对应的 `tool_execution_start`/`tool_execution_end` 事件。

## 3. 工作区工具测试：`packages/tools/test/tools.test.ts`

这一组测试在真实临时目录和真实子进程中验证文件与命令工具：

- `write` 自动创建父目录；`read` 正确处理 `offset`、`limit`、2,000 行截断和超过首行字节限制的错误；
- 无效文本（含 NUL）或已取消的 `write` 不会创建父目录；
- `edit` 对不相交编辑保留 BOM 和混合换行（CRLF/LF）；缺失、重叠、歧义或无变化的编辑不会改动文件且不遗留临时文件；
- 绝对路径、`..`、目录符号链接、文件符号链接和硬链接都不能读写工作区外内容；
- `bash` 只接受精确授权命令；沙箱内 `HOME`、`DEEPSEEK_API_KEY` 为空，`/root` 不可访问，工作区只读，输出受尾部截断限制，非零退出设置 `isError` 和 `exitCode`；
- 超时和取消会终止子进程，即使后台进程仍占用管道。

沙箱测试使用 `skip: !existsSync("/usr/bin/bwrap")` 条件跳过。

## 4. 测试不能证明什么

- **真实供应商行为。** 所有模型响应都来自脚本化 `fetch`；测试不能证明某个真实供应商的流格式、错误码或用量统计都与模拟一致。真实模型验收需要单独配置凭据运行，不要在文档或日志里记录密钥。
- **其他平台与内核配置。** 工作区工具在非 Linux 上会主动报错；其他 Linux 发行版的内核命名空间策略、Bubblewrap 版本或挂载权限可能不同。
- **所有可能的恶意输入。** 沙箱测试覆盖了环境变量清除、只读挂载、网络隔离参数和输出限制，但不能替代对宿主机安全配置、Bubblewrap 版本或具体内核的审计。
- **提交说明里的历史验收。** 提交 `a512927` 的说明记录了作者在那台机器上用真实 DeepSeek 模型完成过一次编辑与 `grep` 检查，并注明其他供应商和故障注入没有运行；本次文档更新只重新运行了 `npm run typecheck` 与 `npm test`，没有发起付费模型请求。

测试能检查确定性的程序行为，但不能替代真实工作区里的独立验证。不要仅凭模型回复、页面文字或测试文件名声称测试通过。

版本更新时应检查文档中指向的源文件、函数、命令、测试以及 Mermaid 的行为描述是否仍准确。
