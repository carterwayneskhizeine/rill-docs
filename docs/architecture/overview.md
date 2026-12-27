---
title: 当前架构
---

源码基线：[`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/tree/23b6c69b0e853c29d20278d4e88ccbc48d747e40)。

当前仓库只保留独立的 Rill 终端和它依赖的库，旧的 Pi CLI、扩展、记忆存储和实验代码已经在 `303a156` 中移除。`package.json` 的运行时依赖只有 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-schema`；入口、包和测试各自负责一段职责：

```mermaid
flowchart TD
    A["./rill model ..."] --> B["rill 启动器"]
    B --> C["packages/cli/src/terminal.ts"]
    C --> D["openWorkspace() packages/tools/src/workspace.ts"]
    C --> E["piAdapter().open() packages/ai/src/pi-model.ts"]
    E --> F["@earendil-works/pi-ai streamSimple"]
    F --> G["模型供应商 API"]
    C --> H["workspaceTools() packages/tools/src/index.ts"]
    H --> I["files.ts: Pi coding-agent 文件工厂 + Rill operations"]
    H --> J["bash.ts: Pi coding-agent Bash 工厂 + Bubblewrap"]
    C --> K["runTurn() packages/agent/src/turn.ts"]
    K --> L["runAgentLoop() @earendil-works/pi-agent-core"]
    L --> F
    L --> M["echo + 本轮工作区工具"]
    I --> N["/proc/self/fd 逐段路径解析与原子写入"]
    J --> O["/usr/bin/bwrap 只读 /work"]
    L -->|"text_delta"| P["stdout"]
    L --> K
    K -->|"统计 JSON"| Q["stderr"]
    Q --> R["退出码 0 / 1 / 2 / 130"]
```

| 路径 | 职责 |
|---|---|
| [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/rill) | Bash 启动器：只接受 `model` 子命令或帮助，然后用 `exec node` 启动 CLI |
| [packages/cli/src/terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/cli/src/terminal.ts) | 解析参数、校验模型与工作区授权、读取 `RILL_SYSTEM_PROMPT`、创建 `AbortController`、调用 `runTurn`、输出摘要和退出码 |
| [packages/ai/src/model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/ai/src/model.ts) | Rill 自己的 `ModelAdapter`、`ModelRequest`、`ModelResult` 和 `TokenUsage` 类型，引用 Pi AI 的 `TranscriptContext` 与流类型 |
| [packages/ai/src/pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/ai/src/pi-model.ts) | 使用 Pi AI 列出模型；`open()` 校验模型和环境变量中的密钥，并把密钥绑定到本回合的流式函数 |
| [packages/agent/src/turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/agent/src/turn.ts) | Rill 的回合策略：系统消息、`echo` 工具、工作区工具注入、整批检查、调用上限、用量累计、结果过滤与脱敏、失败判定 |
| [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/index.ts) | 根据本轮授权从 `files.ts` 和 `bash.ts` 选取 `read`、`write`、`edit`、`bash` 工具 |
| [packages/tools/src/files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/files.ts) | 调用 Pi coding-agent 的 `createReadTool`、`createWriteTool`、`createEditTool`，通过 operations 接入 Rill 的路径、读取、写入和精确匹配检查 |
| [packages/tools/src/workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/workspace.ts) | 通过打开的目录描述符逐级解析相对路径，拒绝链接、硬链接、非普通文件和越界路径；原子写入、并发修改检查和回读校验 |
| [packages/tools/src/bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/bash.ts) | 调用 Pi coding-agent 的 `createBashTool`，通过 operations 只运行精确授权命令，并在只读 Bubblewrap 中执行、限制输出、超时和取消 |
| [packages/tools/LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/LICENSE)、[packages/agent/LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/agent/LICENSE) | 保留适配测试与 Pi 上游代码的 MIT 许可说明 |
| [tests/model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/tests/model.test.ts) | 通过真实启动器和脚本化网络响应验证 CLI、供应商适配、工具循环与权限 |
| [packages/agent/test/agent-loop.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/agent/test/agent-loop.test.ts) | 使用 `@earendil-works/pi-agent-core` 的公开 `agentLoop` 测试工具派发、截断与顺序批次取消，并验证 Rill 的整批停止规则 |
| [packages/tools/test/tools.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/test/tools.test.ts) | 在真实临时目录和进程中验证文件工具、并发修改检查与 Bubblewrap 沙箱 |
| [postmortem/002-optional-tool-arguments.md](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/postmortem/002-optional-tool-arguments.md) | 记录 Pi 严格采样把可选参数变成必填 `null` 的事故与验证 |

## 模块边界与设计取舍

- **Rill 拥有策略，npm 包提供机制。** Rill 决定模型、系统提示词、项目规则、工具集合、权限、保留哪些消息、存储位置以及回合何时成功或失败。模型访问使用 `pi-ai`，Agent Loop 使用 `pi-agent-core` 的 `runAgentLoop`，文件与 Bash 工具使用 `pi-coding-agent` 的工厂和 `pi-schema` 的参数 Schema。Rill 不启动 Pi CLI，不加载 `~/.pi` 的个人配置、扩展或记忆。
- **Model Adapter 与 Agent Loop 分离。** `pi-model.ts` 只负责选模型、取密钥和调用 Pi AI；它不知道工具的权限和消息历史。Agent Loop 决定何时把工具结果送回模型。`ModelAdapter` 可以替换，而不用改工具代码。
- **系统指令由 Rill 提供并随每轮请求保留。** `terminal.ts` 读取 `RILL_SYSTEM_PROMPT` 并传给 `runTurn`；`runTurn` 把空或非空的系统内容作为第一条 `system` 消息交给 `runAgentLoop`。适配器测试检查这个系统消息、历史消息和工具声明一起进入 `TranscriptContext`。提示词本身不授予工具权限。
- **密钥绑定到整个回合。** `adapter.open()` 在回合开始时读取所选供应商的 `<PROVIDER>_API_KEY`，并把它闭包在返回的 `stream` 函数里。请求中不能切换到另一个供应商，也不会在缺少某个供应商密钥时回退到另一个供应商的密钥。
- **整批检查先于执行。** `runTurn` 在 `runAgentLoop` 派发工具前，用 `checkBatch` 检查整条助手消息：调用 ID 是否齐全、是否有重复、参数 JSON 是否符合工具 Schema、工具是否本轮启用、是否重复调用相同工具和参数。一个批量中任一调用不可用或格式错误，整批都不会执行。
- **过滤内部消息并脱敏校验错误。** `pi-coding-agent` 会声明一些只供 CLI 使用的消息类型；`runTurn` 的 `convertToLlm` 只允许 `system`、`user`、`assistant`、`toolResult` 进入模型请求。Pi 可能在 `beforeToolCall` 之前就因 Schema 失败并把原始参数写进错误文本，所以 Rill 按 `toolCallId` 记录自己的拒绝原因，在发送 `toolResult` 时替换为 Rill 的固定拒绝说明。
- **工具顺序执行。** Rill 在配置中固定使用 `toolExecution: "sequential"`。文件修改、检查和后续读取按模型给出的顺序发生，便于解释状态和失败原因；某一调用执行失败后，同一批剩余调用标记为 `blocked` 并被跳过。取消时 `finishTurn` 让 Pi 先为批次中每个调用补齐配对结果，再结束循环。
- **权限由代码执行，不靠提示词。** 工作区路径每次调用重新授权；Rill 在把路径交给 Pi 之前先用目录描述符逐段解析，并在 operations 内只操作已检查的文件句柄。Pi 的 `edit` 允许模糊匹配、Bash 默认会把超长输出写入宿主机临时文件，所以 Rill 在 Pi 计算差异前要求唯一字面匹配，并在传给 Pi 的输出处理器之前只保留受限的尾部输出。
- **结果必须可验证。** `write` 和 `edit` 在重命名临时文件前检查原文件是否被并发修改（编辑会比较原文，写入会比较 inode 和 `ctimeNs`），完成后回读校验；这不能锁住最后一个检查到 `rename` 之间的另一个进程，但能发现执行期间的并发替换。回合结束时只要存在 `blocked` 或 `error` 的工具结果，即使模型最后正常 `stop`，回合也按错误处理并返回非零退出码。
- **可选参数保持可选。** Pi 的严格采样（strict sampling）会把 `read` 的 `offset`、`limit` 和 `bash` 的 `timeout` 变成请求中必填且接受 `null` 的字段，与 Rill 对省略字段的校验不一致。Rill 在两个工具上设置 `constrainedSampling: false`，并保留本地严格校验；`tests/model-fetch.ts` 会检查发出请求的 `required` 列表，防止回归。详见 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/postmortem/002-optional-tool-arguments.md)。
- **公开接口不足时使用最小适配层。** 复制源码已删除；只有当公开 API 缺少必须保留的安全行为时，才在 Rill 中保留薄包装，并记录原因。比如 `packages/tools/src/files.ts` 中的 `queueRoot()` 用一个位于非目录下的虚拟路径作为 Pi 变更队列的键，防止 Pi 在解析队列键时跟随工作区里的用户软链接；实际 I/O 仍只使用 `withFile` 固定住的描述符。

## 当前尚未具备的能力

`runTurn` 每次从一条新的 user 消息开始，消息和工具结果只保存在本次进程内。没有会话存储、恢复、上下文压缩或长期记忆；这些属于 Phase 1 的第 4–6 步及后续工作。详见 [开发日志](../journal/phase-1-step-3.md) 与 [npm 包迁移记录](../journal/phase-1-npm-packages.md)。
