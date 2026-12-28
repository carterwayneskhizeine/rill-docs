---
title: 工作区工具与权限隔离
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。

`echo` 只能证明工具循环能工作。真正让 Agent 检查、修改和验证文件，需要一组受控的文件与命令工具。`read`、`write`、`edit`、`bash` 由 `@earendil-works/pi-coding-agent` 的工具工厂生成；Rill 通过 `operations` 注入自己的路径检查、写入流程、编辑匹配前检查和 Bubblewrap 沙箱。本页从命令行参数一路读到工具包装与测试。`rill model` 和 `rill chat` 使用同一组工具和限制，区别只在授权生命周期：前者每次调用授权，后者在启动时授权并应用于整个进程。

## 1. 授权入口

工作区授权只在一次不恢复的进程/调用中有效，恢复已保存的会话也不会恢复之前的授权。两个客户端的参数解析分别在 [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/terminal.ts#L26-L120) 和 [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/src/chat.ts#L584-L650)，它们最终都调用 [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L98-L109) 的 `prepareWorkspace()` 和 [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/index.ts#L8-L13) 的 `workspaceTools()`：

| 参数 | 打开的能力 | 来源 |
|---|---|---|
| 无 | 只有 `echo` | `runTurn` 内置（`rill chat` 强制要求工作区） |
| `--workspace DIR` | `read` | `workspaceTools(root, false, [])` |
| `--workspace DIR --allow-write` | `read`、`write`、`edit` | `workspaceTools(root, true, [])` |
| `--workspace DIR --allow-bash CMD` | `read` 加 `bash`（只允许 `CMD`） | `workspaceTools(root, false, ["CMD"])` |
| 组合 | 对应用户显式开启的工具 | 可重复传 `--allow-bash` |

如果给了 `--allow-write`、`--allow-bash` 或 `--trust-project` 却没有 `--workspace`，两个客户端都会在联系模型前返回 2；`rill chat` 还要求 `--workspace DIR` 必填。空命令、空白命令或空 Skill 名同样返回 2。`openWorkspace()` 失败（目录不存在、不是目录、是符号链接或不在 Linux）也返回 2。没有工作区时，终端甚至不会导入工具模块；有工作区时也只选择本轮授权的工厂，而不是加载 Pi 的整个工具集。

`--trust-project` 和 `--workspace` 共享同一个工作区根目录描述符，但它是另一条读取路径：它允许加载 `AGENTS.md`（或缺失时的 `CLAUDE.md`）与工作区 `.agents/skills`，不会因为信任项目而授予 `write`、`edit` 或 `bash`；项目指令和 Skill 只是指导，不能改变 Rill 的权限和预算。读取规则、大小限制和路径防逃逸见 [项目指令与 Skills](./project-instructions-and-skills.md)。`--mcp-config` 启动的本地 MCP 服务器则是受信任进程，运行在工作区 Bubblewrap 沙箱之外，见 [本地 MCP 工具](./mcp-tools.md)。

`execute.ts` 的 `prepareWorkspace()` 返回 `TurnWorkspace`：

```ts
interface TurnWorkspace {
  root: FileHandle;
  tools: readonly AgentTool<any>[];
  write: boolean;
  commands: readonly string[];
}
```

`rill model` 在一次调用中准备一次并在回合结束后关闭根目录描述符；`rill chat` 在启动时准备一次，把同一组 `tools` 用于每个回合，并在退出时关闭。`write` 和 `commands` 也保留在 `TurnWorkspace` 中，`/status` 的 `permissionSummary()` 直接根据它们显示 `Read-only`、`Write enabled` 或 `Bash allowed (...)`；底部页脚只显示紧凑的 `Read-only`、`Write`、`Bash` 和 `MCP` 标签，不会比实际授权更宽。

工作区本身还必须位于 `~/.rill` 之外：`prepareWorkspace()` 打开目录后调用 [auth.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/src/auth.ts#L13-L18) 的 `checkWorkspace()`，拒绝工作区等于或包含 `~/.rill`（`Keep ~/.rill outside the workspace.`）；否则本地 API 密钥文件 `~/.rill/auth.json` 会落在可读、可写甚至可执行 Bash 工具的工作区内。这项检查失败时会关闭刚打开的根目录描述符。

使用会话时，`execute()` 把工作区目录描述符解析出的真实路径（`workspacePath(access.root)` 读取 `/proc/self/fd/<fd>` 的 `realpath`）交给 `openSession()`，让会话实现拒绝把会话目录放进工作区或把工作区放进会话目录；`rill chat` 还用同一个真实路径作为会话所在目录，用来发现和恢复该工作区的会话。这一检查不影响工具授权本身。注意工作区内容、工具结果和允许的命令列表都会发给所选模型供应商；目录应当是愿意共享的，且不能放密钥。`--allow-write` 授权整个工作区目录，提示词里要求只修改某个文件不会缩小权限；模型也可能修改检查脚本，独立验证前应先检查文件内容。

历史记录中的工具调用不会带来当前授权。模型可能在恢复会话后仍请求历史里的 `write`，但本次调用或本次聊天启动没有 `--workspace`、`--allow-write` 或对应命令时，Rill 会阻止该调用并返回配对的拒绝结果；`rill chat` 在恢复时会把工具行显示为 `Tool write · Denied` 并保持文件不变。历史中也不会恢复旧的 MCP 工具或 Skill 正文。实际经过见 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/003-historical-tool-permission.md) 和 [工作区与建议测试](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/chat-work.test.ts#L382-L429)。

## 2. 路径与文件的安全打开

`openWorkspace()` 在 [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts#L10-L13) 中只接受 Linux，并用 `open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)` 打开一个目录描述符，之后所有文件操作都相对于这个描述符，而不是重新拼接宿主路径字符串。

[`withFile()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts#L17-L55) 的核心做法：

- 拒绝绝对路径、包含 `..` 的路径、`file://` 前缀、`~/` 或单独的 `~`、NUL、非良构 UTF-8 和空叶节点。路径必须相对于工作区。Rill 在把路径交给 Pi 之前先做这一步，因此 Pi 自己的路径展开或归一化不能绕过它。
- 从根描述符开始逐段打开目录，每一段走 `/proc/self/fd/<fd>/<part>`，并用 `O_DIRECTORY | O_NOFOLLOW` 打开下一级描述符。这样即使中途有人把父目录改名或换成符号链接，后续解析也不会跳到工作区外。
- 仅在 `createParents` 为真时创建缺失目录；目录创建发生在输入校验和取消检查之后，所以无效内容或已取消的调用不会留下空目录。
- 捕获文件系统错误时换成不包含宿主路径的通用消息，例如 `Denied. Check path and links.`、`File or directory does not exist.`，避免把宿主机路径发给模型。

打开文件时，`readFile()`（[workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts#L57-L67)）先 `lstat` 检查它是普通文件且硬链接数为 1，再用 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 打开，并对打开的句柄 `stat()` 再检查一次。软链接、硬链接、目录和特殊文件都会被拒绝。文本读取要求大小不超过 8 MiB、不含 NUL 字节，并用严格 UTF-8 解码。

## 3. `read`：Pi 选行，Rill 校验字节

`files.ts` 的 [`createReadTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts#L30-L58) 以 `piRead("/work")` 为基础，再做三处收紧：

- 参数在 Pi 的 Schema 上补 `additionalProperties: false`；`path` 要求是最短长度 1 的相对路径；`offset`、`limit` 要求是不小于 1 的整数。Pi 原本的可选字段语义保持不变。
- `constrainedSampling: false`。原因见第 7 节：Pi 的严格采样会把省略的可选字段变成必填且接受 `null` 的字段，与 Rill 的本地校验不一致。工具描述只接受 UTF-8 文本，不提供 Pi 默认的图片读取说明。
- 每次执行时，`withFile(root, input.path, false, signal, ...)` 用固定住的文件描述符打开目标，`readFile()` 先验证是单链接普通文件，再向 Pi 提供只读操作：

  - `access` 是空操作，因为文件已经由 Rill 打开并检查；
  - `createReadStream` 返回 [`textChunks`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts#L19-L28)，它对实际读到的每一块做严格 UTF-8 解码并拒绝 NUL。即使模型只请求前几行，文件后续的非法 UTF-8 也会被发现；
  - `readFile` 直接抛错，避免 Pi 退化成一次性读取整个大文件。

Pi 仍负责按 `offset` / `limit` 计行、生成截断提示和返回 `details.truncation`。如果 `details.truncation.firstLineExceedsLimit` 为真，Rill 会抛出 `Line N exceeds 50.0KB limit.`，保证不会返回半行。默认上限来自 Pi：2,000 行或 50 KiB，先达到哪个就截断哪个。如果 `offset` 超过总行数，Pi 会报错。返回文本的续读提示类似：

```text
[Showing lines 1-53 of 2100. Use offset=54 to continue.]
```

## 4. `write`：先校验，再原子替换，最后回读

[`createWriteTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts#L60-L77) 使用 `piWrite(queueRoot(root))`，执行顺序有意安排为：

1. `checkText(input.content)` 先检查内容是否是良构 UTF-8、是否含 NUL、是否超过 8 MiB。这一步在创建父目录之前，所以坏内容不会留下目录。
2. `withFile(root, input.path, true, signal, ...)` 打开或创建父目录，并定位目标文件。
3. 把 Pi 的 `mkdir` operation 替换为空操作（父目录已由固定描述符创建），把 `writeFile` operation 接到 Rill 的 [`writeText()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts#L100-L174)。`writeText()` 检查目标已存在时必须是普通单链接文件；在目标同目录创建随机临时文件 `.rill-<uuid>`（`wx`，权限 `0600`），写入内容；如果覆盖已有文件则保留原权限位。`rill task` 通过可选的 `WriteCallHooks` 在创建临时文件前记录目标旧内容的 SHA-256（不存在为 `null`，读不到为 `"unreadable"`）、预期内容哈希和临时文件名，在替换前通过 `beforeReplace` 检查取消与锁，并在 `rename` 后回读成功时记录 `saved`；普通 `rill model` 和 `rill chat` 不传钩子，流程不变。
4. 检查原文件是否在写入期间被替换：比较开始时的 `ino` 与 `ctimeNs` 和写完后再次 `lstat` 的结果，不一致就报 `File changed during write. Read it again.`，不覆盖并发修改。
5. 再次检查取消信号，调用可选的 `beforeReplace` 钩子（任务在此确认写锁有效且没有 `.cancel`），然后用 `rename` 替换目标文件；失败时清理临时文件。
6. 最后重新读取目标文件，确认内容与写入内容完全一致，否则报 `Could not verify the written file.`。

Pi 自己还有基于 `realpath` 的变更队列键。Rill 不想让 Pi 在解析队列键时跟随工作区中的用户软链接，所以 [`queueRoot()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts#L11-L13) 返回 `/dev/null/rill-<fd>` 这样的虚拟路径：它位于非目录下，`realpath` 无法沿它跟随工作区链接。真正的 I/O 只通过 `withFile` 固定的文件描述符进行。

这种流程的好处是：正常失败不会留下半写文件；编辑冲突能在覆盖前发现；临时文件与目标在同一目录，重命名不会跨文件系统；已经打开旧文件的读者在替换后仍看到旧内容（`tools.test.ts` 用打开的 reader 验证了这一点）。注意写入成功只说明这次工具执行成功，后续工具失败不会自动回滚之前的修改。

## 5. `edit`：在 Pi 应用修改前强制唯一字面匹配

[`createEditTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts#L78-L120) 使用 `piEdit(queueRoot(root))`，参数包含 `path` 和一个非空的 `edits` 数组，每项是 `{ oldText, newText }`，要求：

- `path` 是最短长度 1 的相对路径；
- `edits` 至少一项，每项不允许额外字段，`oldText` 最短长度 1；
- `prepareArguments` 设为 `undefined`，不启用 Pi 的参数形式自动迁移，保证参数形态由当前 Schema 决定。

文件内容替换、diff 文本和 BOM/换行保留由 Pi 完成；Rill 在 `readFile` operation 中先做更严格的检查：

1. 用 `readText(file, signal)` 通过固定描述符读取原文件，并把原文保存在闭包里。
2. 构造匹配文本时去掉 BOM（`\uFEFF`），并把 `\r\n` 或单独的 `\r` 统一成 `\n`。
3. 对每个 `oldText` 做同样的换行归一化，然后要求它非空、能在文本中找到，并且 `indexOf` 等于 `lastIndexOf`——也就是只能出现一次。否则在 Pi 应用任何修改之前报 `Each oldText must match exactly once.`。这同时阻止了 Pi 的模糊匹配路径和“多个非重叠匹配也算成功”的语义。
4. 返回原文件字节给 Pi 计算 diff。随后 `writeFile` operation 检查确实读过文件，再调用 `writeText(file, content, signal, original)`；`writeText` 在替换前再次读取文件并与 `original` 比较，文件被并发改动时拒绝写入。

测试验证了不相交的多个编辑会针对原文件一次性计算，保留 BOM 和混合换行（CRLF/LF）；缺失、重叠、歧义或无变化的替换不会改动文件，也不会留下临时文件。

## 6. `bash`：精确命令与只读 Bubblewrap

[`createBashTool`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/bash.ts#L54-L94) 以 `piBash("/work", { exposeSessionEnvironment: false })` 为基础，参数是 `{ command, timeout? }`：

- `command` 最短长度 1，必须与某个 `--allow-bash` 授予的字符串完全相等；模型不能追加参数或 `&&`、管道等 shell 操作符。测试 `"echo ok && echo more"` 会被拒绝。
- `timeout` 可选，必须大于 0 且不超过 60 秒，默认 30 秒；Schema 上限和 operation 内的检查都会执行。
- `constrainedSampling: false`，原因与 `read` 相同。
- 工具描述替换了 Pi 的“超长输出保存到临时文件”说明，改为 `Output stays in memory.`，并附加只读工作区和全部已授权命令的列表。

执行时，Pi 调用 Rill operation 的 `exec(command, _cwd, { onData, timeout, signal })`。该 operation 先检查命令是否在允许集合中、超时是否在范围内，然后调用 [`runSandbox`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/bash.ts#L7-L52)：

- 通过 `spawn("/usr/bin/bwrap", ...)` 启动 Bubblewrap，把工作区目录描述符作为文件描述符 3 传入，并在命令里挂载为 `/work`。
- 只保留滚动尾部：内存中最多保留 `DEFAULT_MAX_BYTES * 2`，超过后只留下最后 50 KiB，并标记 `dropped`；最后交给 Pi 的 `truncateTail` 得到最终输出。
- 超时计时器到点或收到取消信号都会向子进程发送 `SIGKILL`；非零退出不解除异常，而是把 `exitCode` 交给 Pi。
- 如果 Bubblewrap 不存在或命名空间不可用，`spawn` / `close` 失败会抛出 `Could not start Bubblewrap...`，不会在宿主机上直接运行命令。

Bubblewrap 参数体现了这条边界：

| 参数 | 作用 |
|---|---|
| `--unshare-all` | 取消共享命名空间（网络、PID 等），命令不能访问宿主机网络 |
| `--die-with-parent`、`--new-session` | 父进程结束后清理，脱离控制终端 |
| `--cap-drop ALL` | 去掉 Linux capabilities |
| `--ro-bind /usr/bin /usr/lib /lib64 ...` | 只读挂载系统命令和库，`/bin`、`/lib` 用符号链接兼容 |
| `--ro-bind process.execPath /runtime/node` | 只读提供当前 Node 可执行文件 |
| `--dev /dev`、`--tmpfs /tmp` | 提供设备节点和私有临时目录 |
| `--ro-bind /proc/self/fd/3 /work`、`--chdir /work` | 把工作区只读挂载为当前目录，命令不能写工作区 |
| `--clearenv --setenv PATH /runtime:/usr/bin:/bin` | 清除宿主环境变量，不继承 `HOME`、API 密钥等 |
| `/bin/bash --noprofile --norc -c command` | 直接执行精确命令 |

Rill 把一个有界的尾部结果通过 `onData` 交给 Pi，而不是让 Pi 处理无界输出——Pi 的默认输出处理器会把超长输出写到宿主机临时文件。这样既复用了 Pi 的退出码格式化和工具结果结构，又保证完整日志不会落到宿主机。Rill 在结果前加 `[Earlier output omitted]`（发生截断时），并设置 `details.exitCode`、`structuredContent.truncated`；测试还断言结构化结果中没有 `full_output_path`。取消或超时都会终止子进程；超时报 `Command timed out after N seconds.`。

:::warning 授权脚本的含义
`--allow-bash` 授权的是整条命令。脚本、解释器或构建工具可能加载工作区中被模型修改过的文件；批准 `node check.js` 或 `pytest` 相当于也批准了它加载的代码。只应授予可信的检查命令，尤其是在模型可以写入工作区时。`rill chat` 的授权覆盖整个进程的所有回合，退出后即失效。
:::

## 7. 可选参数回归：严格采样与本地 Schema 不一致

`postmortem/002-optional-tool-arguments.md` 记录了一次真实问题：第一次用真实 DeepSeek 模型运行工作区回合时，模型写入文件后读取被阻止，重试后编辑和检查成功，但整个回合仍按失败返回。脚本化测试暴露了原因：Pi 对工具启用了严格采样（constrained sampling），把 `read` 的 `offset`、`limit` 和 `bash` 的 `timeout` 变成了请求中必填且接受 `null` 的字段，而 Rill 的本地校验接受省略字段、拒绝 `null`。

修复方式是让 Rill 包装的 `read` 和 `bash` 都设置 `constrainedSampling: false`，同时保持自己的严格 Schema 和执行前校验。`packages/ai/test/model-fetch.ts` 会在 `workspace` 场景检查真实发往供应商的 `tools[].function.parameters.required`：`read` 只能要求 `path`，`bash` 只能要求 `command`，防止回归。事故页面还记录了第二次真实回合：五个模型请求中写入、读取、编辑和 Bash 全部成功，独立字节比较确认了文件内容；其他供应商、真实故障注入和其他平台没有运行。

## 8. 一次完整的权限与数据流

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as terminal.ts / chat.ts
    participant E as execute.ts
    participant W as openWorkspace
    participant Tool as workspaceTools
    participant M as 模型 API
    participant P as pi-coding-agent 工厂
    participant F as /proc/self/fd 文件操作
    participant B as Bubblewrap /work
    U->>T: --workspace DIR --allow-write --allow-bash CMD
    T->>E: prepareWorkspace(DIR, write, commands)
    E->>W: 打开目录描述符
    W-->>E: root FileHandle
    E->>E: checkWorkspace(): 拒绝工作区等于或包含 ~/.rill
    E->>Tool: workspaceTools(root, write, commands)
    Tool->>P: createRead/Write/Edit/BashTool + Rill operations
    Tool-->>E: TurnWorkspace { root, tools, write, commands }
    opt 带会话
        E->>E: openSession(id, { cwd, workspace: workspacePath(root) })
    end
    E->>M: 发送提示词、系统指令、恢复的历史或摘要、工具说明和命令白名单
    M-->>E: toolCall(read/edit/bash)
    E->>P: 执行工具（发出 checking / running 事件）
    P->>F: 校验路径后读写文件
    F-->>P: 工具结果或错误
    P->>B: 只执行精确授权命令
    B-->>P: 限长尾部输出与退出码
    P-->>E: 工具结果（发出 ok / error / blocked 事件）
    E->>M: 配对 toolCallId 发回结果
    M-->>U: 最终回答
    T->>U: stdout 文本或聊天界面；统计 JSON 与退出码
```

## 9. 自己阅读与实验

- [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L18-L109)：看 `TurnWorkspace`、`workspacePath()`、`prepareWorkspace()` 和 `checkWorkspace()` 如何把 OpenWorkspace 和工具工厂连到两个客户端。
- [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/workspace.ts#L10-L164)：对照 `openWorkspace`、`withFile`、`readFile`、`writeText`，看每一步如何拒绝越界或不可验证的文件操作。
- [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/files.ts#L11-L120)：看 `queueRoot` 为什么用 `/dev/null` 下的虚拟路径，以及三个工具如何只覆盖 Pi 的 operations 和参数边界。
- [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/src/bash.ts#L7-L94)：逐个核对 Bubblewrap 参数和输出、超时、取消处理，以及哪些内容交给 Pi 的 `createBashTool` 格式化。
- [tools.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/tools/test/tools.test.ts#L34-L210)：真实临时目录、链接、硬链接、Bubblewrap 环境变量、只读工作区、后台进程占用管道、并发修改、原子替换和写入钩子测试都在这里。
- [保存的任务与崩溃恢复](./saved-tasks.md)：看 `WriteCallHooks` 的记录怎样成为任务恢复时判断 `applied`、`not-applied`、`unknown` 的证据。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/ai/test/model.test.ts#L164-L196)：从 CLI 入口验证完整的 `write → read → edit → read → bash` 链路，以及 `denied`、`traversal`、`malformed`、`invalidTimeout`、`invalidEdit`、`invalidRange`、`unauthorized`、`failed` 批次如何返回配对错误。
- [chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/chat-work.test.ts#L382-L465)：从交互式终端验证启动授权、独立命令检查、恢复后拒绝写入和 Bash、失败退出码与取消不重放。
- [postmortem/002-optional-tool-arguments.md](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/002-optional-tool-arguments.md)：看一次线上阻塞如何最终落到回归测试。
- [postmortem/003-historical-tool-permission.md](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/postmortem/003-historical-tool-permission.md)：看恢复会话后模型请求历史工具如何被当前权限检查阻止。
- [Phase 1 Harness 验收](../engineering/harness-acceptance.md)：看真实模型下的工作区写入、命令检查和权限失败记录。

思考题：

1. 为什么 `withFile` 要用 `/proc/self/fd/<fd>` 逐段打开，而不是先 `realpath` 再拼接路径？如果用 `realpath`，在检查和打开之间替换目录会有什么后果？
2. `write` 已经生成了临时文件，为什么还要在 `rename` 前比较 `original` / inode / `ctimeNs`？这对并发编辑或后端的“先读后写”有什么保护作用？它仍然不能阻止什么？
3. 为什么 `edit` 要在调用 Pi 之前自己检查每个 `oldText` 只出现一次？Pi 的默认匹配规则会接受哪些 Rill 不接受的情况？
4. Rill 为什么要拦截 Bash 输出并只把尾部交给 Pi？如果不这样做，Pi 的默认行为会在宿主机留下什么？
5. `rill chat` 在一个进程里复用 `prepareWorkspace()` 的结果。用户在聊天中 `/new` 或 `/resume` 之后，为什么工具和权限不能变化？如果以后要支持会话中途重新授权，应该改变哪一层的数据结构？
6. 尝试自己写一个测试：在工作区放一个符号链接指向工作区外的文件，调用 `read`，观察错误消息是否包含宿主路径。再把 `write` 的内容改成合法文本但把路径改成 `../escape`，确认目录没有被创建。
