---
title: 当前架构
---

源码基线：[`555cfe1`](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c)。

当前仓库维护两个产品：终端 Rill CLI 由三个客户端（`rill model`、`rill chat`、`rill task`）、全局 `rill` 入口、一个本地运行时和它们共享的库组成；Midi Rill 是单独安装的 `@earendil-works/pi-roam` 应用，由 `rill midi` 启动器在私有 profile 中运行，通过一个随仓库分发的 Roam 插件提供 Rill 身份、模型区段和主对话入口，其他插件由 Pi Roam 原生插件管理器安装和开关。两者共享 `packages/midi/identity.ts` 的身份文本，但各自拥有独立的运行时记录，互不读写对方数据库。`package.json` 的运行时依赖是 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-mcp`、`@earendil-works/pi-schema`、`@earendil-works/pi-tui`、`@earendil-works/pi-durable`、`@earendil-works/chord` 和 `proper-lockfile`；包版本采用日期形式 `YY.MMDD.N`（当前为 `26.1227.1`）。

Pi Durable 是 Rill 的对话、工具调用、压缩、等待和任务调度运行时。一个常驻的 Linux 进程通过 Unix socket 为所有保存会话、聊天、保存任务和后台 worker 服务，并用一个 SQLite 数据库保存全部记录；普通 `rill model` 不带会话参数时在客户端内存里使用同一套对话适配器，不触碰共享数据库。入口、包和测试各自负责一段职责：

```mermaid
flowchart TD
    A["./rill model ..."] --> L["rill 启动器（无子命令 = 当前目录 chat）"]
    C["./rill chat ..."] --> L
    G["rill [flags...]"] --> L
    TK["./rill task ..."] --> L
    RT["./rill runtime [stop]"] --> L
    L --> D["terminal.ts"]
    L --> V["chat.ts"]
    L --> TC["task.ts"]
    L --> RS["runtime-server.ts"]
    D --> RC["runtime-client.ts: call() / runTurn()"]
    V --> RC
    TC --> RC
    RC -->|"未保存的一回合"| CV["conversation.ts: openConversations() in MemoryStorage"]
    RC -->|"保存会话 / 任务 / 查询"| RS
    RS --> RP["runtime-path.ts: ~/.rill/runtime.sqlite / .lock / .sock"]
    RS --> CV
    RS --> TA["task.ts: taskCommands()"]
    RS --> TP["task-phase.ts: rill.task 阶段"]
    CV --> DU["@earendil-works/pi-durable Harness"]
    TP --> DU
    TA --> DU
    DU --> SQ["runtime.sqlite：conversations / tasks / submissions / documents"]
    CV --> EXT["每回合临时 extension：GenerationTask / ToolTask / CompactionTask 钩子"]
    EXT --> AI["pi-ai streamSimple 包装：预算、密钥、事件、错误脱敏"]
    CV --> R["resources.ts: loadTurnResources()"]
    CV --> SP["system-prompt.ts: buildTurnSystemPrompt / delegationInstructions"]
    CV --> W["prepareWorkspace() / workspacePath()"]
    W --> WO["packages/tools/src/workspace.ts openWorkspace"]
    CV --> PG["permissions.ts createPermissionGate / modeGrant / classifyBash"]
    PG --> RTY["runtime-server.ts Channel：模式更新与审批帧"]
    RTY --> RC
    CV --> MC["mcp.ts: readMcpConfig / connectMcp"]
    MC --> PM["@earendil-works/pi-mcp McpClient + StdioTransport"]
    CV --> SK["skill-tool.ts: createSkillTool()"]
    CV --> AU["auth.ts: credential() / credentialFilter()"]
    AU --> AA["~/.rill/auth.json 本地密钥 / <PROVIDER>_API_KEY 环境变量"]
    CV --> TR["task-results.ts: workerResult / deliverResult / taskResults"]
    V --> CVV["chat-view.ts / status.ts / brand.ts / tool-view.ts"]
    CVV --> PT["@earendil-works/pi-tui 与 pi-coding-agent 显示组件"]
    TA --> S["archive.ts: 旧 .jsonl / .sqlite 任务保留"]
    CV --> RES["resources.ts / system-prompt.ts / history.ts"]
