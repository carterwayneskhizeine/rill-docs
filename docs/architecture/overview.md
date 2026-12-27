---
title: 当前架构
---

源码基线：[`a512927`](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a)。

当前仓库只保留独立的 Rill 终端和它依赖的库，旧的 Pi CLI、扩展、记忆存储和实验代码已经在 `303a156` 中移除。入口、包和测试各负责一段职责：

```mermaid
flowchart TD
    A["./rill model ..."] --> B["rill 启动器"]
    B --> C["packages/cli/src/terminal.ts"]
    C --> D["openWorkspace()"]
    C --> E["piAdapter().open()"]
    E --> F["packages/ai/src/pi-model.ts"]
    F --> G["@earendil-works/pi-ai streamSimple"]
    G --> H["模型供应商 API"]
    C --> I["runTurn() packages/agent/src/turn.ts"]
    I --> J["runAgentLoop() packages/agent/src/agent-loop.ts"]
    J --> F
    J --> K["echo 工具与本轮工作区工具"]
    K --> L["packages/tools/src/*"]
    L --> M["/proc/self/fd 路径检查或 Bubblewrap /work"]
    J -->|"text_delta"| N["stdout"]
    J --> I
    I -->|"统计 JSON"| O["stderr"]
    O --> P["退出码 0 / 1 / 2 / 130"]
```

| 路径 | 职责 |
|---|---|
| [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/rill) | Bash 启动器：只接受 `model` 子命令或帮助，然后用 `exec node` 启动 CLI |
| [packages/cli/src/terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/cli/src/terminal.ts) | 解析参数、校验模型与工作区授权、创建 `AbortController`、调用 `runTurn`、输出摘要和退出码 |
| [packages/ai/src/model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/model.ts) | Rill 自己的 `ModelAdapter`、`ModelRequest`、`ModelResult` 和 `TokenUsage` 类型 |
| [packages/ai/src/pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/ai/src/pi-model.ts) | 使用 Pi AI 列出模型；`open()` 校验模型和环境变量中的密钥，并把密钥绑定到本回合的流式函数 |
| [packages/agent/src/types.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/types.ts) | 从 Pi agent-core 适配的类型：`AgentTool`、`AgentToolCall`、`AgentLoopConfig`、`AgentEvent` 等 |
| [packages/agent/src/agent-loop.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/agent-loop.ts) | 从 Pi agent-core 适配的 Agent Loop：流式接收助手消息、校验并执行工具、生成事件和工具结果消息 |
| [packages/agent/src/turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/src/turn.ts) | Rill 的回合策略：`echo` 工具、工作区工具注入、整批检查、调用上限、用量累计、工具结果统计和失败判定 |
| [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/index.ts) | 根据本轮授权组装 `read`、`write`、`edit`、`bash` 工具 |
| [packages/tools/src/workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/workspace.ts) | 通过打开的目录描述符逐级解析相对路径，拒绝链接、硬链接、非普通文件和越界路径；原子写入并回读校验 |
| [packages/tools/src/read.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/read.ts) | 流式选择行，支持 `offset`、`limit` 与截断提示 |
| [packages/tools/src/write.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/write.ts) | 创建或覆盖 UTF-8 文件 |
| [packages/tools/src/edit.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/edit.ts) | 精确替换唯一且不重叠的文本片段，保留 BOM 和原文件换行风格 |
| [packages/tools/src/edit-diff.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/edit-diff.ts) | 匹配、重叠检查、换行归一化与按原换行写回 |
| [packages/tools/src/bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/bash.ts) | 只运行精确授权的命令，在 Bubblewrap 只读工作区中执行并限制输出、超时和取消 |
| [packages/tools/src/truncate.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/truncate.ts) | 文件和命令输出共用的头部/尾部截断工具（2,000 行或 50 KiB） |
| [tests/model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/tests/model.test.ts) | 通过真实启动器和脚本化网络响应验证 CLI、工具循环与权限 |
| [packages/agent/test/agent-loop.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/agent/test/agent-loop.test.ts) | 验证适配后的 Agent Loop 的工具派发、截断和顺序批次取消 |
| [packages/tools/test/tools.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/test/tools.test.ts) | 在真实临时目录和进程中验证文件工具与 Bubblewrap 沙箱 |

## 模块边界与设计取舍

- **Model Adapter 与 Agent Loop 分离。** `pi-model.ts` 只负责选模型、取密钥和调用 Pi AI；它不知道工具的权限和消息历史。Agent Loop 决定何时把工具结果送回模型。`ModelAdapter` 可以替换，而不用改工具代码。
- **密钥绑定到整个回合。** `adapter.open()` 在回合开始时读取所选供应商的 `<PROVIDER>_API_KEY`，并把它闭包在返回的 `stream` 函数里。请求中不能切换到另一个供应商，也不会在缺少某个供应商密钥时回退到另一个供应商的密钥。
- **整批检查先于执行。** `runTurn` 在适配的 Agent Loop 派发工具前，用 `checkBatch` 检查整条助手消息：调用 ID 是否齐全、是否有重复、参数 JSON 是否符合工具 Schema、工具是否本轮启用、是否重复调用相同工具和参数。一个批量中任一调用不可用或格式错误，整批都不会执行。
- **工具顺序执行。** 虽然 Pi agent-core 支持并行工具，当前 Rill 在配置中固定使用 `toolExecution: "sequential"`。文件修改、检查和后续读取按模型给出的顺序发生，便于解释状态和失败原因；某一调用执行失败后，同一批剩余调用标记为 `blocked` 并被跳过。
- **权限由代码执行，不靠提示词。** 工作区路径每次调用重新授权；文件工具通过 Linux 目录描述符逐级解析；Bash 只接受命令行完全相等的已授权命令，并传入 Bubblewrap，在只读挂载和清理环境变量后执行。Bubblewrap 不可用时直接失败，不回退到宿主机。
- **结果必须可验证。** `write` 和 `edit` 在重命名临时文件前检查原文件是否被并发修改，完成后回读校验；回合结束时只要存在 `blocked` 或 `error` 的工具结果，即使模型最后正常 `stop`，回合也按错误处理并返回非零退出码。

## 当前尚未具备的能力

`runTurn` 每次从一条新的 user 消息开始，消息和工具结果只保存在本次进程内。没有会话存储、恢复、上下文压缩或长期记忆；这些属于 Phase 1 的第 4–6 步及后续工作。详见 [开发日志](../journal/phase-1-step-3.md)。
