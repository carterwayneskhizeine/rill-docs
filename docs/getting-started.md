---
title: 快速开始
---

以下命令在 Rill 源码目录执行，而不是文档仓库。

```bash
cd /root/Code/rill-agent
npm install --no-package-lock
./rill model --list
./rill model --help
```

## 发送一次模型请求

默认模型是 `deepseek/deepseek-flash`。Rill 从环境变量读取所选供应商的 API 密钥：变量名由供应商名称转成大写、连字符替换为下划线，再加上 `_API_KEY` 后缀。例如 DeepSeek 使用 `DEEPSEEK_API_KEY`。在 `rill chat` 中也可以用 `/login` 把密钥保存为本地密钥，见下文。

```bash
read -rs -p 'DeepSeek API key: ' DEEPSEEK_API_KEY
echo
export DEEPSEEK_API_KEY
./rill model 'Reply with exactly RILL_OK.'
```

也可以显式选择模型，或用 `RILL_MODEL` 设置默认模型；`--model` 优先。

```bash
echo 'Reply with exactly RILL_OK.' | ./rill model --model zai-coding-cn/glm-5.3-flash
```

模型回复的文本流式写入 stdout，回合统计 JSON 写入 stderr。按 Ctrl+C 取消当前回合，退出码为 130。只有正常结束且没有失败或被阻止的工具时退出码才是 0；命令行参数、模型、工作区、会话、MCP 配置或选中的 Skill 无效时退出码为 2；缺少密钥、上下文拒绝、模型或工具失败等回合错误退出码为 1。流式文本是暂定内容：模型可能在拒绝前已经输出文字；最终结果以退出码、stderr JSON 和实际文件为准，详见 [Harness 验收](./engineering/harness-acceptance.md)。

两个保存路径客户端都会在系统提示词开头加入 Rill 的内置身份和（有工作区时的）授权工作区路径及文件权限；提示词也携带当前模型 ID，但只要求模型在被直接问及时回答它。身份说明要求一般介绍只报名字和几项能帮助的事情，保持简短口语；模型、供应商、运行时和集成只在用户明确询问时提及。Pi 是复用的运行时库；Orca 已被从提示词中移除，本页不描述它。Rill 的身份独立于底层模型、供应商和集成，实际能力以本轮工具声明为准。可以用 `RILL_SYSTEM_PROMPT` 追加本次调用的额外指令；它排在身份之后，并在工具调用后的下一次请求中继续保留，不能替模型获得工具权限。结合 `--workspace DIR --trust-project` 时，Rill 还会加载工作区根目录的 `AGENTS.md`（不存在时读 `CLAUDE.md`）和 Skills，见下文。

```bash
RILL_SYSTEM_PROMPT='Only use the tools that are explicitly authorized. Report verified results.' \
  ./rill model 'Call echo once with value RILL_42.'
```

默认情况下，每次 `rill model` 调用都会在客户端进程的内存 `Harness` 中启动一个全新回合，不连接共享运行时，不读取历史，也不保存记录，不加载 Pi profile 或个人记忆。模型访问、工具循环和文件/Bash 工具分别来自 Pi 的 npm 包，但 Rill 不启动 Pi CLI，也不读取 `~/.pi`。发送请求会把提示词、系统指令、工具说明以及被授权的工作区内容交给所选模型供应商；不要把密钥或私人资料放进提示词和共享目录。

`./rill model --thinking high 'Explain this result'` 会为本次调用请求指定模型支持的推理档位；模型不支持推理或档位不合法时在请求前失败。省略 `--thinking` 时把推理设置交给 Pi。

## 本地运行时与保存会话

保存会话、聊天和任务使用一个常驻的本地运行时。客户端第一次需要时会自动启动它（分离进程，不继承环境密钥），通过 `~/.rill/runtime.sock` 通信，并把所有记录保存在 `~/.rill/runtime.sqlite`。也可以用下面的命令在前台启动或停止它：

```bash
./rill runtime        # 前台运行，便于查看启动错误；Ctrl+C 关闭
./rill runtime stop   # 请求正在运行的运行时关闭
```

运行时只允许一个写入进程，用 `~/.rill/runtime.lock` 上的 Linux util-linux `/usr/bin/flock` 排他。`~/.rill` 需要是权限为 `700` 的私有目录，数据库及附属文件属于当前用户、单硬链接、无符号链接、权限不对组和其他用户开放。运行时需要 Linux、Node 内置 SQLite 和 `flock`。

用 `--new-session` 开始保存一段会话。stderr 的 JSON 摘要会返回数值型 `sessionId`，之后在同一个工作目录用 `--session ID` 恢复它；每次调用仍得到新的 `turn` UUID。

```bash
./rill model --new-session 'Call echo once with RILL_42. Reply only with DONE.'
./rill model --list-sessions
read -r -p 'Session ID: ' id
./rill model --session "$id" 'What did the echo tool return?'
```

