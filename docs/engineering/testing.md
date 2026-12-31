---
title: 如何验证当前实现
---

源码基线：[`a360db5`](https://github.com/carterwayneskhizeine/rill-agent/tree/a360db5911399266869808a2f39030b27398fb3c)。

在 Rill 仓库执行：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
```

建议使用临时 `HOME` 和一次性目录运行，避免测试写入个人的 `~/.rill`。`npm test` 按 `package.json` 运行 26 组测试文件：

```text
packages/agent/test/agent-loop.test.ts
packages/agent/test/durable.test.ts
packages/agent/test/execute.test.ts
packages/agent/test/history.test.ts
packages/agent/test/interface.test.ts
packages/agent/test/resources.test.ts
packages/agent/test/session.test.ts
packages/ai/test/model.test.ts
packages/cli/test/chat-commands.test.ts
packages/cli/test/chat-resources.test.ts
packages/cli/test/chat-work.test.ts
packages/cli/test/chat.test.ts
packages/cli/test/mcp.test.ts
packages/cli/test/midi-identity.test.ts
packages/cli/test/midi-managed.test.ts
packages/cli/test/midi-patch.test.ts
packages/cli/test/midi-upgrade.test.ts
packages/cli/test/midi.test.ts
packages/cli/test/permissions.test.ts
packages/cli/test/providers.test.ts
packages/cli/test/resources-cli.test.ts
packages/cli/test/task.test.ts
packages/cli/test/worker.test.ts
packages/tools/test/permissions.test.ts
packages/tools/test/tools.test.ts
```

本次文档更新在干净源码基线 `a360db5` 上运行了完整离线 `npm test -- --test-concurrency=2`：173 个测试全部通过（0 失败、0 跳过，耗时约 280 秒）；其中包括 9 个 CLI 权限测试、8 个 tools 权限测试和 27 个 Midi 测试（8 个启动器、1 个身份、5 个适配规则、5 个原生插件布局、8 个升级/恢复集成），以及新增的 3 个聊天命令测试；`worker.test.ts` 的退出测试对 `/exit` 和 `/quit` 各运行一次。离线测试使用临时 HOME、合成工作区和脚本化 provider/MCP。共享运行时回归的 22 项原因和修复对照记录在源码仓库的 [`docs/evaluation.md#shared-runtime-regression-checks`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/docs/evaluation.md#shared-runtime-regression-checks)，工作线的 4 个新增检查记录在 [`workline-checks`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/docs/evaluation.md#workline-checks)。需要 Linux、tmux 伪终端、`/usr/bin/bwrap`（Bubblewrap）和 `strace` 才能执行全部项目；缺少 tmux 时交互测试标记为跳过，缺少 Bubblewrap 时沙箱测试跳过，缺少 `strace` 时跟踪测试跳过。未执行的项目不会在结果里证明对应环境可用。

各个 `*.live.ts` 都不在 `npm test` 中，需要真实 `OPENCODE_GO_API_KEY` 时显式运行；当前文档更新没有发起付费模型请求，也没有重新运行实时测试。

## 1. 进程内单元与持久化测试

### `packages/agent/test/agent-loop.test.ts`（3 个）与 `execute.test.ts`（1 个）

- `agent-loop.test.ts` 直接使用 `@earendil-works/pi-agent-core` 的公开 `agentLoop`，验证库层的工具调用与结果、输出长度截断的助手消息不执行工具，以及顺序批次在批中取消时仍为每个调用配平结果。这是依赖行为基线；Rill 的回合循环本身由 Durable 调度并由 `conversation.ts` 测试。
- `execute.test.ts` 用 `MemoryStorage`、`openConversations()` 和脚本化 provider 验证一次原生生成流式返回文本，并在 `finish` 事件前保存了 user/assistant 两条消息和 `modelCalls: 1`。

### `packages/agent/test/session.test.ts`（1 个）

在 `MemoryStorage` 上验证：第一次打开的位置绑定根会话；第二个工作区得到独立、稳定的默认会话；`open(..., true)` 创建全新的空会话；`find()` 拒绝位置不符的会话和旧 UUID 会话。

### `packages/agent/test/durable.test.ts`（4 个）

直接调用 `openRuntime()` 和 `journal()`，使用临时 HOME 和 `runtime.sqlite`：

- 4 个并发相同 request ID 的 `createTask()` 只创建一个任务和一个独立 worker conversation，没有 `pi.generation` 任务；取消后重新打开运行时仍看到 `cancelled` 终态。
- 旧的 `~/.rill/tasks/*.jsonl` 和 `.sqlite` 保持原字节、列为 `legacy`，并阻止使用相同 request ID 创建新任务。
- 新调用 ID 不能重复此前成功的 MCP 操作；证据里不出现 MCP 参数原文。
- 中断的 Bash 调用在 `markUnfinishedCalls()` 后成为未解决疑问；即使新 attempt 换调用 ID 和超时，`journal` 也阻止同一命令再次执行；被拒绝的 Bash 调用不产生疑问。

### `packages/agent/test/history.test.ts`（1 个）与 `interface.test.ts`（7 个）

- `history.test.ts` 验证实验性 `history` 工具只搜索用户文本、有页数和长度上限，不搜索工具输出或文件系统路径。
- `interface.test.ts` 验证品牌字标与窄版、版本号；路径/权限/推理/速度状态格式化；`contextLimits()`、`contextSnapshot()` 与窗口/输入预算显示；建议请求输入裁剪、模型输出上限、独立会话 ID、ANSI 清洗、错误/超长/重复/工具调用/超时/取消静默；git 分支、detached HEAD 和非 git 目录。

### `packages/agent/test/resources.test.ts`（7 个）

在临时目录直接验证项目指令的信任、回退、截断、链接拒绝；Skill 作用域顺序（含 `~/.rill/skills/` 排在额外目录之后、`~/.agents/skills/` 之前）、信任、碰撞、额外目录和损坏项诊断；正文/资源读取、工具重复加载、过期文件、目录/数量/大小上限；被替换祖先目录的逃逸回归；以及 Pi frontmatter 解析只接受显式字符串字段。

## 2. 真实启动器、终端与协议测试

### `packages/ai/test/model.test.ts`

通过独立子进程运行真实 `./rill` 启动器，用临时 PATH 防止找到 Pi，用 `NODE_OPTIONS=--import=.../model-fetch.ts` 注入脚本化 fetch，并检查 stdout/stderr 不包含密钥和私有内容。覆盖：

- `piAdapter` 绑定打开时密钥、透传调用方 transcript 和系统指令/工具声明；
- 两个供应商的流式文本、用量、正常停止和 `modelCalls: 1`；
- Ctrl+C 在首个文本增量后取消，保留首段并退出 130；
- 供应商错误正文脱敏、缺少/空白密钥不回退到另一供应商、未授权/非法工具名和模型校验；
- 系统指令在 `echo` 配对请求中持续存在并累计用量；
- 输出长度截断的工具响应无论 JSON 是否完整都不执行工具并报告不完整请求；参数解析失败单独报告；
- `write → read → edit → read → bash` 真实临时文件链路和配对结果；未授权 Bash 批次、失败 Bash、遍历、非法参数、拒绝写入等返回配对错误且不产生成功写入；
- 带写入/命令授权却没有工作区在联系模型前返回 2。

测试同时断言脚本化请求体中的 `required` 列表，防止可选参数重新被严格采样变成必填。

### `packages/cli/test/chat.test.ts`（6 个，需 tmux）

- 参数/终端要求：必须有 `--workspace` 和 TTY；`--allow-write`/`--allow-bash` 组合、未知参数、空白命令；
- 三个回合的流式对话、中文输入、窗口调整、模型切换、供应商切换和恢复会话；
- 压缩显示与后续回合使用摘要；
- 供应商/工具失败、取消不重放、两个客户端争用同一会话、另一个客户端推进后的重载；
- 信号终止和未捕获异常后恢复终端模式；
- 可见思考、工具区块展开/折叠、`Ctrl+O`、滚动和恢复重放。

### `packages/cli/test/chat-commands.test.ts`（3 个，其中 2 个需 tmux）

- 工作区文件搜索：在 2,000 个文件和嵌套目录中验证结果上限 80、模糊匹配和含空格中文路径的 `@"..."` 形式；跳过隐藏文件、符号链接目录、`auth.json`、`runtime.sqlite`，并拒绝 `../`、`~`、绝对路径和邮箱样式查询。
- tmux 中验证 `@` 候选在 40/60/80/120 列宽度下都能用方向键或 Tab 插入而不发送。
- tmux 中验证 `/name`/`/rename`、`/trust` 的保存与撤销、`/reload` 读取新指令、`/fork`/`/clone`、`/tree` 浏览和 `/resume` 按名称匹配、`/compact` 带指令的取消与成功、`/export` 拒绝越界和覆盖、`/changelog` 与 `/settings`。

### `packages/cli/test/chat-work.test.ts`（11 个，需 tmux）

- 宽/窄启动布局、中文输入、状态栏的路径/分支/权限/模型/推理/上下文和 `/session`；
- 压缩后、`/new` 后和新进程恢复后的上下文状态与上一回合用量；
- 建议消息出现、`Tab` 只填充不发送、按键/补全/选择框让位、关闭开关、失败/超时/工具式静默、迟到结果拒绝；
- 启动授权下的真实编辑与检查；无授权启动后对同一保存历史的写入和 Bash 被拒绝；`tools` 只包含 `echo,read,delegate`；
- 失败检查、拒绝命令、写入后供应商失败不重放；`/copy` 复制最新完成回复并跟随 `/new`、`/resume` 和剪贴板缺失；`--allow-all` 的 Full Access、工作区沙箱 Bash 和恢复后不继承授权。

### `packages/cli/test/permissions.test.ts`（9 个，其中 8 个需 tmux）

用临时 HOME、指向脚本化 provider 的 tmux 会话和链接名为 `rill` 的全局启动器验证：

- 全局 `rill` 从当前目录启动、保留保存模型、两轮中文输入、退出和恢复；`rill --trust-project --allow-all` 同时加载项目指令并进入 Full Access；不创建 `~/.pi` 或项目 `.pi`；
- Ask for approval 下写文件与 Bash 的拒绝、批准一次和重复调用阻止；四种模式的 `/permissions` 选择框、Esc 取消、切换后页脚与 `/session` 更新；
- Approve for me 自动放行工作区写入和常规命令，对 `../outside.txt` 重定向和 `rm` 弹框；Full Access 在沙箱中执行；Read Only 不产生文件副作用；
- 等待审批时 Ctrl+C 取消回合、SIGTERM 退出 143，恢复会话不继承 Full Access；
- 后台 worker 在 Full Access 下写入，在 Read Only 下失败且不创建文件；
- `--permissions` 与旧授权标志互斥、非法模式返回 2，旧标志组合优先级保持。

### `packages/cli/test/chat-resources.test.ts`（8 个，需 tmux）

验证两个客户端发出相同身份、顺序拼接的说明、工作区、项目和 Skill 信息；无资源请求仍带身份；`/skills`、`/skill`、`/session`、编辑刷新、会话切换；自动选择 Skill 与工具详情重放；未信任项目时不显示项目 Skill；取消回合后不保留选择或权限；压缩保留当前指令和选中 Skill 的提示来源；过长选中 Skill 触发结构化预算显示。

### `packages/cli/test/resources-cli.test.ts`（10 个，部分需 `strace`）

通过真实 `./rill model` 和脚本化 fetch 检查请求体：项目指令信任、编辑重载、恢复后当前规则和选中 Skill、权限升级被拒绝、截断工具片段不进入下一请求、压缩保持当前指令和选中 Skill 来源且不写入历史、预算覆盖项目指令和未选中 Skill、选中 Skill 的有效/取消/不进入历史、`~/.pi` 不被打开、`SKILL.md` 读取次数受控、摘要请求不含旧 Skill 正文和附件。

### `packages/cli/test/mcp.test.ts`（8 个，其中一个需 tmux）

使用开发依赖 `@modelcontextprotocol/sdk` 驱动的真实 stdio 测试服务器（`mcp-server.ts`）和 fixture：

- 配置必须显式、单服务器、绝对命令、非空且唯一精确工具名，非法配置返回 2；环境只包含固定变量；
- 分页发现、名字过滤/缩短、别名去重、未授权工具不暴露；恢复会话不带配置时只剩 `echo` 且旧调用被拒绝；测试结束子进程退出；
- 未授权名称、无效参数、超过 16 KiB 参数在派发前拒绝；
- 缺失命令、异常退出、无效 JSON-RPC、超大消息、分页超限、工具过多、重名、不支持 Schema、卡死连接均失败关闭；
- 大输出截断、服务器错误、资源链接省略；MCP 声明和结果计入预算；
- 超时、协议失败、卡死、丢失回复返回 `Outcome unknown`，每次只调度一次；
- 聊天状态、取消、恢复、会话切换和后续调用。

### `packages/cli/test/providers.test.ts`（5 个，多数需 tmux）

- `~/.rill/auth.json` 的权限/链接/并发写入/非法内容/损坏文件拒绝；
- `/login`、替换密钥、`/thinking`、模型切换、重启和 `/logout` 使用新凭据；
- 空目录、不支持的推理档位、删除当前密钥；
- 40/60/80/120 列下字标、用户消息色带、Skill 与页脚重排；
- `NO_COLOR=1` 和 `TERM=dumb` 下纯文本显示与退出恢复。

### `packages/cli/test/chat-pty.ts`、`chat-fetch.ts`、`resources-fetch.ts`

交互测试的 tmux 伪终端助手、脚本化网络响应和请求体记录器。脚本化 fetch 运行在对应进程里，让终端测试能检查真实请求、工具声明和响应模式（包括建议的 `error`/`hang`/`late`/`tool`/`garbage`/`long`/`custom`）。

## 3. 保存任务与后台任务测试

### `packages/cli/test/task.test.ts`（3 个）

启动真实 `./rill task`，通过 [task-fetch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/test/task-fetch.ts) 预加载和 [task-provider.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/test/task-provider.ts) 注入脚本化模型，使用 [runtime-records.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/test/runtime-records.ts) 读取共享数据库条目：

- 启动器在共享数据库中保存任务准入、worker transcript 和一条验证过的结果收据；
- 运行时在文件替换后立刻崩溃时，未改动的目标可由恢复确认完成，外部改过的目标保持 `unknown` 且保留外部内容；继续 `resume` 不重放写入也不产生新报告；
- 独立客户端可以查看并永久取消一个活动任务。

### `packages/cli/test/worker.test.ts`（14 个运行项，其中 4 个需 tmux）

- 保存对话委派后继续回答其他问题，worker 请求不含源会话私有历史、没有 `delegate`/未授权工具，交付只写入源会话一次且不触发额外模型请求；数据库/WAL 不含密钥；客户端退出后仍交付；
- 取消主请求不影响 worker，永久取消 worker 不影响主请求，取消只写一条 `cancelled` 结果且不产生文件；
- `dispatch` 退出后继续，重复 request ID 返回已有任务；崩溃后的恢复验证未改动文件、未知目标保留外部修改；
- 委派继承真实工具和权限限制，越界写入/缺权限失败；
- 后台 MCP 丢回复在重启后保持未知且只有一条效果、一条报告；
- 无密钥 worker 等待显式 `resume` 后继续并返回 `unverified` 报告；
- tmux：聊天显示运行计数、`/tasks` 列表和详情、重开显示保存报告；`/tasks resume` 用当前聊天授权恢复、`/tasks cancel` 取消后聊天仍可用；
- 同一回合两次 `delegate` 进入同一工作线，分别得到写入/只读工具但没有 `delegate`；主对话继续回答，`wait --workline` 返回两个结果；重启后 `task_status` 能读取摘要，取消计划任务后下一请求不再包含旧回答且旧状态快照被省略；
- 四个 held 任务只有两个执行、两个 `queued`，重复 request ID 返回同一任务；取消 queued 任务阻止其 provider 请求，取消活动任务释放槽位；
- 运行时在写入后、计划任务仍运行时崩溃，恢复写入者不重复模型请求，计划任务即使再次提供写入授权也仍保持只读；
- tmux：作者列表按工作线过滤，断线重连后收到两条报告，再次连接只列出结果而不重复显示通知。

后台测试用 `TASK_SCENARIO`、`TASK_REQUESTS`、`TASK_HOLD`、`TASK_HOLD_MAIN`、`TASK_KILL_MODE` 等环境变量控制脚本化 provider、两个并发 held 任务和运行时崩溃时机。

源码仓库 `docs/evaluation.md` 还记录了两个合成的 `opencode-go/deepseek-v4.1-flash` 实时工作线试次：都以两个任务 ID 返回并正确回答无关加法，写入文件通过独立内容检查，计划任务保持只读并返回 `unverified`；第二个试次在重启运行时后通过摘要请求核对结果，并记录每个回合的请求数、工具调用和 token。本次文档更新没有重新发起付费模型请求。

## 4. Midi Rill 测试

### `packages/cli/test/midi.test.ts`（8 个）

用临时 HOME、合成的 `pi-roam` 可执行文件和合成适配规则验证启动器：继承用户环境并移除 `PI_*`/`NODE_OPTIONS`、复用私有 `~/.tavily/config.json` 且不打印密钥、参数白名单、路径查询结果严格一致、HOME 和 profile 的符号链接/硬链接/`.pi` 拒绝、`pi.json` 保留原生插件字段并迁移旧配置、`RILL_SKILLS_DIRS` 绝对路径且不得指向 `.pi`、有序 Skill 根、版本无关适配和冲突拒绝、重启保留既有 server/worker/vault 文件，以及任意原生插件命令转发和独立的 `rill.midi` 入口。

### `packages/cli/test/midi-patch.test.ts`（5 个）

验证适配 apply 只写入暂存副本且官方前缀不变、重复 apply、行号偏移、兼容的新发布无需版本目录即可应用、上下文冲突/已存在 add/无效规则源拒绝、bundle replacement 必须恰好出现一次，以及仓库规则集的版本无关性和源文件哈希。

### `packages/cli/test/midi-identity.test.ts`（1 个）

验证 `renderIdentity()` 只替换 Roam 静态平台介绍、保留动态后缀、重复调用幂等，并处理缺失输入。

### `packages/cli/test/midi-managed.test.ts`（5 个）

验证原生插件源链接和包管理器链接被接受，嵌套/逃出/悬空链接、硬链接、`.pi`、未登记条目和被替换目录拒绝；`package.json` 的 `chord.plugins` 清单被读取且逃出包目录的条目被忽略；旧 `.rill-managed-plugins.json` 只在原生源链接存在时迁移；备份和恢复保存多插件源、内外部链接、包链接与开关；备份校验拒绝逃出插件目录的链接和篡改文件。

### `packages/cli/test/midi-upgrade.test.ts`（8 个）

用真实的 npm 元数据格式、临时 HOME、合成 profile 数据库和假的 `pi-roam` 可执行文件覆盖独立升级与恢复：同版本独立重装验证；版本切换、profile/Skills/vault key 保留与回滚时的升级后数据归档；Node `engines`、公开导出、内置插件、tarball/安装文件完整性、类型契约、适配规则和已安装插件检查缺失或冲突的拒绝；插件加载失败与启动失败自动恢复并保留失败现场；服务启动权限只允许活动操作；同版本重装与回滚；篡改备份、损坏数据库快照、当前服务不能停止时拒绝回滚、活锁拒绝、遗留事务恢复和未完成升级阻断普通命令；以及原生插件源迁移、兼容检查、备份和回滚，同时确认 Rill CLI 运行时、旧会话和官方 Pi Roam 程序未改变。

真实安装与隔离验收不包含在 `npm test` 中：源码仓库 `docs/evaluation.md` 记录 2026-12-29 在 Contabo 上的安装、strace 跟踪、owner 登录、真实模型会话、身份/主对话和 19 文件发现策略测试；2026-12-30 用一次性 HOME 和真实 npm 1.12.0 完成的步骤 1.6 重装、备份校验、失败恢复、回滚和真实模型验证；环境继承/Tavily/systemd 验收；以及 2026-12-31 的真实 Git/npm/本地目录/多插件源、旧注册表迁移、真实升级/回滚、隔离 systemd unit、合成版本和生产部署。本次文档更新的完整离线套件包含以上 27 个 Midi 测试，全部通过；没有重新运行这些真实安装或付费模型验收。

## 5. 工作区工具测试

### `packages/tools/test/tools.test.ts`（12 个，Bubblewrap 相关部分需环境支持）

验证 `read` 行号/范围/截断和二进制/非法 UTF-8 拒绝；`write` 创建父目录、非法内容或取消不建目录；`edit` 不相交编辑、BOM/混合换行保留和缺失/重叠/歧义/无变化不动文件；绝对路径、遍历、目录/文件链接和硬链接拒绝；精确命令授权与超时范围；Bubblewrap 只读工作区、无宿主 HOME/密钥、输出和管道占用时的超时/取消；已打开 reader 在原子替换后仍读旧文件；并发修改保留旧内容并清理临时文件；`WriteCallHooks` 的 intent/saved 顺序与失败编辑不触发 saved。

### `packages/tools/test/permissions.test.ts`（8 个，Bubblewrap 相关测试需环境支持）

直接调用 `createPermissionGate()`、`classifyBash()` 和 `createBashTool(..., "workspace")` 验证四种模式及旧授权：Read Only 只读并拒绝写/Bash/MCP 且不询问；Ask for approval 每次询问写、编辑、Bash 和 MCP，分别处理批准/拒绝/取消，无交互客户端时直接拒绝；Approve for me 放行工作区写入及 `node check.mjs`、安全重定向和管道等显式规则，对越界路径、`rm`、网络工具、破坏性程序和 MCP 问询；Full Access 放行工作区操作和 MCP；旧授权无需确认；Bash 检查拒绝展开、绝对/家目录路径、命令替换、后台运行、危险程序和安装/推送；Bubblewrap 工作区沙箱允许写工作区内文件并隐藏宿主 home/`~/.rill`，写出 `../outside` 不能改变宿主文件。

## 6. 不运行的实时测试与边界

- `packages/cli/test/chat.live.ts`、`context.live.ts`、`identity.live.ts`、`mcp.live.ts`、`resources.live.ts`、`task.live.ts`、`thinking.live.ts` 需要真实 `OPENCODE_GO_API_KEY`，未包含在 `npm test` 中。
- 最新离线验证没有测试断电、共享/网络文件系统、会终止分离进程的 SSH 会话管理、真实外部 MCP 副作用、真实手机 Termux/SSH 输入或多种供应商的统计比较。`scripts/check` 只检查文档/链接等仓库一致性，不代替这些运行验证。
- 测试存在并通过代码中的脚本化断言，不等于在你的机器上已经运行通过；第一步始终是在目标环境实际执行 `npm run typecheck` 和 `npm test`，并查看失败或被跳过的具体名称。

## 7. 自己调试

1. **隔离用户数据**：使用临时 `HOME` 和 `mktemp -d` 工作区。自动启动的运行时只会在临时 HOME 中创建 `runtime.sqlite`、`runtime.lock` 和 `runtime.sock`。
2. **停止运行时再检查数据库**：运行 `./rill runtime stop` 后复制 `runtime.sqlite` 及可能的 `-wal`/`-shm` 到只读查看位置；不要在活跃写入时直接移动数据库。
3. **检查真实请求**：`model-fetch.ts`、`chat-fetch.ts`、`resources-fetch.ts` 和 `task-fetch.ts` 把发往供应商的请求写入测试临时文件；修改合成场景时先看捕获的请求体，再判断模型行为。
4. **区分失败来源**：供应商错误被固定消息脱敏，调试具体供应商问题可看脚本化 fetch 或测试诊断，不要把真实密钥写进日志、任务目标或期望内容。
5. **看任务状态**：`rill task show ID` 从当前数据库投影读取，`state` 依赖当前运行时的内存 launch；重启后 `running` 会变成 `interrupted`/`unknown` 等保存状态。`remaining` 给出未解决疑问和检查失败原因。

思考题：

1. 为什么后台 worker 测试要直接检查捕获的 provider 请求和 SQLite 条目，而不只检查聊天屏幕上的最终文字？
2. 共享运行时 regression 在 `f4d3fa2` 有 22 个失败，其中哪些属于“行为变了但旧断言没变”，哪些属于真实的预算/截断/事件顺序缺陷？对照源码 `docs/evaluation.md` 的表格分类。
3. 一个测试需要 tmux 或 Bubblewrap 却被跳过时，它能证明哪些代码路径正确、不能证明哪些？
4. 运行 `npm test` 时如果出现端口、socket 或残留运行时问题，应该先检查哪个锁文件、哪个临时 HOME，而不是直接删除真实 `~/.rill`？

继续阅读：[权限模式与审批](../walkthrough/permissions.md)、[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)、[后台任务、工作线与委派](../walkthrough/background-tasks.md)、[会话保存与恢复](../walkthrough/saved-sessions.md)、[上下文预算与压缩](../walkthrough/context-compaction.md) 和 [Phase 3 第三步日志](../journal/phase-3-step-3.md)。
