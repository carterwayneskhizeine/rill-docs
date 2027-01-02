---
title: Midi Rill：启动器、原生插件与升级
---

源码基线：[`555cfe1`](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c)。

Rill CLI 负责终端里的项目工作。要让同一位所有者通过浏览器使用同一个助手，Rill 没有把终端运行时搬进 Web，也没有复制 Roam 的会话存储，而是单独安装官方 `@earendil-works/pi-roam`，由 `rill midi` 启动器放进 Rill 自己的私有 profile，再用一个随仓库分发的 Roam 插件提供共享的 Rill 身份、模型区段和主对话入口。Pi Roam 是唯一的插件管理器：Git、npm、本地目录和多插件源都走 Roam 原生命令，Rill 负责 profile 校验、版本无关的发现策略适配、备份和升级事务。本页从启动命令读到环境继承、原生布局、适配规则、插件管理、项目访问边界以及独立升级与回滚；网页端快速操作见[快速开始](../getting-started.md)，Pi Roam 的源码研究见[Pi Roam 参考](../references/pi-roam.md)。

## 1. 为什么需要单独的启动器

终端 Rill 和 Midi Rill 是两个维护中的产品，但共用同一位 owner 的数据目录原则：

- Rill 自己的应用 profile 是 `~/.rill`。终端把 `runtime.sqlite`、`auth.json`、会话任务记录放在这里；Midi Rill 使用 `~/.rill/roam/` 保存 Roam 拥有的服务端数据库、worker store 和插件，两者不共用数据库。
- 官方 `@earendil-works/pi-roam` 安装在前缀 `~/.local/share/rill-midi/`，保持原样。Rill 把适配规则应用到一份暂存副本 `~/.local/share/rill-midi-patched/`，只启动这份校验过的副本。
- 外部单独安装的 Pi 应用保留自己的 profile；正常 Rill 操作不读取、创建、修改或回退到 `~/.pi`、`~/.config/pi` 或项目 `.pi`。

入口 [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/rill) 在 `midi` 子命令前清除 `NODE_OPTIONS`，然后直接把当前环境交给启动器：

```bash
case ${1:-} in
  midi)
    shift
    unset NODE_OPTIONS
    exec "$(type -P node)" "$here/packages/cli/src/midi.ts" "$@"
    ;;
```

真正的参数校验和生命周期转发在 [packages/cli/src/midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi.ts)：

| 命令 | 作用 |
|---|---|
| `rill midi --version` / `paths [--json]` | 用私有环境执行 Roam 的版本或路径查询；`paths` 必须与预期路径完全一致 |
| `rill midi status` | 查询服务状态；停止时退出码为 1 |
| `rill midi patch status \| apply` | 报告规则集哈希，或把版本无关适配规则应用到暂存副本 |
| `rill midi plugin install <source> [--yes]` | 用原生插件管理器安装 Git、npm、本地目录或多插件源；不带 `--yes` 时保持原生交互预览 |
| `rill midi plugin list\|sources\|check-updates [--json]` | 查询 Roam 原生插件列表、插件源和更新状态 |
| `rill midi plugin update [<source>]`、`remove <source>`、`retry <source>` | 转发原生更新、移除或重试操作 |
| `rill midi plugin on\|off <plugin-name>... [--only]` | 转发原生开关命令；`--only` 保持 Roam 的语义 |
| `rill midi rill install`、`update`、`on`、`off` | 单独部署、更新或开关随仓库分发的 `rill.midi` 插件 |
| `rill midi apply` | 转发 Roam 原生 Apply，应用待处理的插件变更和依赖安装 |
| `rill midi login --link` | 只在私有 TTY 输出一次性 owner 登录链接 |
| `rill midi start \| server [--port N]` | 后台或在当前终端前台启动服务；前台启动的输出被丢弃，避免泄露自动生成的 owner 链接 |
| `rill midi restart [--port N] [--wait SECONDS]`、`stop [--wait SECONDS]` | 转发重启或停止 |
| `rill midi upgrade [--check]` | 检查候选或执行带备份的独立重装/升级 |
| `rill midi rollback [--backup ID]` | 验证备份并恢复上一版本，保留升级后的状态 |

`checkArguments()` 只接受这些命令和受限参数：`plugin` 动作限定在 `install`、`list`、`sources`、`check-updates`、`update`、`remove`、`retry`、`on`、`off`，插件名匹配 `^[a-z0-9][a-z0-9._-]*$`，并拒绝 `--dir`、`--pi`、`--host` 等覆盖 profile 或监听的选项；`upgrade` 只接受可选 `--check`，`rollback --backup ID` 只接受字母、数字、点、下划线和连字符组成的备份名。`run()` 先检查 HOME：必须是绝对路径、解析前等于真实路径、没有符号链接，且路径中不含 `.pi` 组件。

## 2. 私有 profile、原生插件布局与子进程环境

启动器把 `~/.rill`、`~/.rill/skills` 和 `~/.rill/roam` 都当作私有目录检查：[`privateDirectory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-profile.ts) 要求目录属于当前用户且组和其他用户没有任何权限位。`~/.rill/skills` 缺失时以 700 创建，但不移动或复制其他目录里的 Skills。

`~/.rill/roam` 第一次创建时为空目录，启动器写入空文件 `.rill-profile` 作为标记；如果复用已有目录却没有这个标记就拒绝，避免把任意既有目录当成 Roam profile。随后 [`checkTree()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-profile.ts) 递归拒绝符号链接、硬链接文件以及名为 `.pi` 的条目，因为它们能让 Roam 跟随配置访问 profile 之外的文件。原生插件布局有两个明确的例外：