`--list-sessions` 只列出当前工作目录下的会话 ID、最后活动时间和消息数，不需要 API 密钥，也不输出提示词内容。Rill 依次采用 `--model`、会话保存的模型、`RILL_MODEL` 和默认模型；`--model` 的选择在回合开始时写入会话。聊天中另一个客户端改了保存的供应商时，当前客户端需要先用 `/resume` 查看会话和模型再发送，避免把历史发到未确认的供应商。

对话消息、工具调用与结果、压缩摘要、上下文编辑和用量都保存在共享 SQLite 数据库中，可能包含明文文件内容、命令输出和 MCP 返回数据。**恢复、压缩或切换供应商时，所选供应商会收到会话历史或摘要以及当前请求，开始前先确认哪些内容可以共享。** 停止运行时后再复制数据库及其可能存在的 `-wal`/`-shm` 附属文件作备份。

系统指令和工具授权不随保存对话恢复：每次调用都会重新读取当前的 `RILL_SYSTEM_PROMPT` 和命令行授权，恢复会话不会恢复写文件、执行命令、项目信任、选中 Skill 或 MCP 配置。归档的 `~/.rill/sessions` JSONL 会话和 `RILL_SESSION_DIR` 不由当前版本读写；旧 UUID 会话 ID 会提示已归档，文件可复制后用文本查看。详细实现见[会话保存与恢复导读](./walkthrough/saved-sessions.md)。

## 控制上下文预算

每次模型请求前，Rill 会根据所选模型的上下文窗口、当前系统指令、工具声明、恢复的历史和本轮消息估算 token。可以用 `RILL_CONTEXT_WINDOW` 临时降低窗口；它只能调小，不能把模型窗口调大。保留下来的上限是 `window - outputLimit - margin`，其中 `margin` 为 10% 窗口，`outputLimit` 至多四分之一窗口且不超过模型最大输出。

```bash
read -r -p 'Session ID: ' id
RILL_CONTEXT_WINDOW=8192 ./rill model --session "$id" 'What did we verify?'
```

如果恢复历史加上当前请求超出输入预算，Rill 会让 Durable 在请求前做一次原生摘要，把更早的完整回合压缩成 `CompactionEntry`，同时保护当前回合不被切掉；摘要请求没有工具，当前项目指令和选中 Skill 正文不进入摘要。摘要调用和输出 token 计入本回合 `modelCalls` 和 `usage`，摘要用量也会保存到会话文档中，重开会话后 `/session` 仍能显示上一回合的总用量。当前提示词本身超限、摘要输入放不下、摘要失败、压缩后仍放不下或调用预算不足时，回合停止并报告错误；原始条目仍保留在数据库中。预算公式、失败路径和压缩报告字段见[上下文预算与压缩导读](./walkthrough/context-compaction.md)。

## 第一次工具调用

不传工作区时，模型只能调用 `echo`（保存对话中还有 `delegate`，会话曾创建任务后还有 `task_status`）。用一个合成值验证工具循环：

```bash
./rill model 'Call the echo tool once with value RILL_42. Reply with only the tool result.'
```

输出中应该能看到 `RILL_42`，stderr 的 JSON 摘要中应有 `"modelCalls":2`、`"toolCalls":1` 和 `"reason":"stop"`。模型先请求调用 `echo`，Rill 通过 Durable 工具任务执行后把带调用 ID 的工具结果发回模型，模型再给出最终回答。

## 第一次工作区操作

工作区相关权限只在本次启动或 launch 有效，每次都需要显式授权；恢复已保存的会话或对话也不会恢复之前的授权。工作区目录本身不能是 `~/.rill`，也不能包含它，因为本地密钥、会话数据库和运行时文件都放在那里：

| 参数 | 权限 |
|---|---|
| `--workspace DIR` | 读取已有 Linux 目录中的 UTF-8 文本文件 |
| `--permissions MODE` | 仅 `rill chat`：选择 `ask`（Ask for approval）、`approve`（Approve for me）、`full`（Full Access）或 `read-only`（Read Only）；不能与下面三个旧授权标志同时使用 |
| `--allow-write` | 允许 `write` 和 `edit`，必须同时提供 `--workspace`；旧授权写法，不需要审批 |
| `--allow-bash COMMAND` | 允许运行一条精确匹配的命令；可重复传入；每条命令在宿主机从工作区运行，可见宿主机文件系统和网络 |
| `--allow-all` | 仅 `rill chat`：等价于 Full Access，允许 `write`、`edit` 和宿主机 Bash（从工作区目录起步，可见宿主机文件系统、环境和网络），并优先于同时提供的旧 `--allow-write` / `--allow-bash`；Bash 没有进程级沙箱，因此可以改写工作区之外的文件 |

下面的例子让模型读取、编辑文件，再运行一条被授权的检查命令，最后由 shell 独立比较文件内容：

```bash
demo=$(mktemp -d)
printf 'color=blue\n' > "$demo/sample.txt"
./rill model --workspace "$demo" --allow-write --allow-bash 'grep -x color=green sample.txt' \
  'Read sample.txt, use edit to change blue to green, then run the authorized grep check. Report the matched line.'
printf 'color=green\n' | cmp - "$demo/sample.txt"
```

