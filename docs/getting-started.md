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

模型回复的文本流式写入 stdout，回合统计 JSON 写入 stderr。按 Ctrl+C 取消当前回合，退出码为 130。只有在正常结束且没有失败或被阻止的工具时，退出码才是 0；参数、模型或工作区无效时退出码为 2。流式文本是暂定内容：模型可能把历史里出现过的工具误当成当前权限，或在被阻止前已经输出文字；最终结果以退出码、stderr JSON 和实际文件为准，详见 [Phase 1 Harness 验收](./engineering/harness-acceptance.md)。

两个客户端都会在系统提示词开头加入 Rill 的内置身份和（有工作区时的）授权工作区路径及文件权限；提示词也携带当前模型 ID，但只要求模型在被直接问及时回答它。身份说明要求一般介绍只报名字和几项能帮助的事情，保持简短口语；模型、供应商、运行时和集成只在用户明确询问时提及。Pi 是复用的运行时库，Orca 是可选集成，只有在真实工具提供访问时才能描述为可用。Rill 的身份独立于底层模型、供应商和集成，实际能力以本轮工具声明为准。可以用 `RILL_SYSTEM_PROMPT` 追加本次调用的额外指令；它会排在身份之后，并在工具调用后的下一次请求中继续保留，不能替模型获得工具权限。结合 `--workspace DIR --trust-project` 时，Rill 还会加载工作区根目录的 `AGENTS.md`（不存在时读 `CLAUDE.md`）和 Skills，见下文。

```bash
RILL_SYSTEM_PROMPT='Only use the tools that are explicitly authorized. Report verified results.' \
  ./rill model 'Call echo once with value RILL_42.'
```

默认情况下，每次调用都会启动一个全新回合，不读取历史，也不保存会话，不加载 Pi profile 或个人记忆。模型访问、工具循环和文件/Bash 工具分别来自 Pi 的 npm 包，但 Rill 不启动 Pi CLI，也不读取 `~/.pi`。发送请求会把提示词、系统指令、工具说明以及被授权的工作区内容交给所选模型供应商；不要把密钥或私人资料放进提示词和共享目录。

`./rill model --thinking high 'Explain this result'` 会为本次调用请求指定模型支持的推理档位；模型不支持推理或档位不合法时会在请求前报错。省略 `--thinking` 时把推理设置交给 Pi。

## 保存和恢复会话

用 `--new-session` 开始保存一段会话。stderr 的 JSON 摘要会返回 `sessionId`，之后在同一个工作目录用 `--session ID` 恢复它；每次调用仍会得到新的 `turn` ID。

```bash
./rill model --new-session 'Call echo once with RILL_42. Reply only with DONE.'
./rill model --list-sessions
read -r -p 'Session ID: ' id
./rill model --session "$id" 'What did the echo tool return?'
```

`--list-sessions` 只列出当前工作目录下的会话 ID、最后活动时间和消息数，不需要 API 密钥，也不输出提示词内容。Rill 依次采用 `--model`、会话保存的模型、`RILL_MODEL` 和默认模型；`--model` 的选择会在回合开始时写入会话。

保存会话会把同一会话的历史消息、工具调用和工具结果（包括文件内容）以明文 JSONL 写入 `~/.rill/sessions`；可用绝对路径 `RILL_SESSION_DIR` 改到其他私有目录。该目录必须与工作区分离、权限为 `700`，其中的会话文件权限为 `600`。**恢复、压缩或切换供应商时，所选供应商会收到会话历史或摘要以及当前请求，开始前先确认哪些内容可以共享。**

系统指令和工具授权不随会话恢复：每次调用都会重新读取当前的 `RILL_SYSTEM_PROMPT` 和命令行授权，恢复会话不会恢复写文件或执行命令的权限。同一会话同一时间只允许一个进程写入；如果上一次回合没有正常结束，或会话文件不完整，Rill 会拒绝继续，避免自动重试可能已经改变工作区的工具。默认调用不保存会话。详细实现见 [会话保存与恢复导读](./walkthrough/saved-sessions.md)。

## 控制上下文预算

每次模型请求前，Rill 会根据所选模型的上下文窗口、当前系统指令、工具声明、恢复的历史和本轮消息估算 token。可以用 `RILL_CONTEXT_WINDOW` 临时降低窗口；它只能调小，不能把模型窗口调大。