- `plugin-sources/` 的直接子项必须是当前用户拥有的符号链接，可以指向 profile 内的 `plugin-copies/<copy>/package`，也可以指向外部本地插件目录；外部目录是依赖，备份不会复制或跟随它。
- `plugin-copies/` 的直接子项必须是当前用户拥有的普通目录；目录内部可以保留 Roam 和包管理器创建的文件、链接与依赖。

其他链接、硬链接和 `.pi` 仍全部拒绝。兄弟目录中以 `.roam.secrets-key-` 开头的 vault 目录也做同样的私有目录和树检查；存在 `/etc/pi` 设备策略目录时直接拒绝启动。profile 里若留有 format 1 的 `.rill-managed-plugins.json`，只有在其中每个源链接都已经存在于 `plugin-sources/` 时才改名为 `.rill-managed-plugins.migrated.json`；原生源链接、副本、开关和数据库保持原样，迁移文件不再作为控制状态。

子进程环境由启动器在继承的环境上构造，而不是清空环境：

```js
{
  ...inheritedEnv,          // 去掉继承的 PI_* 与 NODE_OPTIONS
  HOME: join(data, "home"),
  PATH: inheritedEnv.PATH || `${dirname(process.execPath)}:/usr/bin:/bin`,
  TMPDIR: join(data, "tmp"),
  XDG_RUNTIME_DIR: join(data, "tmp"),
  NODE_COMPILE_CACHE: join(data, "cache/node"),
  XDG_CONFIG_HOME: join(childHome, "config"),
  XDG_CACHE_HOME: join(childHome, "cache"),
  XDG_DATA_HOME: join(childHome, "data"),
  XDG_STATE_HOME: join(childHome, "state"),
  TAVILY_API_KEY: "从私有 ~/.tavily/config.json 读取（未导出时）",
  PI_ROAM_DISCOVERY: JSON.stringify(midiPolicy(home)),
}
```

用户的 `PATH`、导出的 API 密钥、代理、locale、版本管理器和开发工具变量都会到达 Roam server、session worker、Bash 工具和 MCP 子进程；Rill 只替换自己拥有的值。继承的 `PI_*` 被移除，避免另一个 Pi 或 Pi Roam 配置改变 profile 或发现策略；`NODE_OPTIONS` 被移除，因为 Rill 控制自己启动的 Node 运行时。启动器错误和启动输出不打印环境值。交互式终端启动使用 shell 的导出变量；systemd 服务只使用 unit 的 `Environment` 和 `EnvironmentFile`，例如 `EnvironmentFile=-/root/.config/rill-midi/environment` 与 `ExecStart=/root/.local/bin/rill midi server --port 42705`。修改 unit 后运行 `systemctl --user daemon-reload`，再运行 `systemctl --user restart rill-midi`。

Tavily CLI 读取 `TAVILY_API_KEY`，或读取其 `HOME` 下的 `~/.tavily/config.json`。Rill 保留已导出的 `TAVILY_API_KEY`；未导出时，启动器从 owner 真实 HOME 下的 `~/.tavily/config.json` 只读取 `api_key` 字段，要求文件属于当前用户、硬链接数为 1、组和其他用户无权限且不超过 64 KiB，再以 `TAVILY_API_KEY` 传给 Roam 进程树。OAuth-only 配置和其他凭据存储不会被复制；格式错误或权限不符时静默忽略且不打印内容。`tvly auth --json` 只报告认证来源，不显示密钥。原生 `pi.shell-env` 仍保持禁用，因为它只用于服务端跟随登录 shell 的模型供应商密钥，不是通用工具环境通道。

之后启动器在子 HOME 中运行，并用绝对路径 `--dir ~/.rill/roam` 调用 Roam。除 `patch status/apply` 在更早的分支处理外，每个命令都会先执行 `paths --json`，核对 config、data、state、cache、plugins、log、sources、copies 九个路径与预期完全相等；不匹配就报错，不会把数据写进 Roam 默认位置。