`cmp` 没有输出并退出 0，才说明文件真的被改成了 `color=green`，而不仅仅是模型声称成功。Bash 工具直接在宿主机执行，需要 `/bin/bash`；工作区文件工具仍然要求 Linux。

## 连续对话：`rill chat`

在 Linux 终端或 tmux 面板中运行 `rill chat`，可以在同一个进程里连续发送多个回合。它必须提供 `--workspace DIR`，并要求标准输入和输出都是 TTY；管道输入请使用 `rill model`。把仓库的 `rill` 链接到 PATH 后，在项目目录直接运行 `rill` 等价于 `rill chat --workspace "$PWD"`，其余参数原样传入：

```bash
ln -s /path/to/rill-agent/rill "$HOME/.local/bin/rill"
demo=$(mktemp -d)
printf 'color=blue\n' > "$demo/sample.txt"
cd "$demo" && rill --permissions ask --no-suggestions
# 或者保留显式工作区写法
./rill chat --workspace "$demo"
```

启动画面显示 Rill 字标、`package.json` 的日期版本（例如 `v26.1227.1`）和快捷键；宽度低于 60 列时切换为单行紧凑字标。底部状态栏显示工作区路径（家目录显示为 `~`）、git 分支（放得下时）、权限摘要、模型显示名与 `Effort`（默认 `default`，不支持推理的模型显示 `off`）、剩余输入预算百分比（`Context N% left`），以及运行中的后台任务数（`1 task running`/`N tasks running`，窄屏 `N running`）。新权限模式下摘要显示 `Ask for approval`、`Approve for me`、`Full Access` 或 `Read Only`，配置了 MCP 时追加 `MCP`；旧授权和只读启动仍显示 `Read-only`、`Write enabled`、`Bash allowed` 或 `Workspace Bash`。窄终端会缩短路径和标签、省去分支，必要时分成两行。输入提示词后按 `Enter` 发送，`Shift+Enter` 或 `Ctrl+J` 换行，空编辑器按 `Up` 回顾之前输入；回合进行中按 `Esc` 或 `Ctrl+C` 取消，空闲时按 `Ctrl+C` 只显示提示而不会退出，使用 `/exit` 退出。可见的思考内容默认展开为单独的 `Thinking……` 区块，工具调用各自成块且默认折叠；长工具结果默认显示四行，点击区块单独展开/折叠，按 `Ctrl+O` 切换全部细节，`Page Up`/`Page Down` 滚动对话区。

默认启动是只读。用 `/permissions [ask|approve|full|read-only]` 或启动参数 `--permissions MODE` 选择模式：Ask for approval 读工作区不需要确认，但每次写文件、编辑、运行 Bash 或调用 MCP 都会弹出 **Approve once / Deny / Cancel turn** 对话框；Approve for me 自动允许工作区内写文件和常规检查命令，其他操作仍询问；Full Access 允许工作区读写、宿主机 Bash（从工作区目录起步，可见宿主机文件系统和网络）和 MCP；Read Only 拒绝所有写操作、Bash 和 MCP。模式只对当前进程有效，会话恢复、`/new` 和 `/resume` 都不会继承之前的 Full Access。细节见[权限模式与审批](./walkthrough/permissions.md)。

聊天使用当前模型供应商的密钥。启动时没有可用密钥会提示使用 `/login` 或 `/model`。`/login` 在隐藏输入框中保存或替换某个供应商的本地密钥，写入 `~/.rill/auth.json`（文件权限 `600`，目录 `~/.rill` 权限 `700`），本地密钥优先于同名环境变量；`/logout` 删除本地密钥并提示是否仍有环境变量可用。Rill 只接受 1–8,192 个不含空格和控制字符的可打印 ASCII 字符；格式正确不代表供应商一定接受该密钥。切换模型前，如果供应商不同会要求确认，因为下一回合会把会话历史发给新供应商。隐藏输入和终端显示会尽量遮盖已知密钥及常见凭据字段，但这不改变工具结果仍会发送给模型并存入本地数据库的事实。

聊天中的 `/thinking [level]` 查看或设置当前模型的推理档位；不支持推理的模型会提示。设置在本次进程内跨回合保留，切换到不支持的模型时会自动重置并提示；不随保存对话保存。`/session` 显示完整状态：会话 ID、模型与供应商 ID、当前权限模式或旧授权、支持的推理档位、工具列表、上下文窗口与输入预算百分比、上一回合 token 与耗时、建议开关、项目指令来源、Skill 数量和选中状态、MCP 连接状态以及后台任务信息另通过 `/tasks` 查看。

聊天打开该工作区的默认保存对话，并以工作区解析后的真实路径作为所在目录。即使从别的目录启动，也能打开该工作区的会话；`--session ID` 可以在启动时恢复某个会话。恢复会话不会恢复之前的写入或 Bash 授权，需要时在本次启动时重新传入：