```bash
read -r -p 'Session ID: ' id
RILL_CONTEXT_WINDOW=8192 ./rill model --session "$id" 'What did we verify?'
```

如果保存的会话超出输入预算，Rill 在本回合内最多用一次模型请求摘要更早的回合，并把摘要保存为 Pi 会话中的压缩条目；摘要请求没有工具，摘要调用和输出 token 都计入 stderr 的 `modelCalls` 和 `usage`。当前回合本身超限、摘要失败、压缩后仍放不下或调用预算不足时，Rill 会停止并报告错误。原始消息仍保留在会话文件中，但后续请求使用摘要和近期历史，摘要可能遗漏细节。预算公式、失败路径和压缩报告字段见 [上下文预算与压缩导读](./walkthrough/context-compaction.md)。

## 第一次工具调用

不传工作区时，模型只能调用 `echo`。用一个合成值验证工具循环：

```bash
./rill model 'Call the echo tool once with value RILL_42. Reply with only the tool result.'
```

输出中应该能看到 `RILL_42`，stderr 的 JSON 摘要中应有 `"modelCalls":2`、`"toolCalls":1` 和 `"reason":"stop"`。模型先请求调用 `echo`，Rill 执行后把带调用 ID 的工具结果发回模型，模型再给出最终回答。

## 第一次工作区操作

工作区相关权限只在本次调用中有效，每次都需要显式授权；恢复已保存的会话也不会恢复之前的授权。工作区目录本身不能是 `~/.rill`，也不能包含它，因为本地密钥和会话记录都放在那里：

| 参数 | 权限 |
|---|---|
| `--workspace DIR` | 读取已有 Linux 目录中的 UTF-8 文本文件 |
| `--allow-write` | 允许 `write` 和 `edit`，必须同时提供 `--workspace` |
| `--allow-bash COMMAND` | 允许运行一条精确匹配的命令；可重复传入；必须同时提供 `--workspace` |

下面的例子让模型读取、编辑文件，再运行一条被授权的检查命令，最后由 shell 独立比较文件内容：

```bash
demo=$(mktemp -d)
printf 'color=blue\n' > "$demo/sample.txt"
./rill model --workspace "$demo" --allow-write --allow-bash 'grep -x color=green sample.txt' \
  'Read sample.txt, use edit to change blue to green, then run the authorized grep check. Report the matched line.'
printf 'color=green\n' | cmp - "$demo/sample.txt"
```

`cmp` 没有输出并退出 0，才说明文件真的被改成了 `color=green`，而不仅仅是模型声称成功。Bash 工具需要 Linux 上的 `/usr/bin/bwrap`（Bubblewrap）并支持命名空间；缺少它时 Rill 会报错，不会退回到宿主机直接执行命令。工作区工具在非 Linux 环境不可用。

## 连续对话：`rill chat`

在 Linux 终端或 tmux 面板中运行 `rill chat`，可以在同一个进程里连续发送多个回合。它必须提供 `--workspace DIR`，并要求标准输入和输出都是 TTY；管道输入请继续使用 `rill model`。

```bash
demo=$(mktemp -d)
printf 'color=blue\n' > "$demo/sample.txt"
./rill chat --workspace "$demo"
```

启动画面显示 Rill 字标、`package.json` 的日期版本（例如 `v26.1227.1`）和快捷键；宽度低于 60 列时切换为单行紧凑字标。底部状态栏只显示常用信息：工作区路径（家目录显示为 `~`）、git 分支（放得下时）、权限摘要（`Read-only`、`Write enabled`、`Bash allowed`、`MCP`）、模型显示名与 `Effort`（默认 `default`，不支持推理的模型显示 `off`），以及剩余输入预算百分比（`Context N% left`）。窄终端会缩短路径和标签、省去分支，必要时分成两行。输入提示词后按 `Enter` 发送，`Shift+Enter` 或 `Ctrl+J` 换行，空编辑器按 `Up` 回顾之前输入；回合进行中按 `Esc` 或 `Ctrl+C` 取消，空闲时按 `Ctrl+C` 只显示提示而不会退出，使用 `/exit` 退出。可见的思考内容显示为单独的 `Thinking……` 区块，工具调用各自成块；长工具结果默认显示前四行，点击区块或按 `Ctrl+O` 展开/折叠全部，`Page Up`/`Page Down` 滚动对话区。

