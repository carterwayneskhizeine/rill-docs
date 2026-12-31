---
title: Midi Rill 与 Pi Roam 接入
---

源码基线：[`520fdbf`](https://github.com/carterwayneskhizeine/rill-agent/tree/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0)。

这一步让 Rill 在保留终端产品的同时拥有第二个界面 Midi Rill：官方 Pi Roam 单独安装，`rill midi` 启动器在 Rill 的私有 profile 中运行经过校验的适配副本，一个 Roam 插件提供共享的 Rill 身份、主对话入口、Coordinator 链接和 Activity。同期的终端改动包括 `rill chat --allow-all`、`/copy`、`~/.rill/skills/` 用户级 Skill 目录，以及 CLI 与 Midi 共用的身份文本。后续 Coordinator 协作、Activity、环境继承、原生插件管理与版本无关适配分别见 [Coordinator 插件、协作与 Activity 日志](./coordinator-plugin.md) 和[原生插件、环境与版本无关适配日志](./midi-native-plugins-and-adaptation.md)。实现见[交互式 Midi Rill](../walkthrough/midi-rill.md)、[Pi Roam 参考](../references/pi-roam.md)、[系统架构](../architecture/overview.md)、[工作区工具与权限隔离](../walkthrough/workspace-tools.md) 和[交互式终端 `rill chat`](../walkthrough/interactive-chat.md)。

## 实现

### 启动器、profile 与子进程环境

- [`rill`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/rill) 新增 `midi` 子命令，清除 `NODE_OPTIONS` 后把当前环境交给 [packages/cli/src/midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi.ts)。
- `midi.ts` 的 `run()` 选择 `$HOME/.local/share/rill-midi/bin/pi-roam`，核对真实路径指向包内 `dist/pi-roam.js`；任何生命周期命令先执行 `paths --json --dir ~/.rill/roam`，九项路径完全一致才继续。`~/.rill`、`~/.rill/skills`、`~/.rill/roam`、子 HOME 和临时目录都要求是当前用户拥有的私有目录；空的 Roam 目录写入 `.rill-profile` 标记，拒绝导入未标记目录。`checkTree()` 拒绝其他位置的符号链接、硬链接文件和 `.pi` 条目，允许 Roam 原生的 `plugin-sources/` 直接子链接和 `plugin-copies/` 目录，同时检查兄弟 vault 目录是否存在 `/etc/pi`。
- `~/.rill/roam/pi.json` 保留 Roam 原生写入的插件源、开关和更新字段，同时强制 host 为 `127.0.0.1` 并关闭 `pi.shell-env`、`pi.ssh`、`pi.radius`，保留 `pi.prompt` 和 `pi.mcp`。旧版锁定配置会原子迁移为当前配置；其他非法内容拒绝且不输出原值。
- 子进程在继承的用户环境上去掉 `PI_*` 和 `NODE_OPTIONS`，替换为 profile 内的私有 HOME、XDG 目录、临时目录、Node 编译缓存和 `PI_ROAM_DISCOVERY`；用户 `PATH`、代理、locale 和工具变量保留。未导出 `TAVILY_API_KEY` 时，启动器只从私有 `~/.tavily/config.json` 读取 `api_key` 并传入原生变量，错误不打印环境值。后台 `start`/`restart` 的前台输出被抑制，只有显式 `login --link` 能显示 owner 链接且要求私有 TTY。

### 适配规则与发现策略

- [packages/cli/src/midi-patch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-patch.ts) 读取 [patches/pi-roam/adaptation/rules.json](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/patches/pi-roam/adaptation/rules.json)，校验每个源文件的 SHA-256，把官方前缀复制到临时目录后应用两个 bundle 的精确替换、16 个文件的上下文 diff 和新增模块，共 19 个路径，记录上游/适配后哈希和规则集哈希后原子换入 `~/.local/share/rill-midi-patched/`；官方前缀不被写入。`verifyRoamPatch()` 和 `roamPatchStatus()` 在每次启动前验证官方布局、marker、全部哈希和当前规则集，缺失或不兼容时拒绝运行。
- 新增 `plugins/discovery-policy.ts`，在构造任何路径、`stat`、读取、预热扫描或 watch 前读取 `PI_ROAM_DISCOVERY`。策略限定：工作目录根按顺序读 `AGENTS.md`/`CLAUDE.md`；Skill 根按项目、`RILL_SKILLS_DIRS`、`~/.rill/skills`、`~/.agents/skills` 排序，只接受目录形式且拒绝符号链接和硬链接；模板根为空；关闭机器级和项目级 MCP 文件来源；文件列表和路径补全在读取元数据前排除 `.pi`。原生 Settings MCP 服务器保持可用。
- 规则还修改内联本地目录读取器的 `dist/main.js`、`dist/worker.js` 和 `pi-durable` 的 Node `ExecutionEnv` 类型，传递 `exclude` 和硬链接计数。远程 `ExecutionEnv` 与 Pi Env 守护进程不在适配范围内。

### 共享身份与主对话插件

- 身份文本在 [packages/midi/identity.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/midi/identity.ts)，CLI 的 `system-prompt.ts` 直接导入；`buildTurnSystemPrompt()` 仍在身份之后附加当前模型 ID 和 Pi/Orca 说明。
- [packages/midi/plugin.json](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/midi/plugin.json) 声明 `rill.midi`，依赖 `pi.docs`、`pi.preferences`、`pi.coding`。`server.ts` 通过 `Preferences` 注册可空的 `SessionId` 偏好 `primary`；`web.tsx` 在 composer controls 添加星标、在侧栏 header 添加 Midi Rill 标志和 `Main chat` 链接，并在 Coordinator 注册时加入 Coordinator/Activity 入口；`worker.ts` 包装 `identity` 区段并添加 `rill_model` 区段；`prompt.ts` 的 `renderIdentity()` 替换 Roam 静态平台介绍，保留动态后缀且幂等。
- `midi-plugin.ts` 的 `deployMidi()` 把插件源码和生成的 logo 暂存到 `~/.rill/roam/plugins/rill-midi/`，写入 `.rill-plugin` 标记；目标目录没有该标记时拒绝替换。`rill midi rill install|update` 查询服务状态、部署并调用 Roam 原生 `apply`，`rill midi rill on|off` 转发为原生插件开关。其他插件由 `rill midi plugin` 转发给 Pi Roam 原生管理器。

### 终端同期改动

- `rill chat --allow-all` 在 `main()` 中把 `commands` 设为 `"host"` 并同时启用写入。`packages/tools/src/bash.ts` 引入 `BashCommands = readonly string[] | "host"`：默认模式保留精确命令匹配和只读 Bubblewrap；宿主机模式通过 `createLocalBashOperations({ shellPath: "/bin/bash" })` 从工作区描述符对应目录启动命令，继承 `process.env`，不限制宿主机路径和网络。两种模式仍共享内存尾部截断、30 秒默认 / 60 秒最大超时和取消终止。`permissionSummary()` 与页脚显示 `Host Bash`。该授权只属于当前聊天进程，不随会话保存或恢复。
- `/copy` 在 `chat-view.ts` 的 `copyLastReply()` 中查找当前会话最后一条 `role === "assistant"`、`stopReason === "stop"` 且正文非空的回复，经 `safe()` 脱敏后交给 Pi 的 `copyToClipboard()`；不包含思考、工具输出或未完成回复，不改变会话。
- `resources.ts` 在 `RILL_SKILLS_DIRS` 之后、`~/.agents/skills` 之前加入 `~/.rill/skills` 用户 Skill 作用域；测试覆盖同名优先级、无项目会话和符号链接拒绝。

## 验证记录

初始接入验收记录在源码仓库 [docs/evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/docs/evaluation.md#midi-rill-installation)，分为真实环境与脚本化证据：

- **安装与服务**：在 Contabo 安装 `@earendil-works/pi-roam` 1.12.0（Node 26.15.1），实查版本和九个路径，显示 stopped；在只读挂载的官方前缀和合成 HOME 中，用 `strace` 跟踪后台与前台启动、重启、停止，确认只绑定 IPv4 loopback，登录后角色为 Owner；未访问 `~/.pi`、项目 `.pi` 或终端数据库。
- **原生模型会话**：通过原生 Web UI 使用 OpenCode Go `DeepSeek V4.1 Flash` 在同一无项目会话进行三轮对话、一次只读文件工具调用和重启恢复，两组会话均保留事实和 token 用量；记录每个回合的输入、输出、缓存和耗时。
- **身份与主对话**：真实模型回复用一句话介绍 Rill、给出日常例子并在被测时报告 `deepseek-v4.1-flash` 等模型 ID；26 个聊天请求只有一个 Rill 身份、无 “You are Pi”，没有凭据模式；星标选择、切换、插件禁用/启用、重装 Apply 和压缩上下文均通过，最终重启后五个 worker ID 与主对话链接保持。
- **发现策略与隔离**：19 文件适配在不同步的合成项目、Skills、MCP 和诱饵目录上两次应用并重启；脚本化模型和真实模型都读取了批准的 `AGENTS.md`、按需 Skill 正文和引用、`notes.txt`，调用原生 Settings MCP 的合成工具，`AGENTS.md` 修改后系统提示词更新；完整进程树跟踪（脚本化 439 个、真实模型 249 个 trace 文件）没有 `.pi` 或 `.config/pi` 路径、没有硬链接或符号链接目标读取、没有项目 `.git` 访问和 `.pi` watch 目标，诱饵 MCP 程序未运行，既有终端记录和诱饵文件保持字节一致。
- **生产切换**：在独立的 `/root/.local/share/rill-midi-patched` 暂存适配副本后启动既有 profile，验证服务、store 的 `integrity_check`、三条会话、provider 设置、`rill.midi.primary`、主对话星标、模型和插件；主机重启后再次启动并核对。生产切换没有做 `strace`，完整跟踪证据来自隔离 profile。

本次文档更新在干净源码基线 `520fdbf` 上运行了完整离线 `npm test`：174 个测试全部通过（0 失败、0 跳过），其中 33 个是 Midi 测试；文档仓库的 `npm run typecheck` 和生产构建也已通过。后续步骤 2.1–2.4 的验收分别记录在 [Coordinator 插件、协作与 Activity 日志](./coordinator-plugin.md) 和[原生插件、环境与版本无关适配日志](./midi-native-plugins-and-adaptation.md)；文档更新没有发起付费模型请求，也没有重新运行源码记录中的实时验收。

## 局限与未验证部分

- 没有高于 1.12.0 的真实官方 Pi Roam 发布；跨版本迁移和数据库 schema 升级只由合成 fixture 覆盖，生产服务没有执行回滚或破坏性故障注入。
- Windows PowerShell / Termux SSH 转发、公网域名浏览器登录、PWA 安装和其他设备访问未在本轮验收中覆盖；`login --link` 的链接只有效一次、十分钟过期，且拒绝输出重定向。
- 发现策略不是 OS 沙箱：MCP 程序、工具、Shell 命令和第三方插件仍以服务账号权限执行；适配规则只覆盖本地 Node 执行环境和 1.12.0 的生成 bundle，远程环境未支持排除参数。
- 文件夹路径补全会对兄弟项目或祖先目录做只读元数据检查，不列出或读取其文件；系统路径检查 `/etc/pi`、`/etc/passwd`、`/etc/group` 仍存在。
- `--allow-all` 只在 tmux 集成测试中验证了宿主机网络访问和恢复后不继承授权；它继承运行时环境中的非密钥变量，不能阻止命令读取其他文件中的凭据。
- Automation、外部编码代理、远程机器、浏览器/Computer Use、个人记忆和跨界面交接仍是路线后续步骤。

## 留下来的经验

1. **私有 profile 必须从路径到条目一起检查。** 只检查 `--dir` 不能阻止 Roam 跟随符号链接或配置链接；启动器需要核对官方可执行文件真实路径、`paths --json` 的全部结果、子进程 HOME/XDG、兄弟 vault 目录和整棵 profile 树的链接/硬链接/`.pi` 条目，并对原生插件布局只放行明确验证的链接。
2. **发现隔离要发生在路径构造之前。** 上游在开关生效前就扫描固定 Pi 路径，过滤结果已经太晚；`PI_ROAM_DISCOVERY` 因此必须在任何 `stat`、读取、watch 或预热前解析并失败关闭，还要让目录读取和路径补全覆盖相同的排除规则。
3. **共享身份不等于共享运行时。** 把身份文本放进一个源文件供 CLI 和 Midi 插件导入，可以保证产品称呼和边界一致；但会话、任务、provider 和授权仍由各自宿主拥有，跨界面交接必须显式设计。
4. **UI 扩展点比替换界面稳定。** 插件只贡献偏好、worker section、侧栏区块和 composer 控件，就能提供主对话、Coordinator 入口和 Activity；不复制会话模型，也不依赖整页替换。
5. **宿主机 Bash 是一次显式的信任升级。** `--allow-all` 让命令绕过工作区描述符和 Bubblewrap，必须同时体现在启动参数、状态显示、工具描述、测试和警告中，并且永不从保存会话恢复。

继续阅读：[交互式 Midi Rill](../walkthrough/midi-rill.md)、[Pi Roam 参考](../references/pi-roam.md)、[Coordinator 插件、协作与 Activity 日志](./coordinator-plugin.md)、[原生插件、环境与版本无关适配日志](./midi-native-plugins-and-adaptation.md)、[权限与升级日志](./cli-permissions-and-upgrades.md) 和[系统架构](../architecture/overview.md)。