```bash
./rill chat --workspace "$demo" --allow-write --allow-bash 'node check.mjs'
./rill chat --session "$id" --workspace "$demo"
```

`--allow-write` 增加 `write` 和 `edit`；每条 `--allow-bash COMMAND` 只授权一条精确命令，可重复传入，并在宿主机从工作区运行（可见宿主机文件系统和网络）。`--allow-all` 是 Full Access 的旧写法，同时启用 `write`、`edit` 和宿主机 Bash；它的 Bash 可以读宿主机路径并改写工作区之外的文件，状态栏显示 `Full Access`。`--permissions` 不能与这三个旧授权标志组合，组合时启动失败并返回 2。恢复后如果不传权限参数，状态栏显示 `Read-only`，模型请求历史里的写入工具时会看到拒绝结果，文件不会被修改。`/session` 中的 `Tools:` 会列出本轮实际工具。

默认情况下，一个回合可以持续执行直到模型正常结束，没有固定的模型请求或工具调用次数上限。需要限制时，在进程环境中设置 `RILL_MAX_CALLS` 为正整数；它同时约束本回合累计的模型请求数和请求的工具数，压缩摘要也占用一次模型请求。值不合法时回合在联系模型前失败。这个上限不改变实验性 `history` 工具自身每次实例最多四次的限制。

在聊天中输入 `/` 会显示斜杠命令：`/new` 新建会话、`/copy` 把本会话最新完成的回复以 Markdown 复制到剪贴板、`/permissions` 切换本进程的权限模式、`/tasks` 管理后台任务、`/name NAME` 或 `/rename NAME` 保存或修改会话名称、`/tree` 浏览当前工作区的会话和分支点、`/fork` 选择一条已完成回复创建分支、`/clone` 从最近一条可分支回复创建分支、`/compact [instructions]` 手动摘要较早历史、`/export [file.md]` 把完整原始对话导出到私有目录、`/settings` 集中修改模型/推理/建议/权限/项目信任和显示选项、`/trust [on|off]` 查看、保存或撤销当前项目的信任、`/reload` 刷新指令、Skills 和 `@` 文件候选、`/changelog` 离线阅读本地变更记录、`/resume` 打开当前工作区的会话列表（可按 ID 或名称过滤）、`/model` 从已配置的供应商模型中选择模型、`/thinking` 选择或设置当前模型的推理档位、`/login` 保存或替换本地 API 密钥、`/logout` 删除本地密钥、`/suggestions [on|off|status]` 控制建议消息、`/session` 查看完整状态、`/mcp` 查看 MCP 服务器状态与工具、`/skills` 列出项目指令和可用 Skills、`/skill NAME` 为下一条消息选择一个 Skill、`/help` 查看命令与按键、`/exit` 或 `/quit` 退出。

在消息中的词首输入 `@` 会列出当前工作区的文件候选，可继续输入模糊查询后用方向键和 Tab 或 Enter 插入相对路径；含空格的路径会加引号，例如 `Compare @src/main.ts and @"notes/中文 文件.md"`。它只插入文本，模型仍需通过工作区工具读取，读取时重新经过路径和权限检查。首次搜索最多扫描 50,000 个条目、48 层目录，跳过隐藏项、链接、常见构建目录和常见凭据/数据库文件名，结果最多显示 80 条；`/reload` 清除缓存。

`/name`、`/rename` 需要简短单行名称，命名空会话也会保存；`/fork` 选择一条已完成回复，分支保存到该回复为止的对话（包括之前的工具结果），不执行工具、不启动 worker，当前进程权限保持不变；`/tree` 显示父子会话与消息预览；`/compact` 使用当前选中供应商摘要较早历史并报告前后估算 token 与摘要用量，按 `Esc` 可取消；`/export` 在 `~/.rill/exports/` 创建权限 600 的新 `.md` 文件，拒绝覆盖、子目录和链接，包含时间戳、原始消息和文本工具结果（包括压缩前消息），但省略内部提示、思考块、工具参数和旧 Skill 正文，并应用终端凭据遮罩；`/trust on|off` 把当前项目的信任保存到 `~/.rill/trust/`（按真实路径哈希命名，文件权限 600），`/reload` 重新读取项目指令、Skills 和文件候选，但 MCP 或环境变化仍需重启聊天。`/settings` 复用这些单独命令，显示选项、推理、建议和权限只影响当前进程；只有项目信任会保存。

正常结束的回合之后，Rill 可以用同一个模型生成一条简短的“建议下一条消息”，显示在空编辑器中。按 `Tab` 只会把它填入编辑器，不会自动发送；修改或清空后建议隐藏。建议请求只读最近三轮的用户和助手文本，不带工具和系统提示，最多 1,800 token 输入、1,024 token 输出和 6 秒超时；它不写入会话，用量单独统计。用 `--no-suggestions` 或 `/suggestions off` 关闭。实现见[交互式终端 `rill chat`](./walkthrough/interactive-chat.md) 与[建议下一条消息如何生成](./walkthrough/suggestions.md)。

## 后台任务