[`checkConfig()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-profile.ts) 管理 profile 里的 `pi.json`：

- 缺失时以 0600 原子写入 `host: "127.0.0.1"` 和 `plugins.off` 中的 `pi.shell-env`、`pi.ssh`、`pi.radius`；`pi.prompt` 和 `pi.mcp` 保持启用。
- 已有文件必须属于当前用户、无组/其他权限、能被解析；Roam 原生 Web 和 CLI 写入的插件源、开关、更新检查等字段会被保留，但 host 必须是 `127.0.0.1`，必需的三个禁用项必须仍在 `plugins.off` 中，缺失时补写。
- 恰好等于旧版锁定配置（还关闭了 `pi.prompt` 和 `pi.mcp`）时迁移为当前配置；其他任何内容（包括非法 JSON）都拒绝，错误消息不打印文件内容。

这解释了 Roam 的进程内数据流：服务端把 provider 记录和会话元数据保存在 `server/store.sqlite`，每个会话的 worker 用 `workers/<session>/store.sqlite` 保存 Chord 和 Durable 条目，包括工具结果。模型凭据和 provider 配置属于 Roam 的 encrypted Secrets 与 provider 设置，不来自终端 `~/.rill/auth.json`；启动器继承的环境变量则按上面的规则进入 Roam 进程树。

## 3. 版本无关的适配规则与 `PI_ROAM_DISCOVERY`

Pi Roam 1.12.0 的发现逻辑在读取设置开关前，就已经根据子 HOME 的 `~/.config/pi`、工作目录及祖先、`<folder>/.pi` 和祖先 `.git` 链构造位置；文件选择器还会先读取目录项元数据再应用隐藏名过滤。Rill 没有修改官方包，而是通过 [patches/pi-roam/adaptation](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/patches/pi-roam/adaptation/README.md) 维护一份不绑定发布版本的规则集：

1. `rules.json` 是单一 manifest，不记录某个发布版本。它列出包名、原因和全部改动路径，并记录每个补丁源文件的 SHA-256；`patch status` 会报告规则集哈希，规则变化后暂存副本会被判为未就绪。
2. 规则支持三种动作：`replacements` 对生成 bundle（`dist/main.js`、`dist/worker.js`）中的精确字符串做替换，每个 `before` 必须恰好出现一次；`diff` 是相对上游内容的统一 diff，上下文和删除行必须精确匹配，但允许行号偏移；`add` 只在目标文件不存在时安装 `files/` 下的新文件。当前规则触及 19 个路径：两个生成 bundle 各有四次精确替换，16 个 TypeScript 或生成的 Node 文件使用精确上下文 diff，另加入 `plugins/discovery-policy.ts` 策略模块。
3. [`applyRoamPatch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-patch.ts) 校验官方安装的版本与布局，把官方前缀复制到临时目录，应用规则并记录每个被触及文件的上游哈希与适配后哈希到 `.rill-patch.json`，再原子换入 `~/.local/share/rill-midi-patched/`。官方安装目录不被修改；重复执行是幂等的，任何规则冲突都会使整个 apply 失败并保留旧暂存副本。
4. [`verifyRoamPatch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-patch.ts) 和 [`roamPatchStatus()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-patch.ts) 在每次启动、查询、登录或插件操作前验证官方包布局、暂存标记版本、每个被触及文件的上下游哈希和当前规则集哈希；缺失、修改或过期都拒绝运行。

规则读取启动器通过环境变量传入的 `PI_ROAM_DISCOVERY`。变量缺失时保持上游行为；存在时必须是严格 JSON，未知字段、缺字段、错误类型、无效路径或名字都会在路径、`stat`、读取、watch 或预热扫描构造前报错，并在每次发现调用时重新解析，坏值按拒绝处理。策略由 [`midiPolicy()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-profile.ts) 构造：

| 字段 | 值 | 效果 |
|---|---|---|
| `agentsFiles` | 根为 `<folder>`，名字依次 `AGENTS.md`、`CLAUDE.md`，`links: "refuse"` | 只读当前工作目录根，先存在的名字优先；拒绝符号链接和硬链接 |
| `skills.roots` | `<folder>/.agents/skills`、`RILL_SKILLS_DIRS` 各绝对目录（去重）、owner 真实 HOME 下的 `~/.rill/skills` 与 `~/.agents/skills` | 有序发现，同名以先出现的为准；`loose: false` 只接受目录形式 Skill；拒绝链接 |
| `templates` | `roots: []` | 不查看、不监视任何模板目录 |
| `mcpFiles` | `machine: false`, `project: false` | 移除 `~/.config/pi/mcp.json` 与 `<folder>/.pi/mcp.json` 文件来源、工具、登录流程、读取和 watch；原生 Settings MCP 服务器不受影响 |
| `files.exclude` | `[".pi"]` | 目录列表、路径补全、搜索、展开和文件索引在读取元数据前跳过 `.pi` |

`RILL_SKILLS_DIRS` 在启动器中被要求全是绝对路径且不含 `.pi` 组件。用户 Skill 根使用 owner 的真实 HOME 计算，再传入子进程，因此 Roam 的子 HOME 不会改变它们。

:::warning 发现策略不是安全沙箱
`PI_ROAM_DISCOVERY` 限制的是发现根目录、文件列表元数据、watch 和哪些指令/Skill 进入提示词。它不限制模型可调用的命令或配置好的 MCP 程序，这些仍以服务账号的操作系统权限运行。适配规则只覆盖本地 Node `ExecutionEnv` 和 1.12.0 内联它的 server/worker bundle；远程 `ExecutionEnv`、Pi Env 守护进程、路径补全对兄弟目录或祖先指令名的只读 `statx`，以及 `/etc/pi`、`/etc/passwd`、`/etc/group` 系统检查保持原有行为。上游结构变化导致精确上下文不匹配时，候选升级在改动活动服务前失败；如果上游出现新的语义钩子，只增加最小的精确规则并重跑测试和跟踪，不把旧发布文件复制到新版本，也不删除 `.pi` 检查来强行升级。
:::

## 4. Roam 插件：Rill 身份插件与原生管理

Midi Rill 涉及两类插件：随仓库分发的 `rill.midi` 插件提供 Rill 身份、模型区段和主对话入口；其他插件完全由 Pi Roam 的原生插件源管理器安装和开关。

### 随仓库分发的 `rill.midi` 插件

插件源在 [packages/midi](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi)，由 [`deployMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-plugin.ts) 复制到 profile 的 `plugins/rill-midi/`。目录里的 `.rill-plugin` 空文件标记它由 Rill 管理；目标已存在但没有该标记时拒绝覆盖。部署先写入同目录临时区再原子替换，并把 logo 生成为 `logo.ts` 的 base64 数据 URL。插件文件包括 `plugin.json`、`plugin.ts`、`contract.ts`、`server.ts`、`worker.ts`、`prompt.ts`、`identity.ts`、`memory.ts`、`memory-git.ts`、`memory-format.ts`、`reflection.ts`、`safety.ts`、`graph.ts`、`web.tsx` 和生成的 `logo.ts`。

