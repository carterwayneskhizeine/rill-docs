---
title: 工作区工具与权限隔离
---

源码基线：[`a512927`](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a)。

`echo` 只能证明工具循环能工作。真正让 Agent 检查、修改和验证文件，需要一组受控的文件与命令工具。Rill 从 Pi 的 coding-agent 工具适配了 `read`、`write`、`edit` 和 `bash`，并把权限模型改成“每次调用显式授权”。本页从命令行参数一路读到路径解析、原子写入、精确编辑和 Bubblewrap 沙箱。

## 1. 授权入口

工作区授权只在一次命令行调用中有效。参数解析在 [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/cli/src/terminal.ts#L45-L62)，工具组装在 [packages/tools/src/index.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/index.ts#L10-L15)：

| 参数 | 打开的能力 | 来源 |
|---|---|---|
| 无 | 只有 `echo` | `runTurn` 内置 |
| `--workspace DIR` | `read` | `workspaceTools(root, false, [])` |
| `--workspace DIR --allow-write` | `read`、`write`、`edit` | `workspaceTools(root, true, [])` |
| `--workspace DIR --allow-bash CMD` | `read` 加 `bash`（只允许 `CMD`） | `workspaceTools(root, false, ["CMD"])` |
| 组合 | 对应用户显式开启的工具 | 可重复传 `--allow-bash` |

如果给了 `--allow-write` 或 `--allow-bash` 却没有 `--workspace`，`terminal.ts` 直接返回 2，不会创建适配器去联系模型。`openWorkspace()` 失败（目录不存在、不是目录、是符号链接或不在 Linux）也返回 2。注意工作区内容、工具结果和允许的命令列表都会发给所选模型供应商；目录应当是愿意共享的，且不能放密钥。

## 2. 路径与文件的安全打开

`openWorkspace()` 在 [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/workspace.ts#L11-L15) 中只接受 Linux，并用 `open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)` 打开一个目录描述符，之后所有文件操作都相对于这个描述符，而不是重新拼接宿主路径字符串。

[`withFile()`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/workspace.ts#L18-L55) 的核心做法：

- 拒绝绝对路径、包含 `..` 的路径、NUL、非良构 UTF-8 和空叶节点。路径必须相对于工作区。
- 从根描述符开始逐段打开目录，每一段走 `/proc/self/fd/<fd>/<part>`，并用 `O_DIRECTORY | O_NOFOLLOW` 打开下一级描述符。这样即使中途有人把父目录改名或换成符号链接，后续解析也不会跳到工作区外。
- 仅在 `createParents` 为真时创建缺失目录；目录创建发生在输入校验和取消检查之后，所以无效内容或已取消的调用不会留下空目录。
- 捕获文件系统错误时换成不包含宿主路径的通用消息，例如 `Denied. Check path and links.`、`File or directory does not exist.`，避免把宿主机路径发给模型。

打开文件时，`readFile()` 先 `lstat` 检查它是普通文件且硬链接数为 1，再用 `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` 打开，并对打开的句柄 `stat()` 再检查一次。软链接、硬链接、目录和特殊文件都会被拒绝。文本读取要求大小不超过 8 MiB、不含 NUL 字节，并用严格 UTF-8 解码。

## 3. `read`：流式读取与截断

[createReadTool](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/read.ts#L13-L31) 的参数是：

- `path`：工作区内的相对路径；
- `offset`：可选，从 1 开始的行号；
- `limit`：可选，最多读取的行数。

实现读取文件流并按行选择，只保存截断上限内的内容，避免为巨大文件在内存里保存所有行。默认上限来自 [truncate.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/truncate.ts#L8-L9)：2,000 行或 50 KiB，先达到哪个就截断哪个。

返回文本时，如果还有后续内容会附加一行提示，例如：

```text
[Showing lines 1-2000 of 2100. Use offset=2001 to continue.]
```

如果 `offset` 超过总行数会报错；如果选中的第一行本身就超过 50 KiB，返回 `Line N is ..., exceeds 50.0KB limit.`，不会返回半行。工具结果的 `details.truncation` 保存截断信息，测试中还验证了按字节读取超长中文行的情况。

## 4. `write`：先校验，再原子替换，最后回读

[createWriteTool](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/write.ts#L8-L17) 接收 `path` 和 `content`。执行顺序有意安排为：

1. `checkText(content)` 先检查内容是否是良构 UTF-8、是否含 NUL、是否超过 8 MiB。这一步在创建父目录之前，所以坏内容不会留下目录。
2. `withFile(root, path, true, signal, ...)` 打开或创建父目录，并定位目标文件。
3. [`writeText()`](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/workspace.ts#L85-L111) 检查目标已存在时必须是普通单链接文件；在目标同目录创建随机临时文件 `.rill-<uuid>`（`wx`，权限 `0600`），写入内容；如果覆盖已有文件则保留原权限位。
4. 对编辑操作，先读取当前文件并与调用开始时的 `original` 比较；不一致就报 `File changed during edit. Read it again.`，不覆盖并发修改。
5. 再次检查取消信号，然后用 `rename` 替换目标文件；失败时清理临时文件。
6. 最后重新读取目标文件，确认内容与写入内容完全一致，否则报错。

这种流程的好处是：正常失败不会留下半写文件；编辑冲突能在覆盖前发现；临时文件与目标在同一目录，重命名不会跨文件系统。注意写入成功只说明这次工具执行成功，后续工具失败不会自动回滚之前的修改。

## 5. `edit`：精确、唯一、不重叠的替换

[createEditTool](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/edit.ts#L12-L31) 的参数包含 `path` 和一个非空的 `edits` 数组，每项是 `{ oldText, newText }`。匹配逻辑在 [edit-diff.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/edit-diff.ts#L121-L167)：

- 读取原文件后先保留 BOM（`\uFEFF`），并在去掉 BOM 的内容上匹配；写回时再还原 BOM。
- 把所有文本统一换算为 LF 后查找 `oldText`；`oldText` 不能为空，并且必须在原文件中只出现一次，否则报 `must match exactly once`。
- 所有编辑都针对原始内容匹配，按位置排序后检查区间是否重叠；重叠、找不到、没有实际变化都会报错，并且不写入文件。
- 写回时使用 `applyReplacementsToOriginal` 按原文件的换行风格还原：每个替换范围使用它所在行的 `\r\n`、`\n` 或单独的 `\r`，范围之外的内容保持原字节不变。因此 UTF-8 BOM 和混合换行文件只改动指定片段。

## 6. `bash`：精确命令与只读 Bubblewrap

[createBashTool](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/bash.ts#L13-L72) 接收 `{ command, timeout? }`：

- `command` 必须与某个 `--allow-bash` 授予的字符串完全相等；模型不能追加参数或 `&&`、管道等 shell 操作符。测试 `"echo ok && echo more"` 会被拒绝。
- `timeout` 可选，必须大于 0 且不超过 60 秒，默认 30 秒。
- 通过 `spawn("/usr/bin/bwrap", ...)` 启动 Bubblewrap，把工作区目录描述符作为文件描述符 3 传入，并在命令里挂载为 `/work`。
- 如果 Bubblewrap 不存在或命名空间不可用，`spawn` 失败会抛出 `Could not start Bubblewrap...`，不会在宿主机上直接运行命令。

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

输出只保留尾部 2,000 行或 50 KiB：代码在内存中维护滚动尾部，超过阈值后保留最后 50 KiB，并在结果前加 `[Earlier output omitted]`。非零退出时追加 `Command exited with code N`，结果设置 `isError: true`，并把 `exitCode` 放进 `details` 和 `structuredContent`。取消或超时都会向子进程发送 `SIGKILL`；超时报 `Command timed out after N seconds.`。

:::warning 授权脚本的含义
`--allow-bash` 授权的是整条命令。脚本、解释器或构建工具可能加载工作区中被模型修改过的文件；批准 `node check.js` 或 `pytest` 相当于也批准了它加载的代码。只应授予可信的检查命令，尤其是在模型可以写入工作区时。
:::

## 7. 一次完整的权限与数据流

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as terminal.ts
    participant W as openWorkspace
    participant Tool as workspaceTools
    participant M as 模型 API
    participant F as /proc/self/fd 文件工具
    participant B as Bubblewrap /work
    U->>T: --workspace DIR --allow-write --allow-bash CMD
    T->>W: 打开目录描述符
    W-->>T: root FileHandle
    T->>Tool: workspaceTools(root, write, commands)
    Tool-->>T: read / write / edit / bash
    T->>M: 发送提示词、工具说明和命令白名单
    M-->>T: toolCall(read/edit/bash)
    T->>F: 校验路径后读写文件
    F-->>T: 工具结果或错误
    T->>B: 只执行精确授权命令
    B-->>T: 限长尾部输出与退出码
    T->>M: 配对 toolCallId 发回结果
    M-->>U: 最终回答
    T->>U: stderr JSON 与退出码
```

## 8. 自己阅读与实验

- [workspace.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/workspace.ts#L18-L111)：对照 `withFile`、`readFile`、`writeText`，看每一步如何拒绝越界或不可验证的文件操作。
- [edit-diff.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/edit-diff.ts#L11-L167)：理解为什么先按 LF 匹配，再映射回原始换行。
- [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/src/bash.ts#L13-L72)：逐个核对 Bubblewrap 参数和输出、超时、取消处理。
- [tools.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/test/tools.test.ts)：真实临时目录、链接、硬链接、Bubblewrap 环境变量、只读工作区和后台进程占用管道等测试都在这里。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/tests/model.test.ts#L114-L157)：从 CLI 入口验证完整的 `write → read → edit → read → bash` 链路，以及 `denied`、`traversal`、`malformed`、`failed` 批次如何返回配对错误。

思考题：

1. 为什么 `withFile` 要用 `/proc/self/fd/<fd>` 逐段打开，而不是先 `realpath` 再拼接路径？如果用 `realpath`，在检查和打开之间替换目录会有什么后果？
2. `write` 已经生成了临时文件，为什么还要在 `rename` 前比较 `original`？这对并发编辑或后端的“先读后写”有什么保护作用？
3. 为什么 `bash` 即使已经把工作区挂载成只读，也仍然需要 `--clearenv` 和 `--unshare-all`？
4. 尝试自己写一个测试：在工作区放一个符号链接指向工作区外的文件，调用 `read`，观察错误消息是否包含宿主路径。再把 `write` 的内容改成合法文本但把路径改成 `../escape`，确认目录没有被创建。