在 `rill chat --workspace DIR` 中直接让 Rill 把较长的任务放到后台，例如“分析这个项目的结构并写一份简短报告，同时我们讨论另一个问题，完成后告诉我”。模型可以调用 `delegate` 启动后台处理，自己继续回答；保存的 `rill model --session` 对话也可以这样做。需要写文件时，聊天里选择允许写入的权限模式（或旧 `--allow-write`）。worker 拥有独立的对话历史和空的初始 transcript，应在派发时的 `permissionMode` 范围内使用工具，不能提高权限：Full Access worker 可读写同一工作区并在宿主机跑 Bash，Read Only worker 保持只读，需要交互审批的操作在没有客户端时失败。默认最多 24 次模型请求。

在聊天中输入 `/tasks` 列出当前会话的后台任务，`/tasks group NAME` 按工作线名字过滤，`/tasks ID` 查看结果和证据，`/tasks cancel ID` 永久取消，`/tasks resume ID` 用当前聊天启动的授权恢复（`readOnly` 任务仍保持只读）。结果会在聊天空闲或打开时显示，成功显示后通过 `Displayed` 游标确认，重开或重连不会重复通知；离开终端不影响运行时里的 worker。任务 ID 是数值 ID，结果保存在源会话的 `rill.task-result` 被动条目中，不触发额外模型请求。

工作线把相关后台任务归到同一组：在提示词里要求“在 Project review 工作线里……”可让模型对同一回合的多个目标调用 `delegate` 并带上相同 `workline`；脚本用 `--workline NAME`。运行时最多两个后台 worker 同时执行，其余显示为 `queued`；模型可以用 `readOnly: true` 把计划或研究任务限制为不写文件、不跑 Bash、不用 MCP，恢复时也不会放宽。会话曾有任务后，后续模型回合得到 `task_status` 工具查看最近 16 个任务/工作线的当前状态；旧的 `task_status` 结果会在历史投影中省略。

脚本可以用 `rill task dispatch` 向该工作区的默认保存对话发起后台任务：

```bash
demo=$(mktemp -d)
task=$(./rill task dispatch --request-id report-demo --workspace "$demo" --allow-write \
  --expect $'report.txt=ready\n' 'Write ready followed by one newline to report.txt.')
id=$(node -p 'JSON.parse(process.argv[1]).id' "$task")
./rill task list
./rill task show "$id"
# 运行时被中断或任务等待新授权时：
./rill task resume "$id" --workspace "$demo" --allow-write
./rill runtime stop
```

`dispatch` 和后台 `resume` 返回 `{ id, workline?, state }`（`resume` 为 `{ id, state }`），不等待结果；没有显式 `--request-id` 时每次 dispatch 都是新任务，同一对话里重复相同显式 request ID 返回已有任务。后台任务不支持 `--check`，只支持精确文件 `--expect`；`--workline NAME` 只用于 `dispatch`、`list`、`wait`。凭据或 MCP 配置不保存：如果 worker 缺少 API 密钥，或之前 attempt 用过 MCP 而没有新的 `--mcp-config`，任务状态会是 `waiting`，需要重新 `resume` 授权。

```bash
demo=$(mktemp -d)
printf 'Quantity can be negative.\n' > "$demo/notes.txt"
./rill task dispatch --workspace "$demo" --workline Review --request-id code \
  --allow-write --expect 'double.js=export const double = n => n * 2;' \
  'Write exactly "export const double = n => n * 2;" to double.js without a newline.'
./rill task dispatch --workspace "$demo" --workline Review --request-id plan \
  'Read notes.txt and propose two tests. Reply here.'
./rill task list --workline Review
./rill task wait --workline Review
./rill runtime stop
```

`rill task list --workline NAME` 返回该组当前 worker 行；`rill task wait ID...` 或 `--workline NAME` 等待请求时选中的任务全部停止或暂停（包括 `waiting`、`unverified` 等），返回 JSON 数组后退出 0，退出码只表示等待返回，不代表任务成功；Ctrl+C 只结束等待，不取消 worker。运行时重启后等待会中断，需要逐个恢复并重新 `wait`。实现见[后台任务、工作线与委派](./walkthrough/background-tasks.md)。

## 项目指令与 Skills

项目指令和项目目录里的 Skills 默认不加载。传入 `--trust-project`，或在 `rill chat` 中执行 `/trust on` 保存当前项目的信任后，Rill 每个回合重新读取工作区根目录的 `AGENTS.md`（缺失时才读 `CLAUDE.md`，最多 32 KiB）和 `<workspace>/.agents/skills/` 下的 `SKILL.md`；`RILL_SKILLS_DIRS` 可以追加绝对目录，`~/.rill/skills` 和 `~/.agents/skills` 也会被扫描。`rill chat` 启动时会读取 `~/.rill/trust/` 中按项目真实路径保存的信任记录；`/trust off` 撤销它。信任仍不随保存对话恢复，`/reload` 会重新读取当前指令和 Skills。Rill 不访问 `~/.pi`。

