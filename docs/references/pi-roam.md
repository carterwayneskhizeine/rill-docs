---
title: Pi Roam 与 Rill 的接入边界
---

源码基线：[`520fdbf`](https://github.com/carterwayneskhizeine/rill-agent/tree/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0)。

Pi Roam 是 [earendil-works/pi](https://github.com/earendil-works/pi/tree/d5c6ac060b2949b62a0ff274da7e27fb10ed0cbb/apps/roam) 里的自托管个人助手应用，npm 包为 `@earendil-works/pi-roam`。Rill 将它作为 Midi Rill 的产品宿主：Roam 负责 Web 界面、服务端、会话 worker、Chord 传输、插件和原生模型/Secret 管理；Rill 负责启动器、自己的私有 profile、经审计的版本无关适配规则、一个随仓库分发的 Rill 插件，以及原生插件和升级的事务、备份与校验。本页记录阅读到的版本、实际使用的公开接口和两者边界，不复制完整的工程规格。操作说明见[交互式 Midi Rill](../walkthrough/midi-rill.md)，原项目调研笔记在 [rill-agent/docs/reference/pi-roam](https://github.com/carterwayneskhizeine/rill-agent/tree/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/docs/reference/pi-roam)。

## 阅读版本与来源

源码仓库记录的核对版本：

| 来源 | 核对提交或版本 |
|---|---|
| Pi monorepo `apps/roam` | [`d5c6ac0`](https://github.com/earendil-works/pi/tree/d5c6ac060b2949b62a0ff274da7e27fb10ed0cbb/apps/roam)；发布标签 [`v1.12.0`](https://github.com/earendil-works/pi/tree/v1.12.0/apps/roam)（`145f6b3`） |
| npm 包 | `@earendil-works/pi-roam` 1.12.0；2026-12-29 在 Contabo 用 Node 26.15.1 安装并记录实际可执行文件 |
| 身份扩展参考 [Ultimate](https://github.com/HazAT/ultimate/tree/389b531d5b59ebe3cba911c169be2e90cc767cc9) | `389b531`；只阅读，没有作为依赖 |
| Roam 插件与扩展 | [Coordinator](https://github.com/badlogic/pi-roam-coordinator) 通过 Roam 原生插件源安装和维护（0.2.0，提交 `88d1c89`），主对话和 Activity 已接入；[Automation](https://github.com/badlogic/pi-roam-automation)、[Browser](https://github.com/badlogic/pi-roam-browser)、[Computer Use](https://github.com/badlogic/pi-roam-computer-use)、[Projects](https://github.com/benvinegar/pi-roam-projects)、[Approvals](https://github.com/badlogic/pi-roam-approvals)、[Gondolin](https://github.com/badlogic/pi-roam-gondolin) 仍是源码阅读清单，未随 Rill 安装 |

Roam 官方站点把当前版本标为 alpha。Rill 的具体接入以版本无关的 [adaptation 规则集](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/patches/pi-roam/adaptation/README.md) 应用到当前核对版本，并保留升级前重新评审规则和候选的步骤。

## Roam 提供的机制

- **服务端与 Web UI**：`pi-roam` 命令提供 `start`、`server`、`status`、`stop`、`restart`、`login --link`、`paths`、`plugin` 和 `apply` 等生命周期操作。浏览器通过 Chord 接收会话和任务更新；登录使用的是原生 owner 链接，Roam 负责身份、会话和权限。
- **原生插件源**：`plugin install <source>` 接受 Git、npm、本地目录和多插件仓库；Roam 把远程源拉取到 profile 的 `plugin-copies/<copy>/package`，写入 `.pi-roam-copy` 和 `copy.json`，并在 `plugin-sources/` 下创建直接子符号链接；本地目录源直接链接。`plugin remove`、`plugin on|off`、`plugin list --json`、`plugin sources --json` 和 `check-updates` 由 Roam 自己维护状态，原生 Web Plugins 页面共享这些记录。Rill 只转发命令、约束 profile 布局并持有操作锁。
- **会话与运行时**：服务端把 provider 和会话元数据写入 `server/store.sqlite`，每个会话 worker 使用独立的 `workers/<session>/store.sqlite` 保存 Chord 与 Pi Durable 对话条目，包括工具结果。模型目录、供应商设置、encrypted Secrets 和服务监控都由 Roam 管理。
- **插件宿主**：Roam 的 `v1` API 把服务端、worker 和 Web UI 分在不同 facet。Rill 实际使用：
  - `@earendil-works/pi-roam/v1` 的 `plugin()`、`defineFacet()`、`SessionId`、`nul()`、`PI_WORKSPACE`、`RequestInbox`、`RolePlaces`、`sessionOf`、`uuidv7` 等公开导出；
  - `v1/server/preferences` 的 `Preferences` 注册一个偏好；
  - `v1/worker` 的 `defineExtension`、`section`、`wrapSection`，以及 `v1/worker/harness` 的 `HarnessPlugins`；
  - `v1/sessions` 的 `AgentConversation`、`ROOT_MAIN`、`SessionWorkspace`；
  - `v1/web` 的 `Apps`、`appView`、`homePath`、`useAction`、`useHeld`、`useLinkHref`、`useLinks`、`useRegistry`、`useWorkspace`、`ErrorLine`、`PageConnection`、`RequestCard`，`v1/web/preferences` 的 `usePreference`，`v1/web/coding` 的 `CodingRailSections`，以及 `v1/web/transcript` 的 `composerPart`；
  - UI 组件来自 `@earendil-works/elanor-react`。
- **原生发现与工具**：Roam 拥有项目指令解析、Skill frontmatter 与渐进披露、文件工具、设置向导、原生 Settings MCP 客户端和会话压缩。Rill 不重写这些机制，只在适配规则边界上限制它们的发现根和文件列表元数据。

## Rill 添加的部分

| Rill 代码 | 职责 | 与 Roam 的边界 |
|---|---|---|
| [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/rill) 与 [midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi.ts) | 选择独立安装的 `pi-roam`，解析 owner 的真实 HOME，传入 `--dir ~/.rill/roam`，核对 `paths --json`，继承用户环境并构造私有 HOME、XDG 目录和 `PI_ROAM_DISCOVERY`；转发原生插件命令和独立升级命令 | 不改写 Roam 的会话、任务或 provider 记录；不把终端运行的授权和 provider 密钥转给 Roam；只替换自己拥有的路径和 Pi 控制变量 |
| [midi-profile.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-profile.ts) | 私有目录与树校验、原生插件布局例外、保留原生字段的 `pi.json` 校验、受支持的 Skill 根、`midiPolicy()`、继承环境构造和私有 Tavily 配置适配 | 只构造 Roam 自己的 profile 和发现策略，不读取 `~/.pi`，不打印环境值，不复制整个 Tavily 配置 |
| [midi-patch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-patch.ts) 与 [patches/pi-roam/adaptation](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/patches/pi-roam/adaptation/README.md) | 把官方包复制成暂存副本并应用版本无关规则；规则包含精确替换、上下文 diff 和新增策略模块，新增 `PI_ROAM_DISCOVERY`，在访问文件系统前替换固定发现根并加入 `.pi` 排除 | 官方 npm 安装保持只读；无策略时上游行为不变；每次生命周期命令校验布局、marker、文件哈希和规则集哈希 |
| [midi-compat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-compat.ts)、[midi-backup.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-backup.ts)、[midi-upgrade.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-upgrade.ts) | 在 `~/.rill/midi-upgrade` 独立暂存候选，检查 Node/导出/`rill.midi`/已安装插件源/适配规则并演练；备份停止后的 profile、Skills、vault key、原生插件源/副本/开关和两套程序；带锁切换、systemd 用户 unit 控制、失败恢复和显式回滚 | 不改写官方 npm 前缀，不把旧文件覆盖到新版本，不直接编辑 profile SQLite；插件仍由 Roam 自己安装和开关；不会撤销外部副作用 |
| [midi-managed.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-managed.ts)、[midi-plugin-lifecycle.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-plugin-lifecycle.ts) | 读取原生源链接和包内 `plugin.json`，区分内部副本与外部目录，迁移旧注册表；转发原生插件命令和 `apply`，持有操作锁并按需重启 | 不维护第二套插件允许列表、目录或数据库；不 fork 插件，不增加第二套 worker/任务存储，不把 CLI 权限模式转给 Roam |
| [midi-plugin.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-plugin.ts) 与 [packages/midi](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/midi) | 部署一个使用 v1 契约的插件：共享身份文本、当前模型区段、`primary` 会话偏好、Web 星标、侧栏 `Main chat`、Coordinator 和 Activity 入口；Activity 只读公开投影 | 不创建会话、不复制消息、不授予权限、不保存验证记录；只通过公开的偏好、worker section、UI slot 和公开查询接口扩展 |

[Rill 架构](../architecture/overview.md)记录这些部分和终端运行时如何并存。Coordinator 的安装、主对话入口、真实模型协作和 Activity 已实现，源码研究见[Pi Roam Coordinator 源码研究](./pi-roam-coordinator.md)；跨界面共享知识、任务交接、Automation 集成和个人记忆在源码路线中是后续步骤，不属于当前已经实现的接口。

## 为什么需要下游适配规则

Roam 1.12.0 没有公开设置或插件钩子能替换所有固定发现根：它在打开设置开关前就构造 `~/.config/pi`、工作目录和祖先、`<folder>/.pi` 与祖先 `.git` 链，文件选择器还会在隐藏名过滤前读取目录项元数据。Rill 的约束更窄：

- 项目指令只读当前工作目录的 `AGENTS.md`，缺失时才读 `CLAUDE.md`，不读父目录；
- Skills 只来自项目 `.agents/skills`、`RILL_SKILLS_DIRS`、`~/.rill/skills` 和 `~/.agents/skills`，只接受目录形式并拒绝链接；
- 不监视或读取模板根，不读取机器级和项目级 MCP 配置文件；原生 Settings 添加的 MCP 服务器仍照常工作；
- `.pi` 在读取元数据前被排除。

适配 README 把单一 `rules.json`、19 个路径、精确策略 schema、应用步骤和维护条件放在一起；[项目访问策略](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/docs/reference/pi-roam/project-access.md) 说明 Rill 实际加载的内容和不能保护的内容。升级 Roam 不需要把旧文件覆盖到新版本：`rill midi upgrade --check` 把规则应用到候选副本，精确上下文或替换不匹配会作为 adaptation 问题阻止切换；不保留按发布版本锁定的补丁目录。具体的目录布局、备份范围、失败恢复和回滚流程见[独立升级与恢复](../walkthrough/midi-rill.md#5-独立升级与恢复)。

## 边界与未验证内容

- 发现策略不是操作系统沙箱。配置的 MCP 程序、模型请求的 Shell 命令、原生工具和第三方插件仍以服务账号权限执行，并能读取进程环境；它限制的是 Pi 的发现、提示词来源和文件列表元数据。
- 适配规则只覆盖本地 Node `ExecutionEnv` 以及 1.12.0 内联该实现的 `dist/main.js`、`dist/worker.js`；远程 `ExecutionEnv` 和 Pi Env 守护进程尚未支持排除参数。
- 文件夹路径补全可能对兄弟项目或祖先目录的元数据做 `statx`，但不会列出或读取其指令和 `.pi`；系统检查 `/etc/pi`、`/etc/passwd`、`/etc/group` 仍是只读查询。
- Roam 的公开插件 API 会随上游版本变化；`prompt.ts` 用标记切分静态介绍和动态后缀，并依靠测试锁定“重复渲染不叠加身份”。改变 Roam 版本前要重新检查这一文本边界。
- 升级与回滚已在一次性 HOME、合成数据、真实 npm 1.12.0 和隔离 systemd unit 上完成步骤 1.6/2.4 验收；生产服务已通过升级路径部署版本无关适配，但没有更高官方发布、跨版本生产迁移、生产回滚或破坏性故障注入。Coordinator 已通过原生插件源安装、真实模型线程协作、pending 报告恢复和 Activity 验收；没有真实更新的已发布版本或跨版本迁移。Automation、外部编码代理、远程机器、浏览器/Computer Use 集成和跨界面连续性仍属于路线后续步骤，不是当前功能。

继续阅读：[交互式 Midi Rill](../walkthrough/midi-rill.md)、[Pi Roam Coordinator 源码研究](./pi-roam-coordinator.md)、[系统架构](../architecture/overview.md)、[earendil-works 与 Pi 包](./earendil-works.md)、[Roam 接入日志](../journal/roam-adoption.md)、[权限与升级日志](../journal/cli-permissions-and-upgrades.md)、[Coordinator 插件、协作与 Activity 日志](../journal/coordinator-plugin.md) 和[原生插件、环境与版本无关适配日志](../journal/midi-native-plugins-and-adaptation.md)。
