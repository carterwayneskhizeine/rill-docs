---
title: 什么是 Agent Harness
---

## 从模型到 Agent

模型是根据输入预测输出的能力。Agent Harness 则是运行模型的程序：它决定如何组织请求、处理输出、执行工具、保存状态，以及什么时候继续或停止。

一次模型调用不是完整 Agent。当模型请求调用工具时，Harness 必须校验参数、决定是否允许执行、把结果与调用 ID 配对后送回模型，并判断还要不要继续下一轮。下面这个循环是 Rill 第 1–5 步实现并在第 6 步通过真实模型验收的有界版本：

```mermaid
flowchart TD
    A["用户输入"] --> B["组装消息与可用工具"]
    B --> C["请求模型"]
    C --> D{"模型输出"}
    D -->|"文本回复"| E["结束"]
    D -->|"工具调用"| F["整批校验 ID、参数与权限"]
    F -->|"通过"| G["顺序执行工具"]
    F -->|"拒绝或格式错误"| H["生成配对的错误结果或结束回合"]
    G --> I["将 toolResult 配对写回消息"]
    H --> I
    I --> C
```

当前 Rill 的实现有几个明确边界：

- 每次命令行调用只运行一个回合。默认不读取历史，也不保存会话；传入 `--new-session` 或 `--session ID` 时，Rill 把同一会话的 JSONL 记录放在 `~/.rill/sessions`（可用 `RILL_SESSION_DIR` 指定），并在下一回合恢复其中的历史。
- 系统提示词来自本回合的 `RILL_SYSTEM_PROMPT`，作为第一条 `system` 消息随每次模型请求发送；没有设置时为空字符串。恢复会话时不会复用旧系统提示词。
- 可用工具默认只有 `echo`；工作区工具需要显式授权。恢复会话时不会恢复之前回合的工具授权。
- Rill 使用 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop` 负责流式消息与工具调度，但整批参数校验、工具启用范围、次数上限和失败判定仍由 Rill 的 `runTurn` 决定。
- 文件与 Bash 工具来自 `@earendil-works/pi-coding-agent` 的工具工厂；Rill 通过 operations 注入目录描述符检查、原子写入、精确匹配和 Bubblewrap 沙箱。
- 模型请求前会检查所选模型的上下文预算；保存的会话超限时，Rill 可以用 Pi 的摘要能力压缩更早的回合，保持当前回合完整，并在压缩结果仍放不下或摘要失败时停止。
- 模型请求和工具执行都有次数上限；没有进度却重复调用会被拒绝。压缩摘要调用也计入本回合的模型请求次数和 token 用量。
- 工具失败或参数不合法时，回合最终不算成功，即使模型回复声称成功。
- 历史记录中出现过的工具调用不代表当前授权；模型可以请求本轮没有启用的工具，Rill 会按当前工具表拒绝并返回配对的拒绝结果。模型可能在拒绝前把错误说法流式写到 stdout，最终应以退出码、stderr JSON 和实际文件为准。
- Phase 1 的 [Harness 验收](../engineering/harness-acceptance.md)已经完成，覆盖模型切换、跨重启编码任务、上下文压缩和失败恢复；个人记忆、Skill、MCP 和后台任务还没有完成。

## 常见概念

- **Model Adapter**：屏蔽不同模型供应商 API 差异。Rill 的 `ModelAdapter` 负责列出模型、校验并绑定所选供应商的凭据，再返回调用 `@earendil-works/pi-ai` 的流式函数。
- **Agent Loop**：决定何时再发起模型请求、何时执行工具、何时退出。Rill 把本轮消息、工具和模型流交给 `@earendil-works/pi-agent-core` 的 `runAgentLoop`，同时在自己的 `runTurn` 中施加整批检查、次数限制和取消策略。
- **Tool**：模型可以请求执行的能力。每个工具有 JSON Schema 参数、权限条件和执行函数。Rill 的 `echo` 工具在代码里定义，`read`、`write`、`edit`、`bash` 由 Pi coding-agent 工厂生成后由 Rill 收紧参数和 operations。Rill 先检查整批调用，再按顺序执行。
- **Tool Call 与 Tool Result 配对**：模型返回的每个 `toolCall` 都有 `id`；执行结果必须以相同的 `toolCallId` 写回下一条消息，否则下一轮请求不完整。
- **Turn**：一次用户请求驱动的完整工作单元，从发出提示词开始，到模型给出最终回答或回合被停止为止。
- **Session**：保存同一会话的消息及状态。Rill 使用 `@earendil-works/pi-coding-agent` 的公开 `SessionManager` 发现、写入和重建会话，文件是私有的 JSONL；Rill 自己决定存储目录、跨进程锁、完整性检查以及哪些历史进入下一次请求。
- **Context Engineering**：选择给模型哪些消息、指令和工具描述，并确保它们放得进所选模型的窗口。Rill 每次请求发送当前系统指令、当前用户消息、当前工具声明，以及本轮产生的工具调用与结果。恢复会话时，保存的历史插在当前系统消息与本轮用户消息之间；历史加上当前回合超过输入预算时，Rill 用摘要替换更早的完整回合，保留近期历史和当前回合。之前的工具调用 ID 不参与本回合的预算和拒绝检查。
- **Durability**：进程中断后能否恢复工作，避免重复执行有副作用的操作。Rill 保存已经记录结果的会话，包括失败或取消回合中已经成功执行的工具调用与配对结果；恢复时不会重放这些调用，但也不保证文件仍保持当时的状态。遇到没有回合结果记录的未完成回合时 Rill 会拒绝继续，因为其中的工具可能已经改变工作区。

继续阅读：[当前架构](../architecture/overview.md)、[Phase 1 Harness 验收](../engineering/harness-acceptance.md) 和 [工具循环导读](../walkthrough/tool-loop.md)。
