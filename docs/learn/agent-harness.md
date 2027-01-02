---
title: 什么是 Agent Harness
---

源码基线：[`555cfe1`](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c)。

## 从模型到 Agent

模型是根据输入预测输出的能力。Agent Harness 则是运行模型的程序：它决定如何组织请求、处理输出、执行工具、保存状态，以及什么时候继续、停止或等待用户重新授权。

一次模型调用不是完整 Agent。当模型请求调用工具时，Harness 必须校验参数、决定是否允许执行、把结果与调用 ID 配对后送回模型，并判断要不要继续下一轮。Rill 当前把“调度和持久化”交给 Pi Durable，自己保留权限、资源、预算、证据和终端策略：

```mermaid
flowchart TD
    U["用户输入（命令行 / 聊天 / 任务命令）"] --> RT["本地运行时或内存 Harness"]
    RT --> C["conversation.ts：授权、模型、资源、MCP、工具表"]
    C --> D["Pi Durable：提交、生成、工具、压缩任务"]
    D --> M["模型供应商"]
    M -->|"文本回复"| E["提交结果，事件送回客户端"]
    M -->|"工具调用"| B["Rill 钩子：整批检查 ID、参数、权限、重复、上限"]
    B -->|"通过"| T["顺序执行工具并记录证据"]
    B -->|"拒绝或格式错误"| H["阻止整批，生成配对错误结果"]
    T --> P["配对 toolResult 并保存"]
    H --> P
    P --> M
```

当前 Rill 的实现有几个明确边界：