聊天使用当前模型供应商的密钥。启动时没有可用密钥会提示使用 `/login` 或 `/model`。`/login` 在隐藏输入框中保存或替换某个供应商的本地密钥，写入 `~/.rill/auth.json`（文件权限 `600`，目录 `~/.rill` 权限 `700`），本地密钥优先于同名环境变量；`/logout` 删除本地密钥并提示是否仍有环境变量可用。Rill 只接受 1–8,192 个不含空格和控制字符的可打印 ASCII 字符；格式正确不代表供应商一定接受该密钥。启动画面会列出已配置的供应商和密钥来源；切换模型前，如果供应商不同会要求确认，因为下一回合会把会话历史发给新供应商。隐藏输入和终端显示会尽量遮盖已知密钥及常见凭据字段，但这不改变工具结果仍会发送给模型并存入本地会话的事实。

```bash
./rill chat --workspace "$demo"
```

聊天中的 `/thinking [level]` 查看或设置当前模型的推理档位；不支持推理的模型会提示。设置在本次进程内跨回合保留，切换到不支持的模型时会自动重置并提示；恢复或新开会话不会保存该档位。`/status` 显示完整状态：会话 ID、模型与供应商 ID、支持的推理档位、精确的 Bash 授权、工具列表、上下文窗口与输入预算百分比、上一回合 token 与耗时、建议开关、项目指令来源、Skill 数量和选中状态、MCP 连接状态。

会话会自动保存，并以工作区解析后的真实路径作为所在目录。即使从别的目录启动，也能打开该工作区的会话；`--session ID` 可以在启动时恢复某个会话。恢复会话不会恢复之前的写入或 Bash 授权，需要时在本次启动时重新传入：

```bash
./rill chat --workspace "$demo" --allow-write --allow-bash 'node check.mjs'
./rill chat --session "$id" --workspace "$demo"
```

`--allow-write` 增加 `write` 和 `edit`；每条 `--allow-bash COMMAND` 只授权一条精确命令，可重复传入。恢复后如果不传这些参数，状态栏会显示 `Read-only`，模型请求历史里的写入工具时会看到 `Denied`，文件不会被修改。`/status` 中的 `Tools:` 会列出本轮实际工具。

默认情况下，一个回合可以持续执行直到模型正常结束，没有固定的模型请求或工具调用次数上限。如果需要限制，可在进程环境中设置 `RILL_MAX_CALLS` 为正整数；它同时约束本回合累计的模型请求数和工具调用数，压缩摘要也占用一次模型请求，压缩前要求还留有至少一次请求用于回答。值不合法时回合会在联系模型前以 `RILL_MAX_CALLS must be a positive integer.` 失败。这个上限不改变实验性 `history` 工具自身每回合最多四次的限制。

在聊天中输入 `/` 会显示斜杠命令：`/new` 新建会话、`/resume` 打开当前工作区的会话列表、`/model` 从已配置的供应商模型中选择模型、`/thinking` 选择或设置当前模型的推理档位、`/login` 保存或替换本地 API 密钥、`/logout` 删除本地密钥、`/suggestions [on|off|status]` 控制建议消息、`/status` 查看完整状态、`/mcp` 查看 MCP 服务器状态与工具、`/skills` 列出项目指令和可用 Skills、`/skill NAME` 为下一条消息选择一个 Skill、`/help` 查看命令与按键、`/exit` 退出。

正常结束的回合之后，Rill 可以用同一个模型生成一条简短的“建议下一条消息”，显示在空编辑器中。按 `Tab` 只会把它填入编辑器，不会自动发送；修改或清空后建议隐藏。建议请求只读最近三轮的用户和助手文本，不带工具和系统提示，最多 1,800 token 输入、1,024 token 输出和 6 秒超时；它不写入会话，用量单独统计。用 `--no-suggestions` 或 `/suggestions off` 关闭。实现见 [交互式终端 `rill chat`](./walkthrough/interactive-chat.md) 与 [建议下一条消息如何生成](./walkthrough/suggestions.md)。

