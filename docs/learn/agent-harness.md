---
title: 什么是 Agent Harness
---

## 从模型到 Agent

模型是根据输入预测输出的能力。Agent Harness 则是运行模型的程序：它决定如何组织请求、处理输出、执行工具、保存状态，以及什么时候继续或停止。

一次模型调用不是完整 Agent。当模型请求调用工具时，Harness 必须校验参数、决定是否允许执行、把结果与调用 ID 配对后送回模型，并判断还要不要继续下一轮。下面这个循环是 Rill 的工具循环；Phase 2 的交互终端、共享工作区授权、项目指令与 Skills、本地 MCP 工具、模型密钥与思考档位继续使用同一个循环；第五步进行中的实验性 `history` 工具也只是该循环里的可选工具：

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

- 每次命令行调用只运行一个回合。`rill model` 默认不读取历史，也不保存会话；传入 `--new-session` 或 `--session ID` 时，Rill 把同一会话的 JSONL 记录放在 `~/.rill/sessions`（可用 `RILL_SESSION_DIR` 指定），并在下一回合恢复其中的历史。`rill chat` 在同一个终端里连续运行回合，自动按工作区保存和恢复会话；两个客户端都通过共享的 `executeTurn()` 进入同一套回合和会话规则。
- 每个系统提示词先写入 Rill 的固定身份和当前模型 ID；设置 `RILL_SYSTEM_PROMPT` 时作为 `Additional instructions:` 追加，传入工作区时写明真实路径和只读/读写权限，传入 `--trust-project` 时把工作区的 `AGENTS.md`（缺失时 `CLAUDE.md`）放入提示词；发现 Skills 时加入名称、描述和来源的目录，用户选中或模型调用 `skill` 时才加载有界正文。因此没有附加说明和资源时系统内容也不是空字符串。恢复会话不会复用旧系统提示词、旧项目指令或旧 Skill 正文，之前回合的 `skill` 工具结果在模型投影中只保留省略提示。
- 可用工具默认只有 `echo`；工作区工具需要显式授权，Skill 被发现时增加 `skill` 工具，启动时传 `--mcp-config FILE` 才连接本地 MCP 服务器并把允许的工具加入本轮。`rill chat` 的工作区授权来自启动参数，作用于整个进程，恢复会话时不会恢复之前回合的工具授权或 MCP 授权。
- Rill 使用 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop` 负责流式消息与工具调度，但整批参数校验、工具启用范围、可选调用上限和失败判定仍由 Rill 的 `runTurn` 决定；`runTurn` 把文本、思考、工具状态与参数/输出/diff、用量和压缩进度作为统一事件交给两个客户端。共享入口 `executeTurn()` 还负责加载项目资源、连接本轮 MCP 并发出 `mcp`、`start`、`finish`、`rejected` 事件。
- 文件与 Bash 工具来自 `@earendil-works/pi-coding-agent` 的工具工厂；Rill 通过 operations 注入目录描述符检查、原子写入、精确匹配和 Bubblewrap 沙箱。项目指令和 Skill 文件由 `resources.ts` 使用固定根描述符和逐段 `O_NOFOLLOW` 读取，拒绝链接、硬链接和非普通文件。MCP 协议和进程生命周期来自 `@earendil-works/pi-mcp`，Rill 只暴露显式 `allowedTools` 并限制发现、Schema、参数、输出和超时。交互终端使用 `@earendil-works/pi-tui` 的公开组件渲染，不启动 Pi CLI。
- 模型请求前会检查所选模型的上下文预算；保存的会话超限时，Rill 可以用 Pi 的摘要能力压缩更早的回合，保持当前回合完整，并在压缩结果仍放不下或摘要失败时停止。当前项目指令、Skill 目录、选中 Skill 正文和 MCP 工具声明都计入预算；旧 Skill 正文不进入摘要请求。交互终端的页脚和 `/status` 使用同一个预算和估算函数显示剩余比例，页脚显示输入预算百分比，`/status` 分开列出窗口和输入预算。
- 模型请求和工具执行默认不设固定次数上限；只有显式设置正整数 `RILL_MAX_CALLS` 时才限制整回合模型请求数与调用 ID 总数，非法值会在联系模型前报错。没有进度却重复调用仍会被拒绝。压缩摘要调用也计入本回合的模型请求次数和 token 用量；实验性 `history` 工具自己的 4 次限制独立于回合上限。
- 工具失败或参数不合法时，回合最终不算成功，即使模型回复声称成功。MCP 调用在超时、断线、取消或协议错误后可能已经产生副作用，Rill 返回 `Outcome unknown`、结束回合并且不自动重试；恢复会话也不会重放旧调用。
- 历史记录中出现过的工具调用不代表当前授权；模型可以请求本轮没有启用的工具，Rill 会按当前工具表拒绝并返回配对的拒绝结果。模型可能在拒绝前把错误说法流式写到 stdout，最终应以退出码、stderr JSON、工具行和实际文件为准。
- 正常结束的回合之后，交互终端可以再用同一个模型发一次受限的“建议下一条消息”请求：只读近期用户和助手文本，不带工具、系统提示、项目指令或 Skill 正文，结果只填入编辑器，不自动发送也不保存。它不属于回合循环，失败或超时会静默忽略。
- Phase 1 的 [Harness 验收](../engineering/harness-acceptance.md)已经完成，覆盖模型切换、跨重启编码任务、上下文压缩和失败恢复；Phase 2 的交互终端与建议、项目指令与 Skills、本地 MCP 工具已经完成，见 [第三步日志](../journal/phase-2-step-3.md) 和 [第四步日志](../journal/phase-2-step-4.md)；终端布局、模型密钥管理、思考档位和身份提示词见 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)。Phase 3 第一步的 [前台保存任务](../walkthrough/saved-tasks.md) 使用 Pi Durable 管理生命周期、用 Linux `flock` 保证单写者，并在崩溃后重新读取文件证据恢复，见 [Phase 3 第一步日志](../journal/phase-3-step-1.md)。第五步的 Harness 效率仍在进行，当前包含需 `RILL_HISTORY=1` 且已有摘要才启用的实验性 `history` 工具和发布任务比较，见 [第五步日志](../journal/phase-2-step-5.md)；个人记忆、后台任务和其他客户端还没有完成。

## 常见概念

- **Model Adapter**：屏蔽不同模型供应商 API 差异。Rill 的 `ModelAdapter` 负责列出模型、校验并绑定所选供应商的本地或环境密钥与推理档位，再返回调用 `@earendil-works/pi-ai` 的流式函数。
- **Agent Loop**：决定何时再发起模型请求、何时执行工具、何时退出。Rill 把本轮消息、工具和模型流交给 `@earendil-works/pi-agent-core` 的 `runAgentLoop`，同时在自己的 `runTurn` 中施加整批检查、可选调用限制和取消策略。
- **Tool**：模型可以请求执行的能力。每个工具有 JSON Schema 参数、权限条件和执行函数。Rill 的 `echo` 工具在代码里定义，`read`、`write`、`edit`、`bash` 由 Pi coding-agent 工厂生成后由 Rill 收紧参数和 operations。Rill 先检查整批调用，再按顺序执行。
- **Tool Call 与 Tool Result 配对**：模型返回的每个 `toolCall` 都有 `id`；执行结果必须以相同的 `toolCallId` 写回下一条消息，否则下一轮请求不完整。
- **Turn**：一次用户请求驱动的完整工作单元，从发出提示词开始，到模型给出最终回答或回合被停止为止。
- **Session**：保存同一会话的消息及状态。Rill 使用 `@earendil-works/pi-coding-agent` 的公开 `SessionManager` 发现、写入和重建会话，文件是私有的 JSONL；Rill 自己决定存储目录、跨进程锁、完整性检查以及哪些历史进入下一次请求。
- **Context Engineering**：选择给模型哪些消息、指令和工具描述，并确保它们放得进所选模型的窗口。Rill 每次请求发送当前系统指令（含 Rill 身份、模型 ID，可能含附加说明、工作区说明、项目指令、Skill 目录和选中的 Skill 正文）、当前用户消息、当前工具声明（工作区、`skill` 和 MCP），以及本轮产生的工具调用与结果。恢复会话时，保存的历史插在当前系统消息与本轮用户消息之间，旧 Skill 结果只留省略提示；历史加上当前回合超过输入预算时，Rill 用摘要替换更早的完整回合，保留近期历史和当前回合。之前的工具调用 ID 不参与本回合的预算和拒绝检查。
- **Project Instructions 与 Skill**：项目指令是工作区根目录的持久规则，Skill 是按需加载的可复用流程包。Rill 只有在 `--trust-project` 时才读取工作区 `.agents/skills` 和 `AGENTS.md`，另外发现 `RILL_SKILLS_DIRS` 与 `~/.agents/skills` 的 Skills，但只把目录元数据放进提示词；正文和附件由 `skill` 工具按回合有界读取，不能授予权限。详见 [项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)。
- **MCP**：Model Context Protocol 让模型通过外部服务器访问工具。Rill 只支持显式配置的单个本地 stdio 服务器，每个回合启动进程、按 `allowedTools` 过滤工具并在回合后关闭；服务器是工作区沙箱之外的受信任进程，配置、Schema、参数、输出和超时都由 Rill 收紧。详见 [本地 MCP 工具](../walkthrough/mcp-tools.md)。
- **Durability**：进程中断后能否恢复工作，避免重复执行有副作用的操作。Rill 保存已经记录结果的会话，包括失败或取消回合中已经成功执行的工具调用与配对结果；恢复时不会重放这些调用，但也不保证文件仍保持当时的状态。遇到没有回合结果记录的未完成回合时 Rill 会拒绝继续，因为其中的工具可能已经改变工作区。MCP 结果未知时也不会自动重试，必须先检查副作用。

继续阅读：[当前架构](../architecture/overview.md)、[Phase 1 Harness 验收](../engineering/harness-acceptance.md)、[工具循环导读](../walkthrough/tool-loop.md)、[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md) 和 [本地 MCP 工具](../walkthrough/mcp-tools.md)。
