---
title: 项目指令与 Skills
---

源码基线：[`b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/tree/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2)。

每回合的系统提示词由一个共享的 [packages/agent/src/system-prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/system-prompt.ts) 组装：它先写入 Rill 的固定身份、简短介绍规则和仅被询问时回答的当前模型 ID，再按需加入 `RILL_SYSTEM_PROMPT` 作为附加说明、工作区路径与读写权限、项目指令、Skill 目录和手动选中的 Skill。工作区里的规则和可复用流程需要从文件加载并接受显式信任。Phase 2 第三步让两个终端客户端在每个回合开始时通过同一个 [packages/agent/src/resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/resources.ts) 读取项目指令、发现 Skills，并提供一个可选的 `skill` 工具按需加载正文和资源文件。本页从信任边界、文件读取和渐进披露读到会话投影与测试；工作区权限与沙箱见 [工作区工具与权限隔离](./workspace-tools.md)，MCP 工具见 [本地 MCP 工具](./mcp-tools.md)。

## 1. 为什么需要显式的信任边界

项目里的 `AGENTS.md` 和 Skills 会把文本放进入本回合的系统提示词，相当于让仓库作者影响模型行为。Rill 不自动读取它们：只有同时传入 `--workspace DIR` 和 `--trust-project` 才加载工作区根目录的指令文件和 `<workspace>/.agents/skills/`。没有 `--trust-project` 时：

- 检测到的 `AGENTS.md` 或 `CLAUDE.md` 状态是 `untrusted`，内容不会进入提示词；
- 项目 Skills 不出现在目录中，`skills.projectSkipped` 为 `true`；
- 用户目录和 `RILL_SKILLS_DIRS` 中的 Skills 仍然可用，因为它们本来就是调用者显式配置或属于当前用户的目录；
- Rill 不读取 `~/.pi`、Pi 的默认 Skill 目录或父目录中的指令文件，也不启动 Pi CLI。

这份信任和 `--allow-write`、`--allow-bash` 一样只属于当前进程或当前调用，不写入会话，恢复会话不会恢复它。两个客户端每次都按当前参数重新加载，所以修改工作区里的规则或 Skill 后，下一回合立即生效。

## 2. 入口与调用顺序

[packages/cli/src/terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/terminal.ts#L26-L120) 为 `rill model` 增加 `--trust-project`（必须配合 `--workspace`）和 `--skill NAME`。`rill chat` 启动时接受 `--trust-project`，聊天中通过 `/skills` 查看、通过 `/skill NAME` 选择。

共享入口 [packages/agent/src/execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/execute.ts#L112-L230) 在选定模型之后、连接 MCP 和发出 `start` 之前依次处理资源：

1. `loadTurnResources({ workspace, trustProject })` 读取项目指令并发现 Skills。
2. 如果请求带有 `selectedSkill`，在当前目录中查找同名 Skill 并用 `loadSkillBody()` 读取正文；找不到、无法读取或文件改名/删除时返回 `rejected`，退出码 2，不发出模型请求。
3. 只要发现至少一个 Skill，就创建 `skill` 工具；有手动选择的 Skill 时把名字作为 `preloaded` 传入。
4. `buildTurnSystemPrompt(model, resources, selected, workspace)` 生成本回合完整的系统提示词并作为第一条 `system` 消息；`report.resources` 通过 `resourceSummary()` 返回结构化的资源摘要，`report.toolResults` 记录 `skill` 调用。

`rill chat` 在启动和 `/skills`、`/skill`、提交、回合结束、切换会话时调用 `refreshResources()` 重新加载资源并更新页脚和 `/status`；每次 `send()` 仍然把 `trustProject` 和选中 Skill 的名字交给 `executeTurn()`，由共享入口重新读取当前文件，而不是信任界面中的旧内容。

## 3. 项目指令：`loadProjectInstructions()`

[resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/resources.ts#L251-L276) 只检查工作区根目录的两个固定文件名：

- 只存在 `AGENTS.md` 时读取它；不存在时回退到 `CLAUDE.md`；两者都存在时只加载 `AGENTS.md`。
- 不递归子目录，不读取父目录，也不识别 `AGENTS.override.md` 这类 Pi 额外支持的文件。
- 通过工作区已打开的目录描述符 `/proc/self/fd/<fd>/*` 读取，使用 `O_NOFOLLOW`，并要求普通文件、硬链接数为 1、不含 NUL、是严格 UTF-8 文本。符号链接、硬链接、目录、二进制或权限错误返回 `rejected`，不会把部分内容放入提示词。
- 超过 32 KiB 的指令文件只截取前 32 KiB，并在末尾追加 `[Project instructions truncated at 32 KiB.]`；`bytes` 仍记录原文件大小，`truncated` 为 `true`。

`buildTurnSystemPrompt()`（[system-prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/system-prompt.ts#L11-L33)）按固定顺序拼接段落：先给出 Rill 身份和简短介绍规则，以及“被问到模型时回答当前 `provider/model ID`、Pi 提供运行时库、Orca 只有真实工具提供访问时才可说可用”的说明，再按下面的顺序追加其他段落：

1. 固定 Rill 身份说明，以及本次选中的 `provider/model ID`；身份说明明确指出 Rill 与底层模型、Pi 组件和 Orca 集成的区别，且附加说明、项目指令和 Skill 只是任务指导，不能改变身份或扩大权限。
2. 非空的 `RILL_SYSTEM_PROMPT`，标题改为 `Additional instructions:`；空字符串或纯空白不加入。
3. 传入工作区时的真实路径和本回合文件权限（`read-only` 或 `read and write`），要求使用相对路径且只用本回合授予的工具。
4. 已加载的非空项目指令，放在 `<project_instructions source="...">` 中，并附说明这些指令只是指导，不能授予工具访问或改变 Rill 的权限、预算和工作区限制。
5. 非空的 Skill 目录元数据，以及手动选中的 `<selected_skill>` 正文。

因此即使没有任何可选资源，系统提示词也不是空字符串；测试验证无资源时仍以 `You are Rill, an independent personal AI assistant.` 开头，且不带附加说明、工作区或资源块（[事故 007](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/007-assistant-identity.md)）。这些文本不复制到历史消息里。

## 4. Skill 目录、发现与限制

### 4.1 目录与优先级

[`discoverSkills()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/resources.ts#L459-L506) 按以下顺序扫描作用域，名字冲突时先扫描到的保留：

1. `<workspace>/.agents/skills/`，仅当 `--trust-project` 为真；否则只记录 `projectSkipped`。
2. `RILL_SKILLS_DIRS` 中以 `:` 分隔的每个绝对路径（[`configuredSkillDirs()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/resources.ts#L309-L312)）。相对路径、缺失目录和指向目录的符号链接会产生诊断并被跳过；作用域根目录本身也可以是单个 Skill 目录。
3. `~/.agents/skills/`。

一个目录若直接包含 `SKILL.md` 就被视为一个 Skill，不再向下递归；否则在作用域内最多向下扫描四层分组目录。目录项按名称排序，跳过隐藏项（以 `.` 开头）和 `node_modules`。判定是否重复使用目录的 `realpath`，因此同一目录通过不同 `RILL_SKILLS_DIRS` 路径重复配置也只加入一次。

### 4.2 解析与校验

Rill 复用 `@earendil-works/pi-coding-agent` 导出的 `parseFrontmatter()` 拆分 YAML 与正文，但字段校验、大小限制和链接拒绝都由 Rill 自己执行（[`parseSkill()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/resources.ts#L212-L241)）：

| 项目 | 规则 |
|---|---|
| 文件 | 必须是名为 `SKILL.md` 的普通 UTF-8 文本文件，最多 32 KiB，无 NUL，硬链接数为 1，不能是符号链接 |
| `name` | 必填字符串，最多 64 字符，只允许小写字母、数字和单个连字符，且首尾必须是字母或数字 |
| `description` | 必填字符串，按 Unicode 字符最多 1,024 个；展示时把所有控制字符替换为空格并合并空白 |
| 其他 frontmatter | 被忽略，所以 Skill 不能通过字段声明工具权限 |
| 目录总数 | 最多 100 个 Skill、约 16 KiB 目录元数据；一次扫描最多 2,000 个目录项，最多 100 条诊断 |

无效 YAML、缺字段、错误类型、错误名字、过长描述、二进制文件、链接、碰撞和超限都会进入 `diagnostics`，不会让整个回合失败；对应 Skill 只是不在可用目录中。

### 4.3 打开路径的每个组成部分

只对叶子使用 `O_NOFOLLOW` 不足以阻止攻击者在发现之后把某个上层目录换成符号链接。因此 [resources.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/resources.ts#L154-L204) 从固定的根描述符开始，逐段通过 `/proc/self/fd/<fd>/<part>` 打开目录，并对每一段使用 `O_DIRECTORY | O_NOFOLLOW`；出现 `..`、链接或非目录立即拒绝。读取文件时使用 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`，并在打开后的文件描述符上再次 `fstat` 检查类型和硬链接数。这个约束同样适用于 `SKILL.md` 和 Skill 内的资源文件，是 [事故 004](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/004-skill-history-and-paths.md) 修复的一部分。

## 5. 渐进披露与 `skill` 工具

系统提示词里只放每个 Skill 的 `name`、`description` 和 `source`，放在 `<available_skills>` 块中，不包含正文或附件内容（[`buildSkillMetadata()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/resources.ts#L613-L628)）。展示前对 XML 特殊字符转义。这样目录本身很小，模型先判断任务是否匹配某个 Skill，再按需读取正文。

发现至少一个 Skill 时，[`createSkillTool()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/skill-tool.ts#L16-L67) 返回一个名为 `skill` 的 `AgentTool`：

- 参数为 `{ name: string, resource?: string }`，`constrainedSampling: false`，因为 `resource` 可选，Pi 的严格采样会把它变成必填 `null`（与 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/002-optional-tool-arguments.md) 的同类问题一致）。
- 不带 `resource` 时加载 `SKILL.md` 正文并返回正文和一份受限的附件路径列表（最多 50 个文件、三层子目录、最多 300 个目录项）；不返回附件内容。
- 带 `resource` 时要求 `name` 对应的 Skill 在**本次工具调用所在的回合**已加载过，再读取相对路径下的单个文本文件，最多 32 KiB。路径拒绝绝对路径、`file://`、`~`、`..`、空路径、链接和硬链接。
- 同一个 Skill 在同一个工具实例中再次加载时，不重复正文，只返回提示；手动选中并已写入系统提示词的 Skill 标记为 `preloaded`，模型再次调用时提示「已在系统提示词中」，但仍可读取它的附件。
- 每次读取都会重新校验当前 `SKILL.md` 的 `name` 与发现时一致；文件被改名、删除或改坏时返回错误。Skill 里附带的脚本不会被自动运行；要执行它仍然只能用已有的精确 `--allow-bash COMMAND`。

工具实例的 `loaded` 集合只在当前回合内有效；下一个回合会创建新的实例。测试用 `strace` 确认发现阶段与每次 `skill` 调用各打开一次 `SKILL.md`，避免重复解析。

## 6. 手动选择、会话与历史边界

`rill model --skill NAME` 只为本次调用预选一个 Skill；`rill chat` 中 `/skill NAME` 先刷新目录、读取当前正文，并在 `/status` 中显示 `Selected Skill: NAME`。选择只作用于**下一条消息**：

- 提交时 `send()` 把名字交给 `executeTurn()`，由共享入口按当前目录和文件重新加载；如果 Skill 刚被删除或修改成无效文件，回合在发出模型请求前以退出码 2 拒绝，草稿留在编辑器里。
- 选中的正文由 `formatSelectedSkill()` 放进本回合系统提示词的 `<selected_skill>` 块，不会作为 `system` 或用户消息写进会话。
- 回合结束后清空选择；取消回合、`/new`、`/resume` 也会清空。另一个进程推进会话导致 `start` 事件刷新历史时保留当前选择，因为那仍然是用户为本条消息选定的 Skill。
- 没有手动选择时，模型可以自行调用 `skill` 工具；工具结果作为普通对话历史保存，但响应中的 `details` 让终端显示 `Tool skill · Succeeded · alpha (project)` 或 `alpha/references/note.md`，恢复会话时根据保存的 `details` 重放该行。

会话文件会保留原始 `skill` 工具结果（包括正文和资源文本），供本机查看；但 [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L46-L78) 的 `historicalMessage()` 在构造模型历史和压缩投影时，会把**之前回合**中成功的 `skill` 工具结果替换为：

```text
Skill content from an earlier turn is omitted. Load the current Skill again if needed.
```

工具调用与结果的 ID 配对仍然保留，摘要请求同样看不到旧 Skill 正文和附件文本；同一个 `historicalMessage()` 也会把之前回合的 `history` 工具结果替换为 `Earlier history lookup omitted.`。下一回合系统提示词里的目录和手动选中的正文都来自当前文件。用户或助手消息中主动引用的旧内容不会被改写。这个行为对应 [事故 004](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/004-skill-history-and-paths.md)：不能把删除或替换掉的 Skill 文本当成当前指令继续发送。

## 7. 上下文预算与聊天状态

项目指令、Skill 目录元数据和手动选中的 Skill 正文都属于本回合系统提示词，因此计入 `context.ts` 的同一套输入预算；未选中的 Skill 正文不在提示词里。它们不会被复制进历史消息，也不进入压缩摘要请求。结果是：

- 一个很大的项目指令文件在截断到 32 KiB 后仍可能单独超出很小的 `RILL_CONTEXT_WINDOW`，此时回合在第一次模型请求前停止并报告 `Context exceeds the input budget...`；
- 未选中的长 Skill 只占目录元数据，普通问题仍可发送；用 `--skill` 手动选中它后，正文计入本回合预算，放不下时会话停止；
- 压缩只摘要早期对话，当前系统提示词、目录和选中正文在每次请求时重新组装。

完整状态由 `/status` 的 [`statusReport()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/status.ts#L119-L135) 生成，其中一行显示 `Project instructions: none`、`AGENTS.md loaded (N B)`、`AGENTS.md not loaded (use --trust-project)`、`AGENTS.md rejected (reason)`，以及 `Skills: N`、可选的 `MCP: ...` 和 `Selected Skill: NAME`。底部页脚在 [status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/src/status.ts#L139-L176) 中只显示路径、可选分支、权限、模型/推理档位和上下文比例；项目指令和 Skill 的完整信息用 `/status` 查看。打开 `/skills` 会列出作用域来源、路径、描述、跳过项目 Skills 的提示和忽略原因；诊断消息不包含文件内容。

## 8. 测试与小实验

无需真实模型即可运行资源相关测试：

```bash
cd /root/Code/rill-agent
node --test packages/agent/test/resources.test.ts packages/cli/test/resources-cli.test.ts packages/cli/test/chat-resources.test.ts
```

- [packages/agent/test/resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/resources.test.ts#L57-L379)（6 个测试）在临时目录中直接验证指令文件的信任、回退、截断和链接拒绝，Skill 作用域优先级、碰撞和诊断，正文/资源读取、工具重复加载、过期文件、目录限制以及被替换祖先目录的逃逸回归。
- [packages/cli/test/resources-cli.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/resources-cli.test.ts#L103-L466)（9 个测试，其中两个需要 `strace`）通过真实 `./rill model` 启动器和脚本化 `fetch` 检查请求体：不信任时不加载，编辑后重新加载，恢复会话不保留旧规则，Skill 正文按需出现，权限请求被拒绝，压缩不把当前指令或选中正文写进历史，旧 Skill 结果在后续请求中被省略，`~/.pi` 不被访问，`SKILL.md` 读取次数受控。
- [packages/cli/test/chat-resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat-resources.test.ts#L70-L366)（8 个测试）验证两个客户端发送相同的默认 Rill 身份和按顺序拼接的附加说明、工作区、项目指令、Skill 目录与选中正文，无资源请求仍带身份；还覆盖 `/skills`、`/skill`、`/status`、删除后拒绝、自动选择、取消清理、会话恢复时重放工具详情以及压缩后的提示词来源。

做一个只用合成文件的小实验：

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

把 `--trust-project` 去掉后，`report.resources.projectInstructions.state` 变为 `untrusted`、`projectSkillsSkipped` 为 `true`，工具列表中也只有 `echo` 和 `read`。加上 `--skill alpha` 可以观察 `selected_skill` 进入第一条系统消息、同时 `report.resources.selectedSkill` 为 `alpha`。

思考题：

1. 为什么未受信任的项目指令要报告文件名却是 `untrusted`，而不是直接忽略成 `none`？这对终端提示有什么帮助？
2. 为什么 `historicalMessage()` 保留工具调用与结果配对，只替换成功 `skill` 结果的内容，而不是删掉整条记录？如果删掉配对，恢复后的下一次请求会违反哪条协议要求？
3. 缓存 `loadTurnResources()` 的结果可能提高性能，但哪些场景会因此把已删除或已改名的 Skill 正文继续发给模型？
4. `skill` 工具按回合跟踪已加载名字，却不把加载状态写入会话。下一次对话想读取附件时为什么必须先重新加载正文？这对应哪条「不要自动重放」的原则？

继续阅读：[本地 MCP 工具](./mcp-tools.md)、[上下文预算与压缩](./context-compaction.md)、[会话保存与恢复](./saved-sessions.md)、[Phase 2 第三步日志](../journal/phase-2-step-3.md) 和 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)。第五步的摘要输入处理和默认关闭的实验性 `history` 工具见 [第五步日志](../journal/phase-2-step-5.md)。