```

| 路径 | 职责 |
|---|---|
| [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/rill#L1-L50) | Bash 启动器：识别 `model`、`chat`、`task`、`runtime`、`midi` 子命令；无子命令时以当前目录作为 `--workspace` 启动 `chat.ts`，已有 `--workspace` 时原样透传；`chat` 清除 Pi TUI 调试变量，`runtime` 启动前台运行时或发送 `stop`，`midi` 清除 `NODE_OPTIONS` 后把继承环境交给 `midi.ts` |
| [packages/cli/src/runtime-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/runtime-server.ts) | 本地运行时：独占 `runtime.lock`、检查 `~/.rill` 和数据库文件权限、移除陈旧 socket、打开共享 `Harness`、恢复时中止失去启动权限的原生运行并排除未回答输入、提供按行 JSON 的 socket 操作表（含 `rename`、`transcript`、`branch`、`compact`）；每条连接维护 `Channel`，处理 `{ permission: { mode } }`、`{ approval: { id, decision } }` 和 `cancel` |
| [packages/cli/src/runtime-client.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/runtime-client.ts#L7-L138) | 客户端连接：按需启动分离的运行时进程、发送 `{ op, args }` 并转发事件与结果、接收审批帧并回调 `approve`、通过写 `cancel` 行取消当前请求、收集环境密钥、`rill model` 未保存回合的内存路径 |
| [packages/cli/src/runtime-path.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/runtime-path.ts#L6-L20) | 私有 `~/.rill` 目录与 `runtime.sqlite`、`runtime.lock`、`runtime.sock` 路径检查 |
| [packages/cli/src/terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/terminal.ts#L15-L120) | 单回合客户端：解析参数、列出模型或会话、校验工作区授权与 `--mcp-config`、`RILL_CONTEXT_WINDOW`，准备并关闭工作区，把事件格式化为 stdout 文本、stderr JSON 和退出码 |
| [packages/cli/src/midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi.ts#L31-L173) | Midi Rill 启动器：校验参数和 HOME，解析私有 `~/.rill/roam/` profile，检查 `/etc/pi` 与 `pi.json`，构造 `PI_ROAM_DISCOVERY` 策略和子进程环境，把生命周期命令转发给经过适配校验的 Pi Roam 可执行文件；`plugin` 转发原生插件管理，`rill` 单独部署 `rill.midi`；`upgrade` / `rollback` 交给独立升级模块，其他命令先检查未完成升级事务 |
| [packages/cli/src/midi-profile.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-profile.ts#L25-L214) | Midi profile 与环境：私有目录和树校验、原生 `plugin-sources`/`plugin-copies` 布局例外、保留原生字段的 `pi.json` 校验、有序 Skill 根和 `midiPolicy()`、继承环境并移除 `PI_*`/`NODE_OPTIONS` 的 `buildRoamEnvironment()`、Tavily 私有配置适配和路径核对 |
| [packages/cli/src/midi-patch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-patch.ts#L130-L275) | 版本无关适配管理：读取 `rules.json`，校验源文件哈希，复制官方安装到 `~/.local/share/rill-midi-patched/`，应用精确替换、上下文 diff 和新增文件，记录上游/适配后哈希和规则集哈希，验证 staged marker 并不修改官方包 |
| [packages/cli/src/midi-compat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-compat.ts#L510-L1143) | 候选兼容性：查询 npm 元数据、校验 tarball/安装文件和依赖、检查 Node `engines`、公开导出与内置插件、版本无关适配规则、已安装原生插件源的 `plugin check`、`rill.midi` 公开契约/TypeScript 检查，以及一次性 profile 的原生安装、启动/HTTP/插件演练 |
| [packages/cli/src/midi-backup.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-backup.ts#L267-L653) | 升级与插件备份：停止后的 profile SQLite 快照（`VACUUM INTO` 和 `integrity_check`）、Skills、vault key 目录、适配规则和标记、`rill.midi` 插件源、原生插件源链接/副本/开关、两套程序目录；内部相对链接保存/恢复、外部本地目录依赖记录、清单哈希与权限校验 |
| [packages/cli/src/midi-upgrade.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts#L255-L1261) | 独立升级事务：`upgrade --check`（含已安装插件检查和演练）、带锁的切换与切换后健康检查、失败自动恢复、归档失败状态、带 `--backup` 选择的回滚、未完成事务阻断，以及 systemd 用户 unit 的停止/启动/重启和活动启动权限 |
| [packages/cli/src/midi-plugin.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-plugin.ts#L7-L32) | Midi 插件部署：把 `packages/midi/` 的源码和生成的 logo 暂存到 profile 的 `plugins/rill-midi/`，拒绝覆盖没有 `.rill-plugin` 标记的未管理目录 |
| [packages/cli/src/midi-managed.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-managed.ts#L30-L497) | 原生插件记录辅助：读取 `plugin-sources/` 直接子链接、识别包内 `plugin.json`、标记内外部源和缺失目标；在原生链接存在时把旧 `.rill-managed-plugins.json` 改名为迁移记录 |
| [packages/cli/src/midi-plugin-lifecycle.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-plugin-lifecycle.ts#L149-L462) | 原生插件生命周期：转发原生 `plugin` 命令和 `apply`，修改类动作持有操作锁，按原生 pending 状态通过 `systemctl --user` 或 Roam 重启；单独部署 `rill.midi` 后调用原生 Apply |
| [packages/midi](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi) | Roam 插件源码：`server.ts` 注册 `rill.midi.primary` 偏好，`worker.ts` 包装身份并增加当前模型区段，`web.tsx` 添加主对话星标和侧栏 `Main chat` 入口；`identity.ts` 是 CLI 与 Midi 共用的 Rill 身份文本 |
| [packages/cli/src/chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/chat.ts) | 交互式客户端：解析权限模式与旧授权，在备用屏幕中维护当前会话、模型覆盖、推理档位、权限状态、资源、MCP 状态、建议、后台任务计数和结果通知，处理 `/permissions`、`/tasks`、`/name`、`/tree`、`/fork`、`/compact`、`/export`、`/trust`、`/reload`、`/settings` 等斜杠命令、审批框、按键取消和进程信号；通过 `chat-view.ts`、`files.ts` 提供 `@` 文件候选，通过 `chat-files.ts` 管理项目信任记录和 Markdown 导出 |
| [packages/cli/src/task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/task.ts#L64-L222) | 任务 CLI：`create`、`dispatch`、`list`、`wait`、`show`、`run`、`resume`、`cancel`，支持 `--workline` 的派发、筛选和等待，拒绝错位选项，输出 JSON、模型文本和退出码 |
| [packages/agent/src/conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/conversation.ts) | 共享对话适配器：打开和查询会话、`Location` 与工作区默认会话、`rill.title` 会话名称、原始 `transcript()` 与 `fork()` 分支、手动压缩模式、把 Durable 模型流包装为带预算/密钥/事件/脱敏的 `streamSimple`、每回合安装工具与钩子 extension、提交输入并等待结果、维护摘要用量、提供 `delegate`/`task_status` 协调和当前报告摘要 |
| [packages/agent/src/system-prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/system-prompt.ts#L1-L46) | 主系统提示词：从 `packages/midi/identity.ts` 导入共享 Rill 身份，附加模型 ID、`RILL_SYSTEM_PROMPT`、工作区权限、项目指令、Skill 目录和选中 Skill 正文；定义 `delegate`、`task_status` 工具与委派说明 |
| [packages/agent/src/task.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/task.ts#L24-L139) | 任务准入与控制：`createTask()` 在源会话事务中创建任务/工作线子任务、worker conversation 和被动准入收据；`inspect()` 状态投影（含 `queued`/`waiting`）；`startTask()` 读取内存授权并用 `Continue` 信号唤醒；`cancelTask()`、`runTask()`、`dispatchTask()`、`resumeWorker()`、`workerStatus()`、`currentResult()`、`activity()`、`acknowledge()` 与 `coordination()` |
| [packages/agent/src/task-phase.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/task-phase.ts#L21-L299) | `rill.task` v1 定义：`start`/`recover` 阶段、`EvidenceDoc` 文档族、`Continue` 信号、`abort` 处理、attempt 提示词，以及在 attempt 中调用 `conversations.run()` 并提交证据和结果收据；影响后台 worker 的两槽并发队列也在这里 |
| [packages/agent/src/task-evidence.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/task-evidence.ts#L1-L261) | 任务证据：输入 Schema（含 `workline`/`readOnly`）、`TaskStoreError`、写入与 MCP/Bash 日记、文件效果比较、`--expect`/`--check` 验证、未知结果判断和 Bash 指纹去重 |
| [packages/agent/src/task-results.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/task-results.ts#L1-L66) | 后台结果：`workerResult()` 生成含工作线的有界报告，`deliverResult()` 以稳定 request ID 写入源会话，`taskResults()` 按当前 attempt 过滤读取，`Displayed` 保存已确认显示的条目 |
| [packages/agent/src/workline.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/workline.ts#L1-L33) | 工作线：`Workline` 父任务用 `ownedTasks()`/`allSettled` 等待子任务，`worklineOwner()` 按会话和名字复用或创建父任务 |
| [packages/agent/src/archive.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/archive.ts#L1-L44) | 旧任务归档：识别 `~/.rill/tasks` 的 `.jsonl`/`.sqlite` 为 `legacy`，创建新任务前保留并拒绝重复 request ID |
| [packages/agent/src/session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/session.ts#L1-L57) | 会话视图类型和 `historicalMessage()`：模型与压缩投影中省略旧 Skill/history 工具结果，并移除被输出长度截断、未执行的工具调用片段 |
| [packages/agent/src/turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/turn.ts#L14-L88) | 公共工具类型：`echo`、`ToolJournal`、`completedTool()` 与终端事件 `TurnProgress`；Durable 的 `defineTool` 由 `conversation.ts` 包装 |
| [packages/agent/src/context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/context.ts#L1-L58) | 上下文预算：根据模型窗口、输出上限和 `RILL_CONTEXT_WINDOW` 计算输入预算、估算消息与压缩报告 |
| [packages/agent/src/resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/resources.ts) | 资源层：按信任状态加载项目指令、发现并去重 Skills、限制路径与链接、生成目录和选中块、受控读取正文与附件 |
| [packages/agent/src/mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/mcp.ts) | 本地 MCP：严格配置、Pi MCP stdio 会话、分页发现、Schema 子集、参数与输出限制、未知结果分类 |
| [packages/agent/src/history.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/history.ts) | 实验性 `history` 工具：只有进程设置 `RILL_HISTORY=1` 且会话已有摘要时启用，搜索最近 512 条会话条目中的用户文本 |
| [packages/agent/src/suggestion.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/suggestion.ts) | 建议消息：一次独立、无工具、受限且有超时的模型请求，结果只进入编辑器 |
| [packages/ai/src/model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/ai/src/model.ts#L1-L57)、[pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/ai/src/pi-model.ts#L8-L59) | `ModelAdapter`、`TokenUsage`、模型能力与基于 Pi AI 目录的适配器；聊天列出模型、读取能力、切换和绑定密钥时使用 |
| [packages/ai/src/auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/ai/src/auth.ts) | 本地供应商密钥：私有文件校验、原子更新、本地文件优先于环境变量、`credentialFilter()` 显示遮盖和 `checkWorkspace()` |
| [packages/tools/src/workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/tools/src/workspace.ts) | 工作区文件操作：固定目录描述符逐段解析、原子写入、并发修改检查、回读校验、可选 `WriteCallHooks` |
| [packages/tools/src/files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/tools/src/files.ts)、[bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/tools/src/bash.ts#L8-L129)、[permissions.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/tools/src/permissions.ts#L1-L363) | 调用 Pi coding-agent 的 `read`、`write`、`edit` 与 `bash` 工具工厂，通过 operations 接入 Rill 的路径、写入、精确匹配和 Bash 宿主机执行；`BashCommands` 支持精确命令数组和 `"host"`（宿主机执行，工作区目录起步，使用运行时环境和网络）；`createPermissionGate()` 负责四种模式的授权与审批，`classifyBash()` 为 Approve for me 提供显式规则 |
| [packages/cli/src/chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/chat-view.ts)、[status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/status.ts)、[tool-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/tool-view.ts)、[brand.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/brand.ts) | 交互视图：对话区、思考与工具区块、编辑器、选择框、页脚重排、`/status` 六行信息、启动字标和显示脱敏 |

## Midi Rill 与 Pi Roam 边界

Midi Rill 不把终端运行时搬进 Web，也不复制 Roam 的会话或任务存储。下图标出启动器、适配副本、原生插件和两个独立记录库的关系：

```mermaid
flowchart TD
    O[Owner 浏览器] -->|SSH 本地转发 127.0.0.1| R["Midi Rill / pi-roam server"]
    L["./rill midi"] -->|绝对 --dir、继承环境、PI_ROAM_DISCOVERY| R
    L --> S["~/.local/share/rill-midi-patched/（版本无关规则）"]
    S --> R
    R --> D["~/.rill/roam/server/store.sqlite 与 workers/"]
    R --> P["plugins/rill-midi：identity / main chat / memory 入口"]
    R --> MP["plugin-copies/<copy>/package + plugin-sources 链接：原生插件"]
    R --> G["发现策略：AGENTS.md、Skill 根、MCP Settings、.exclude .pi"]
    L --> UP["~/.rill/midi-upgrade：staging / backups / archives / 事务锁"]
    UP --> R
    CLI["Rill CLI"] --> T["~/.rill/runtime.sqlite 与 ~/.rill/auth.json"]
    CLI -.->|共享身份文本| P