## 项目指令与 Skills

项目指令和项目目录里的 Skills 默认不加载。传入 `--trust-project` 后，Rill 每个回合重新读取工作区根目录的 `AGENTS.md`（缺失时才读 `CLAUDE.md`，最多 32 KiB）和 `<workspace>/.agents/skills/` 下的 `SKILL.md`；`RILL_SKILLS_DIRS` 可以追加绝对目录，`~/.agents/skills` 也会被扫描。Rill 不访问 `~/.pi`。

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

系统提示词只放 Skill 的名字、描述和来源；发现至少一个 Skill 时增加 `skill` 工具，让模型按需加载 `SKILL.md` 正文和其中的文本附件。`rill model --skill alpha` 或聊天中的 `/skill alpha` 会把该 Skill 正文放进下一条消息的系统提示词。项目指令和 Skill 不能增加工具权限：即使文件要求 `write` 或 `bash`，没有对应命令行授权时仍会被拒绝。保存的会话不会保存系统提示词、项目指令或选中正文，恢复时重新读取当前文件；旧回合的 Skill 正文在后续模型和压缩请求中会被省略提示替换，本地会话文件仍保留原文。细节见 [项目指令与 Skills](./walkthrough/project-instructions-and-skills.md)。

## 本地 MCP 工具

`rill model` 和 `rill chat` 都可以用 `--mcp-config FILE` 连接一个本地 stdio MCP 服务器。配置文件必须是绝对路径的私有文件，只定义一个服务器，并显式列出允许的精确工具名：

```json
{
  "mcpServers": {
    "dispatch": {
      "command": "/opt/dispatch/bin/server",
      "args": ["--stdio"],
      "env": { "DISPATCH_MODE": "test" },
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

服务器以你的账号运行在工作区和 Bubblewrap 沙箱之外，必须是你检查过的可信程序。Rill 只把 `allowedTools` 列出的工具暴露给模型，每次都启动新进程并在回合结束关闭；工具调用参数超过 16 KiB 会在派发前拒绝。取消、超时、连接断开或协议错误返回 `Outcome unknown` 并停止回合，不会自动重试。聊天中状态栏显示 `MCP: server · state · N tools`，`/mcp` 查看对应工具；恢复会话不会沿用 MCP 授权。细节见 [本地 MCP 工具](./walkthrough/mcp-tools.md)。

## 保存并继续一个任务：`rill task`

会话保存对话，`rill task` 额外保存目标、工作区和检查条件，以及每次运行对文件做了什么。每个任务保存在 `~/.rill/tasks/` 下独立的 SQLite 数据库中，命令在启动它的终端前台运行；需要 Linux、Node 内置 SQLite 和 util-linux 的 `/usr/bin/flock`。进程崩溃或按 Ctrl+C 后，新进程可以通过 `resume` 读取文件判断旧尝试的结果，不重复已经完成的写入。实现见[保存的任务与崩溃恢复](./walkthrough/saved-tasks.md)。

```bash
demo=$(mktemp -d)
./rill task create --workspace "$demo" --expect $'out.txt=color=green\n' \
  'Create out.txt with exactly one line that reads color=green, ending with a newline.'
