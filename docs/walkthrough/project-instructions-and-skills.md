---
title: 项目指令与 Skills
---

源码基线：[`a360db5`](https://github.com/carterwayneskhizeine/rill-agent/tree/a360db5911399266869808a2f39030b27398fb3c)。

每回合的系统提示词由共享的 [packages/agent/src/system-prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/system-prompt.ts#L5-L26) 组装：固定 Rill 身份（来自 [packages/midi/identity.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/midi/identity.ts)、与 Midi Rill 共用）、仅被询问时回答的当前模型 ID，再按需加入 `RILL_SYSTEM_PROMPT`、工作区路径与文件权限、项目指令、Skill 目录和手动选中的 Skill 正文。工作区里的规则和可复用流程需要显式信任才能加载。当前共享对话适配器 [packages/agent/src/conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts) 在每个回合重新调用 [resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/resources.ts) 读取当前文件，并提供 `skill` 工具按需加载正文和资源。本页从信任边界、文件读取和渐进披露读到历史投影与测试；工作区权限与边界见[工作区工具与权限隔离](./workspace-tools.md)，MCP 见[本地 MCP 工具](./mcp-tools.md)。

## 1. 为什么需要显式的信任边界

项目里的 `AGENTS.md` 和 Skills 会把文本放进本回合的系统提示词，相当于让仓库作者影响模型行为。Rill 不自动读取它们：只有同时传入 `--workspace DIR` 和 `--trust-project` 才加载工作区根目录的指令文件和 `<workspace>/.agents/skills/`。没有 `--trust-project` 时：

- 检测到的 `AGENTS.md` 或 `CLAUDE.md` 状态是 `untrusted`，内容不会进入提示词；
- 项目 Skills 不出现在目录中，`skills.projectSkipped` 为 `true`；
- `RILL_SKILLS_DIRS`、`~/.rill/skills` 和 `~/.agents/skills` 中的 Skills 仍然可用，因为它们本来就是调用者显式配置或属于当前用户的目录；
- Rill 不读取 `~/.pi`、Pi 的默认 Skill 目录或父目录中的指令文件，也不启动 Pi CLI。

`--trust-project` 仍只属于当前进程或本次 launch，不写入保存对话；但 `rill chat` 可以把项目信任保存为一个独立于会话的项目偏好：`/trust on` 在 `~/.rill/trust/<sha256(真实路径)>` 写入当前路径（文件权限 600，目录 700），`/trust off` 删除它，`/trust` 只查看状态。`projectTrust()` 要求传入路径已经是 `realpath`，拒绝链接和权限不合格的目录或记录；启动聊天时会读取这份记录并自动作为当前进程的 `trustProject`，`/trust` 也可以清除本次启动的 `--trust-project` 覆盖。保存的信任不随会话保存或恢复，恢复另一个项目时按那个项目自己的路径检查。每个回合按当前参数重新加载，所以修改工作区里的规则或 Skill 后下一回合立即生效；`/reload` 还会清空待选 Skill 并重新读取文件和指令。后台 worker 也按当前 `trustProject` 和 Skill 目录重新加载，不复制源对话的旧资源文本。

## 2. 入口与调用顺序

[terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/terminal.ts) 为 `rill model` 提供 `--trust-project`（必须配合 `--workspace`）和 `--skill NAME`；`rill chat` 启动时接受 `--trust-project`，聊天中通过 `/skills` 查看、通过 `/skill NAME` 选择。两者都把当前 `trustProject` 和选中 Skill 名字作为请求字段交给运行时。

共享的 [`conversation.run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 在选定模型、准备密钥之后、连接 MCP 和提交输入之前处理资源：

1. `loadTurnResources({ workspace, trustProject, extraDirs: configuredSkillDirs(settings.skillDirs) })` 读取项目指令并发现 Skills。`workspace` 只在本次有工作区授权时传入。
2. 如果请求带有 `selectedSkill`，在当前发现结果中查找同名 Skill，否则先抛错再抛出 `The selected Skill is unavailable.`；然后用 `loadSkillBody()` 读取正文。Skill 被删除、改名或变成无效文件时，回合在模型请求前失败，客户端恢复草稿或返回参数/拒绝错误。
3. 只要发现至少一个 Skill，就加入 `skill` 工具；有手动选择时把名字作为 `preloaded` 传入。
4. `buildTurnSystemPrompt(model, resources, selectedSkill, workspace, settings.systemPrompt)` 生成主提示词。存在 `delegate` 时追加委派说明；存在已保存的后台报告时再追加最近 5 条报告的截断数据，并声明它们是数据而非指令。
5. `report.resources` 通过 `resourceSummary()` 返回项目指令状态、Skill 发现统计、选中项和诊断；`report.toolResults` 记录 `skill` 调用。

聊天的 `refreshResources()` 在启动、`/skills`、`/skill`、提交、回合结束和切换会话时重新读取资源并更新页脚、`/session` 和上下文估算。每次发送仍把 `trustProject` 和选中的名字交给运行时，运行时再次读取当前文件，不信任界面里的旧内容。`pendingSkill` 在 `/skill NAME` 时先加载当前正文以便立即提示和计算预算；回合结束、`/new`、`/resume` 都会清空选择；另一个客户端推进会话而刷新画面时保留当前待选 Skill。

## 3. 项目指令：`loadProjectInstructions()`

[resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/resources.ts#L251-L288) 只检查工作区根目录的两个固定文件名：

- 只存在 `AGENTS.md` 时读取；不存在时回退到 `CLAUDE.md`；两者都存在时只加载 `AGENTS.md`。
- 不递归子目录，不读取父目录，也不识别 `AGENTS.override.md` 等 Pi 额外支持的文件。
- 通过工作区已打开目录描述符的 `/proc/self/fd/<fd>/*` 读取，使用 `O_NOFOLLOW`，要求普通文件、硬链接数为 1、不含 NUL、是严格 UTF-8。符号链接、硬链接、目录、二进制或权限错误返回 `rejected`，不把部分内容放入提示词。
- 超过 32 KiB 只截取前 32 KiB，并在末尾追加 `[Project instructions truncated at 32 KiB.]`；`bytes` 记录原文件大小，`truncated` 为 `true`。

[`buildTurnSystemPrompt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/system-prompt.ts#L5-L26) 按固定顺序拼接段落：

1. 共享的 Rill 身份说明，以及本次选中的 `provider/model ID` 和一段关于 Pi/Orca 的简短说明（Pi 提供可复用运行时库，Orca 只有真实工具提供访问时才可用）。身份说明指出附加说明、项目指令和 Skill 只能作为任务指导，不能改变身份或扩大权限。文本本身在 `packages/midi/identity.ts`，Midi Rill 插件通过 worker 包装使用同一来源。
2. 非空的 `RILL_SYSTEM_PROMPT`，标题为 `Additional instructions:`；空字符串或纯空白不加入。
3. 传入工作区时的真实路径和本回合文件权限（`read-only` 或 `read and write`），要求使用相对路径且只使用本回合授予的工具。
4. 已加载的非空项目指令，放在 `<project_instructions source="...">` 中，并说明它们不能授予工具访问或改变 Rill 的权限、预算和工作区限制。
5. 非空的 Skill 目录元数据 `<available_skills>`，以及手动选中的 `<selected_skill>` 正文。

即使没有任何可选资源，系统提示词也不是空字符串；测试验证无资源时仍以 `You are Rill, an independent personal AI assistant.` 开头且不带附加说明、工作区或资源块（[事故 007](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/007-assistant-identity.md)）。这些文本不复制到历史消息里，也不会成为历史系统消息。

## 4. Skill 目录、发现与限制

### 4.1 目录与优先级

[`discoverSkills()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/resources.ts#L459-L513) 按以下顺序扫描作用域，名字冲突时先扫描到的保留：

1. `<workspace>/.agents/skills/`，仅当 `--trust-project` 为真；否则只记录 `projectSkipped`。
2. `RILL_SKILLS_DIRS` 中以 `:` 分隔的每个绝对路径（[`configuredSkillDirs()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/resources.ts#L309-L321)）。相对路径、缺失目录和指向目录的符号链接产生诊断并跳过；作用域根目录本身也可以是单个 Skill 目录。
3. `~/.rill/skills/`。
4. `~/.agents/skills/`。

一个目录直接包含 `SKILL.md` 就视为一个 Skill，不再向下递归；否则在作用域内最多向下扫描四层分组目录。目录项按名称排序，跳过隐藏项（以 `.` 开头）和 `node_modules`。重复判断使用目录的 `realpath`，同一目录经不同配置路径出现也只加入一次。`~/.rill/skills/` 排在额外目录之后、`~/.agents/skills/` 之前，是 Rill 自己的用户级 Skill 目录；Midi Rill 启动器也使用同一顺序并会在缺失时以 700 权限创建它。

### 4.2 解析与校验

Rill 复用 `@earendil-works/pi-coding-agent` 导出的 `parseFrontmatter()` 拆分 YAML 与正文，但字段校验、大小限制和链接拒绝都由 Rill 执行（[`parseSkill()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/resources.ts#L212-L241)）：

| 项目 | 规则 |
|---|---|
| 文件 | 必须名为 `SKILL.md`，普通 UTF-8 文本，最多 32 KiB，无 NUL，硬链接数为 1，不能是符号链接 |
| `name` | 必填字符串，最多 64 字符，只允许小写字母、数字和单个连字符，首尾必须是字母或数字 |
| `description` | 必填字符串，按 Unicode 字符最多 1,024 个；展示时控制字符替换为空格并合并空白 |
| 其他 frontmatter | 忽略，因此 Skill 不能通过字段声明工具权限 |
| 目录总数 | 最多 100 个 Skill、约 16 KiB 目录元数据；一次扫描最多 2,000 个目录项、最多 100 条诊断 |

无效 YAML、缺字段、错误类型、错误名字、过长描述、二进制文件、链接、碰撞和超限都会进入 `diagnostics`，不会让整个回合失败；对应 Skill 只是不出现在目录中。

### 4.3 打开路径的每个组成部分

只对叶子使用 `O_NOFOLLOW` 不足以阻止发现之后把上层目录替换成符号链接。因此 [resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/resources.ts#L158-L206) 从固定的根描述符开始，逐段通过 `/proc/self/fd/<fd>/<part>` 打开目录，对每段使用 `O_DIRECTORY | O_NOFOLLOW`；出现 `..`、链接或非目录立即拒绝。读取文件时使用 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`，并在打开后的描述符上再次 `fstat` 检查类型和硬链接数。这个约束同样适用于 `SKILL.md` 和 Skill 内资源文件，是 [事故 004](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/004-skill-history-and-paths.md) 修复的一部分。

## 5. 渐进披露与 `skill` 工具

系统提示词只放每个 Skill 的 `name`、`description` 和 `source`，位于 `<available_skills>` 块，不包含正文或附件内容（[`buildSkillMetadata()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/resources.ts#L620-L635)），展示前转义 XML 特殊字符。目录很小，模型先判断是否匹配，再按需读取正文。

发现至少一个 Skill 时，[`createSkillTool()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/skill-tool.ts#L16-L67) 返回名为 `skill` 的 `AgentTool`：

- 参数 `{ name: string, resource?: string }`，`constrainedSampling: false`，因为 `resource` 可选，严格采样会把它变成必填 `null`（与 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/002-optional-tool-arguments.md) 同类）。
- 不带 `resource` 时加载 `SKILL.md` 正文并返回正文和受限附件路径列表（最多 50 个文件、三层子目录、最多 300 个目录项），不返回附件内容。
- 带 `resource` 时要求该 Skill 在**当前回合**已加载过，再读取相对路径下的单个文本文件，最多 32 KiB。路径拒绝绝对路径、`file://`、`~`、`..`、空路径、链接和硬链接。
- 同一个 Skill 在同一个工具实例中再次加载不重复正文，只返回提示；手动选中并写入系统提示词的 Skill 标记为 `preloaded`，模型再次调用时提示已在系统提示词中，但仍可读取附件。
- 每次读取重新校验当前 `SKILL.md` 的 `name` 与发现时一致；文件被改名、删除或改坏时返回错误。Skill 附带的脚本不会自动运行；执行仍需精确 `--allow-bash COMMAND`。

工具实例的 `loaded` 集合只在当前回合有效，下一个回合创建新实例。测试用 `strace` 确认发现阶段与每次 `skill` 调用各打开一次 `SKILL.md`。

## 6. 手动选择、会话与历史边界

`rill model --skill NAME` 为本次调用预选一个 Skill；`rill chat` 中 `/skill NAME` 先刷新目录、读取当前正文，并在 `/session` 中显示 `Selected Skill: NAME`。选择只作用于**下一条消息**：

- 提交时 `send()` 把名字交给运行时 `turn` 操作，由 `conversation.run()` 按当前目录和文件重新加载；如果 Skill 刚被删除或改成无效文件，回合在模型请求前被拒绝，草稿留在编辑器里。
- 选中的正文由 `formatSelectedSkill()` 放进本回合系统提示词的 `<selected_skill>` 块，不写成 `system` 或用户消息。
- 回合结束清空选择；取消、`/new`、`/resume` 也清空；另一个进程推进会话导致 `start` 事件刷新历史时保留当前选择。
- 没有手动选择时，模型可自行调用 `skill` 工具；工具结果作为普通对话历史保存，但其 `details` 让终端显示 `Tool skill · Succeeded · alpha (project)` 或 `alpha/references/note.md`，恢复会话时据此重放该行。

保存对话在 Durable 中保留原始 `skill` 工具结果（包括正文和资源文本）供本机查看；但 [`historicalMessage()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/session.ts#L35-L51) 在构造模型历史和压缩投影时会把**之前回合**中成功的 `skill` 工具结果替换为：

```text
Skill content from an earlier turn is omitted. Load the current Skill again if needed.
```

工具调用与结果的 ID 配对保留，摘要请求同样看不到旧 Skill 正文和附件文本；同一个 `historicalMessage()` 也把之前回合的 `history` 工具结果替换为 `Earlier history lookup omitted.`，把旧 `task_status` 工具结果替换为 `Earlier task snapshot omitted. Check current task status.`。下一回合系统提示词里的目录和手动选中正文都来自当前文件。用户或助手消息中主动引用的旧内容不会被改写。这个行为对应 [事故 004](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/004-skill-history-and-paths.md)：不能把删除或替换掉的 Skill 文本当成当前指令继续发送。

当前版本的 `historicalMessage()` 还处理输出长度截断：如果一条 assistant 消息的 `stopReason === "length"` 且包含 `toolCall`，投影中会去掉这些未执行的调用片段，同时保留原始记录。这样下一轮请求不会出现没有配对结果、也未执行的工具调用（[事故 013](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/013-truncated-tool-request.md)）。当前回合的消息不受旧 Skill/history 省略影响，只有当前回合发生截断时才按上述规则清理。

## 7. 上下文预算与聊天状态

项目指令、Skill 目录元数据和手动选中正文都属于本回合系统提示词，计入 `context.ts` 的同一套输入预算；未选中的 Skill 正文不在提示词里。它们不会复制进历史消息，也不进入压缩摘要请求：

- 很大项目指令文件截断到 32 KiB 后仍可能单独超出很小的 `RILL_CONTEXT_WINDOW`，此时回合在第一次模型请求前停止，结构化报告带 `context`、`resources` 和 `mcp`；
- 未选中的长 Skill 只占目录元数据，普通问题仍可发送；用 `--skill` 或 `/skill` 选中后正文计入本回合预算，放不下时停止；
- 压缩只摘要早期对话，当前系统提示词、目录和选中正文在每次请求时重新组装。

完整状态由 `/session` 的 `statusReport()` 生成，一行显示 `Project instructions: none`、`AGENTS.md loaded (N B)`、`AGENTS.md not loaded (use --trust-project)`、`AGENTS.md rejected (reason)`，以及 `Skills: N`、可选 `MCP: ...` 和 `Selected Skill: NAME`。页脚只显示路径、可选分支、权限、模型与 `Effort`、上下文比例和后台任务计数，完整信息用 `/session`。`/skills` 列出作用域来源、路径、描述、跳过项目 Skills 的提示和忽略原因；诊断不包含文件内容。MCP 在聊天中通过 `mcp` 事件更新工具声明与状态。

后台 worker 回合使用同一套资源加载和工具规则，但不会得到源对话的手动选中 Skill；它按 worker 自己的当前 `trustProject` 和 Skill 目录发现 Skills，系统提示词包含任务提示词和当前工作区说明。

## 8. 测试与小实验

```bash
cd /root/Code/rill-agent
node --test packages/agent/test/resources.test.ts packages/cli/test/resources-cli.test.ts packages/cli/test/chat-resources.test.ts
```

- [packages/agent/test/resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/resources.test.ts)（7 个测试）在临时目录直接验证指令信任、回退、截断和链接拒绝，Skill 作用域优先级（含 `~/.rill/skills/` 与 `~/.agents/skills/` 的顺序和碰撞）、额外目录和诊断，正文/资源读取、重复加载、过期文件、目录限制，以及被替换祖先目录的逃逸回归。
- [packages/cli/test/resources-cli.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/resources-cli.test.ts)（10 个测试，部分需要 `strace`）通过真实 `./rill model` 和脚本化 fetch 检查请求体：不信任不加载、编辑后重新加载、恢复会话不保留旧规则、Skill 正文按需出现、权限升级被拒绝、压缩不把当前指令或选中正文写进历史、旧 Skill 结果在后续请求中被省略、截断的工具片段不进入下一请求、`~/.pi` 不被访问、`SKILL.md` 读取次数受控。
- [packages/cli/test/chat-resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-resources.test.ts)（8 个测试）验证两个客户端发送相同默认身份和顺序拼接的附加说明、工作区、项目指令、Skill 目录与选中正文；无资源请求仍带身份；还覆盖 `/skills`、`/skill`、`/session`、删除后拒绝、自动选择、取消清理、会话恢复重放工具详情和压缩后的提示来源。

小实验：

```bash
demo=$(mktemp -d)
printf 'Reply with the project rule word.\n' > "$demo/AGENTS.md"
mkdir -p "$demo/.agents/skills/alpha"
cat > "$demo/.agents/skills/alpha/SKILL.md" <<'MD'
---
name: alpha
description: Use for alpha checks.
---
BODY_ALPHA
MD
./rill model --workspace "$demo" --trust-project 'What rules apply?'
```

去掉 `--trust-project` 后，`report.resources.projectInstructions.state` 变为 `untrusted`、`projectSkillsSkipped` 为 `true`，工具列表只有 `echo` 和 `read`。加上 `--skill alpha` 可观察 `selected_skill` 进入第一条系统消息，`report.resources.selectedSkill` 为 `alpha`。

思考题：

1. 为什么未受信任的项目指令报告文件名和 `untrusted`，而不是直接忽略成 `none`？这对终端提示有什么帮助？
2. 为什么 `historicalMessage()` 保留工具调用与结果的配对，只替换成功 `skill` 结果的内容，而不是删除整条记录？删掉配对会违反哪条协议要求？
3. 当前 `historicalMessage()` 为什么还要清理长度截断的 `toolCall` 片段？它在数据库里的原始消息和发给模型的投影之间有什么区别？
4. `skill` 工具按回合跟踪已加载名字，却不把加载状态写入保存对话。下一次回合想读取附件时为什么必须先重新加载正文？
5. 缓存 `loadTurnResources()` 的结果会提高性能，但哪些场景会因此把已删除或已改名的 Skill 正文继续发给模型？

继续阅读：[本地 MCP 工具](./mcp-tools.md)、[上下文预算与压缩](./context-compaction.md)、[会话保存与恢复](./saved-sessions.md)、[后台任务、工作线与委派](./background-tasks.md)、[Phase 2 第三步日志](../journal/phase-2-step-3.md) 和 [Phase 3 第二步日志](../journal/phase-3-step-2.md)。