```bash
demo=$(mktemp -d)
printf 'Always answer with the project marker RULE_OK.\n' > "$demo/AGENTS.md"
mkdir -p "$demo/.agents/skills/alpha"
cat > "$demo/.agents/skills/alpha/SKILL.md" <<'MD'
---
name: alpha
description: Use when the user asks about alpha status.
---
Report: ALPHA_READY.
MD
./rill model --workspace "$demo" --trust-project 'Show the rules.'
```

系统提示词只放 Skill 的名字、描述和来源；发现至少一个 Skill 时增加 `skill` 工具，让模型按需加载 `SKILL.md` 正文和其中的文本附件。`rill model --skill alpha` 或聊天中的 `/skill alpha` 会把该 Skill 正文放进下一条消息的系统提示词。项目指令和 Skill 不能增加工具权限：即使文件要求 `write` 或 `bash`，没有对应命令行授权时仍会被拒绝。保存对话不保存系统提示词、项目指令或选中正文，恢复时重新读取当前文件；旧回合的 Skill 正文在后续模型和压缩请求中被省略提示替换，数据库仍保留原文。细节见 [项目指令与 Skills](./walkthrough/project-instructions-and-skills.md)。

## 本地 MCP 工具

`rill model`、`rill chat` 和保存任务都可以用 `--mcp-config FILE` 连接一个本地 stdio MCP 服务器。配置文件必须是绝对路径的私有文件，只定义一个服务器，并显式列出允许的精确工具名：

```json
{
  "mcpServers": {
    "dispatch": {
      "command": "/opt/dispatch/bin/server",
      "args": ["--stdio"],
      "env": {"DISPATCH_MODE": "test"},
      "allowedTools": ["lookup", "record"],
      "timeout": 15
    }
  }
}
```

```bash
./rill model --mcp-config "$HOME/.config/rill/mcp.json" 'Look up parcel P7.'
./rill chat --workspace "$demo" --mcp-config "$HOME/.config/rill/mcp.json"
```

服务器以你的账号运行在工作区文件工具之外，必须是你检查过的可信程序。Rill 只把 `allowedTools` 列出的工具暴露给模型，每次都启动新进程并在回合结束关闭；工具调用参数超过 16 KiB 会在派发前拒绝。取消、超时、连接断开或协议错误返回 `Outcome unknown` 并停止回合，不会自动重试。权限模式也会约束 MCP：Read Only 直接拒绝，Ask for approval 和 Approve for me 每次调用都询问，Full Access 放行启动白名单；旧授权路径仍按原有显式 `allowedTools` 放行。聊天中状态栏显示 `MCP` 标签，`/mcp` 查看对应工具；恢复对话不会沿用 MCP 授权。后台 worker 只继承源回合实际提供的 MCP 工具子集；之前用过 MCP 的 worker 恢复时必须再次提供配置。细节见[本地 MCP 工具](./walkthrough/mcp-tools.md)。

## 保存并继续一个任务：`rill task`

会话保存对话，`rill task` 额外保存目标、工作区和检查条件，以及每次运行对文件做了什么。任务记录、worker conversation 和证据都保存在共享的 `~/.rill/runtime.sqlite` 中，由 Durable 调度；默认在启动命令行的前台等待，也可以用 `dispatch` 放到后台。需要 Linux、Node 内置 SQLite 和 util-linux 的 `/usr/bin/flock`。进程崩溃或按 Ctrl+C 后，新进程可以通过 `resume` 读取文件判断旧尝试的结果，不重复已经完成的写入。实现见[保存的任务与崩溃恢复](./walkthrough/saved-tasks.md)。

```bash
export HOME="$(mktemp -d)"
mkdir "$HOME/work"
task=$(./rill task create --request-id demo-1 --workspace "$HOME/work" \
  --expect $'out.txt=color=green\n' \
  'Create out.txt with exactly one line that reads color=green, ending with a newline.')
id=$(node -p 'JSON.parse(process.argv[1]).id' "$task")
./rill task list
./rill task run "$id" --workspace "$HOME/work" --allow-write
./rill task show "$id"
cat "$HOME/work/out.txt"
./rill runtime stop
```

`create`、`list`、`show` 和 `cancel` 在 stdout 输出一行 JSON；前台 `run` 和 `resume` 把模型文本流到 stdout，结束时在 stderr 输出一行包含 `id`、`attempt`、`state`、`outcome`、`reason`、`check`、`turn` 和 `session` 的 JSON。`run` 只启动 `pending` 任务，已开始的用 `resume`；`resume` 可以有可选的 `--accept-unknown`。每次 `run` 或 `resume` 都必须重新给出本次 attempt 的权限：`--workspace DIR` 必须解析到创建任务时的同一目录；写入需要 `--allow-write`，检查命令必须用同一个 `--allow-bash COMMAND` 再次授予；`--model`、`--thinking`、`--mcp-config` 只作用于这一次 attempt。