- **一个本地运行时，多个客户端。** 保存对话、`rill chat`、`rill task` 和后台 worker 通过 `~/.rill/runtime.sock` 使用同一个常驻 Linux 进程和一个可写 Pi Durable `Harness`，数据库是 `~/.rill/runtime.sqlite`。不带会话参数的 `rill model` 在客户端内存里用同一个对话适配器运行，不保存记录。见[会话保存与恢复](../walkthrough/saved-sessions.md)。
- **模型循环由 Durable 调度。** Durable 负责原生生成、工具、压缩任务，顺序派发工具、配对结果、保存消息和提交、处理等待与取消。Rill 在每回合安装临时 extension，用 `GenerationTask`、`ToolTask`、`CompactionTask` 钩子施加整批检查、调用上限、失败停止、当前回合压缩保护和事件；工具通过 `defineTool()` 注册为 `replay: "unsafe"`。见[工具循环如何工作](../walkthrough/tool-loop.md)。
- **Rill 拥有提示词、资源和权限。** 每个系统提示词先写入固定身份、简短介绍规则和仅被询问时的当前模型 ID；非空 `RILL_SYSTEM_PROMPT` 作为 `Additional instructions:`；工作区时写明真实路径与读写权限；`--trust-project` 时读取 `AGENTS.md`（或 `CLAUDE.md`）和 Skill 目录；Skill 正文按需加载或由用户选中。项目指令和 Skill 不能授予工具权限。历史投影中之前回合成功的 `skill` 结果只保留省略提示，输出长度截断的未执行 `toolCall` 片段被移除。
- **全局入口和权限模式约束工具。** 链接到 PATH 的 `rill` 不带子命令时以当前目录作为工作区启动聊天；聊天默认为只读，`--permissions` 或 `/permissions` 在 Ask for approval、Approve for me、Full Access 和 Read Only 之间切换，旧 `--allow-write` / `--allow-bash` / `--allow-all` 保留兼容语义。权限检查在代码中执行，项目指令、模型文本和审批提示都不能改变模式。见[权限模式与审批](../walkthrough/permissions.md)。
- **工具按当前授权组合。** 默认只有 `echo`；工作区工具需要显式授权；发现 Skill 时加入 `skill`；实验性 `history` 需要 `RILL_HISTORY=1` 且会话已有摘要；`--mcp-config` 才连接本地 MCP 服务器；保存对话回合加入 `delegate` 以启动后台任务，会话曾创建任务后还加入 `task_status` 读取当前进度。历史中出现的工具调用不构成当前授权。
- **文件和命令由代码隔离。** `read`、`write`、`edit`、`bash` 来自 Pi coding-agent 工厂，但 Rill 通过目录描述符逐段 `O_NOFOLLOW` 解析路径、原子替换和并发修改检查、唯一字面匹配来约束文件工具。Bash 没有进程级沙箱：精确授权的命令和权限模式授予的 Bash 都直接在宿主机执行，工作区目录描述符只决定起始目录，命令继承 `process.env` 并可见宿主机文件系统和网络，因此能改写工作区之外的文件。MCP 协议来自 Pi MCP，但 Rill 只允许显式 `allowedTools` 并限制 Schema、参数、输出和超时；MCP 进程以服务账号运行在工作区文件工具之外，Read Only 拒绝其调用，需要审批的模式按调用弹出对话框。见[工作区工具与权限隔离](../walkthrough/workspace-tools.md) 和[本地 MCP 工具](../walkthrough/mcp-tools.md)。
- **上下文预算在每次请求前检查。** Rill 用模型窗口、`RILL_CONTEXT_WINDOW`、系统提示词、工具声明、历史和当前回合估算输入；超限时由 Durable 做原生压缩，Rill 保护当前回合、用同一投影报告压缩前后估算，并让 `SummaryUsage` 在重开会话后恢复摘要调用统计。摘要请求无工具，不包含当前项目指令、选中 Skill 正文或旧 Skill 结果。见[上下文预算与压缩](../walkthrough/context-compaction.md)。
- **调用上限可选。** 默认没有固定模型或工具调用次数上限；设置正整数 `RILL_MAX_CALLS` 才限制整回合模型请求数与请求的工具数，摘要也计入。实验性 `history` 工具自身每次工具实例最多 4 次调用。没有进展却重复相同请求仍会被拒绝。
- **失败和未知不能伪装成成功。** 工具失败、整批拒绝、截断或非法工具请求会使回合失败，即使模型随后声称成功。MCP 超时、断线、取消、协议错误或丢失回复返回 `Outcome unknown`，回合停止且不自动重试。模型请求里的供应商错误被替换为固定消息，去掉原始响应正文和凭据。
- **保存任务有独立证据。** `rill task` 保存目标、工作区、检查条件、模型选择和 attempt 证据；写入在临时文件前记录意图，Bash/MCP 在派发前记录意图与指纹，崩溃或重启后由新进程读取实际文件并重新运行授权检查，判定 `applied`、`not-applied` 或 `unknown`。模型文本不决定任务完成。见[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)。
- **后台 worker 与工作线。** `delegate` 或 `rill task dispatch` 在一个事务里创建任务、独立 worker conversation、证据和被动准入收据；同一回合可以发起多个调用，相关任务可用命名 `workline` 归属一个 Durable 后台父任务。worker 从空历史开始，只获得任务提示词和当前授权工具；`readOnly` 任务在恢复时仍保持只读；运行时最多两个后台 worker 同时执行，其余进入可取消的 `queued` 队列。结果在提交 attempt outcome 的同一事务中写成源会话的被动 `rill.task-result` 条目，按当前任务/attempt 匹配，聊天用 `Displayed` 游标确认显示；`task_status` 查询最近任务状态，旧状态快照在后续投影中省略。见[后台任务、工作线与委派](../walkthrough/background-tasks.md)。
- **建议消息是独立可选请求。** 正常结束且没有失败工具的回合后，聊天用同一个模型再发一次仅含最近三轮用户和助手文本的无工具请求，有输入、输出和超时限制；结果只填入编辑器，不写入会话，用量单独统计。
- **权限和密钥只属于本次 launch。** 保存对话记录模型选择和消息，不保存工作区授权、权限模式、具体 Bash 命令、项目信任、选中 Skill、MCP 授权或密钥。重启运行时或新客户端必须重新提供授权，恢复会话不会继承之前的 Full Access；后台 worker 在派发时复制当前模式，不能提高权限，无交互客户端时无法完成需要审批的操作。启动恢复会中止失去当前 launch 的原生运行。
- **旧记录只读保留。** 旧 JSONL 会话和旧按任务 `.jsonl`/`.sqlite` 不自动迁移，当前客户端拒绝旧 UUID 会话并提示归档，新任务保留旧 request ID 避免冲突。
- **第二个产品复用宿主而不是复制运行时。** Midi Rill 在独立的 `~/.rill/roam/` profile 中运行官方 Pi Roam，使用一个 Roam 插件提供与 CLI 共用的身份文本和主对话入口，并用版本无关的适配规则把发现限制在批准目录。Pi Roam 是唯一的插件管理器，Git/npm/本地目录/多插件源都由原生源机制安装、复制、链接和开关；Rill 负责 profile 校验、操作锁、备份、外部本地目录依赖记录和升级事务。`rill midi upgrade --check` 在独立 staging 中验证候选、适配规则、已安装插件源和一次性演练，`upgrade` 备份 profile、原生插件和两套程序后切换并在失败时自动恢复，`rollback` 归档升级后状态再恢复旧版本；这些流程不改写 Rill CLI 的记录。CLI 和 Midi 的记录库、任务与授权保持独立；当前还没有跨界面交接，见[Midi Rill](../walkthrough/midi-rill.md)。
- **个人记忆只属于 Midi Rill 的主对话。** 每个 owner 有一份 MemFS v2 文件树（可编辑 Markdown）加独立 SQLite 元数据、一个本地 Git 仓库（提交历史、备份与回滚）和 Reflection 草稿；`recall` 只从已登记的私有输入的私有会话里取证，`learning` 的草稿在中断后仍可恢复。主对话 worker 注册 `memory_*` 工具，Memory 页面提供 Files/Graph/History/Manage；检索是字面加分词打分，没有嵌入向量或语义搜索，终端 Rill 完全没有个人记忆，也没有自动 Skill 安装、外部编码代理适配器或定时跟进。见[长时记忆研究](../references/long-term-memory.md) 与[记忆 API](../api/memory.md)。

