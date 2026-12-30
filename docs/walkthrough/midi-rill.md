---
title: Midi Rill：启动器、补丁与 Roam 插件
---

源码基线：[`db6cd0b`](https://github.com/carterwayneskhizeine/rill-agent/tree/db6cd0b8c28d521d7761db4a63a742418479c605)。

Rill CLI 负责终端里的项目工作。要让同一位所有者通过浏览器使用同一个助手，Rill 没有把终端运行时搬进 Web，也没有复制 Roam 的会话存储，而是单独安装官方 `@earendil-works/pi-roam`，由 `rill midi` 启动器放进 Rill 自己的私有 profile，再用一个 Roam 插件提供共享的 Rill 身份和主对话入口。本页从启动命令读到 profile 校验、下游补丁、发现策略、插件和项目访问边界；网页端的产品命令见[快速开始](../getting-started.md)，Pi Roam 的源码研究见[Pi Roam 参考](../references/pi-roam.md)。

## 1. 为什么需要单独的启动器

终端 Rill 和 Midi Rill 是两个维护中的产品，但共用同一位 owner 的数据目录原则：

- Rill 自己的应用 profile 是 `~/.rill`。终端把 `runtime.sqlite`、`auth.json`、会话任务记录放在这里；Midi Rill 使用 `~/.rill/roam/` 保存 Roam 拥有的服务端数据库、worker store 和插件，两者不共用数据库。
- 官方 `@earendil-works/pi-roam` 安装在前缀 `~/.local/share/rill-midi/`，保持原样。Rill 的补丁复制一份到 `~/.local/share/rill-midi-patched/` 后只启动这份校验过的副本。
- 外部单独安装的 Pi 应用保留自己的 profile；正常 Rill 操作不读取、创建、修改或回退到 `~/.pi`、`~/.config/pi` 或项目 `.pi`。

入口在 [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/rill#L5-L12)：

```bash
case ${1:-} in
  midi)
    shift
    exec env -i HOME="${HOME:-}" "$(type -P node)" "$here/packages/cli/src/midi.ts" "$@"
    ;;
```

`env -i` 清空继承的环境；如果调用了 `RILL_SKILLS_DIRS`，只额外传递这一个变量。真正的参数校验和生命周期转发在 [packages/cli/src/midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi.ts#L166-L273) 的 `run()`：

| 命令 | 作用 |
|---|---|
| `rill midi --version` / `paths [--json]` | 用私有环境执行 Roam 的版本或路径查询；`paths` 必须与预期路径完全一致 |
| `rill midi status` | 查询服务状态；停止时退出码为 1 |
| `rill midi patch status \| apply` | 报告或构建带仓库补丁的暂存副本 |
| `rill midi plugin install \| on \| off \| list` | 部署或开关 `rill.midi` 插件，其余调用转发给 Roam 的原生插件命令 |
| `rill midi login --link` | 只在私有 TTY 输出一次性 owner 登录链接 |
| `rill midi start \| server [--port N]` | 后台或在当前终端前台启动服务；前台启动的输出被丢弃，避免泄露自动生成的 owner 链接 |
| `rill midi restart [--port N] [--wait SECONDS]`、`stop [--wait SECONDS]` | 转发重启或停止 |

[`checkArguments()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi.ts#L29-L49) 只接受白名单命令和受限数值参数，拒绝任意额外选项。`run()` 先检查 HOME：必须是绝对路径、解析前等于真实路径、没有符号链接，且路径中不含 `.pi` 组件。

## 2. 私有 profile 与子进程环境

启动器把 `~/.rill`、`~/.rill/skills` 和 `~/.rill/roam` 都当作私有目录检查：[`privateDirectory()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi.ts#L51-L57) 要求目录属于当前用户且组和其他用户没有任何权限位。`~/.rill/skills` 缺失时以 700 创建，但不移动或复制其他目录里的 Skills。

`~/.rill/roam` 第一次创建时为空目录，启动器写入空文件 `.rill-profile` 作为标记；如果复用已有目录却没有这个标记就拒绝，避免把任意既有目录当成 Roam profile。随后 [`checkTree()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi.ts#L60-L68) 递归拒绝符号链接、硬链接文件以及名为 `.pi` 的条目，因为它们能让 Roam 跟随配置访问 profile 之外的文件。兄弟目录中以 `.roam.secrets-key-` 开头的 vault 目录也做同样的私有目录和树检查；存在 `/etc/pi` 设备策略目录时直接拒绝启动。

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

[`checkConfig()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi.ts#L92-L114) 管理 profile 里的 `pi.json`：

- 缺失时以 0600 原子写入明确配置：`host: "127.0.0.1"`，并且关闭 `pi.shell-env`、`pi.ssh`、`pi.radius`；`pi.prompt` 和 `pi.mcp` 保持启用。
- 已有文件必须属于当前用户、无组/其他权限、能被解析，且完整对象与当前配置深度相等。
- 恰好等于旧版锁定配置（还关闭了 `pi.prompt` 和 `pi.mcp`）时迁移为当前配置；其他任何内容（包括非法 JSON）都拒绝，错误消息不打印文件内容。

这解释了 Roam 的进程内数据流：服务端把 provider 记录和会话元数据保存在 `server/store.sqlite`，每个会话的 worker 用 `workers/<session>/store.sqlite` 保存 Chord 和 Durable 条目，包括工具结果。模型凭据和 provider 配置属于 Roam 的 encrypted Secrets 与 provider 设置，不来自终端 `~/.rill/auth.json`，启动器也不转发终端环境里的 API 密钥。

## 3. 补丁、校验和 `PI_ROAM_DISCOVERY`

Pi Roam 1.12.0 的发现逻辑在读取设置开关前，就已经根据子 HOME 的 `~/.config/pi`、工作目录及祖先、`<folder>/.pi` 和祖先 `.git` 链构造位置；文件选择器还会先读取目录项元数据再应用隐藏名过滤。Rill 没有修改官方包，而是通过 [patches/pi-roam/1.12.0](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/patches/pi-roam/1.12.0/README.md) 维护一个版本锁定的下游补丁：

1. `manifest.json` 列出目标包版本、19 个改动路径、每个上游文件的 SHA-256 和每个补丁结果的 SHA-256；整文件在 `files/` 下，生成 bundle 用精确文本替换。
2. [`applyRoamPatch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi-patch.ts#L272-L332) 校验 manifest、补丁源文件和官方安装的版本与文件哈希，把官方前缀复制到临时目录，应用替换并验证每个结果，再原子换入 `~/.local/share/rill-midi-patched/`。官方安装目录不被修改；重复执行是幂等的，失败时保留旧的暂存副本。
3. [`verifyRoamPatch()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi-patch.ts#L335-L348) 和 [`roamPatchStatus()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi-patch.ts#L351-L368) 在每次启动、查询、登录或插件操作前验证版本、marker 哈希、每个补丁文件的哈希和工作区布局；未就绪或上游版本变化都拒绝运行。

补丁读取启动器通过环境变量传入的 `PI_ROAM_DISCOVERY`。变量缺失时保持上游行为；存在时必须是严格 JSON，未知字段、缺字段、错误类型、无效路径或名字都会在路径、`stat`、读取、watch 或预热扫描构造前报错，并在每次发现调用时重新解析，坏值按拒绝处理。策略由 [`midiPolicy()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi.ts#L135-L164) 构造：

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

## 4. 一个 Roam 插件：身份、主对话与模型区段

插件源在 [packages/midi](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi)，由 [`deployMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi-plugin.ts#L4-L31) 复制到 profile 的 `plugins/rill-midi/`。目录里的 `.rill-plugin` 空文件标记它由 Rill 管理；目标已存在但没有该标记时拒绝覆盖。部署先写入同目录临时区再原子替换，并把 logo 生成为 `logo.ts` 的 base64 数据 URL。

- [plugin.json](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi/plugin.json) 声明插件名 `rill.midi`、标题 `Midi Rill`，依赖 `pi.docs`、`pi.preferences` 和 `pi.coding`。
- [contract.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi/contract.ts) 和 [server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi/server.ts#L5-L7) 用 `midi.preference<SessionId | null>("primary", ...)` 注册一个可为 null 的会话 ID 偏好。它是每个人自己的选择；Roam 拥有会话本身并决定当前打开哪个会话，选择不同会话只改变这个偏好。插件不创建会话、不复制消息、不授予访问权限。
- [worker.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi/worker.ts#L7-L25) 通过 `HarnessPlugins` 的 `wrapSection("identity", ...)` 包装身份区段，并加入一个 `rill_model` 区段，从每个已解析 agent 的 `agent.model.modelId` 输出当前模型 ID；不知道时报 unknown 而不猜测。
- [prompt.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi/prompt.ts) 的 `renderIdentity()` 把 Roam 的静态平台介绍替换为 [identity.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi/identity.ts) 的共享 Rill 身份，再追加简短的 Midi 平台指引（自我介绍一句话、能力举例三条以内、不提平台名称）和 Roam 的动态后缀。它用固定标记 `Runtime guidance from Midi Rill.` 切分，兼容冷 worker 返回上一次渲染文本的情况，重复调用不会叠加两份身份。CLI 的 `system-prompt.ts` 也导入同一个 `identity`。
- [web.tsx](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi/web.tsx#L11-L62) 只使用原生 UI 扩展点：在 Coding 侧栏 header 加带 logo 的 Midi Rill 区块和指向已选会话的 `Main chat` 链接；在 composer controls 加星标按钮，未选中是空心星 `Set as main chat`，选中是实心星且禁用点击。点击星标通过 `useAction` 写入 `primary` 偏好；`New` 不会清除选择，禁用插件会隐藏快捷入口但保留已保存会话。

启动器命令与插件的对应关系：`plugin install` 先查询服务状态，再暂存插件源并调用 Roam 的 `apply`（Apply 也会应用其他待处理插件变更，所以先看 `plugin list`）；`plugin on|off` 和 `list` 原样转发，`on`/`off` 自动附加 `rill.midi` 名字。插件开关不会操作 Roam 的会话数据库。

## 5. 项目访问：指令、Skills 与 MCP

Midi Rill 以“owner 在原生 Coding UI 中打开某个项目”作为该会话的工作目录授权；无项目会话也可以使用用户级 Skills。这与 CLI 的 `--trust-project` 是两条独立边界。加载行为由上一节策略和 Roam 原生解析器共同实现：

- **项目指令**：只检查当前工作目录的 `AGENTS.md`，不存在时才读 `CLAUDE.md`；不读父目录、`/` 或 `AGENTS.override.md`。文件变化由 watcher 触发，下一次回合的系统提示词会重新读取当前文件；模型可能仍在对话历史里重复旧答案，直到重新读取，这是模型行为。符号链接和硬链接文件拒绝。
- **Skills**：目录顺序为项目 `.agents/skills`、`RILL_SKILLS_DIRS`、`~/.rill/skills`、`~/.agents/skills`；同名先到先得，只接受目录形式，链接在解析目标前就拒绝，硬链接通过文件 link count 拒绝。发现阶段只读 `SKILL.md` 元数据，模型看到名字、描述和位置，正文与附件经文件工具按需读取。无项目会话仍能看到后两个用户根。
- **MCP**：策略关闭两个 MCP 文件来源（机器级和项目级），因此没有这些文件对应的工具、登录流程或 watch；Rill 也没有把终端 `--mcp-config` 的本地 stdio 服务器搬进 Roam。通过原生 Settings 配置的本地程序或 Web 地址 MCP 服务器照常连接，工具暴露在 `mcp__<alias>__<tool>` 命名空间下。
- **文件列表**：原生文件夹选择器、搜索、展开和文件索引接收 `files.exclude`，在读取元数据前跳过 `.pi`。路径补全仍可能 `stat` 兄弟项目或祖先目录的元数据，但不会列出或读取它们的指令和 `.pi`。普通隐藏文件仍由 Roam 自身的隐藏名逻辑处理。

与终端相比，CLI 的 `read`/`write`/`edit` 有 `/proc/self/fd` 描述符边界，Bubblewrap 限制精确命令；Midi Rill 的发现策略只控制“哪些指令和 Skill 被找到”，并不把项目工作目录变成文件系统沙箱。

## 6. 测试、验收与限制

仓库 `npm test` 中的 Midi 相关单元与集成测试：

```bash
cd /root/Code/rill-agent
node --test packages/cli/test/midi.test.ts packages/cli/test/midi-identity.test.ts packages/cli/test/midi-patch.test.ts
```

- [midi.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/test/midi.test.ts)（7 个）用临时 HOME、假的 `pi-roam` 可执行文件和合成补丁验证：净环境与参数转发、路径检查、HOME/符号链接/硬链接/`.pi` 拒绝、`pi.json` 迁移和拒绝未知内容、`~/.rill/skills` 蓝本与有序 Skill 根、`RILL_SKILLS_DIRS` 校验、不转发 provider 密钥、保留既有 server/worker/vault 文件，以及插件只部署受管目录并转发 `on`/`off`/`list`。
- [midi-patch.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/test/midi-patch.test.ts)（4 个）验证暂存副本不修改官方前缀、重复 apply、版本/上游哈希不匹配拒绝、替换必须恰好匹配一次、manifest 与源文件哈希一致。
- [midi-identity.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/test/midi-identity.test.ts)（1 个）验证 `renderIdentity()` 只替换平台介绍、保留动态后缀、幂等，并处理缺失输入。

本次文档更新实际运行了以上 12 个测试，全部通过（0 跳过）。源码仓库 [evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/docs/evaluation.md#midi-rill-installation) 还记录了 2026-12-29 在 Contabo 上的分步验收：官方 1.12.0 安装、在独立 mount namespace 和合成 HOME 中启动 loopback 服务并用 owner 链接登录、真实 OpenCode Go 模型会话与重启恢复、主对话星标与模型切换、19 文件补丁的脚本化发现测试和真实模型测试，以及对完整进程树 `strace` 确认无 `.pi`/`.config/pi` 访问。文档更新本身没有重新发起付费模型请求。

已记录但尚未完成或未验证的部分：

- 1.6 的独立升级与回滚演练尚未完成；补丁 README 要求升级前先在一次性数据上演练并验证候选版本的实际 API 与插件兼容性。
- Windows PowerShell / Termux SSH 转发、公网域名的浏览器登录、PWA 安装和其他设备访问未在本轮验收中覆盖；`rill midi` 的 `login --link` 会拒绝重定向输出，避免把一次性链接写入日志。
- 远程 `ExecutionEnv` / Pi Env 尚未支持目录读取的排除规则；不要把带该补丁的 profile 用于远程执行环境。
- 项目指令、Skills、MCP 和文件列表策略不是操作系统沙箱；以服务账号运行的 MCP 程序、Shell 命令和其他工具仍可打开提示词点名的路径。
- Roam 的 Coordinator、Automation、外部代理、跨界面交接和个人记忆仍属路线后续步骤，尚未由此插件或终端实现。

继续阅读：[工作区工具与权限隔离](./workspace-tools.md)、[项目指令与 Skills](./project-instructions-and-skills.md)、[Pi Roam 参考](../references/pi-roam.md) 和 [Roam 接入日志](../journal/roam-adoption.md)。
