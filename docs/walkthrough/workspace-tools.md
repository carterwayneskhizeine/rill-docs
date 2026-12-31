---
title: 工作区工具与权限隔离
---

源码基线：[`b67370d`](https://github.com/carterwayneskhizeine/rill-agent/tree/b67370d25725dce76c585180d86fcb83f6812efe)。

`echo` 只能证明工具循环能工作。真正让 Agent 检查、修改和验证文件，需要一组受控的文件与命令工具。`read`、`write`、`edit`、`bash` 由 `@earendil-works/pi-coding-agent` 的工具工厂生成；Rill 通过 `operations` 注入自己的路径检查、写入流程、编辑匹配前检查和 Bash 执行方式——默认是只读 Bubblewrap 沙箱，权限模式则使用可读写的 workspace Sandbox——再由 `conversation.ts` 包装成 Durable 工具。本页从命令行参数读到工具包装、权限边界与测试；四种权限模式、审批对话框和后台 worker 的模式继承见[全局命令、权限模式与审批](./permissions.md)。`rill model` 和 `rill chat` 使用同一组工具和限制，区别只在授权生命周期：前者每次调用授权，后者在启动时选择模式或旧授权，并应用于整个进程的每个回合。

## 1. 授权入口与工作区准备

工作区授权只在一次进程或本次 launch 中有效，恢复已保存的会话不会恢复之前的授权。三个客户端在参数解析后调用 [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/execute.ts#L71-L87) 的 `prepareWorkspace()` 和 [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/index.ts#L9-L15) 的 `workspaceTools()`：

| 参数 | 打开的能力 |
|---|---|
| 无 | 只有 `echo`；`rill chat` 要求至少提供 `--workspace` |
| `--workspace DIR` | `read` |
| `--workspace DIR --allow-write` | `read`、`write`、`edit` |
| `--workspace DIR --allow-bash CMD` | `read` 加只允许精确命令 `CMD` 的只读沙箱 `bash`，可重复传入 |
| `--workspace DIR --permissions MODE` | 仅 `rill chat`：选择 Read Only、Ask for approval、Approve for me 或 Full Access；模式换算为 `write` 和 `commands` |
| `--workspace DIR --allow-all` | `rill chat` 的 Full Access 旧拼写：`read`、`write`、`edit` 和 `workspace` 沙箱 `bash`（可写工作区、保留网络，但看不到宿主 home 和 `~/.rill`） |
| 组合 | 对应用户显式开启的全部工具；`--allow-all` 优先于旧 `--allow-write`/`--allow-bash`，`--permissions` 与旧参数互斥 |

给了 `--allow-write`、`--allow-bash`、权限模式（Read Only 除外）或 `--trust-project` 却没有 `--workspace`，或者命令/路径为空、`--permissions` 与旧参数混用时，客户端在联系模型前返回 2。`openWorkspace()` 失败、工作区是符号链接或不在 Linux 时也返回 2。没有工作区时不会导入工具模块；有工作区时只选择本轮授权的工厂，而不是加载 Pi 的整个工具集。

`--trust-project` 与 `--workspace` 共享同一个工作区根目录描述符，但它是另一条读取路径：允许加载 `AGENTS.md`（或缺失时的 `CLAUDE.md`）与工作区 `.agents/skills`，不会因此授予 `write`、`edit` 或 `bash`。读取规则、大小限制和路径防逃逸见[项目指令与 Skills](./project-instructions-and-skills.md)。`--mcp-config` 启动的本地 MCP 服务器是运行在沙箱之外的受信进程，见[本地 MCP 工具](./mcp-tools.md)。

`prepareWorkspace()` 返回：

```ts
type BashCommands = readonly string[] | "host" | "workspace";

interface TurnWorkspace {
  root: FileHandle;
  tools: readonly AgentTool<any>[];
  write: boolean;
  commands: BashCommands;
  permissionMode?: PermissionMode;
}
```

`rill model` 与 `rill task` 的任务阶段在本次调用中准备一次并在回合结束后关闭根目录描述符；`rill chat` 在启动时准备一份用于本地状态、工具列表和 `/session`，实际执行回合时运行时会在 `conversations.run()` 中按请求里的授权字段重新调用 `prepareWorkspace()`，得到当前真实工作区句柄。两项使用的路径和授权值相同。`prepareWorkspace()` 收到 `permissionMode` 时用 `modeGrant()` 把模式映射为授权：Read Only 是 `write: false, commands: []`，Ask/Approve/Full 是 `write: true, commands: "workspace"`。`write`、`commands` 和 `permissionMode` 保留在 `TurnWorkspace` 中，`/session` 的 `permissionModeLabel()` 和页脚显示当前模式（如 `Full Access`）或旧授权摘要（`Read-only`、`Write enabled · Workspace Bash (sandboxed)`、`Bash allowed (...)`）。`"host"` 仅作为内部兼容分支存在于 `BashCommands` 类型和实现中，当前 CLI 参数不会选择宿主 Bash。

工作区必须位于 `~/.rill` 之外：[`checkWorkspace()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/src/auth.ts#L13-L18) 拒绝工作区等于或包含 `~/.rill`，否则本地密钥、会话和任务数据库会落在可读写甚至可执行 Bash 的工作区内。失败时会关闭刚打开的目录描述符。

保存对话的 `Location` 使用工作区真实路径（[`workspacePath()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/execute.ts#L67-L69) 读取 `/proc/self/fd/<fd>` 的 `realpath`），所以从任意目录启动聊天或 `--session` 都能关联到同一工作区。工作区内容、工具结果和允许的命令列表都会发给所选模型供应商；目录和命令文本应当是愿意共享的，不能放密钥。`--allow-write` 授权整个工作区目录，提示词里要求只改某个文件不会缩小权限；模型也可能修改检查脚本，独立验证前应先检查文件内容。

历史记录中的工具调用不代表当前授权。模型在恢复会话后仍可能请求 `write`，但只要本次调用或聊天启动没有相应授权，当前工具表里就没有它，工具循环会阻止该调用并返回配对的拒绝结果；聊天中的旧工具行显示为 `Tool write · Denied` 且文件不变。历史中也不会恢复旧的 MCP 工具或 Skill 正文。实际经过见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/003-historical-tool-permission.md)。

## 2. 路径与文件的安全打开

[`openWorkspace()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts#L9-L12) 只接受 Linux，用 `open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)` 打开目录描述符，之后所有文件操作都相对这个描述符，而不是重新拼接宿主路径字符串。

[`withFile()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts#L26-L55) 的核心做法：

- 拒绝绝对路径、含 `..` 的路径、`file://` 前缀、`~/` 或单个 `~`、NUL、非良构 UTF-8 和空叶节点；路径必须是工作区相对路径。Rill 在把路径交给 Pi 之前先检查，因此 Pi 自己的路径展开或归一化不能绕过。
- 从根描述符开始逐段打开目录，每段走 `/proc/self/fd/<fd>/<part>`，并用 `O_DIRECTORY | O_NOFOLLOW` 打开下一级描述符。即使中途有程序把父目录改名或换成符号链接，后续解析也不会跳出工作区。
- 仅当 `createParents` 为真时创建缺失目录；创建发生在输入校验和取消检查之后，坏内容或已取消调用不会留下空目录。
- 捕获文件系统错误时替换为不含宿主路径的通用消息，例如 `Denied. Check path and links.`、`File or directory does not exist.`，避免把宿主机路径发给模型。

[`readFile()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts#L61-L71) 先 `lstat` 检查目标是普通文件且硬链接数为 1，再用 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 打开，并对打开的句柄再 `stat()` 检查一次。软链接、硬链接、目录和特殊文件都会被拒绝。文本读取要求大小不超过 8 MiB、不含 NUL，并严格 UTF-8 解码。

## 3. `read`：Pi 选行，Rill 校验字节

[`createReadTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/files.ts#L30-L58) 以 `piRead("/work")` 为基础，收紧三处：

- 参数在 Pi Schema 上补 `additionalProperties: false`；`path` 非空相对路径；`offset`、`limit` 必须是不小于 1 的整数，可选字段的语义不变。
- `constrainedSampling: false`，避免 Pi 的严格采样把省略的可选字段变成必填且接受 `null`，与 Rill 本地校验冲突（见第 7 节）。工具描述只接受 UTF-8 文本，不提供 Pi 默认的图片读取说明。
- 每次执行时 `withFile(root, input.path, false, signal, ...)` 用固定描述符打开目标，`readFile()` 验证为单链接普通文件，再向 Pi 提供受限 operations：`access` 为空操作；`createReadStream` 返回 `textChunks`，对每块做严格 UTF-8 解码并拒绝 NUL；`readFile` 直接抛错，避免 Pi 退化为一次性读取大文件。

Pi 负责按 `offset`/`limit` 计行、生成截断提示和 `details.truncation`。如果 `details.truncation.firstLineExceedsLimit` 为真，Rill 抛出 `Line N exceeds 50.0KB limit.`，不会返回半行。默认上限来自 Pi：2,000 行或 50 KiB，先达到哪个就截断哪个；`offset` 超过总行数时 Pi 报错。返回文本的续读提示类似 `[Showing lines 1-53 of 2100. Use offset=54 to continue.]`。

## 4. `write`：先校验，再原子替换，最后回读

[`createWriteTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/files.ts#L60-L77) 使用 `piWrite(queueRoot(root))`，顺序有意安排为：

1. `checkText(input.content)` 检查内容是否为良构 UTF-8、是否含 NUL、是否超过 8 MiB；这一步在创建父目录之前。
2. `withFile(root, input.path, true, signal, ...)` 打开或创建父目录并定位目标。
3. 把 Pi 的 `mkdir` 替换为空操作（父目录已由固定描述符创建），把 `writeFile` 接到 Rill 的 [`writeText()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts#L135-L174)。`writeText()` 检查已存在的目标必须是普通单链接文件；在目标同目录创建随机临时文件 `.rill-<uuid>`（`wx`，`0600`）并写入内容；覆盖已有文件时保留原权限位。它支持可选的 [`WriteCallHooks`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts#L100-L117)：创建临时文件前 `intent` 传入预期内容、目标旧内容哈希（不存在为 `null`，不可读为 `"unreadable"`）和临时文件名；替换前 `beforeReplace` 检查本轮信号和任务状态；`rename` 并回读一致后 `saved`。普通回合不传钩子。
4. 检查原文件是否在写入期间被替换：比较开始时的 `ino`、`ctimeNs` 和写完后的 `lstat` 结果，不一致就报 `File changed during write. Read it again.`，不覆盖并发修改。
5. 再次检查取消信号，调用可选的 `beforeReplace`，然后用 `rename` 替换目标；失败时清理临时文件。
6. 重新读取目标文件，确认内容与写入内容完全一致，否则报 `Could not verify the written file.`。

Pi 自己还有基于 `realpath` 的变更队列键。Rill 不想让 Pi 在解析队列键时跟随工作区中的用户软链接，所以 [`queueRoot()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/files.ts#L11-L13) 返回 `/dev/null/rill-<fd>` 这样的虚拟路径：它位于非目录下，`realpath` 无法沿它跟随工作区链接；实际 I/O 只经过 `withFile` 固定的文件描述符。

这样正常失败不会留下半写文件，编辑冲突能在覆盖前发现，临时文件与目标同目录，重命名不会跨文件系统。已经打开旧文件的读者在替换后仍看到旧内容。写入成功只说明这次工具执行成功，后续工具失败不会自动回滚修改。

## 5. `edit`：在 Pi 应用修改前强制唯一字面匹配

[`createEditTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/files.ts#L78-L120) 使用 `piEdit(queueRoot(root))`，参数包含 `path` 和非空 `edits` 数组，每项 `{ oldText, newText }`，要求 `path` 是相对路径、`edits` 至少一项、每项无额外字段、`oldText` 非空；`prepareArguments` 设为 `undefined`，不启用 Pi 的参数形式自动迁移。

内容替换、diff 文本和 BOM 换行由 Pi 完成；Rill 在 `readFile` operation 中先做更严格检查：

1. 用 `readText()` 通过固定描述符读取原文件，把原文保存在闭包中。
2. 构造匹配文本时去掉 BOM（`\uFEFF`），并把 `\r\n` 或单独 `\r` 统一成 `\n`。
3. 对每个 `oldText` 做同样归一化，要求非空、能找到一个匹配且 `indexOf` 等于 `lastIndexOf`；否则在 Pi 应用任何修改前报 `Each oldText must match exactly once.`。这同时阻止 Pi 的模糊匹配和“多个非重叠匹配也算成功”。
4. 返回原文件字节给 Pi 计算 diff。`writeFile` operation 检查确实读过文件，再调用 `writeText(file, content, signal, original)`；`writeText` 在替换前再次读取并与 `original` 比较，文件被并发改动时拒绝写入。

测试验证不相交的多个编辑针对原文件一次性计算并保留 BOM/混合换行；缺失、重叠、歧义或无变化的替换不改文件也不留临时文件；`intent` 钩子在失败编辑上运行而 `saved` 不运行。

## 6. `bash`：精确命令、只读沙箱与工作区沙箱

[`createBashTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/bash.ts#L80-L129) 以 `piBash("/work", { exposeSessionEnvironment: false })` 为基础，参数是 `{ command, timeout? }`，支持三种 `BashCommands`：

- **命令数组（旧 `--allow-bash`）**：`command` 必须与授权集合中的字符串完全相等；模型不能追加参数或 `&&`、管道等操作符。测试中 `"echo ok && echo more"` 会被拒绝。
- **`"workspace"`（四种模式中的 Bash）**：不做精确命令匹配，命令进入可读写工作区并保留网络的 Bubblewrap 沙箱；具体审批或自动规则由[权限门](./permissions.md)在工具执行前决定。
- **`"host"`（内部兼容分支）**：`createLocalBashOperations({ shellPath: "/bin/bash" })` 直接从工作区目录运行并继承 `process.env`；当前 CLI 启动参数和权限模式都不会授予这个值，仅供内部兼容调用。

公共约束：

- `timeout` 可选，必须大于 0 且不超过 60 秒，默认 30 秒；Schema 上限和 operation 内都会检查。
- `constrainedSampling: false`，原因与 `read` 相同（见第 7 节）。
- 工具描述替换了 Pi 的“超长输出保存到临时文件”说明，改为 `Output stays in memory.`，并附加当前 Bash 权限说明：命令数组列出只读工作区和全部已授权命令；`"workspace"` 说明命令在沙箱内可读写工作区、有网络、看不到宿主 home 和 `~/.rill`；`"host"` 说明直接运行在宿主。
- 权限字段只能是命令数组、`"workspace"` 或 `"host"`；其他值会立即报错 `Unknown Bash permission. Restart chat.`。

执行时 Pi 调用 Rill operation 的 `exec(command, _cwd, { onData, timeout, signal })`。该 operation 先检查精确命令集合（仅命令数组）和超时范围，再调用 [`runCommand()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/bash.ts#L49-L78)：

- **内存中的有界输出**：所有模式共用同一条滚动尾部，最多保留 `DEFAULT_MAX_BYTES * 2`，超过后只留下最后 50 KiB 并标记 `dropped`；最后交给 Pi 的 `truncateTail` 得到最终输出。Rill 不把无界输出交给 Pi 写宿主机临时文件。
- **Bubblewrap 沙箱** 调用 [`runSandbox()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/bash.ts#L10-L47)，把工作区目录描述符作为 fd 3 传入并挂载为 `/work`。`options.write` 决定工作区以 `--bind-fd 3 /work` 可写挂载还是以 `--ro-bind /proc/self/fd/3 /work` 只读挂载；`options.network` 决定是否加 `--share-net`。命令数组使用 `{ write: false, network: false }`，`"workspace"` 使用 `{ write: true, network: true }`。
- **宿主兼容路径** 只在 `commands === "host"` 时走 `createLocalBashOperations()`；工作区目录描述符只决定起始目录，不构成文件系统边界。

所有模式中，超时或取消都会终止子进程；非零退出把 `exitCode` 交给 Pi。Bubblewrap 不存在或命名空间不可用时抛出 `Could not start Bubblewrap...`，不会改用宿主机执行。

Bubblewrap 参数体现两种沙箱的边界：

| 参数 | 作用 |
|---|---|
| `--unshare-all`（工作区模式再加 `--share-net`） | 隔离 PID/IPC/UTS 等命名空间；只读命令数组模式没有宿主网络，工作区模式保留网络 |
| `--die-with-parent`、`--new-session` | 父进程结束后清理，脱离控制终端 |
| `--cap-drop ALL` | 去掉 Linux capabilities |
| `--ro-bind /usr/bin /usr/lib /lib64 ...` | 只读挂载系统命令和库，`/bin`、`/lib` 用符号链接兼容 |
| `--ro-bind process.execPath /runtime/node` | 只读提供当前 Node 可执行文件 |
| `--dev /dev`、`--tmpfs /tmp` | 提供设备节点和私有临时目录 |
| `--ro-bind /proc/self/fd/3 /work` 或 `--bind-fd 3 /work`、`--chdir /work` | 精确命令模式只读挂载工作区；工作区模式可读写挂载工作区，但宿主其他目录未挂载 |
| `--clearenv --setenv PATH /runtime:/usr/bin:/bin` | 清除宿主环境变量，不继承 `HOME`、API 密钥或 `~/.rill` |
| `/bin/bash --noprofile --norc -c command` | 直接执行命令 |

Rill 把有界尾部通过 `onData` 交给 Pi，而不是让 Pi 处理无界输出——Pi 默认会把超长输出写到宿主机临时文件。Rill 在截断时加 `[Earlier output omitted]`，设置 `details.exitCode` 和 `structuredContent.truncated`，测试还确认结构化结果中没有 `full_output_path`。取消或超时会终止子进程；超时报 `Command timed out after N seconds.`。

:::warning 授权脚本与 Full Access 的含义
`--allow-bash` 授权的是整条命令。脚本、解释器或构建工具可能加载工作区中被模型修改过的文件；批准 `node check.js` 或 `pytest` 也批准了它加载的代码。只应授予可信的检查命令，尤其是在模型可写工作区时。

Full Access（`--permissions full` 或旧拼写 `--allow-all`）允许工作区内的读写、Bash 和 MCP，不逐次确认；它的 Bash 仍在**工作区沙箱**内，看不到宿主 home、`~/.rill` 和其他私有目录，但保留网络，并且可以读写整个授权工作区。工作区内容会发给模型供应商，所以只应授权愿意共享的目录；审批规则、后台 worker 继承和 MCP 边界见[权限模式导读](./permissions.md)。
:::

## 7. 可选参数回归：严格采样与本地 Schema 不一致

`postmortem/002-optional-tool-arguments.md` 记录了真实 DeepSeek 回合中的问题：Pi 的严格采样把 `read` 的 `offset`、`limit` 和 `bash` 的 `timeout` 变成请求中必填且接受 `null` 的字段，而 Rill 本地校验接受省略字段、拒绝 `null`。修复方式是让 Rill 包装的 `read` 和 `bash` 设置 `constrainedSampling: false`，同时保持自己的严格 Schema 和执行前校验。`packages/ai/test/model-fetch.ts` 会检查真实请求中的 `tools[].function.parameters.required`：`read` 只能要求 `path`，`bash` 只能要求 `command`。保存任务与后台任务也通过同一 `defineTool()` 传递这个选项，所以回归不会在任务路径上复现。

## 8. 一次完整的权限与数据流

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as terminal.ts / chat.ts / task.ts
    participant RC as runtime-client
    participant CV as conversations.run()
    participant W as openWorkspace / prepareWorkspace
    participant Tool as workspaceTools
    participant D as Pi Durable
    participant P as pi-coding-agent 工厂
    participant F as /proc/self/fd 文件操作
    participant G as permission gate
    participant B as Bubblewrap 沙箱（只读或工作区）
    U->>C: --permissions full 或 --workspace DIR --allow-bash CMD
    C->>W: prepareWorkspace(DIR, write, commands, { permissionMode })
    W->>W: 打开目录描述符并拒绝工作区等于或包含 ~/.rill
    W->>Tool: workspaceTools(root, write, commands)
    Tool->>P: createRead/Write/Edit/BashTool + Rill operations
    W-->>C: TurnWorkspace { root, tools, write, commands }
    C->>RC: runTurn(...) 或 task 操作（授权留在请求/内存）
    RC->>CV: turn 操作或任务阶段
    CV->>W: 按本次请求重新准备实际工作区句柄
    CV->>D: 提交输入，注册 echo + 工作区工具等
    D->>P: 派发 toolCall
    P->>F: 校验路径后读取或原子写入
    F-->>P: 工具结果或错误
    P->>G: authorize(tool, args)
    G-->>P: 允许或返回审批/拒绝
    P->>B: 执行授权命令
    B-->>P: 限长尾部输出与退出码
    P-->>D: 结果配对回 toolCallId
    D-->>CV: 生成下一轮或提交完成
    CV-->>C: finish 报告与工具事件
    C->>U: stdout / 聊天界面 / 统计 JSON / 退出码
```

## 9. 自己阅读与实验

- [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/execute.ts#L17-L87)：`TurnWorkspace`、`workspacePath()`、`prepareWorkspace()` 和 `checkWorkspace()`；权限模式在这里换算成 `write`/`commands`。
- [permissions.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/permissions.ts#L63-L135)：`createPermissionGate()`、四种模式的标签/授予和审批回调。
- [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/workspace.ts#L9-L174)：`openWorkspace`、`withFile`、`readFile`、`writeText` 与 `WriteCallHooks`。
- [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/files.ts#L11-L120) 和 [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/src/bash.ts#L8-L129)：`queueRoot`、Pi operations 覆盖、`BashCommands`、只读/工作区 Bubblewrap 参数、内部保留的宿主分支、输出和取消处理。
- [tools.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/test/tools.test.ts) 与 [permissions.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/tools/test/permissions.test.ts)：真实临时目录、链接、硬链接、Bubblewrap、后台管道占用、并发修改、原子替换、写入钩子，以及工作区沙箱的可写挂载、宿主 home/`~/.rill` 隐藏、模式门和 Bash 分类规则。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/ai/test/model.test.ts)、[chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-work.test.ts) 与 [permissions.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/permissions.test.ts)：从真实 CLI/终端验证 `write → read → edit → read → bash`、拒绝、失败退出码、取消不重放、授权恢复边界，以及全局 `rill`、四种权限模式、审批、后台 worker 和恢复不继承 Full Access。
- [保存的任务与崩溃恢复](./saved-tasks.md)：看 `WriteCallHooks` 和 Bash 意图如何成为恢复判断的证据。
- [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/002-optional-tool-arguments.md)、[事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/003-historical-tool-permission.md) 和 [事故 011](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/011-task-shell-intent.md)：可选参数、历史权限和 Bash 意图的真实教训。

思考题：

1. 为什么 `withFile` 要用 `/proc/self/fd/<fd>` 逐段打开，而不是先 `realpath` 再拼接？如果在检查和打开之间替换目录会怎样？
2. `write` 已生成临时文件，为什么还要在 `rename` 前比较 `original`/inode/`ctimeNs`？这对并发编辑有什么保护作用，仍不能阻止什么？
3. 为什么 `edit` 要在调用 Pi 之前检查每个 `oldText` 只出现一次？Pi 默认匹配规则会接受哪些 Rill 不接受的情况？
4. Rill 为什么拦截 Bash 输出只把尾部交给 Pi？如果不这样做，Pi 默认会在宿主机留下什么？
5. `rill chat` 启动时准备的工作区句柄和每个回合运行时重新准备的工作区句柄各自用于什么？为什么恢复会话不能改变权限？
6. 工作区沙箱把工作区可写挂载到 `/work`，为什么 `../outside` 的写入不会改动宿主文件？如果只用文件工具而不经过 Bubblewrap，需要哪一层检查来保证工作区边界？
7. 写一个测试：工作区放一个指向工作区外文件的符号链接，调用 `read`，确认错误消息不包含宿主路径；再把 `write` 的路径改成 `../escape`，确认目录没有被创建。

继续阅读：[全局命令、权限模式与审批](./permissions.md)、[工具循环如何工作](./tool-loop.md)、[保存的任务与崩溃恢复](./saved-tasks.md)、[一次模型请求如何完成](./model-request.md) 和 [项目指令与 Skills](./project-instructions-and-skills.md)。