- [plugin.json](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/plugin.json) 声明插件名 `rill.midi`、标题 `Midi Rill`，依赖 `pi.docs`、`pi.preferences` 和 `pi.coding`。
- [contract.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/contract.ts) 定义 `main-chat`、`memory`、`recall`、`learning` 和 `memory-worker` remote；`main-chat.open` 和 `main-chat.resolve` 是 owner-only，用于固定和解析每 owner 的 Rill 主对话；`memory.manage` 和 `recall.resolve`、`learning.resolve` 由服务端和 worker 实现，见[主对话入口与个人记忆](#主对话入口与个人记忆)。旧的 `primary` 偏好声明保留在 `contract.ts` 中用于读取和清理一次性采用，但 Web 端不再提供星标控制。
- [worker.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/worker.ts) 通过 `HarnessPlugins` 的 `wrapSection("identity", ...)` 包装身份区段，并加入一个 `rill_model` 区段，从每个已解析 agent 的 `agent.model.modelId` 输出当前模型 ID；不知道时报 unknown 而不猜测。
- [prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/prompt.ts) 的 `renderIdentity()` 把 Roam 的静态平台介绍替换为 [identity.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/identity.ts) 的共享 Rill 身份，再追加简短的 Midi 平台指引（自我介绍一句话、能力举例三条以内、不提平台名称）和 Roam 的动态后缀。它用固定标记 `Runtime guidance from Midi Rill.` 切分，兼容冷 worker 返回上一次渲染文本的情况，重复调用不会叠加两份身份。CLI 的 `system-prompt.ts` 也导入同一个 `identity`。
- [web.tsx](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/web.tsx) 只使用原生 UI 扩展点：在 Coding 侧栏 header 加带 logo 的 Midi Rill 区块、指向已选会话的 `Main chat` 链接；在 Coding 侧栏上方固定 **Main chat** 入口，位于普通会话列表之外；并注册 Memory 页面（Files、Graph、History、Manage 视图）。旧的 `Set as main chat` 星标按钮已移除。`New` 不会清除已保存会话，禁用插件会隐藏快捷入口但保留已保存会话。
- [graph.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/graph.ts) 是 Memory 页面 Graph 标签的纯模块：`computeGraph` 建立 core/external/Skill/文件夹分组与真实 Markdown 引用边，`layoutGraph` 让分组 envelope 互不重叠并把每个节点放进自己的分组，`createGraphMotion` 处理随机入场与沉降，`zoomAt`/`fitView`/`wheelZoomFactor`/`pinchView` 提供锚定数学。它不依赖 d3-force、d3-zoom 或图表库。

启动器命令与插件的对应关系：`rill midi rill install` 和 `update` 先查询服务状态，暂存插件源并调用 Roam 的 `apply`（Apply 也会应用其他待处理插件变更，所以先看 `plugin list`）；`rill midi rill on|off` 转发为原生 `plugin on|off rill.midi`。原生 `plugin on|off` 和 `list` 直接转发，`plugin` 开关不会操作 Roam 的会话数据库。

### 主对话入口与个人记忆

`main-chat` remote（owner-only）实现固定 Rill 主对话：第一次 `open` 创建一个私有 owner session，名为 `Rill`；已有可用行直接返回该 session；并发 `open` 串行化，不会产生两个 session。旧的 `primary` 偏好只会被采用一次（保留原 session ID 与消息），随后清除；重命名、归档或删除主对话会 retire 旧 session，下一次 `open` 创建同一条 `Main chat` 入口的新一代。server 的 `resolve` 只在行就绪、session 是预期名字且调用者为 owner（或 server caller）时返回 `ok`，否则返回 `none`、`pending`、`retired`、`invalid`、`denied`、`error` 等显式状态。

个人记忆是 Midi Rill 独有的：每 owner 一个私有记忆目录 `~/.rill/memory/<owner hash>/`，位于 Roam profile 和终端运行时之外，目录和数据库权限私有。目录是 Letta MemFS v2 树：`human.md`、`persona.md`、`MEMORY.md` 在根上始终进入每个私有请求（核心预算 65,536 字符/字节，每个文件 20,000 字符上限），外部是一级目录，每个目录有自己的 `MEMORY.md` 索引，外部文件按需读取。记忆目录内建一个 Git 仓库：每次接受的变更（自动学习和 owner 手动变更）都产生一个 commit，使用 owner 的全局 Git 身份，可选私有 remote 在后台推送（带重试上限）；推送前校验解析后的目标必须是私有 GitHub 仓库或私有本地 bare 仓库；`memory.sqlite`（schema 4）保存文件索引、变更、墓碑、路径别名、设置、游标和运行记录。路径归一化拒绝每一个点前缀段以及绝对路径、父级穿越、过深层级和 Skill 路径，Git 提交还会移除 worktree 对象缺失、非常规文件、符号链接或硬链接的缓存条目，因此 `git ls-tree` 不会出现 `120000` 条目。Memory 页面提供 Files、Graph、History 和小号 Manage 面板；Graph 标签的图逻辑在纯模块 [`graph.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/graph.ts)，不引入 d3 依赖，分组盒互不重叠、节点沉降入场、缩放锚定视图中心或指针，`prefers-reduced-motion` 直接显示沉降后的图。忘记（forget）删除当前文件并记录墓碑，旧 Git commit 和已推送历史仍保留被遗忘文本。自动学习在回答后的私有回合后启动后台任务（安静窗口默认 5 秒），只处理有用户输入、有 assistant 文本或成功工具的分段，有失败的分段跳过；Reflection 运行一个有界的私有工具对话（`read_memory` 读取快照文件或最新 draft、`stage_memory` 暂存一个文件的替换或删除、`commit_memory` 提交已审查的 draft 或以无变更结束），`stage_memory` 的 evidence 必须是某个 user message 的精确子串，`procedures/` 不得包含代码块或 shebang，`commit_memory` 提交才产出 edits；总 token 预算 48000、单步最多 2400 tokens、最多 8 个步骤、最多 48 个工具调用；可通过 `RILL_REFLECTION_MODEL` 覆盖 Reflection 模型，服务端校验证据后一次性提交。每次 stage 和 commit 准备都把 draft 写进运行中的 `runs` 行，worker 重启后已完成的 draft 直接整合、不再发一次模型请求；恢复只继承同一批次、快照与触及路径仍匹配的 draft，owner 编辑、批次变化或 forget 会丢弃它。`memory_worker` 的 `experiences` 可查询历史经历，`verifySource` 校验证据。显式 `memory_remember`/`memory_correct`/`memory_forget` 在对话中立即生效。共享、guest、other-account 会话不接收私有记忆；会话转为共享或证据被撤销后旧证据即作废，recall 只返回已登记私有输入的私有会话证据；`memory_recall` 命中多个候选时由有界 read-only recall agent 选出最强单条；暂停后 lookup 被阻断，且阻断后本回合的普通工具被阻塞，防止绕过。完整设计见[长时记忆研究](../references/long-term-memory.md)和[记忆 API](../api/memory.md)。

### 原生插件管理

Pi Roam 是唯一的插件管理器。Rill 把 `plugin` 子命令转发给适配后的上游可执行文件，带 `--dir` 指向 Rill profile 并使用与 server 相同的环境，保留 Roam 的预览、确认、依赖检查、错误和退出码；Rill 没有自己的插件允许列表、目录或仓库布局要求。

```bash
./rill midi plugin install git:github.com/cad0p/pi-tree-navigator --yes
./rill midi plugin list --json
./rill midi plugin sources --json
./rill midi plugin check-updates --json
./rill midi plugin update
./rill midi plugin on <plugin-name>
./rill midi plugin off <plugin-name>
./rill midi plugin remove <source>
```

一个源可以是 Git 仓库、`npm:<package>`、本地目录，或包含多个插件的仓库。原生 Roam 把远程源复制到 `plugin-copies/<copy>/package` 并写入 `.pi-roam-copy`、`copy.json`，在 `plugin-sources/<link-name>` 创建直接子符号链接；本地目录源直接链接，因此必须保持该目录可用。原生 Web 插件管理页面（`/?app=pi.chrome.plugins`）和这些 CLI 命令读写同一套 Roam 源记录和开关状态，重启后都保留。`list`、`sources`、`check-updates` 查询需要服务正在运行；安装、开关和移除走原生命令路径。修改类命令需要重启时，systemd 管理的服务通过 `systemctl --user` 重启，终端启动的实例通过 Roam 重启。

[`runNativePluginCommand()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-plugin-lifecycle.ts) 对修改类动作持有 Rill 操作锁，随后执行原生命令；安装未带 `--yes` 且 stdin 是 TTY 时保留交互式预览。命令完成后如果输出或原生插件列表表明有 pending/refused/changed 插件，就按上面的服务方式重启。`deployMidiPlugin()` 部署 `rill.midi` 后调用原生 `apply`，同样在需要时重启；`rill midi apply` 直接转发原生 Apply 并持有操作锁。

[`readInstalledPluginSources()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-managed.ts) 只通过 `plugin-sources/` 的直接子符号链接识别已安装源，标记内部副本、外部本地目录和缺失目标；插件名来自包内 `plugin.json`，同时也读取包根 `package.json` 的 `chord.plugins` 清单（它允许 npm 包把插件放在 `dist/` 等子目录，并拒绝逃出包目录的条目）。它不解析或编辑 Roam 的 SQLite 表。升级、备份和回滚也使用这些原生记录。

## 5. 独立升级与恢复

Rill CLI 与 Pi Roam 分开发布，因此升级 Roam 不应要求重新修改 Rill 的插件和适配规则。`rill midi upgrade` 和 `rollback` 在 `~/.rill/midi-upgrade/` 下维护独立目录：`staging/` 存放候选安装和规则演练，`backups/<id>/` 保存可恢复的升级前快照，`archives/failed-*` 保存切换失败时的现场，`archives/preserved-*` 保存回滚前的升级后数据，`lock/` 与 `state.json` 记录进行中的锁和事务阶段。锁由目录 `lock/` 和其中的 `owner.json` 表示；普通 `rill midi` 命令先调用 [`assertNoIncompleteUpgrade()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts)，发现未完成事务或遗留锁就拒绝执行并提示先 rollback。只有正在执行升级/回滚的操作本身能在事务期间启动服务，避免临时 profile 或系统服务在事务锁存在时被错误启动。

```bash
./rill midi upgrade --check
./rill midi upgrade
./rill midi rollback
./rill midi rollback --backup ID
```

### 检查候选

[`checkMidiUpgrade()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts) 先持有检查锁，再调用 [`prepareCandidate()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts) 和 [`checkCandidateCompatibility()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-compat.ts)：

- [`queryOfficialRelease()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-compat.ts) 在只含私有 HOME、缓存和 PATH 的净环境中调用 `npm view @earendil-works/pi-roam version engines bin exports dependencies dist.integrity dist.tarball --json`；不复制 provider 密钥。
- [`installCandidate()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-compat.ts) 把发布的 tarball 下载到 `staging`，校验 `dist.integrity`、解包后与 npm 安装结果逐文件比对，再核对声明的依赖。候选始终独立于当前官方前缀和暂存前缀。
- 检查 Node 是否满足 `engines`，候选是否保留 Rill 依赖的公开导出与内置插件，以及 `plugin check` 和 TypeScript 类型检查能否通过；适配规则直接应用到候选副本，任何上游上下文或替换不匹配都作为 adaptation 问题在改动活动安装前拒绝。
- 对每个已安装的原生插件源调用 [`checkInstalledPlugin()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-compat.ts)：用候选版本的 `plugin check --json` 检查源，缺失目标或缺少 `plugin.json` 会失败；`rill.midi` 仍接受公开契约和 TypeScript 检查。
- [`runIsolatedRehearsal()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-compat.ts) 在一次性 HOME、合成 profile、`.pi` 诱饵文件和随机 loopback 端口上启动候选，部署并应用 `rill.midi`，把已安装的插件源作为本地源通过原生 `plugin install <seedDir> --yes` 安装到演练 profile，确认 `rill.midi` 和每个预期插件都加载、内置插件没有失败，检查 HTTP 和 status 后停止，再确认诱饵文件未改变。

检查失败返回非零并逐项打印，不会改动当前安装、profile、备份或运行服务。npm 最新版本已等于当前版本时，检查与升级只执行独立重装验证，输出明确说明没有发生跨版本迁移。

### 备份、切换与自动恢复

[`upgradeMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts) 在 `state.json` 记录 `staging`、`checked`、`stopped`、`backed_up`、`switching`、`switched`、`verifying`、`restoring` 等阶段。切换前停止旧服务，再由 [`createBackupSnapshot()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-backup.ts) 写入私有备份：

- 停止后的 Roam profile：服务端和 worker 的 SQLite 文件用临时副本加 `VACUUM INTO` 生成一致快照，`PRAGMA integrity_check` 必须返回 `ok`，cache、logs 和 tmp 被排除；同时保存 SQLite 的 WAL/shm 状态。
- `~/.rill/skills/`、所有 `~/.rill/.roam.secrets-key-*` vault key 目录（清单只记录 key 名，不写 key 内容）、当前适配规则和暂存标记、`rill.midi` 插件源，以及官方和暂存两套程序目录。
- 原生 `plugin-sources/` 链接、`plugin-copies/` 副本和插件开关。备份不跟随链接到 profile 外：内部源链接保存为指向备份自己 `../plugin-copies/<copy>/package` 的相对链接；外部本地目录链接只记录目标和可用性，不复制其内容，恢复时报告该目录是否仍存在。`plugin-copies/` 中包管理器创建的链接按原样保留，插件副本内的 SQLite 也生成快照。
- `manifest.json` 记录每个文件的权限、大小和 SHA-256；[`verifyBackup()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-backup.ts) 在恢复或回滚前重新核对文件、版本记录、程序 marker、vault key 权限、数据库完整性和原生插件布局；profile 中只允许 `plugin-sources/` 直接子链接指向同一备份内的内部副本或记录过的外部本地目录，其他位置的符号链接和硬链接一律拒绝。

两套前缀原子换入后，[`startAndVerifyService()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts) 在原服务端口（原先未运行时用临时端口）启动候选，检查版本、loopback HTTP、端口、活数据库 `integrity_check` 以及插件列表：任何插件失败、`rill.midi` 未加载，或已安装插件没有加载都会判失败。原先由 systemd 用户 unit 管理时，服务通过 `systemctl --user` 停止、启动或重启，并在启动前清除 failed 状态、核对 unit 的 MainPID 正在使用同一 profile；临时 profile 使用 Roam 原生 start/stop。若在切换前失败，旧服务和安装保持或恢复；若切换后失败，[`recoverFailedSwitch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts) 停止候选、把失败现场写入 `archives/failed-*`、调用 [`restoreBackup()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-backup.ts) 恢复旧程序、profile、插件和匹配的 vault key，并重启旧版本。备份成功后仍保留，直到 owner 手动清理。

### 回滚与边界

[`rollbackMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/src/midi-upgrade.ts) 可处理三种场景：

1. 尚未切换（阶段在 `staging`/`checked`/`stopped`/`backed_up`）：清除事务并恢复或保持旧版本，不执行备份恢复。
2. 已切换后的显式回滚：按 `--backup ID`、当前事务备份、上次活动备份，或最新完整且来自不同版本的备份选择目标。先验证备份；若当前服务不能停止就在归档或恢复前拒绝。随后停止服务，将升级后的 profile、Skills、vault key、程序和适配副本保存为 `archives/preserved-*`；如果归档失败则不恢复。恢复后重新验证适配副本和所有活数据库，重建内部相对链接，报告缺失的外部本地插件目录，并在原端口重启当时在运行的服务。若服务启动失败，已恢复的文件保留，命令报告错误并返回非零。
3. 被中断的回滚：允许接管陈旧锁并再次执行 `rollback`，完成恢复。它不会删除最后一个可恢复备份，也不会悄悄丢弃升级后数据。

升级和回滚只保证回到某次备份时点的状态，不能撤销外部副作用（例如已经发出的消息、远程写入或支付），也不应直接修改 Roam 的 SQLite 表来替代其原生迁移。真实生产服务已在 2026-12-31 通过升级路径部署版本无关适配规则；生产回滚和破坏性故障注入没有执行。源码仓库 [evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/evaluation.md) 记录了临时 HOME、合成数据和真实 npm 1.12.0 的升级、回滚与系统服务验收。

## 6. 项目访问：指令、Skills 与 MCP

Midi Rill 以“owner 在原生 Coding UI 中打开某个项目”作为该会话的工作目录授权；无项目会话也可以使用用户级 Skills。这与 CLI 的 `--trust-project` 是两条独立边界。加载行为由上一节策略和 Roam 原生解析器共同实现：

- **项目指令**：只检查当前工作目录的 `AGENTS.md`，不存在时才读 `CLAUDE.md`；不读父目录、`/` 或 `AGENTS.override.md`。文件变化由 watcher 触发，下一次回合的系统提示词会重新读取当前文件；模型可能仍在对话历史里重复旧答案，直到重新读取，这是模型行为。符号链接和硬链接文件拒绝。
- **Skills**：目录顺序为项目 `.agents/skills`、`RILL_SKILLS_DIRS`、`~/.rill/skills`、`~/.agents/skills`；同名先到先得，只接受目录形式，链接在解析目标前就拒绝，硬链接通过文件 link count 拒绝。发现阶段只读 `SKILL.md` 元数据，模型看到名字、描述和位置，正文与附件经文件工具按需读取。无项目会话仍能看到后两个用户根。
- **MCP**：策略关闭两个 MCP 文件来源（机器级和项目级），因此没有这些文件对应的工具、登录流程或 watch；Rill 也没有把终端 `--mcp-config` 的本地 stdio 服务器搬进 Roam。通过原生 Settings 配置的本地程序或 Web 地址 MCP 服务器照常连接，工具暴露在 `mcp__<alias>__<tool>` 命名空间下，并继承 Roam 进程环境。
- **文件列表**：原生文件夹选择器、搜索、展开和文件索引接收 `files.exclude`，在读取元数据前跳过 `.pi`。路径补全仍可能 `stat` 兄弟项目或祖先目录的元数据，但不会列出或读取它们的指令和 `.pi`。普通隐藏文件仍由 Roam 自身的隐藏名逻辑处理。

与终端相比，CLI 的文件工具用 `/proc/self/fd` 描述符边界限制路径，Bash 精确命令和权限模式授予的 Bash 在宿主机执行；Midi Rill 的发现策略只控制“哪些指令和 Skill 被找到”，并不把项目工作目录变成文件系统沙箱。第三方插件代码也在用户容器内以服务账号权限运行，能读取进程环境；容器是主要隔离边界，外部 MCP 服务仍自行负责商业数据的认证和授权。

## 7. 测试、验收与限制

仓库 `npm test` 中的 Midi 相关单元与集成测试：

```bash
cd /root/Code/rill-agent
node --test packages/cli/test/midi.test.ts packages/cli/test/midi-identity.test.ts \
  packages/cli/test/midi-patch.test.ts packages/cli/test/midi-managed.test.ts \
  packages/cli/test/midi-upgrade.test.ts packages/cli/test/memory.test.ts \
  packages/cli/test/memory-memfs.test.ts packages/cli/test/memory-stability.test.ts \
  packages/cli/test/memory-graph.test.ts packages/cli/test/memory-roam.test.ts \
  packages/cli/test/main-chat-roam.test.ts packages/cli/test/reflection.test.ts
```

- [midi.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/midi.test.ts)（8 个）用临时 HOME、假的 `pi-roam` 可执行文件和合成适配规则验证：环境继承与 `PI_*`/`NODE_OPTIONS` 清理、私有 Tavily 配置复用且不打印密钥、参数校验、路径查询结果严格一致、HOME/profile 链接与 `.pi` 拒绝、`pi.json` 保留原生插件字段并迁移旧配置、`RILL_SKILLS_DIRS` 与有序 Skill 根、版本无关适配和冲突拒绝、重启保留 server/worker/vault 文件，以及任意原生插件命令转发和独立的 `rill.midi` 入口；还会确认部署的插件不含任何插件专用页面或入口。
- [midi-patch.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/midi-patch.test.ts)（5 个）验证适配写入独立副本且官方前缀不变、重复 apply、行号偏移、兼容的新发布无需版本目录即可应用、上下文冲突/已存在 add/无效规则源拒绝、bundle 替换必须恰好一次，以及仓库规则集的版本无关性和源文件哈希。
- [midi-identity.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/midi-identity.test.ts)（2 个）验证 `renderIdentity()` 只替换平台介绍、保留动态后缀、幂等并处理缺失输入，以及冷启动 worker 刷新 Rill 指令时不重复行为。
- [midi-managed.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/midi-managed.test.ts)（5 个）验证原生插件源链接和包管理器链接被接受、其他链接/硬链接/`.pi` 拒绝、旧注册表仅在原生链接存在时迁移、备份和恢复保存多插件源、内外部链接、包链接与开关，以及备份校验拒绝逃出插件目录的链接和篡改文件；还验证 `readInstalledPluginSources()` 会读取 `package.json` 的 `chord.plugins` 并拒绝逃出包目录的条目。
- [midi-upgrade.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/midi-upgrade.test.ts)（8 个）用真实的 npm 元数据格式和假的 `pi-roam` 可执行文件覆盖：同版本独立重装验证；版本切换、数据与 vault key 保留以及回滚保留升级后数据；Node 范围、导出、内置插件、tarball/安装文件完整性、类型契约、适配规则、已安装插件检查缺失或冲突的拒绝；插件加载和启动失败后的自动恢复与失败数据归档；服务启动权限只允许活动操作；同版本重装与回滚；篡改备份、损坏数据库快照、当前服务无法停止时拒绝回滚、活锁拒绝、未完成事务恢复和日志状态；以及原生插件源迁移、兼容检查、备份和回滚。
- [memory.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/memory.test.ts)（5 个）与 [memory-memfs.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/memory-memfs.test.ts)（6 个）覆盖存储、中英文搜索、core 预算、版本与遗忘、schema 迁移、Git 与 bare remote、备份、符号链接与路径逃逸、非快进冲突。
- [memory-stability.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/memory-stability.test.ts)（14 个）覆盖 Reflection 批次、租约、暂停、墓碑、只读快照和 draft 的保存/继承/丢弃。
- [memory-graph.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/memory-graph.test.ts)（6 个）覆盖图语义、分组 envelope 分离、沉降不重叠、入场动画与 reduced motion、中心/指针/钳位缩放和捏合数学。
- [memory-roam.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/memory-roam.test.ts)（14 个）与 [main-chat-roam.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/main-chat-roam.test.ts)（5 个）需要已安装的 Pi Roam；缺失时按用例跳过。它们覆盖后台学习、owner 显式 remember/correct/forget、暂停与恢复、共享会话拒绝、来源校验、worker 重启、draft 恢复、迟到结果让位、Git 历史与 Skill 授权，以及主对话的创建/复用/退役/重启存活。
- [reflection.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/cli/test/reflection.test.ts)（4 个）覆盖惰性 procedures、调用配对与单独 commit、draft 恢复、保存失败不确认，以及恶意历史/路径逃逸/secret/core 删除/重复 procedures 的拒绝。

本次文档更新在干净源码基线 `555cfe1` 上运行了完整离线 `npm test -- --test-concurrency=2`：**228 个测试全部通过（0 失败、0 跳过、0 取消，耗时 387.1 秒）**，其中上面列出的 Midi Rill 相关 82 个全部通过；源码仓库 [evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/evaluation.md) 的 [Personal learning](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/evaluation.md#personal-learning) 一节还记录了 2027-01-01 的 Step 2g 十二项验收、Matched old/new model comparison 和 Memory Graph 的浏览器实测，以及 2026-12-29 至 2026-12-31 的安装、环境继承、原生插件管理和独立升级验收。实现与验收细节见[原生插件、环境与版本无关适配日志](../journal/midi-native-plugins-and-adaptation.md)。

已记录但尚未完成或未验证的部分：

- 没有高于 1.12.0 的真实官方 Pi Roam 发布，跨版本迁移和数据库 schema 升级由合成 fixture 覆盖；真实生产服务没有执行回滚或破坏性故障注入。
- 第三方插件在用户容器内以服务账号权限运行并继承进程环境；Rill 不提供插件沙箱。Automation、Browser、Computer Use、Projects、Approvals、Gondolin 等没有随 Rill 默认安装，也不在本轮验收范围内。
- Windows PowerShell / Termux SSH 转发、公网域名的浏览器登录、PWA 安装和其他设备访问未在本轮验收中覆盖；`rill midi login --link` 会拒绝重定向输出，避免把一次性链接写入日志。
- 远程 `ExecutionEnv` / Pi Env 尚未支持目录读取的排除规则；不要把带适配规则的 profile 用于远程执行环境。项目指令、Skills、MCP 和文件列表策略不是操作系统沙箱；以服务账号运行的 MCP 程序、Shell 命令和其他工具仍可打开提示词点名的路径。

继续阅读：[权限模式与审批](./permissions.md)、[工作区工具与权限隔离](./workspace-tools.md)、[项目指令与 Skills](./project-instructions-and-skills.md)、[Pi Roam 参考](../references/pi-roam.md)、[Roam 接入日志](../journal/roam-adoption.md)、[权限与升级日志](../journal/cli-permissions-and-upgrades.md) 和[原生插件、环境与版本无关适配日志](../journal/midi-native-plugins-and-adaptation.md)。
