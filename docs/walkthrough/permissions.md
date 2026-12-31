---
title: 全局命令、权限模式与审批
---

源码基线：[`a360db5`](https://github.com/carterwayneskhizeine/rill-agent/tree/a360db5911399266869808a2f39030b27398fb3c)。

终端 Rill 同时提供基于启动参数的显式授权和全局入口。所有者在项目目录直接运行 `rill` 就能开始聊天，在聊天中用 `/permissions` 在 Ask for approval、Approve for me、Full Access 和 Read Only 之间切换；需要确认的写入、编辑、Bash 或 MCP 调用会弹出审批对话框。策略由代码实施，模型、项目指令、Skills 和历史都不能提高当前模式。本页从启动器读到权限规则、审批通道、工作区沙箱、后台 worker 和测试；工作区文件工具与沙箱细节见[工作区工具与权限隔离](./workspace-tools.md)，TUI 命令和显示见[交互式终端 rill chat](./interactive-chat.md)。

## 1. 全局 `rill` 启动器

[rill](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/rill#L33-L49) 在没有子命令且没有 `-h`/`--help` 时进入默认分支：

- 扫描参数，如果已经提供 `--workspace` 或 `--workspace=...`，直接把它交给 `packages/cli/src/chat.ts`。
- 否则把当前目录 `$PWD` 作为工作区，执行 `chat.ts --workspace "$PWD" "$@"`；其余参数原样透传，所以 `rill --trust-project --allow-all` 或 `rill --permissions ask` 可以直接使用。
- `rill chat`、`rill model`、`rill task`、`rill runtime` 和 `rill midi` 子命令照常工作。启动器只运行 Rill 自己的客户端，不依赖运行中的 Roam，也不调用上游 Pi CLI 或读取 `~/.pi`。
- `rill midi` 的净环境保留 `PATH`，因为 Node 可执行文件和 `npm` 子进程需要在没有继承其他环境的情况下找到命令；其他变量不传递。

把仓库中的 `rill` 链接到 PATH 上的目录即可全局调用：

```bash
ln -s /path/to/rill-agent/rill "$HOME/.local/bin/rill"
cd ~/Code/Project
rill --permissions ask
```

## 2. 四种模式与兼容旧参数

模式常量、标签和授予关系在 [packages/tools/src/permissions.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/permissions.ts#L1-L42)。`PermissionMode` 有四种可选值加一个内部保留的 `"legacy"`：

| 模式 | `/permissions` 值 | `write` | `commands` | 行为 |
|---|---|---|---|---|
| Read Only | `read-only` | `false` | `[]` | 只提供 `read`；拒绝写入、编辑、Bash、MCP 和其他外部副作用 |
| Ask for approval | `ask` | `true` | `"workspace"` | 读工作区自由；每次 `write`、`edit`、Bash 和 MCP 调用先询问 |
| Approve for me | `approve` | `true` | `"workspace"` | 工作区内常规写入/编辑和规则内的常规 Bash 自动允许；越界、危险或高风险操作与 MCP 仍询问 |
| Full Access | `full` | `true` | `"workspace"` | 明确授权工作区内的读、写、编辑、Bash 和启动 allowlist 内的 MCP，不逐次确认 |
| legacy | — | 启动参数 | 启动参数 | 保留旧 `--allow-write`、`--allow-bash COMMAND` 和 MCP allowlist 的原行为 |

[`modeGrant()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/permissions.ts#L33-L37) 把模式映射为 `write` 和 `commands`。注意除 Read Only 外的三种模式都把 Bash 授予为 `"workspace"`：它们使用下一节的工作区沙箱，而不是宿主机无限制 Shell；`"host"` 仅保留在 `BashCommands` 类型中，不由当前模式或启动参数选择。`modeToolNames()` 给状态显示列出可用工具名。

启动参数由 [chat.ts 的 `main()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L792-L830) 解析：

- `--permissions ask|approve|full|read-only` 直接进入对应模式；非法值返回 2。
- `--permissions` 不能与 `--allow-all`、`--allow-write` 或 `--allow-bash` 同时使用，组合会以用法错误退出 2。
- `--allow-all` 是 Full Access 的旧拼写，并优先于旧的 `--allow-write`、`--allow-bash`；不带任何参数时仍是只读。
- 旧的 `--allow-write`、`--allow-bash COMMAND` 继续使用 `legacy` 状态，保持原行为和原精确命令沙箱。
- 模式只属于当前进程；`/new` 和 `/resume` 保留当前进程选中的模式，但保存对话不保存模式，新进程重新启动时回到自己的启动状态。聊天中切换模式通过 `activeSend({ permission: { mode } })` 通知正在运行的回合，后续工具调用读取新模式。

模式在聊天中的入口是 [`choosePermissions()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L332-L351)：`/permissions` 打开 Pi TUI 选择框并高亮当前模式，Esc 保留原值；`/permissions MODE` 直接切换；`applyPermission()` 立即刷新页脚并显示说明。完整状态 `/session` 和页脚由 [status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/status.ts#L64-L83) 输出模式标签（例如 `Full Access`），没有模式时回到 `Write enabled · Workspace Bash (sandboxed)` 或旧的 `Bash allowed (...)` 摘要。

## 3. 代码中的权限门

每个回合由 [`conversations.run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L349-L362) 创建 [`createPermissionGate()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/permissions.ts#L63-L122)。它接收初始模式、旧授权、一个可动态读取模式的 `getMode` 和可选的 `approve` 回调。工具真正执行前，[conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L544-L564) 先检查同一个调用 ID 是否已经执行过，再调用 `gate.authorize()`，通过后才写入工具意图并执行。被拒绝的调用返回配对的错误结果，不改文件，也不重复已执行的调用。

`authorize()` 的规则按顺序判断：

1. `legacy` 模式不检查，完全沿用旧参数和工具表。
2. `echo`、`read`、`skill`、`history`、`task_status`、`delegate` 在四种模式都无需审批；其中 `delegate` 创建的后台 worker 会继承当前模式，见第 6 节。
3. `read-only` 拒绝其他所有工具，包括写入、编辑、Bash 和 MCP。
4. `write`/`edit`：`approve` 且目标通过 `relativeFile()` 校验为工作区内路径时自动允许；`full` 且提供了路径时自动允许；其他情况（包括 `ask` 模式、缺失路径或越界目标）调用 `ask()`。
5. `bash`：`full` 自动允许；`approve` 用 `classifyBash()` 判断是否为常规命令，常规则允许，否则询问；`ask` 总是询问。
6. `mcp__*`：`full` 自动允许（仍受启动时 `allowedTools` 限制）；`ask` 和 `approve` 每次都询问，因为 MCP 进程在沙箱之外。
7. 其他未知工具在非 legacy 模式下直接拒绝。

`ask()` 在没有交互客户端时不会放行，而是抛出 `Denied. This operation needs user approval, but no interactive client is available.`；用户选择 `deny` 返回 `Denied. The user declined this operation.`，选择 `cancel` 则中止回合。审批请求会限制 `write` 内容预览前 240 个字符，MCP 参数预览前 400 个字符。

## 4. Approve for me 的显式 Bash 规则

Approve for me 不使用模型判断，而由 [`classifyBash()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/permissions.ts#L173-L247) 按固定规则分类。只有整条命令的每个简单段都使用工作区内的允许程序和参数时才标为 `routine: true`：

- 拒绝控制字符、反引号、`$()`、`${...}`、`$NAME`、`~`、进程替换，以及未闭合引号或不支持的 shell 语法。
- 按顶层 `;`、换行、`&&`、`||`、`|` 拆段，允许简单引号和常规 `2>&1` 类重定向；重定向目标必须是工作区内相对路径或 `/dev/null`。
- 任何参数出现 `..`、以 `/` 开头或 `~` 开头都视为越界；直接执行带 `/` 的路径也需审批。
- `destructiveCommands` 集合（`rm`、`chmod`、`dd`、`mount`、`kill`、`sudo`、包管理器、`curl`、`ssh`、`docker`、`bash`/`sh`/`python`/`env` 等）和不在 `routineCommands` 白名单中的程序都需审批。白名单包含 `cat`、`ls`、`grep`、`find`、`node`、`npm`、`tsc`、`eslint`、`vitest`、`mkdir`、`cp`、`mv`、`git` 等常见命令。
- [`checkProgram()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/permissions.ts#L249-L275) 进一步收紧：`node` 拒绝 `-e`/`--eval`/`-p`/`--print`/`--input-type`/实验选项；`npm` 只允许 `test`、`run`、`start`；`find` 拒绝 `-delete`、`-exec*`、`-ok*`；`git` 只允许读操作和 `add`、`commit`，且 `commit --amend` 需审批。

这只是内置规则，不是对程序行为的完整分析：白名单程序仍可能通过自身参数或读取的文件产生副作用。规则有疑问时 `classifyBash()` 返回非 routine 和原因，交给用户审批。

## 5. 工作区 Bash 沙箱

权限模式把 Bash 设为 `BashCommands = "workspace"`（[bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/bash.ts#L8-L24)）。[`runCommand()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/bash.ts#L49-L78) 对这个值调用 `runSandbox(..., { write: true, network: true })`：

| Bubblewrap 参数 | 效果 |
|---|---|
| `--unshare-all --share-net` | 隔离 PID/IPC/UTS 等命名空间，但保留网络访问 |
| `--bind-fd 3 /work` | 把工作区描述符挂载为可读写的 `/work`；宿主其他目录没有挂载 |
| `--ro-bind /usr/bin /usr/lib`、`/lib64` 与 `/runtime/node` 等 | 只读提供系统程序、库和当前 Node 可执行文件 |
| `--dev /dev --tmpfs /tmp` | 私有设备与临时目录 |
| `--clearenv --setenv PATH ...` | 清除宿主环境，不继承 `HOME`、API 密钥或 `~/.rill` |
| `--cap-drop ALL`、`--die-with-parent`、`--new-session` | 去掉 Linux capabilities 并随父进程退出 |

因此 Full Access 的“完整访问”指**授权工作区内**的完整操作和网络访问，而不是整台机器：沙箱看不到宿主 home、`~/.rill` 和其他私有目录，`../outside` 的写入落在沙箱视图之外，无法改动宿主文件。旧的精确 `--allow-bash` 仍使用只读工作区且没有网络的沙箱。代码中保留的 `"host"` 分支对应直接调用 `createLocalBashOperations()` 的内部兼容路径，当前 CLI 启动参数和权限模式都不会授予 `"host"`；Bubblewrap 不可用时一律失败关闭，不回退到宿主执行。

两种沙箱模式仍共用内存尾部截断（默认 30 秒、最大 60 秒超时，最后 2,000 行或 50 KiB）、取消时 `SIGKILL`、`[Earlier output omitted]` 标记和结构化退出码。精确命令、`--allow-write`、`--allow-bash` 的历史含义见[工作区工具与权限隔离](./workspace-tools.md)。

## 6. 审批对话框、运行时通道与并发

审批不是终端本地直接执行，而是经过本地运行时的连接通道：

1. [runtime-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-server.ts#L54-L94) 为每个 Unix socket 连接创建 `Channel`，保存当前模式和等待中的审批 ID，通过 `send({ approval: request })` 发出请求。
2. [runtime-client.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/runtime-client.ts#L59-L78) 收到 `approval` 帧后按 ID 去重，调用客户端传入的 `approve` 回调；决定以 `{ approval: { id, decision } }` 写回 socket。连接关闭或请求 abort 时，运行时把尚未回答的审批按 `cancel` 结束。
3. 聊天的 [`requestApproval()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat.ts#L353-L383) 用 `view.choose()` 把编辑器替换成选择框，标题包含操作类型、目标路径或确切命令、写入内容预览和原因；选项为 **Approve once**、**Deny**、**Cancel turn**。Esc 或取消选择会中止当前回合；Ctrl+C 在等待审批时也能取消回合并回到编辑器；终端终止信号不等待回答直接结束进程。
4. 模式切换和审批回复共用同一连接：`runtime-server.ts` 在已准入连接上解析 `permission` 或 `approval` 帧，其他帧会关闭连接；`channel.setMode()` 让进行中的回合后续工具调用立刻使用新模式。

同一个回合中重复的工具请求仍受既有 `seen` 参数去重检查；`executedCalls` 集合阻止同一调用 ID 被执行第二次。审批只授权当前这一次调用，不会变成常驻规则，也不会写入保存对话。

## 7. 后台 worker 与 MCP

[conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L397-L414) 的 `delegate` 工具在执行时读取当前 `gate.mode()`，并用 `modeGrant()` 把模式和对应的 `write`/`commands` 写进任务授权；`task-phase.ts` 和 `task.ts` 继续携带 `permissionMode`。因此：

- 在 Full Access 中派发的 worker 在工作区沙箱内可以读写文件和运行 Bash；在 Read Only 中派发的 worker 保持只读，写入和 Bash 被拒绝。
- 在 Ask for approval 中，没有交互客户端的后台 worker 无法回答审批，所有需要确认的写入、编辑和 Bash 都会以 `Denied ... no interactive client` 失败；Approve for me 只允许规则内常规操作，其他操作同样因无客户端被拒绝。
- `readOnly: true` 的任务仍强制 `write: false`、`commands: []` 和 `permissionMode: "read-only"`，恢复时不会放宽。worker 的模式在派发时固定；聊天中 `/tasks resume` 使用当前聊天的新授权和当前模式，不从旧进程恢复旧模式。

MCP 服务器是工作区沙箱之外的受信任进程。Read Only 拒绝其工具调用；Ask for approval 和 Approve for me 每次调用都询问；Full Access 允许启动 allowlist 中的工具。`legacy` 启动仍按旧的显式 `allowedTools` 放行，不弹审批。MCP 服务器在 Read Only 下仍可能由配置启动，因此它自身的文件系统和服务访问不受 Rill 沙箱限制。

## 8. 显示、思考与测试

- 页脚显示模式标签（窄屏缩写 `Ask`、`Approve`）以及可选的 `MCP`；`/session` 的第一行包含模式、分支和 MCP。`/new` 保留当前进程模式，恢复旧会话不恢复旧模式。
- 可见思考默认展开：`ChatView` 用 `thinkingExpanded = true`、`toolExpanded = false` 分别记录状态，`reply` 渲染时 `hideThinkingBlock` 为 false；点击思考区域可折叠为 `Thinking…… ▸ Expand · Ctrl+O`。`Ctrl+O` 在两者都展开时全部折叠，否则全部展开，并决定新块初始状态（[chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat-view.ts#L177-L179)、[设初始状态](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/src/chat-view.ts#L421-L427)）。
- 工具与 CLI 单元测试直接运行权限门和 Bash 规则；tmux 集成测试通过全局链接的 `rill` 在合成工作区验证模式切换、审批、拒绝、重复请求阻止、后台 worker 和恢复不继承 Full Access。源码仓库 `docs/evaluation.md#global-terminal-command-and-permission-modes` 还记录了真实模型的 Ask for approval 写入审批和 Full Access Bash 验证。

```bash
cd /root/Code/rill-agent
node --test packages/cli/test/permissions.test.ts packages/tools/test/permissions.test.ts
```

本次文档更新运行了上述权限测试和 Midi 升级测试；实际结果记录在[Roam 接入与权限模式日志](../journal/cli-permissions-and-upgrades.md)。未验证的部分包括 Termux、SSH 或 Windows 终端下的键盘交互，以及真实知识库上的破坏性操作；脚本化测试覆盖了信号退出和审批取消，但真实设备输入仍需在目标终端试用。

思考题：

1. 为什么权限门放在对话适配器的工具执行前，而不是放在系统提示词里？如果只改系统提示词，模型忽略规则时会怎样？
2. `--permissions` 与 `--allow-write` 为什么要互斥，而 `--allow-all` 却优先于旧参数？这种兼容策略对已有脚本有什么影响？
3. Approve for me 为什么用显式 `classifyBash()` 而不是让模型判断命令是否安全？哪些白名单命令仍可能通过参数产生副作用？
4. 工作区沙箱为什么还需要文件描述符和 `O_NOFOLLOW` 检查？如果只依赖 Bubblewrap，文件工具会有什么缺口？
5. 后台 worker 为什么不能继承全进程的 Full Access 而必须固定派发时的模式？恢复任务时又为什么使用新 launch 的授权？
6. 审批对话框经过 Unix socket 往返，设计上如何处理客户端断开、Ctrl+C 和同一个审批 ID 重复到达？

继续阅读：[工作区工具与权限隔离](./workspace-tools.md)、[交互式终端 rill chat](./interactive-chat.md)、[本地 MCP 工具](./mcp-tools.md)、[后台任务、工作线与委派](./background-tasks.md) 和 [Midi Rill：启动器、原生插件、协调工作区与升级](./midi-rill.md)。