检查通过且没有未接受疑问时任务才成为 `complete`（退出码 0）；检查不通过为 `failed`，没有定义检查为 `unverified`，存在无法验证的文件效果/Bash/MCP 调用为 `unknown`（退出码 1）；参数、授权或目录不对，或任务正在运行、已经完成/取消时退出 2；被永久取消或被 Ctrl+C 中断退出 130。按 Ctrl+C 只中止当前 attempt，任务保留证据并可 `resume`；`rill task cancel ID` 是终态，不能再恢复。存在 `unknown` 时 `resume` 需要显式加 `--accept-unknown` 才会继续。示例中可在第一次 `run` 完成前按 Ctrl+C，再恢复并独立检查文件：

```bash
./rill task resume "$id" --workspace "$HOME/work" --allow-write
cat "$HOME/work/out.txt"
```

`rill task cancel ID` 在任何非终态都可以请求永久停止，运行时调用 `abortTask` 并等待终态后输出 `{ id, state }`；已经完成、取消或终止的任务会被拒绝（退出码 2）。

任务证据不保存 API 密钥、模型原始文本或工具输出（后台 worker 的最终回复最多保存 4,000 字符，已遮住本轮已知密钥）。模型密钥每次从 `~/.rill/auth.json` 或环境变量读取，对话 transcript 保存在共享数据库的 conversation 条目中。`--expect` 的内容与目标会按原样保存在任务输入中，不要把秘密写进任务目标或期望内容。旧 `~/.rill/tasks/` 下的按任务 `.jsonl`/`.sqlite` 文件只作为 `legacy` 保留，阻止相同 request ID 重新准入，不被当前版本解释或运行。完整状态表、恢复规则和限制见[保存的任务与崩溃恢复](./walkthrough/saved-tasks.md)。

## 保存并继续一个编码任务

用一次性目录把保存会话、工作区写入、精确授权命令和跨进程恢复连起来。先准备一个故意写错的实现和一个检查脚本：

```bash
demo=$(mktemp -d)
printf '%s\n' 'export function cost(count, price) { return count + price; }' > "$demo/cost.mjs"
cat > "$demo/check.mjs" <<'JS'
import assert from 'node:assert/strict';
import { cost } from './cost.mjs';
assert.equal(cost(3, 7), 21);
assert.equal(cost(0, 7), 0);
console.log("base-ok");
JS
./rill model --new-session --workspace "$demo" --allow-write --allow-bash 'node check.mjs' \
  'Read both cost.mjs and check.mjs. Fix only cost.mjs with edit, then run node check.mjs and report the result.'
read -r -p 'Session ID: ' id
./rill model --session "$id" 'What did the check print?'
```

第一条调用保存会话并返回数值 `sessionId`。第二次调用不传 `--workspace`，所以只能从保存的历史回答，不能读写文件。两个文件在模型编辑后都可能发生变化：`--allow-write` 授权整个目录，提示词里“只改 `cost.mjs`”不是权限限制。先在终端检查 `cost.mjs` 和 `check.mjs`，再独立运行 `node "$demo/check.mjs"`，不要在未检查时直接执行被模型改写过的脚本。

下一步：阅读[一次模型请求如何完成](./walkthrough/model-request.md)，然后进入[工具循环导读](./walkthrough/tool-loop.md)和[保存的任务与崩溃恢复](./walkthrough/saved-tasks.md)。

## Midi Rill：基于 Pi Roam 的 Web 产品

仓库维护两个产品：终端 Rill CLI 和基于 Pi Roam 的 Midi Rill。Midi Rill 的官方 npm 应用单独安装，不替换终端，也不共享终端数据库：

```bash
npm install -g --prefix "$HOME/.local/share/rill-midi" @earendil-works/pi-roam
./rill midi --version
./rill midi paths --json
./rill midi patch status
./rill midi patch apply
./rill midi start --port 42705
```

`rill midi` 启动器使用自己的私有 profile `~/.rill/roam/`，把官方安装复制成 `~/.local/share/rill-midi-patched/` 后应用仓库的版本无关适配规则，再只运行经过校验的副本；官方包目录不被修改。规则增加 `PI_ROAM_DISCOVERY` 策略，让 Roam 在打开任何项目路径前只使用 Rill 批准的工作目录指令、Skill 根和 `.pi` 排除规则。`./rill midi patch status` 报告 `applied`、`not_applied` 或 `incompatible` 及规则集哈希；上游上下文或替换不匹配时拒绝运行。启动器继承用户的 PATH、代理、locale 和导出变量，只替换私有 HOME/XDG、临时目录、编译缓存和发现策略；未导出 `TAVILY_API_KEY` 时会从私有 `~/.tavily/config.json` 读取单个 `api_key` 并传给进程树，不打印密钥。

服务只监听 `127.0.0.1`。远程浏览器通过 SSH 端口转发访问，在私有终端运行 `./rill midi login --link` 取得一次性的 owner 登录链接。运行中部署或更新随仓库分发的 Rill 插件：

```bash
./rill midi rill install
./rill midi rill on
./rill midi rill off
```

