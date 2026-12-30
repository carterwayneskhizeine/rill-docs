---
title: Midi Rill：启动器、补丁、托管插件与升级
---

源码基线：[`da31b7a`](https://github.com/carterwayneskhizeine/rill-agent/tree/da31b7ae74602996d83bfa963095383486f2734a)。

Rill CLI 负责终端里的项目工作。要让同一位所有者通过浏览器使用同一个助手，Rill 没有把终端运行时搬进 Web，也没有复制 Roam 的会话存储，而是单独安装官方 `@earendil-works/pi-roam`，由 `rill midi` 启动器放进 Rill 自己的私有 profile，再用一个随仓库分发的 Roam 插件提供共享的 Rill 身份和主对话入口，并通过允许列表和 Roam 原生插件源机制安装、开关和更新官方 Coordinator 插件。本页从启动命令读到 profile 校验、下游补丁、发现策略、Rill 插件、托管 Coordinator、项目访问边界以及独立升级与回滚；网页端的产品命令见[快速开始](../getting-started.md)，Pi Roam 的源码研究见[Pi Roam 参考](../references/pi-roam.md)。

## 1. 为什么需要单独的启动器

终端 Rill 和 Midi Rill 是两个维护中的产品，但共用同一位 owner 的数据目录原则：

- Rill 自己的应用 profile 是 `~/.rill`。终端把 `runtime.sqlite`、`auth.json`、会话任务记录放在这里；Midi Rill 使用 `~/.rill/roam/` 保存 Roam 拥有的服务端数据库、worker store 和插件，两者不共用数据库。
- 官方 `@earendil-works/pi-roam` 安装在前缀 `~/.local/share/rill-midi/`，保持原样。Rill 的补丁复制一份到 `~/.local/share/rill-midi-patched/` 后只启动这份校验过的副本。
- 外部单独安装的 Pi 应用保留自己的 profile；正常 Rill 操作不读取、创建、修改或回退到 `~/.pi`、`~/.config/pi` 或项目 `.pi`。

入口在 [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/rill#L7-L12)：

```bash
case ${1:-} in
  midi)
    shift
    exec env -i HOME="${HOME:-}" "$(type -P node)" "$here/packages/cli/src/midi.ts" "$@"
    ;;
```

`env -i` 清空继承的环境；如果调用了 `RILL_SKILLS_DIRS`，只额外传递这一个变量。真正的参数校验和生命周期转发在 [packages/cli/src/midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi.ts#L68-L173) 的 `run()`：

| 命令 | 作用 |
|---|---|
| `rill midi --version` / `paths [--json]` | 用私有环境执行 Roam 的版本或路径查询；`paths` 必须与预期路径完全一致 |
| `rill midi status` | 查询服务状态；停止时退出码为 1 |
| `rill midi patch status \| apply` | 报告或构建带仓库补丁的暂存副本 |
| `rill midi plugin list [--json] \| install [coordinator] \| on\|off [coordinator] \| update coordinator` | 不带名字时部署、开关或列出 `rill.midi`；带受管插件 ID（当前只有 `coordinator`）时执行兼容检查、备份和 Roam 原生安装/开关/更新；`list` 转发原生插件列表 |
| `rill midi login --link` | 只在私有 TTY 输出一次性 owner 登录链接 |
| `rill midi start \| server [--port N]` | 后台或在当前终端前台启动服务；前台启动的输出被丢弃，避免泄露自动生成的 owner 链接 |
| `rill midi restart [--port N] [--wait SECONDS]`、`stop [--wait SECONDS]` | 转发重启或停止 |
| `rill midi upgrade [--check]` | 检查候选或执行带备份的独立重装/升级 |
| `rill midi rollback [--backup ID]` | 验证备份并恢复上一版本，保留升级后的状态 |

[`checkArguments()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi.ts#L31-L58) 只接受白名单命令和受限数值参数，拒绝任意额外选项；`plugin` 只接受 `list`、`list --json`、`install`、`on`、`off`、`update` 以及一个可选的受管插件 ID（匹配 `^[a-z0-9][a-z0-9-]*$`）；`upgrade` 只接受可选 `--check`，`rollback --backup ID` 只接受字母、数字、点、下划线和连字符组成的备份名。`run()` 先检查 HOME：必须是绝对路径、解析前等于真实路径、没有符号链接，且路径中不含 `.pi` 组件。

## 2. 私有 profile 与子进程环境

启动器把 `~/.rill`、`~/.rill/skills` 和 `~/.rill/roam` 都当作私有目录检查：[`privateDirectory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-profile.ts#L25-L32) 要求目录属于当前用户且组和其他用户没有任何权限位。`~/.rill/skills` 缺失时以 700 创建，但不移动或复制其他目录里的 Skills。

`~/.rill/roam` 第一次创建时为空目录，启动器写入空文件 `.rill-profile` 作为标记；如果复用已有目录却没有这个标记就拒绝，避免把任意既有目录当成 Roam profile。随后 [`checkTree()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-profile.ts#L35-L54) 递归拒绝符号链接、硬链接文件以及名为 `.pi` 的条目，因为它们能让 Roam 跟随配置访问 profile 之外的文件。唯一的例外是 profile 根下的 `plugin-sources/` 与 `plugin-copies/`：只有 [`validateManagedPluginState()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L390-L447) 验证通过的已登记插件源链接和对应副本才被接受，其他链接、硬链接和 `.pi` 仍全部拒绝。兄弟目录中以 `.roam.secrets-key-` 开头的 vault 目录也做同样的私有目录和树检查；存在 `/etc/pi` 设备策略目录时直接拒绝启动。

子进程环境由启动器完全构造：

```js
{
  HOME: join(data, "home"),
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
  TMPDIR: join(data, "tmp"),
  XDG_RUNTIME_DIR: join(data, "tmp"),
  NODE_COMPILE_CACHE: join(data, "cache/node"),
  XDG_CONFIG_HOME: join(childHome, "config"),
  XDG_CACHE_HOME: join(childHome, "cache"),
  XDG_DATA_HOME: join(childHome, "data"),
  XDG_STATE_HOME: join(childHome, "state"),
  PI_ROAM_DISCOVERY: JSON.stringify(midiPolicy(home)),
}
```

之后启动器在子 HOME 中运行，并用绝对路径 `--dir ~/.rill/roam` 调用 Roam。除 `patch status/apply` 在更早的分支处理外，每个命令都会先执行 `paths --json`，核对 config、data、state、cache、plugins、log、sources、copies 九个路径与预期完全相等；不匹配就报错，不会把数据写进 Roam 默认位置。

[`checkConfig()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-profile.ts#L68-L90) 管理 profile 里的 `pi.json`：

- 缺失时以 0600 原子写入明确配置：`host: "127.0.0.1"`，并且关闭 `pi.shell-env`、`pi.ssh`、`pi.radius`；`pi.prompt` 和 `pi.mcp` 保持启用。
- 已有文件必须属于当前用户、无组/其他权限、能被解析，且完整对象与当前配置深度相等。
- 恰好等于旧版锁定配置（还关闭了 `pi.prompt` 和 `pi.mcp`）时迁移为当前配置；其他任何内容（包括非法 JSON）都拒绝，错误消息不打印文件内容。

这解释了 Roam 的进程内数据流：服务端把 provider 记录和会话元数据保存在 `server/store.sqlite`，每个会话的 worker 用 `workers/<session>/store.sqlite` 保存 Chord 和 Durable 条目，包括工具结果。模型凭据和 provider 配置属于 Roam 的 encrypted Secrets 与 provider 设置，不来自终端 `~/.rill/auth.json`，启动器也不转发终端环境里的 API 密钥。

## 3. 补丁、校验和 `PI_ROAM_DISCOVERY`

Pi Roam 1.12.0 的发现逻辑在读取设置开关前，就已经根据子 HOME 的 `~/.config/pi`、工作目录及祖先、`<folder>/.pi` 和祖先 `.git` 链构造位置；文件选择器还会先读取目录项元数据再应用隐藏名过滤。Rill 没有修改官方包，而是通过 [patches/pi-roam/1.12.0](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/patches/pi-roam/1.12.0/README.md) 维护一个版本锁定的下游补丁：

1. `manifest.json` 列出目标包版本、19 个改动路径、每个上游文件的 SHA-256 和每个补丁结果的 SHA-256；整文件在 `files/` 下，生成 bundle 用精确文本替换。
2. [`applyRoamPatch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-patch.ts#L431-L504) 校验 manifest、补丁源文件和官方安装的版本与文件哈希，把官方前缀复制到临时目录，应用替换并验证每个结果，再原子换入 `~/.local/share/rill-midi-patched/`。官方安装目录不被修改；重复执行是幂等的，失败时保留旧的暂存副本。
3. [`verifyRoamPatch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-patch.ts#L505-L522) 和 [`roamPatchStatus()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-patch.ts#L523-L544) 在每次启动、查询、登录或插件操作前验证版本、marker 哈希、每个补丁文件的哈希和工作区布局；未就绪或上游版本变化都拒绝运行。

补丁读取启动器通过环境变量传入的 `PI_ROAM_DISCOVERY`。变量缺失时保持上游行为；存在时必须是严格 JSON，未知字段、缺字段、错误类型、无效路径或名字都会在路径、`stat`、读取、watch 或预热扫描构造前报错，并在每次发现调用时重新解析，坏值按拒绝处理。策略由 [`midiPolicy()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-profile.ts#L111-L140) 构造：

| 字段 | 值 | 效果 |
|---|---|---|
| `agentsFiles` | 根为 `<folder>`，名字依次 `AGENTS.md`、`CLAUDE.md`，`links: "refuse"` | 只读当前工作目录根，先存在的名字优先；拒绝符号链接和硬链接 |
| `skills.roots` | `<folder>/.agents/skills`、`RILL_SKILLS_DIRS` 各绝对目录（去重）、owner 真实 HOME 下的 `~/.rill/skills` 与 `~/.agents/skills` | 有序发现，同名以先出现的为准；`loose: false` 只接受目录形式 Skill；拒绝链接 |
| `templates` | `roots: []` | 不查看、不监视任何模板目录 |
| `mcpFiles` | `machine: false`, `project: false` | 移除 `~/.config/pi/mcp.json` 与 `<folder>/.pi/mcp.json` 文件来源、工具、登录流程、读取和 watch；原生 Settings MCP 服务器不受影响 |
| `files.exclude` | `[".pi"]` | 目录列表、路径补全、搜索、展开和文件索引在读取元数据前跳过 `.pi` |

`RILL_SKILLS_DIRS` 在启动器中被要求全是绝对路径且不含 `.pi` 组件。用户 Skill 根使用 owner 的真实 HOME 计算，再传入子进程，因此 Roam 的子 HOME 不会改变它们。

:::warning 发现策略不是安全沙箱
`PI_ROAM_DISCOVERY` 限制的是发现根目录、文件列表元数据、watch 和哪些指令/Skill 进入提示词。它不限制模型可调用的命令或配置好的 MCP 程序，这些仍以服务账号的操作系统权限运行。补丁只覆盖本地 Node `ExecutionEnv` 和 1.12.0 内联它的 server/worker bundle；远程 `ExecutionEnv`、Pi Env 守护进程、路径补全对兄弟目录或祖先指令名的只读 `statx`，以及 `/etc/pi`、`/etc/passwd`、`/etc/group` 系统检查保持原有行为。上游升级时需要新建对应版本的补丁目录、重新生成哈希并重跑测试，不能只改官方前缀。
:::

## 4. Roam 插件：Rill 身份插件与托管 Coordinator

Midi Rill 同时涉及两类插件：随仓库分发的 `rill.midi` 插件提供 Rill 自己的身份、模型区段和主对话入口；官方 Coordinator 插件由 Rill 按允许列表安装和托管，但代码、会话和工作方式仍属于 Roam。下面先看前者，再看托管生命周期。

### 随仓库分发的 `rill.midi` 插件

插件源在 [packages/midi](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi)，由 [`deployMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin.ts#L19-L32) 复制到 profile 的 `plugins/rill-midi/`。目录里的 `.rill-plugin` 空文件标记它由 Rill 管理；目标已存在但没有该标记时拒绝覆盖。部署先写入同目录临时区再原子替换，并把 logo 生成为 `logo.ts` 的 base64 数据 URL。

- [plugin.json](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi/plugin.json) 声明插件名 `rill.midi`、标题 `Midi Rill`，依赖 `pi.docs`、`pi.preferences` 和 `pi.coding`。
- [contract.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi/contract.ts) 和 [server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi/server.ts#L5-L7) 用 `midi.preference<SessionId | null>("primary", ...)` 注册一个可为 null 的会话 ID 偏好。它是每个人自己的选择；Roam 拥有会话本身并决定当前打开哪个会话，选择不同会话只改变这个偏好。插件不创建会话、不复制消息、不授予访问权限。
- [worker.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi/worker.ts#L7-L25) 通过 `HarnessPlugins` 的 `wrapSection("identity", ...)` 包装身份区段，并加入一个 `rill_model` 区段，从每个已解析 agent 的 `agent.model.modelId` 输出当前模型 ID；不知道时报 unknown 而不猜测。
- [prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi/prompt.ts) 的 `renderIdentity()` 把 Roam 的静态平台介绍替换为 [identity.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi/identity.ts) 的共享 Rill 身份，再追加简短的 Midi 平台指引（自我介绍一句话、能力举例三条以内、不提平台名称）和 Roam 的动态后缀。它用固定标记 `Runtime guidance from Midi Rill.` 切分，兼容冷 worker 返回上一次渲染文本的情况，重复调用不会叠加两份身份。CLI 的 `system-prompt.ts` 也导入同一个 `identity`。
- [web.tsx](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/midi/web.tsx#L11-L62) 只使用原生 UI 扩展点：在 Coding 侧栏 header 加带 logo 的 Midi Rill 区块和指向已选会话的 `Main chat` 链接；在 composer controls 加星标按钮，未选中是空心星 `Set as main chat`，选中是实心星且禁用点击。点击星标通过 `useAction` 写入 `primary` 偏好；`New` 不会清除选择，禁用插件会隐藏快捷入口但保留已保存会话。

启动器命令与插件的对应关系：不带插件名的 `plugin install` 先查询服务状态，再暂存插件源并调用 Roam 的 `apply`（Apply 也会应用其他待处理插件变更，所以先看 `plugin list`）；`plugin on|off` 和 `list` 转发给原生命令，`on`/`off` 自动附加 `rill.midi` 名字。插件开关不会操作 Roam 的会话数据库。

### 托管 Coordinator：允许列表与原生布局

Midi Rill 没有复制 Coordinator 的代码，也没有为它增加第二个 worker、任务数据库或调度器。Coordinator 仍是普通的 Roam 插件，由 Roam 的原生插件源机制拉取并运行；Rill 只提供允许列表、安装前的兼容检查、私有目录与备份校验、生命周期事务和恢复。

[packages/cli/src/midi-managed.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L30-L43) 的 `SUPPORTED_PLUGINS` 当前只有一项：

| 字段 | 值 |
|---|---|
| 插件 ID 与名称 | `coordinator`，插件名 `badlogic.coordinator`，包名 `badlogic-coordinator` |
| 版本与提交 | `0.2.0`，`https://github.com/badlogic/pi-roam-coordinator` 的 `88d1c893d393c38d6edfe4a3d3b209a8fb2a1213` |
| 许可与依赖 | MIT；peer `@earendil-works/pi-roam` `^1.12.0`；无运行时 npm 依赖 |
| 必需内置插件 | `pi.harness`、`pi.sessions`、`pi.coding`、`pi.transcript` |

命令和注册表只接受这个允许列表中的条目，不接受任意 URL、路径、包名或其他插件。[`pluginSourceKey()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L76-L80)、[`pluginRequest()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L82-L84) 和 [`pluginLinkName()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L90-L115) 从固定 URL 和提交推导原生 source key、固定请求和目录名；链接名使用与 Roam 一致的 `<kind>-<slug>-<13 位 base32 sha256>` 形式。

安装后，Roam 在私有 profile 中写入两类目录：

- `~/.rill/roam/plugin-copies/<copy-id>/package`：按固定提交拉取的包文件，连同 Roam 写入的 `.pi-roam-copy` 标记和 `copy.json` 记录。`copy.json` 必须记录 `kind: "git"`、固定 commit、`deps: "installed"`、非 provisional 且没有 loadFailed。
- `~/.rill/roam/plugin-sources/<link-name>`：直接指向上述 `package` 目录的符号链接。Rill 在 profile 根目录写入私有的 `.rill-managed-plugins.json` 注册表，记录插件身份、来源、提交、链接名、副本 ID 和安装时间。

[`validateManagedPluginState()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L390-L447) 接受这种布局的前提很窄：`plugin-sources` 和 `plugin-copies` 必须是当前用户拥有的规范目录（不能是符号链接）；每个源链接必须是已登记的符号链接，规范化后恰好指向同一 profile 中已登记副本的 `package` 目录；副本标记、`copy.json`、`plugin.json`、`package.json`、LICENSE 和运行时依赖都必须与允许列表一致；整个包树不能含符号链接、硬链接、特殊文件、`.pi` 条目或非当前用户文件。未登记的链接、逃出 profile 的目标、悬空链接、嵌套链接和被替换的目录都会失败关闭。这样 [`checkTree()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-profile.ts#L35-L54) 只需在这两个受控目录上放行，profile 中其他位置的链接、硬链接和 `.pi` 规则完全不变。

### 命令与事务

```bash
./rill midi plugin list
./rill midi plugin list --json
./rill midi plugin install coordinator
./rill midi plugin off coordinator
./rill midi plugin on coordinator
./rill midi plugin update coordinator
```

省略插件名时仍保持原有 `rill.midi` 行为；`list --json` 返回 Roam 原生插件列表和每个插件的当前状态。Coordinator 的安装、开关和更新都要求服务正在运行。[`installManagedPlugin()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L369-L388) 拒绝重复安装，[`updateManagedPlugin()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L390-L435) 要求已安装，[`switchManagedPlugin()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L437-L457) 只调用 Roam 原生的 `plugin on|off <pluginName>`，并检查开关后插件已加载。

安装和更新共用 [`runTransaction()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L149-L367) 和 `state.json` 中的事务阶段：

1. **检查。** 在一次性 profile 中启动当前已打补丁的服务，调用 Roam 原生 `plugin install <固定 git 请求>` 安装到临时目录，校验实际落盘布局和插件加载状态，再运行插件自身的 `plugin check` 和仓库 TypeScript 检查；同时确认诱饵文件未改变、临时 profile 中没有 `.pi`。任何问题都在改动活动服务前拒绝，并在 `state.json` 记录 `status: "rejected"`。
2. **停止与备份。** 记录原端口，停止服务，在 `~/.rill/midi-upgrade/backups/plugin-install-backup-*` 或 `plugin-update-backup-*` 写入带清单的私有快照，包含 profile、SQLite 快照、注册表、源链接、副本和 vault key 等；恢复或回滚前会重新运行 `verifyBackup()` 校验。
3. **切换。** 先在原端口重新启动当前版本（更新时还等待原生插件源就绪），保留原有的启用/禁用开关；随后调用 Roam 原生 `plugin install`。更新通过允许列表中的新版本完成：没有新版本时执行 `plugin remove` 加 `plugin install` 的真实同版本重装，并明确打印“没有跨版本迁移”；已有已评审的新版本时走同一条路径。
4. **验证。** 重新读取 Roam 写下的原生副本，[`readNativePluginRecord()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L449-L489) 把实际提交和副本写入 `.rill-managed-plugins.json`，再验证完整布局、插件列表（`rill.midi` 和 Coordinator 均 `loaded`，且没有 failed/error 插件）和 loopback HTTP。完成后记录备份路径并保留备份，直到 owner 手动清理。

如果切换后的任一步失败，事务会停止服务，把改动后的现场保存到 `archives/plugin-*-failed-*`，用备份恢复匹配的 profile、插件代码、链接和数据库，确认补丁与活数据库完整，并在原端口重启旧状态；如果自动恢复也失败，会在错误中保留备份路径并提示运行 `rill midi rollback`。切换前失败则只恢复原服务，旧版本和旧插件状态保持不变。

Coordinator 仍然只是普通 Roam 插件：它的工作区、线程、会话和存储使用 Roam 的服务账号、会话默认、工具和项目访问策略；安装或启用它不会给 Midi 工作带来 Rill CLI 的四档权限模式或工作区沙箱，也不会创建第二个任务数据库或 worker 运行时。

## 5. 独立升级与恢复

Rill CLI 与 Pi Roam 分开发布，因此升级 Roam 不应要求重新修改 Rill 的插件和补丁。`rill midi upgrade` 和 `rollback` 在 `~/.rill/midi-upgrade/` 下维护独立目录：`staging/` 存放候选安装和补丁演练，`backups/<id>/` 保存可恢复的升级前快照，`archives/failed-*` 保存切换失败时的现场，`archives/preserved-*` 保存回滚前的升级后数据，`lock/` 与 `state.json` 记录进行中的锁和事务阶段。锁由目录 `lock/` 和其中的 `owner.json` 表示；普通 `rill midi` 命令先调用 [`assertNoIncompleteUpgrade()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L255-L272)，发现未完成事务或遗留锁就拒绝执行并提示先 rollback。

```bash
./rill midi upgrade --check
./rill midi upgrade
./rill midi rollback
./rill midi rollback --backup ID
```

### 检查候选

[`checkMidiUpgrade()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L798-L824) 先持有检查锁，再调用 [`prepareCandidate()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L503-L547) 和 [`checkCandidateCompatibility()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L1071-L1143)：

- [`queryOfficialRelease()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L119-L142) 在只含私有 HOME、缓存和 PATH 的净环境中调用 `npm view @earendil-works/pi-roam version engines bin exports dependencies dist.integrity dist.tarball --json`；不复制 provider 密钥。
- [`installCandidate()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L317-L359) 把发布的 tarball 下载到 `staging`，校验 `dist.integrity`、解包后与 npm 安装结果逐文件比对，再核对声明的依赖。候选始终独立于当前官方前缀和补丁前缀。
- 检查 Node 是否满足 `engines`，候选是否保留 Rill 依赖的公开导出与内置插件，以及 `plugin check` 和 TypeScript 类型检查能否通过；补丁检查按候选版本寻找 `patches/pi-roam/<version>/manifest.json`，核对每个上游文件哈希和精确文本替换，缺目录时列出全部 19 个待复查文件。
- 对每个已安装的托管插件调用 [`checkManagedPluginCompatibility()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L638-L799)：核对 `plugin.json`、`package.json`、LICENSE、必需内置插件、运行时依赖和 peer 范围，把插件复制到 staging、链接候选版本的声明与 UI 依赖，再运行候选 `plugin check --json` 和 TypeScript `--noEmit`。候选版本不满足 peer 范围或缺少内置插件时，在改动活动安装前拒绝。
- [`runIsolatedRehearsal()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L899-L996) 在一次性 HOME、合成 profile、`.pi` 诱饵文件和随机 loopback 端口上启动候选、部署并应用 Rill 插件，再把活动 profile 中已启用的托管插件包作为本地源安装到演练 profile，确认 `rill.midi` 和每个托管插件都 `loaded`、内置插件没有失败，检查 HTTP 和 status 后停止，再确认诱饵文件未改变。

检查失败返回非零并逐项打印，不会改动当前安装、profile、备份或运行服务。npm 最新版本已等于当前版本时，检查与升级只执行独立重装验证，输出明确说明没有发生跨版本迁移。

### 备份、切换与自动恢复

[`upgradeMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L825-L1028) 在 `state.json` 记录 `staging`、`checked`、`stopped`、`backed_up`、`switching`、`switched`、`verifying`、`restoring` 等阶段。切换前停止旧服务，再由 [`createBackupSnapshot()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-backup.ts#L267-L416) 写入私有备份：

- 停止后的 Roam profile：服务端和 worker 的 SQLite 文件用临时副本加 `VACUUM INTO` 生成一致快照，`PRAGMA integrity_check` 必须返回 `ok`，cache、logs 和 tmp 被排除；同时保存 SQLite 的 WAL/shm 状态；
- `~/.rill/skills/`、所有 `~/.rill/.roam.secrets-key-*` vault key 目录（清单只记录 key 名，不写 key 内容）、版本化补丁目录、Rill 插件源，以及官方和补丁两套程序目录；
- 托管插件的注册表、原生源链接和副本。备份不会把链接当作外部文件跟随：备份里的 `plugin-sources/<name>` 保存为指向备份自己 `../plugin-copies/<copy>/package` 的相对符号链接，清单的 `source.managedPlugins` 记录对应副本；恢复时按相对关系重建链接并重新执行 `validateManagedPluginState()`。
- `manifest.json` 记录每个文件的权限、大小和 SHA-256；[`verifyBackup()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-backup.ts#L418-L529) 在恢复或回滚前重新核对文件、版本记录、程序 marker、vault key 权限、数据库完整性和托管插件布局；profile 中只允许 `profile/plugin-sources/<name>` 指向同一备份内已存在副本的相对链接，程序目录之外的其他符号链接一律拒绝。

两套前缀原子换入后，`startAndVerifyService()` 在原服务端口（原先未运行时用临时端口）启动候选，检查版本、loopback HTTP、端口、活数据库 `integrity_check` 以及插件列表：任何插件失败、`rill.midi` 未加载，或已启用的托管插件没有加载都会判失败。若在切换前失败，旧服务和安装保持或恢复；若切换后失败，[`recoverFailedSwitch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L715-L796) 停止候选、把失败现场写入 `archives/failed-*`、调用 [`restoreBackup()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-backup.ts#L586-L626) 恢复旧程序、profile 与匹配的 vault key，并重启旧版本。备份成功后仍保留，直到 owner 手动清理。托管插件的安装和更新也使用同样的备份、事务锁和失败恢复机制，只是切换对象是 Roam 原生插件源而不是 Pi Roam 程序目录。

### 回滚与边界

[`rollbackMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L1030-L1176) 可处理三种场景：

1. 尚未切换（阶段在 `staging`/`checked`/`stopped`/`backed_up`）：清除事务并恢复或保持旧版本或已安装插件状态，不执行备份恢复。
2. 已切换后的显式回滚：按 `--backup ID`、当前事务备份、上次活动备份，或最新完整且来自不同版本的备份选择目标。备份可能来自 Pi Roam 升级，也可能来自 `plugin-install` / `plugin-update`；插件备份回滚时恢复 profile、插件代码、链接和数据库，保留快照中匹配的 Pi Roam 版本，并说明这一点。先验证备份；若当前服务不能停止就在归档或恢复前拒绝。随后停止服务，将升级后的 profile、Skills、vault key、程序和补丁保存为 `archives/preserved-*`；如果归档失败则不恢复。恢复后重新验证补丁和所有活数据库，并在原端口重启当时在运行的服务。若服务启动失败，已恢复的文件保留，命令报告错误并返回非零。
3. 被中断的回滚：允许接管陈旧锁并再次执行 `rollback`，完成恢复。它不会删除最后一个可恢复备份，也不会悄悄丢弃升级后数据。

升级和回滚只保证回到某次备份时点的状态，不能撤销外部副作用（例如已经发出的消息、远程写入或支付），也不应直接修改 Roam 的 SQLite 表来替代其原生迁移。真实生产服务的升级、恢复和破坏性故障注入没有在本基线验收中执行；源码仓库 [evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/docs/evaluation.md#midi-rill-independent-upgrades-and-recovery) 记录的是临时 HOME、合成数据和真实 npm 1.12.0 的演练，[Coordinator 验收](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/docs/evaluation.md#midi-rill-coordinator-plugin) 记录托管插件的安装、开关、更新、备份和恢复边界。

## 6. 项目访问：指令、Skills 与 MCP

Midi Rill 以“owner 在原生 Coding UI 中打开某个项目”作为该会话的工作目录授权；无项目会话也可以使用用户级 Skills。这与 CLI 的 `--trust-project` 是两条独立边界。加载行为由上一节策略和 Roam 原生解析器共同实现：

- **项目指令**：只检查当前工作目录的 `AGENTS.md`，不存在时才读 `CLAUDE.md`；不读父目录、`/` 或 `AGENTS.override.md`。文件变化由 watcher 触发，下一次回合的系统提示词会重新读取当前文件；模型可能仍在对话历史里重复旧答案，直到重新读取，这是模型行为。符号链接和硬链接文件拒绝。
- **Skills**：目录顺序为项目 `.agents/skills`、`RILL_SKILLS_DIRS`、`~/.rill/skills`、`~/.agents/skills`；同名先到先得，只接受目录形式，链接在解析目标前就拒绝，硬链接通过文件 link count 拒绝。发现阶段只读 `SKILL.md` 元数据，模型看到名字、描述和位置，正文与附件经文件工具按需读取。无项目会话仍能看到后两个用户根。
- **MCP**：策略关闭两个 MCP 文件来源（机器级和项目级），因此没有这些文件对应的工具、登录流程或 watch；Rill 也没有把终端 `--mcp-config` 的本地 stdio 服务器搬进 Roam。通过原生 Settings 配置的本地程序或 Web 地址 MCP 服务器照常连接，工具暴露在 `mcp__<alias>__<tool>` 命名空间下。
- **文件列表**：原生文件夹选择器、搜索、展开和文件索引接收 `files.exclude`，在读取元数据前跳过 `.pi`。路径补全仍可能 `stat` 兄弟项目或祖先目录的元数据，但不会列出或读取它们的指令和 `.pi`。普通隐藏文件仍由 Roam 自身的隐藏名逻辑处理。

与终端相比，CLI 的 `read`/`write`/`edit` 有 `/proc/self/fd` 描述符边界，Bubblewrap 限制精确命令；Midi Rill 的发现策略只控制“哪些指令和 Skill 被找到”，并不把项目工作目录变成文件系统沙箱。

## 7. 测试、验收与限制

仓库 `npm test` 中的 Midi 相关单元与集成测试：

```bash
cd /root/Code/rill-agent
node --test packages/cli/test/midi.test.ts packages/cli/test/midi-identity.test.ts \
  packages/cli/test/midi-patch.test.ts packages/cli/test/midi-managed.test.ts \
  packages/cli/test/midi-upgrade.test.ts
```

- [midi.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/test/midi.test.ts)（7 个）用临时 HOME、假的 `pi-roam` 可执行文件和合成补丁验证：净环境与参数转发、路径检查、HOME/符号链接/硬链接/`.pi` 拒绝、`pi.json` 迁移和拒绝未知内容、`~/.rill/skills` 蓝本与有序 Skill 根、`RILL_SKILLS_DIRS` 校验、不转发 provider 密钥、保留既有 server/worker/vault 文件，以及插件只部署受管目录并转发 `on`/`off`/`list`。
- [midi-patch.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/test/midi-patch.test.ts)（4 个）验证暂存副本不修改官方前缀、重复 apply、版本/上游哈希不匹配拒绝、替换必须恰好匹配一次、manifest 与源文件哈希一致。
- [midi-identity.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/test/midi-identity.test.ts)（1 个）验证 `renderIdentity()` 只替换平台介绍、保留动态后缀、幂等，并处理缺失输入。
- [midi-managed.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/test/midi-managed.test.ts)（5 个）验证受管布局和相对链接、逃逸/悬空/嵌套链接、未登记链接、路径替换、硬链接、`.pi`、注册表与副本篡改、profile 树守卫、备份/恢复保存相对链接并重建、篡改备份拒绝、程序树符号链接验证，以及托管插件兼容检查（peer 范围、身份、许可、依赖、内置要求、原生 `plugin check` 和 TypeScript）。
- [midi-upgrade.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/test/midi-upgrade.test.ts)（7 个）用真实的 npm 元数据格式和假的 `pi-roam` 可执行文件覆盖：同版本独立重装验证；版本切换、数据与 vault key 保留以及回滚保留升级后数据；Node 范围、导出、内置插件、tarball/安装文件完整性、类型契约、插件检查、缺失补丁、上游哈希与 bundle 替换不匹配的拒绝；插件加载和启动失败后的自动恢复与失败数据归档；同版本重装与回滚；篡改备份、损坏数据库快照、当前服务无法停止时拒绝回滚、活锁拒绝、未完成事务恢复和日志状态；以及托管 Coordinator 通过原生命令安装、开关、同版本更新、升级检查包含托管插件、失败自动恢复并保持 Rill CLI 运行时和旧会话记录不变。

本次文档更新在干净源码基线 `da31b7a` 上运行了完整离线 `npm test`：165 个测试全部通过（0 失败、0 跳过），其中 24 个是上述 Midi 测试（具体结果见[如何验证当前实现](../engineering/testing.md#4-midi-rill-测试)）。源码仓库 [evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/docs/evaluation.md#midi-rill-installation) 还记录了 2026-12-29 在 Contabo 上的分步验收，以及 2026-12-30 在一次性 HOME 和真实 npm 1.12.0 上完成的步骤 1.6 升级/回滚演练：验证了候选拒绝、正式重装、备份清单和 SQLite `integrity_check`、失败自动恢复、升级后数据归档、回滚后的实时模型回合，以及完整进程树 `strace` 确认无 `.pi`/`.config/pi` 访问。同一仓库的 [Coordinator 验收](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/docs/evaluation.md#midi-rill-coordinator-plugin) 记录了步骤 2.1 在一次性 HOME 和端口 43622 上安装、加载、开关、重启、备份恢复、同版本更新、合成版本切换、不兼容拒绝和 `strace` 跟踪的结果；详见[托管 Coordinator 插件日志](../journal/coordinator-plugin.md)。文档更新本身没有重新发起付费模型请求，也没有对生产 profile 执行升级、回滚或插件变更。

已记录但尚未完成或未验证的部分：

- 步骤 1.6 的升级与回滚在一次性数据上通过，但基线时 npm 没有高于 1.12.0 的发布，所以真实升级只验证了同版本的独立重装，跨版本迁移和数据库 schema 升级由合成 fixture 覆盖；真实生产服务、真实 profile 和真实 Rill CLI 记录没有被用于升级、恢复或破坏性故障注入。
- Coordinator 的受管安装、开关、更新和备份恢复已在一次性 profile 上验证，但没有真实高于 0.2.0 的已评审 Coordinator 发布，也没有真实跨版本数据库迁移；Coordinator 的 worker 线程创建、模型调用、线程协作和 Activity 视图尚未在真实 Web UI 验收中运行。命令不接受任意第三方插件源，Automation、Browser、Computer Use、Projects、Approvals、Gondolin 等仍只是源码阅读清单。
- Windows PowerShell / Termux SSH 转发、公网域名的浏览器登录、PWA 安装和其他设备访问未在本轮验收中覆盖；`rill midi` 的 `login --link` 会拒绝重定向输出，避免把一次性链接写入日志。
- 远程 `ExecutionEnv` / Pi Env 尚未支持目录读取的排除规则；不要把带该补丁的 profile 用于远程执行环境。
- 项目指令、Skills、MCP 和文件列表策略不是操作系统沙箱；以服务账号运行的 MCP 程序、Shell 命令和其他工具仍可打开提示词点名的路径。
- Coordinator 的插件生命周期已完成，但它的 worker 协作、Activity 扩展、Automation、外部代理、跨界面交接和个人记忆仍属路线后续步骤；Coordinator 作为 Roam 普通插件运行，不继承终端 Rill CLI 的权限模式。

继续阅读：[权限模式与审批](./permissions.md)、[工作区工具与权限隔离](./workspace-tools.md)、[项目指令与 Skills](./project-instructions-and-skills.md)、[Pi Roam 参考](../references/pi-roam.md)、[Pi Roam Coordinator 源码研究](../references/pi-roam-coordinator.md)、[Roam 接入日志](../journal/roam-adoption.md)、[权限与升级日志](../journal/cli-permissions-and-upgrades.md) 和 [托管 Coordinator 插件日志](../journal/coordinator-plugin.md)。