```

- **独立 profile。** `rill midi` 在调用 Roam 前解析真实 HOME，把绝对路径 `~/.rill/roam/` 作为 `--dir` 传入，并核对 `paths --json` 的全部路径。子进程在继承的用户环境上去掉 `PI_*` 和 `NODE_OPTIONS`，替换为 profile 内的私有 `HOME`、XDG 目录、临时目录和 Node 编译缓存，保留用户 `PATH`、代理、locale、导出的变量和工具设置；未导出 `TAVILY_API_KEY` 时从私有 `~/.tavily/config.json` 只读取 `api_key` 并传入原生变量，错误不打印环境值。
- **profile 与原生配置。** profile 目录必须私有且属于当前用户，空目录会写入 `.rill-profile` 标记；`plugin-sources/` 的直接子符号链接可指向内部副本或外部本地目录，`plugin-copies/` 可保留原生副本和包管理器链接，其他位置的符号链接、硬链接和 `.pi` 条目拒绝。`pi.json` 保留 Roam 原生插件源、开关和更新字段，但强制 host 为 `127.0.0.1` 并确保 `pi.shell-env`、`pi.ssh`、`pi.radius` 关闭，`pi.prompt` 和 `pi.mcp` 保持启用；旧版锁定配置自动迁移，其他内容拒绝且不打印原值。`/etc/pi` 设备策略目录存在时拒绝启动。
- **适配规则与发现策略。** 官方 npm 包保持只读；`rill midi patch apply` 校验 `rules.json` 的源文件哈希，把副本暂存到 `~/.local/share/rill-midi-patched/`，应用 19 个路径的精确替换、上下文 diff 和新增模块，并写入上游/适配后哈希与规则集哈希。启动器每次生命周期命令都验证官方布局、marker、全部哈希和当前规则集，不匹配时直接拒绝。规则在路径、`stat`、读取、watch 和预热扫描之前读取 `PI_ROAM_DISCOVERY`，只允许工作目录的 `AGENTS.md`/`CLAUDE.md`、有序 Skill 根和本地文件排除列表，并禁用 MCP 文件来源；原生 Settings MCP 服务器仍可用。
- **Rill 插件与原生插件。** `packages/midi/` 是唯一随仓库分发的 Roam 插件，使用 `@earendil-works/pi-roam/v1` 的 server、worker 和 web 契约：server 通过 `main-chat` remote 固定一个每 owner 的 Rill 主对话（`open` 创建或复用，带显式失败状态的 `resolve`）；worker 在 `identity` 区段包装 Roam 渲染文本，替换平台介绍而不复制 Rill 的状态机制；Web 端在 Coding 侧栏添加固定 **Main chat** 入口（普通会话列表之外）并注册 Memory 页面；旧的 `primary` 偏好和“Set as main chat”星标已移除。其他插件由 Roam 原生管理器安装、复制、链接和开关；Rill 只转发命令并持有操作锁，不维护第二套允许列表或插件数据库。插件源检查读取包内 `plugin.json`，也读取包根 `package.json` 的 `chord.plugins` 清单。
- **独立升级与恢复。** `rill midi upgrade --check` 在 `~/.rill/midi-upgrade/staging` 暂存候选并检查 Node 版本、公开导出、内置插件、版本无关适配规则、已安装插件源的 `plugin check` 和一次性 profile 的原生安装/启动/HTTP/插件演练，不修改当前安装、profile 或服务。`upgrade` 在 `~/.rill/midi-upgrade` 持有锁和事务记录，停止旧服务后用 `VACUUM INTO` 备份每个 SQLite 快照并校验 `integrity_check`，同时保存 Skills、vault key 目录、适配规则和标记、`rill.midi` 插件源、原生插件链接/副本/开关和两套程序目录；内部链接保存为相对路径，外部本地目录只记录依赖并在恢复时报告缺失。切换后检查 HTTP、服务状态、数据库完整性和所有已安装插件状态，失败则把失败状态归档到 `archives/failed-*` 并自动恢复备份。`rollback` 先把升级后的状态归档到 `archives/preserved-*`，再恢复匹配的 vault key、程序和插件，未完成事务期间普通 `rill midi` 命令会拒绝运行并提示先执行 rollback。systemd 用户 unit 管理的服务通过 `systemctl --user` 停止、启动或重启，临时 profile 使用 Roam 原生控制。
- **共享和隔离。** CLI 与 Midi 共用 `identity.ts` 的身份文本；`~/.rill/skills/` 是两者共同的用户级 Skill 目录，但 CLI 的项目 Skills 仍需 `--trust-project`，Midi 则以打开项目文件夹作为该会话的授权。两边的记录库、任务和授权保持独立，跨界面交接仍未实现。

## 一次回合怎样完成

1. **客户端选择路径。** `rill model` 不带 `--new-session` / `--session` 时，[`runTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/runtime-client.ts#L54-L62) 在客户端进程里用 `MemoryStorage` 打开同一套 `openConversations()`，不连接共享运行时，也不留下 Durable ID。带会话参数、`rill chat` 和 `rill task` 都通过 `~/.rill/runtime.sock` 把请求交给常驻运行时。
2. **对话适配器准备本轮能力。** [`openConversations().run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/conversation.ts#L308-L564) 检查当前会话是否已有回合在跑、保存的模型供应商是否符合当前客户端预期，选择本次模型和推理档位，从内存设置或 `~/.rill/auth.json` 取当前供应商密钥，打开工作区、读取项目指令与 Skills、连接本次授权的 MCP 服务器，并根据 `permissionMode`（或旧 `legacy` 授权）创建 `createPermissionGate()`。保存会话和任务只保存模型选择；授权、模式和密钥只属于本次启动。
3. **Durable 执行循环。** Rill 把本轮工具注册为 Durable `defineTool`，安装一个名为 `rill-turn-<turn>` 的临时 extension，其中 `GenerationTask` 钩子在模型响应后检查整批调用，`ToolTask` 钩子在每次工具前后施加批量停止规则，`CompactionTask` 钩子保护当前回合。工具执行前先检查 `executedCalls`，再调用 `gate.authorize()`；需要审批时通过运行时连接上的 `Channel` 与聊天客户端交换审批帧。随后 `conversation.submit()` 提交带 `requestId: turn` 的用户输入，Durable 负责生成、工具调度、结果配对、压缩和提交事务。
4. **Rill 在模型流周围施加策略。** 进程级 `builtinModels().streamSimple` / `completeSimple` 被包装：按 `sessionId` 找到当前内存 launch，没有当前 launch 或已取消时拒绝；在每次请求前按当前系统提示词、工具声明和历史估算 token，超出预算就停止；把密钥和 `maxTokens` 传给 Pi；累计用量、转发文本/思考/工具/压缩事件；把供应商错误替换为固定消息并去掉原始诊断。摘要请求单独走 `completeSimple`，不出现在聊天回复里。
5. **结果落到会话。** Durable 保存消息、工具结果、压缩摘要和提交状态。Rill 等待 `submission.wait()`、`waitForIdle()` 和取消完成，必要时写入排除未回答用户消息和更新 `SummaryUsage` 的上下文编辑，关闭 MCP，读取会话视图并发出 `finish` 报告。运行时在失去客户端连接或重新启动后，会中止没有原地活动 launch 的原生运行，并要求下次显式提供新授权。

## 存储与所有权

[`openRuntime()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/runtime-server.ts#L7-L51) 用 `openNodeSqliteStorage()` 打开 `~/.rill/runtime.sqlite`，先创建一个 `Harness`，再把 `rill-tasks` extension 安装到 registry。数据库结构由 Pi Durable SQLite 适配器维护，Rill 存入：

| 记录 | 内容 |
|---|---|
| `conversations` 与 `entries` | 数值型原生 conversation ID、归属关系、每条对话的 transcript 和上下文编辑；worker 历史从空开始 |
| `tasks` | Durable 的原生生成、工具和压缩任务，Rill 的 `rill.task` 保存任务、检查点、信号和终态，以及 `rill.workline` 工作线父任务 |
| `submissions` | 用户输入、等待与结算状态、按会话划分的 request ID，以及被动的任务准入和结果收据 |
| `documents` 与 `document_revisions` | `Location`、`Title`、`WorkspaceConversations`、`SummaryUsage`、`LiveDoc`、`Displayed` 等会话级文档，按原生任务 ID 保存的 `EvidenceDoc` 文档族，以及按会话和名字保存的 `rill.workline-owner` 文档族 |

[`Location`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/conversation.ts#L38-L40) 记录 `cwd`、`workspace`、`role`（`main`、`chat`、`worker`）和创建时间。第一个启动默认聊天的位置绑定根会话；其他工作区各有独立、稳定的默认会话；`/new` 创建新的 `ownerless` 会话。`riff model` 的未保存回合也调用 `open()`，但存储在内存里，结束后丢弃。

归档记录保存在 `~/.rill/sessions/*.jsonl` 和 `~/.rill/tasks/` 下按任务分开的 `.jsonl`/`.sqlite` 文件中，当前运行时只作为归档保留。客户端遇到 36 位 UUID 会话 ID 会提示该 JSONL 已归档；`archive.ts` 把任务文件标为 `legacy`，创建新任务前仍检查其中保存的 request ID，避免重复使用。访问方法见 [历史记录](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/cli.md#historical-records)。

## 保存任务与后台 worker

保存任务和后台任务共用 `rill.task` 任务、`EvidenceDoc` 文档族和文件验证规则，区别是任务归属和启动方式：

- **前台任务**由根会话创建，`rill task run` / `resume` 在客户端命令行等待本次 attempt 完成。源命令行进程把 `TaskGrants`、事件回调和 `AbortSignal` 放在运行时的内存 `launches` 表中；Durable 阶段读取该 launch 才调用模型和工具。
- **后台任务**由某个保存对话创建，`conversation.ts` 注入的 `delegate` 工具或 `rill task dispatch` 通过同一个准入事务创建任务、独立 worker conversation 和被动准入收据。同回合的每个调用用 turn ID 加调用 ID 哈希成独立 request ID，因此一次可委派多个目标。worker 有空的初始历史、自己的模型选择、当前授权工具和默认最多 24 次模型请求的预算；它看不到源对话的 transcript，也没有 `delegate`、`task_status`、未授权的 `bash` 或未授权 MCP 工具。`readOnly: true` 的任务输入会在每次 launch（包括 resume）清空 write、Bash 命令和 MCP。
- **工作线**：带 `workline` 名字的后台子任务以原生 `ownership: { kind: "task", taskId }` 归属一个 `rill.workline` 父任务。`worklineOwner()` 按 `[源会话, 名字]` 复用活跃父任务，或在其终态/取消后创建新父任务；父任务阶段用 `runtime.ownedTasks()` 和 Durable 的 `allSettled` 等待当前子任务，等待期间新增的子任务也会被重新观察。任务输入保留 `workline` 名字，`durable.owner` 显示父任务 ID；取消一个子任务不影响其他子任务。
- **并发与等待**：`task-phase.ts` 的运行时闭包把后台 worker 同时进入执行阶段的数量限制为 2；多出的任务在某任务暂停/终态后进入 `queued` 队列，取消 queued 任务不会打开工作区或请求模型。`rill task wait ID... | --workline NAME` 观察被选任务的下一次休眠或终态边界（包括等待授权的 `waiting`），返回当前 JSON 报告而不取消任务；聊天和 `task_status` 读取相同的 `workerStatus()` 投影。
- **结果交付**在提交 attempt outcome 的同一个 SQLite 事务中完成。前台成功任务写入 `rill.result:<task>` 结果条目；后台任务通过 `deliverResult()` 以 `rill.worker-result:<task>:<attempt>:<outcome>` 为 request ID 调用源会话的 `admit()`，写入被动的 `rill.task-result` 条目，不启动新回合，也不打断正在进行的对话。报告匹配当前任务状态、worker conversation 和 attempt 数量，永久取消时清空回答。聊天通过 `activity` 读取确认游标之后的结果并在空闲时显示，再调用 `acknowledge` 更新 `Displayed` 文档；后续用户回合最多带入最近五条当前报告摘录，并标明报告是数据而不是指令。保存对话有任务后，模型还可以通过 `task_status` 查询最近 16 个任务/工作线的当前状态，旧状态快照在后续历史投影中省略。
- **证据**保存在 [`EvidenceDoc`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/task-phase.ts#L43-L47) 文档族中，按原生 task ID 索引，`checkpointWhen` 每累积 16 个 delta 压缩一次。Durable 完成任务后会回收 task 作用域文档，因此证据放在会话文档族里，任务终态结算后仍可查看。每条 attempt 记录写入/编辑效果、Bash/MCP 调用及指纹、检查结果、用量摘要、outcome，以及后台 worker 的有界最终回答（默认最多 4,000 字符，已遮住已知密钥）。

保存任务的状态、证据、恢复顺序和限制见[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)；委派、工作线、并发队列、等待命令和聊天操作见[后台任务、工作线与委派](../walkthrough/background-tasks.md)。

## 模块边界与设计取舍

- **Rill 拥有策略，Pi Durable 提供持久运行时。** Durable 负责对话记录的不可变历史、原生生成/工具/压缩任务、提交与结算、信号等待、文档事务、取消和重启检查（`Harness.inspect()`）。Rill 决定身份与系统提示词、模型与推理档位校验、本地密钥与优先级、项目指令和 Skill 信任、MCP 配置与白名单、工具集合与参数限制、整批检查、上下文预算阈值、压缩切点保护、哪些历史进入下一请求、终态与退出码、终端呈现，以及任务授权与独立文件验证。Rill 不启动 Pi CLI，也不读取 `~/.pi`。
- **一个对话适配器服务所有入口。** `rill model`、`rill chat`、`rill task` 以及任务 worker 都通过 `conversation.ts` 运行同一套会话、模型、资源、MCP、工具和错误处理逻辑。`terminal.ts` 只格式化事件；`chat.ts` 维护终端状态；`task.ts` 只解析任务命令。这样修复权限、压缩或历史过滤时不会在客户端之间分叉。
- **保存状态在共享数据库，权限只在内存。** 每次客户端请求把当前工作区路径、写入/命令授权、权限模式、项目信任、MCP 配置、模型覆盖和密钥交给运行时。运行时把任务所需的模型选择写进证据，但把 `TaskGrants`（含派发时复制的 `permissionMode`）、API 密钥和 MCP 配置放在内存 `launches` 中；重启或新的客户端必须重新授权。`runtime-server.ts` 启动时发现未完成的原生 `pi.*` 任务会中止它们，未回答的用户输入会被 `rill.context` 编辑排除，保存任务保留证据并等待新的 `Continue` 信号。
- **单写者由运行时进程锁保证。** 一个 Linux 进程用 `~/.rill/runtime.lock` 上的 util-linux `/usr/bin/flock` 独占运行时，所有客户端通过 socket 使用同一个可写 Harness 和 SQLite 连接，客户端和任务不需要各自打开数据库或文件锁。客户端按需启动分离的运行时，`rill runtime` 可在前台查看启动错误，`rill runtime stop` 请求干净关闭；运行时关闭或连接中断时，客户端提示检查已保存状态。
- **模型流由 Durable 驱动，Rill 在边界检查预算。** Durable 选择模型并保存消息；Rill 通过按 `sessionId` 索引的 `Active` 状态注入当前密钥、系统提示词、上下文限制和事件转发。请求前估算当前系统提示词、工具声明、历史和当前消息；本地估算超限时会配置一次强制压缩，并在压缩前后用同一投影报告 token。摘要请求无工具，其调用次数和用量记入本回合，并通过 `SummaryUsage` 文档在重新打开会话后恢复。Durable 的 `CompactionTask` 钩子拒绝切掉当前回合的压缩。
- **工具先整批检查，再顺序执行。** 模型响应后，`GenerationTask.afterResponse` 检查工具调用 ID、重复调用、未启用工具、参数是否能通过 Rill 编译的 Schema、MCP 参数是否超过 16 KiB、是否达到 `RILL_MAX_CALLS`。任一失败会阻止整批；某个调用执行失败后同批剩余调用被 `beforeTool` 阻止。`defineTool` 以 `replay: "unsafe"` 注册实际工具，执行函数发出 `tool` 事件，调用任务日记钩子，并把结果作为配对的 `toolResult` 交给 Durable。MCP 调用丢失结果时标记未知并停止回合。
- **文件、Bash 与模式权限由代码执行。** 工作区路径由 `openWorkspace()` 持有目录描述符，并在 `/proc/self/fd` 上逐段 `O_NOFOLLOW` 解析；`write`/`edit` 在原子替换前检查并发修改，回读校验。权限模式路径由 `createPermissionGate()` 在每次工具调用前检查：只读工具直接放行，Read Only 拒绝副作用，Ask for approval 询问每次写/编辑/Bash/MCP，Approve for me 按显式规则放行工作区写入和常规 Bash、其余询问，Full Access 放行当前白名单。Bash 通过 `createLocalBashOperations()` 在宿主机执行（`/bin/bash`，工作区目录起步，使用运行时环境和网络），可见宿主机路径并可改写工作区之外的文件；旧精确命令和权限模式授予的 Bash 都如此，权限门仍决定询问或放行。保存任务的 `WriteCallHooks` 和 `ToolJournal` 在原有工具上记录意图、写入和调用结果，不改变普通回合的工具限制。
- **历史投影在发送前清理。** [`historicalMessage()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/agent/src/session.ts#L35-L53) 把之前回合成功的 `skill` 结果替换为省略提示、把 `history` 结果替换为固定说明，并从因输出长度截断（`stopReason: "length"`）且含 `toolCall` 的助手消息中去掉未执行的调用片段；原始记录留在数据库中。当前回合仍保留完整工具结果。
- **资源重新读取，信任不随会话保存。** 每回合按当前工作区和 `--trust-project` 重新加载 `AGENTS.md`/`CLAUDE.md` 与 Skills；只把 Skill 元数据放进提示词，`skill` 工具按需读取正文和附件。项目指令、Skill 目录、选中正文和显式 `RILL_SYSTEM_PROMPT` 只进入当前系统提示词和上下文预算，不写入历史消息。
- **后台任务、工作线与主对话隔离。** 每个后台任务拥有独立 worker conversation；Durable 的 task ownership 把任务与源会话关联，`Workline` 父任务用原生 `allSettled` 等待子任务，`background: true` 使 worker 不受源回合取消影响。运行时最多两个后台 worker 同时执行，其余进入可取消的 `queued` 队列；`readOnly` 限制在所有 resume 中保持。结果收据是源会话中的被动条目，不触发模型调用；报告按当前 attempt 过滤，聊天用 `Displayed` 游标确认已显示通知，`task_status` 返回当前 16 个任务的状态。
- **建议消息是独立的可选请求。** 正常结束且无失败工具的回合后，聊天可以用同一个模型再发一次仅含最近三轮用户和助手文本的无工具请求，有输入、输出和超时限制；结果只填入编辑器，不写入会话，用量单独统计。
- **版本号按日期发布。** `package.json` 使用 `YY.MMDD.N` 形式，例如 `26.1227.1`；启动画面显示 `v` 前缀版本。

## 当前状态与限制

Phase 1 的六个步骤、Phase 2 的第 1–4 步、终端布局与模型管理、全局 `rill` 入口与交互式[权限模式](../walkthrough/permissions.md)，以及 Phase 3 的第一步（保存任务与恢复）、第二步（后台工作）和第三步（工作线与委派）已经完成并有脚本化或真实模型记录；详见[权限与升级日志](../journal/cli-permissions-and-upgrades.md)、[Phase 3 第二步日志](../journal/phase-3-step-2.md) 和 [第三步日志](../journal/phase-3-step-3.md)。Midi Rill 的安装、隔离服务与 owner 登录、原生模型会话、身份与主对话插件、项目指令/Skills/MCP 发现策略、独立的[升级与恢复流程](../walkthrough/midi-rill.md)（步骤 1.6），环境继承、原生插件管理和版本无关适配（步骤 2.4），以及个人记忆（Step 2g：MemFS v2 存储、Reflection 学习、Recall 取证与 Memory 页面）已经完成；生产服务已通过升级路径部署这些能力。终端聊天还支持 `@` 工作区文件引用、会话命名/分支/导出/手动压缩、持久化项目信任与集中设置。Phase 2 第五步的 Harness 效率仍在进行：当前有由 `RILL_HISTORY=1` 显式启用、且会话已有摘要时出现的实验性 `history` 工具，默认关闭。

当前运行时的已知限制：

- 保存会话和任务需要 Linux、Node 内置 SQLite 与 util-linux `/usr/bin/flock`；`rill chat` 还未在真实手机 Termux 或 SSH 会话中手工验证。后台工作依赖常驻运行时，SSH 清理分离进程或网络文件系统未验证。
- 已验证的故障主要是进程退出和一次脚本化写入后崩溃；SQLite 使用 WAL 和默认同步级别，没有做断电或共享文件系统恢复测试。
- 后台 task 的结果是最终报告和文件证据，不是实时进度流；进度只在聊天显示运行任务计数，`/tasks`、`rill task list --workline` 和 `task_status` 查看当前状态。后台任务不能用 `--check` 命令，只支持精确文件 `--expect` 检查。并发上限是运行时内存中的 2，不跨进程/重启共享；两个写 worker 仍可能覆盖同一文件。等待命令只等待请求时选中的任务，重启后需要逐个恢复并重新等待。
- 文件验证观察的是读取时的字节，外部程序之后仍可修改文件。未知的 MCP 或 Bash 结果必须检查后再显式 `--accept-unknown` 继续；不能撤回已发给外部服务的请求。
- 旧 JSONL 会话和旧任务数据库保留在原位置供只读查看；当前运行时不为它们自动迁移。
- 权限模式中的 Full Access 表示工作区读写、宿主机 Bash（从工作区目录起步，可见宿主机文件系统、环境和网络）和外部 MCP，不逐次确认；Bash 没有进程级沙箱，因此 Full Access 能改写工作区之外的文件。MCP 以服务账号运行在工作区文件工具之外。交互审批框只存在于当前聊天进程，后台 worker 遇到需要审批的操作会失败而非等待。`--permissions` 只属于 `rill chat`，headless 的 `rill model` 和 `rill task` 继续使用显式旧授权标志。
- Midi Rill 的发现策略只限制 Pi 的发现和文件列表元数据，不是操作系统沙箱；配置的 MCP 程序、工具、Shell 命令和第三方插件仍以服务账号权限运行。适配规则只覆盖本地 Node 执行环境，远程 `ExecutionEnv` / Pi Env 尚不支持排除规则。升级/回滚已在一次性 HOME、真实 npm 1.12.0 和隔离 systemd unit 上验证独立重装与恢复，生产已通过升级路径部署版本无关适配；没有真实更新的官方版本可做跨版本生产迁移，也没有对生产服务或数据库执行回滚或破坏性故障注入。第三方 Roam 插件在用户容器内以服务账号权限运行，不继承终端的四档权限模式；`rill midi` 的 Windows/Termux 转发、公网浏览器登录和 PWA 未验证。[Midi Rill 导读](../walkthrough/midi-rill.md)列出完整边界。

Midi Rill 的个人记忆（MemFS v2 文件树、本地 Git 仓库、Reflection 学习、Recall 取证、Memory 页面 Files/Graph/History/Manage）已经实现并经生产部署，见[记忆 API](../api/memory.md)、[长时记忆研究](../references/long-term-memory.md)与[交互式 Midi Rill](../walkthrough/midi-rill.md)。仍然未实现的是：自动 Skill 安装（Reflection 只写惰性的 `procedures/` 笔记，不安装 Skill）、外部编码代理适配器（Phase 3 第 4 步）、定时跟进（第 5 步）、额外客户端、远程 MCP、嵌入向量检索与语义搜索，以及 Midi 侧的 Automation、外部代理和跨界面交接。