插件提供共享的 Rill 身份、当前模型区段和固定 Rill 主对话；Web UI 的 Coding 侧栏提供固定 **Main chat** 入口（普通会话列表之外），不再有“Set as main chat”星标控制。项目指令、Skills 和 MCP 只按[项目访问策略](./walkthrough/midi-rill.md)加载，发现策略不是操作系统沙箱。

其他插件由 Pi Roam 原生插件管理器安装和开关，Rill 只转发原生命令并持有操作锁。Git、npm、本地目录和多插件源都可以使用，CLI 与原生 Web Plugins 页面共享同一套源记录和开关状态：

```bash
./rill midi plugin install git:github.com/cad0p/pi-tree-navigator --yes
./rill midi plugin list --json
./rill midi plugin sources --json
./rill midi plugin on <plugin-name>
./rill midi plugin off <plugin-name>
./rill midi plugin update
```

升级兼容检查会读取已安装源包的 `package.json` 中 `chord.plugins` 清单（包括把插件放在 `dist/` 下的 npm 包），也会回退扫描包内 `plugin.json`。第三方插件以服务账号权限运行在用户容器内并继承进程环境，Rill 不提供插件沙箱；原生 Roam 页面和命令负责插件自己的会话、工具与权限。详见[交互式 Midi Rill](./walkthrough/midi-rill.md#4-roam-插件rill-身份插件与原生管理)。

升级和恢复由启动器独立管理，不需要同时更新 Rill CLI 本身：

```bash
./rill midi upgrade --check   # 只验证候选、适配规则和隔离演练，不改动当前安装或服务
./rill midi upgrade           # 备份、切换并验证新版本；失败自动恢复
./rill midi rollback          # 验证备份、归档升级后状态并恢复上一版本
./rill midi rollback --backup ID
```

`upgrade --check` 会查询 npm 最新发布、在 `~/.rill/midi-upgrade/staging` 暂存候选并逐项检查 Node 版本、公开导出、内置插件、版本无关适配规则、每个已安装插件源的 `plugin check` 以及一次性 profile 的启动、插件加载和 HTTP 演练；当前版本与最新版本相同时执行独立重装验证，并明确说明没有跨版本迁移。`upgrade` 在 `~/.rill/midi-upgrade/backups/<id>` 备份停止后的 profile、Skills、vault key、原生插件源/副本/开关、适配规则和两套程序目录，以 SQLite `VACUUM INTO` 快照并通过 `integrity_check`；systemd 用户 unit 管理的服务通过 `systemctl --user` 停止、启动和重启，切换后在原端口检查；切换前失败保持原版本，切换后失败会归档失败状态并恢复备份。`rollback` 会先把升级后的数据保存在 `~/.rill/midi-upgrade/archives/preserved-*`，再恢复程序、匹配的 vault key、内部插件链接并报告缺失的外部本地插件目录；未完成的事务会阻止普通 `rill midi` 命令，并提示先用 rollback 清理。2026-12-31 的生产部署已通过升级路径运行真实 npm 1.12.0 的版本无关适配，；没有真实更新的官方版本可用于跨版本迁移。详细命令、事务状态和限制见[交互式 Midi Rill](./walkthrough/midi-rill.md) 与 [Pi Roam 升级维护](./references/pi-roam.md)。

## 不需要真实模型即可验证

```bash
npm run typecheck
npm test
```

测试分布在 `packages/agent/test`、`packages/ai/test`、`packages/cli/test` 和 `packages/tools/test`，覆盖 Pi 库层 Agent Loop、原生对话适配器、共享运行时和会话默认、Durable 任务日记、项目指令与 Skills、本地 MCP、全局 `rill` 与四种权限模式及审批通道、真实启动器和 tmux 聊天（含 `@` 文件引用、会话命名/分支/导出/手动压缩/信任与设置）、保存任务准入/取消/崩溃恢复、后台 worker 委派/工作线/并发队列/只读恢复/结果匹配/重启/MCP 未知、工作区文件工具与宿主机 Bash，以及 Midi Rill 启动器/环境继承/版本无关适配/原生插件布局、独立升级回滚和个人记忆（MemFS v2 存储、Reflection、Recall、Memory Graph、主对话入口）。没有 tmux 时交互测试跳过，没有 `strace` 时跟踪测试跳过，没有安装 Pi Roam 时 Roam 集成测试按用例跳过。`packages/cli/test/chat.live.ts`、`context.live.ts`、`identity.live.ts`、`mcp.live.ts`、`resources.live.ts`、`task.live.ts` 和 `thinking.live.ts` 需要真实 `OPENCODE_GO_API_KEY`，不会由 `npm test` 自动运行。本次文档更新在源码基线 `555cfe1` 上实际运行了完整离线套件 `npm test -- --test-concurrency=2`：**228 个测试全部通过（0 失败、0 跳过，耗时 387.1 秒）**；测试覆盖什么、没有覆盖什么，见[如何验证当前实现](./engineering/testing.md)；真实模型验收与各阶段记录见[Harness 验收](./engineering/harness-acceptance.md)和[开发日志](./journal/midi-native-plugins-and-adaptation.md)。