read -r -p 'Task ID: ' id
./rill task list
./rill task run "$id" --workspace "$demo" --allow-write
./rill task show "$id"
```

`create`、`list`、`show` 和 `cancel` 在 stdout 输出一行 JSON；`run` 和 `resume` 把模型文本流到 stdout，结束时在 stderr 输出一行包含 `attempt`、`state`、`outcome`、`reason`、`check`、`turn` 和 `session` 的 JSON。`run` 只启动 `pending` 任务，已开始的用 `resume`。每次 `run` 或 `resume` 都必须重新给出本次 attempt 的权限：`--workspace DIR` 必须解析到创建任务时的同一目录；写入需要 `--allow-write`，检查命令必须用同一个 `--allow-bash COMMAND` 再次授予；`--model`、`--thinking`、`--mcp-config` 只作用于这一次 attempt，不会继承链接会话里保存的旧模型。

检查通过时任务才成为 `complete`（退出码 0）；检查不通过、没有定义检查或存在无法验证的文件效果/MCP 调用时分别为 `failed`、`unverified` 或 `unknown`（退出码 1）；参数、授权或目录不对，或任务正在运行、已经完成/取消时退出 2；取消或被 Ctrl+C 中断退出 130。按 Ctrl+C 只中断当前 attempt，之后仍可 `resume`；`rill task cancel ID` 是终态，不能再恢复。存在 `unknown` 时 `resume` 需要显式加 `--accept-unknown` 才会继续。示例中可在第一次 `run` 完成前按 Ctrl+C，再执行恢复并独立检查文件：

```bash
./rill task resume "$id" --workspace "$demo" --allow-write
cat "$demo/out.txt"
```

如果任务还在运行或已被中断，`rill task cancel ID` 会请求将其置为 `cancelled` 终态，并等待写进程确认结果；如果写进程被暂停、无法在等待时间内响应，命令会报告取消请求已记录，标记保留，由下一个写进程处理，可用 `rill task show ID` 查看终态收据。对已经完成、取消或终止的任务执行取消会被拒绝（退出码 2）。

任务数据库不保存 API 密钥、模型文本或工具输出：密钥每次从环境变量或 `~/.rill/auth.json` 读取，transcript 留在链接的会话文件中。`--expect` 的内容与目标会按原样保存在任务输入中，不要把秘密写进任务目标或期望内容。完整的状态表、恢复规则和限制见[保存的任务与崩溃恢复](./walkthrough/saved-tasks.md)。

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

第一条调用会保存会话并返回 `sessionId`。第二次调用不传 `--workspace`，所以只能从保存的历史回答，不能读写文件。两个文件在模型编辑后都可能发生变化：`--allow-write` 授权整个目录，提示词里“只改 `cost.mjs`”不是权限限制。先在终端检查 `cost.mjs` 和 `check.mjs`，再独立运行 `node "$demo/check.mjs"`，不要在未检查时直接执行被模型改写过的脚本。

下一步：阅读 [一次模型请求如何完成](./walkthrough/model-request.md)，然后进入 [工具循环导读](./walkthrough/tool-loop.md)。

## 不需要真实模型即可验证

```bash
npm run typecheck
npm test
```

当前提交 `265a373` 上有 171 个测试，全部通过，0 跳过。测试分布在 `packages/agent/test`、`packages/ai/test`、`packages/cli/test` 和 `packages/tools/test`；测试使用脚本化网络响应或本地 stdio 测试服务器，不需要真实 API Key。它们会启动真实的 `./rill` 启动器，用假网络响应检查默认身份与系统提示词、工具参数、配对结果、权限边界、会话重启、模型切换、推理档位、本地密钥存储与遮盖、会话文件完整性、上下文预算、压缩、实验性 `history` 工具及其分页和来源限制、共享回合入口、项目指令与 Skills、MCP 工具、保存任务的 Durable SQLite 数据库/单写者锁/崩溃恢复/取消，以及在 tmux 伪终端中的交互式聊天、状态栏与 `/status`、思考与工具区块、建议消息和终端模式恢复。没有 tmux 时交互测试跳过，没有 Bubblewrap 时依赖沙箱的测试自动跳过，没有 `strace` 时相关跟踪测试跳过，其余测试仍会运行。`packages/cli/test/chat.live.ts`、`resources.live.ts`、`mcp.live.ts`、`context.live.ts`、`identity.live.ts`、`thinking.live.ts` 和 `task.live.ts` 需要真实 `OPENCODE_GO_API_KEY`，不会由 `npm test` 自动运行；其中 `context.live.ts` 支持先用 `RILL_HISTORY=0` 再以 `RILL_HISTORY=1` 比较发布任务。测试覆盖什么、没有覆盖什么，见 [如何验证](./engineering/testing.md)；真实模型、重启、压缩、发布任务和保存任务的验收记录见 [Phase 1 Harness 验收](./engineering/harness-acceptance.md)、[Phase 2 第三步日志](./journal/phase-2-step-3.md)、[第四步日志](./journal/phase-2-step-4.md)、[第五步日志](./journal/phase-2-step-5.md)、[终端布局与模型管理日志](./journal/phase-2-terminal-and-identity.md) 和 [Phase 3 第一步日志](./journal/phase-3-step-1.md)。