## 常见概念

- **Model Adapter**：屏蔽供应商 API 差异。Rill 的 `ModelAdapter` 负责客户端模型目录、能力、密钥和独立建议请求；主回合由 `conversation.ts` 通过 Pi AI 的 `streamSimple` 包装和 Durable 运行。
- **Agent Loop**：决定何时再请求模型、执行工具、压缩或退出。当前由 Pi Durable 的原生任务调度实现，Rill 用每回合 extension 钩子和工具包装施加策略。
- **Tool**：模型可请求的能力。每个工具有 JSON Schema 参数、权限条件和执行函数。Rill 包装后以 Durable `defineTool()` 注册，模型返回的每个 `toolCall` 由 Durable 调度并配对 `toolCallId`。
- **Turn**：从用户提示词开始到模型给出最终回答、失败或取消的完整工作单元。保存回合是一次带 request ID 的 Durable `input` 提交；普通未保存 `rill model` 是一次内存提交。
- **Permission Mode**：交互式聊天中控制工具和副作用的四档状态（Ask for approval、Approve for me、Full Access、Read Only）。它由 `createPermissionGate()` 在每次工具调用前执行，可在回合中切换，但只属于当前进程。详见[权限模式与审批](../walkthrough/permissions.md)。
- **Conversation**：Durable 中的持久记录，包含不可变条目、`Location`、配置、用量和摘要。归档的 JSONL 会话文件由旧 ID 提示和文本查看，不进入当前运行时。
- **Context Engineering**：选择给模型的消息、指令和工具描述并保证放得进窗口。Rill 每次请求发送当前系统提示词、清理过的历史和本轮消息；恢复历史中的旧 `skill`/`history` 结果只留省略提示，截断工具片段被移除。
- **Project Instructions 与 Skill**：工作区根目录规则和按需加载的流程包。需要 `--trust-project` 才加载项目文件和项目 Skills，目录元数据进入提示词，正文由 `skill` 工具按回合读取，不能授权。详见[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)。
- **MCP**：Model Context Protocol 的外部工具。Rill 只支持显式配置的单个本地 stdio 服务器，每回合启动进程、按 `allowedTools` 过滤并在回合后关闭；服务器以服务账号运行在工作区文件工具和 Bash 之外。详见[本地 MCP 工具](../walkthrough/mcp-tools.md)。
- **Durability**：进程中断后能否恢复、避免重复副作用。Rill 让 Durable 保存已提交消息和工具结果，重启时中止没有新 launch 的原生运行；保存任务额外记录意图与文件证据，未知效果需要检查后显式接受。已经记录的结果不会自动重放，但保存成功也不保证文件事后不被其他程序修改。

继续阅读：[当前架构](../architecture/overview.md)、[权限模式与审批](../walkthrough/permissions.md)、[工具循环导读](../walkthrough/tool-loop.md)、[会话保存与恢复](../walkthrough/saved-sessions.md)、[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[后台任务、工作线与委派](../walkthrough/background-tasks.md) 和[如何验证当前实现](../engineering/testing.md)。
