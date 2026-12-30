---
title: Pi Roam 与 Rill 的接入边界
---

源码基线：[`db6cd0b`](https://github.com/carterwayneskhizeine/rill-agent/tree/db6cd0b8c28d521d7761db4a63a742418479c605)。

Pi Roam 是 [earendil-works/pi](https://github.com/earendil-works/pi/tree/d5c6ac060b2949b62a0ff274da7e27fb10ed0cbb/apps/roam) 里的自托管个人助手应用，npm 包为 `@earendil-works/pi-roam`。Rill 将它作为 Midi Rill 的产品宿主：Roam 负责 Web 界面、服务端、会话 worker、Chord 传输、插件和原生模型/Secret 管理；Rill 负责启动器、自己的私有 profile、经审计的发现策略补丁，以及一个 Rill 插件。本页记录阅读到的版本、实际使用的公开接口和两者边界，不复制完整的工程规格。操作说明见[交互式 Midi Rill](../walkthrough/midi-rill.md)，原项目调研笔记在 [rill-agent/docs/reference/pi-roam](https://github.com/carterwayneskhizeine/rill-agent/tree/db6cd0b8c28d521d7761db4a63a742418479c605/docs/reference/pi-roam)。

## 阅读版本与来源

源码仓库记录的核对版本：

| 来源 | 核对提交或版本 |
|---|---|
| Pi monorepo `apps/roam` | [`d5c6ac0`](https://github.com/earendil-works/pi/tree/d5c6ac060b2949b62a0ff274da7e27fb10ed0cbb/apps/roam)；发布标签 [`v1.12.0`](https://github.com/earendil-works/pi/tree/v1.12.0/apps/roam)（`145f6b3`） |
| npm 包 | `@earendil-works/pi-roam` 1.12.0；2026-12-29 在 Contabo 用 Node 26.15.1 安装并记录实际可执行文件 |
| 身份扩展参考 [Ultimate](https://github.com/HazAT/ultimate/tree/389b531d5b59ebe3cba911c169be2e90cc767cc9) | `389b531`；只阅读，没有作为依赖 |
| Roam 插件与扩展 | [Coordinator](https://github.com/badlogic/pi-roam-coordinator)、[Automation](https://github.com/badlogic/pi-roam-automation)、[Browser](https://github.com/badlogic/pi-roam-browser)、[Computer Use](https://github.com/badlogic/pi-roam-computer-use)、[Projects](https://github.com/benvinegar/pi-roam-projects)、[Approvals](https://github.com/badlogic/pi-roam-approvals)、[Gondolin](https://github.com/badlogic/pi-roam-gondolin) 均为源码阅读清单，未随 Rill 安装 |

Roam 官方站点把当前版本标为 alpha。Rill 的具体接入始终以 [patches/pi-roam/1.12.0](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/patches/pi-roam/1.12.0/README.md) 锁定的 1.12.0 为准，并保留升级前重新评审补丁的步骤。

## Roam 提供的机制

- **服务端与 Web UI**：`pi-roam` 命令提供 `start`、`server`、`status`、`stop`、`restart`、`login --link`、`paths`、`plugin` 和 `apply` 等生命周期操作。浏览器通过 Chord 接收会话和任务更新；登录使用的是原生 owner 链接，Roam 负责身份、会话和权限。
- **会话与运行时**：服务端把 provider 和会话元数据写入 `server/store.sqlite`，每个会话 worker 使用独立的 `workers/<session>/store.sqlite` 保存 Chord 与 Pi Durable 对话条目，包括工具结果。模型目录、供应商设置、encrypted Secrets 和服务监控都由 Roam 管理。
- **插件宿主**：Roam 的 `v1` API 把服务端、worker 和 Web UI 分在不同 facet。Rill 实际使用：
  - `@earendil-works/pi-roam/v1` 的 `plugin()`、`defineFacet()`、`SessionId` 和 `nul()`；
  - `v1/server/preferences` 的 `Preferences` 注册一个偏好；
  - `v1/worker` 的 `defineExtension`、`section`、`wrapSection`，以及 `v1/worker/harness` 的 `HarnessPlugins`；
  - `v1/web` 的 `useAction`、`useLinks`、`ErrorLine`、`v1/web/preferences` 的 `usePreference`、`v1/web/coding` 的 `CodingRailSections`、`v1/web/transcript` 的 `composerPart`；
  - UI 组件来自 `@earendil-works/elanor-react`。
- **原生发现与工具**：Roam 拥有项目指令解析、Skill frontmatter 与渐进披露、文件工具、设置向导、原生 Settings MCP 客户端和会话压缩。Rill 不重写这些机制，只在 1.12.0 的补丁边界上限制它们的发现根和文件列表元数据。

## Rill 添加的部分

| Rill 代码 | 职责 | 与 Roam 的边界 |
|---|---|---|
| [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/rill) 与 [midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi.ts) | 选择独立安装的 `pi-roam`，解析 owner 的真实 HOME，传入 `--dir ~/.rill/roam`，核对 `paths --json`，构造净环境、私有 HOME、XDG 目录和 `PI_ROAM_DISCOVERY` | 不改写 Roam 的会话、任务或 provider 记录；不把终端运行的授权和密钥转给 Roam |
| [midi-patch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi-patch.ts) 与 [patches/pi-roam](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/patches/pi-roam/1.12.0/README.md) | 把官方包复制成暂存副本并应用经哈希评审的下游补丁；补丁新增 `PI_ROAM_DISCOVERY`，在访问文件系统前替换固定发现根并加入 `.pi` 排除 | 官方 npm 安装保持只读；无策略时上游行为不变；每次生命周期命令校验暂存副本 |
| [midi-plugin.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/cli/src/midi-plugin.ts) 与 [packages/midi](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/packages/midi) | 部署一个使用 v1 契约的插件：共享身份文本、当前模型区段、`primary` 会话偏好、Web 星标和侧栏 `Main chat` 链接 | 不创建会话、不复制消息、不授予权限；只通过公开的偏好、worker section 和 UI slot 扩展 |

[Rill 架构](../architecture/overview.md)记录这些部分和终端运行时如何并存。跨界面共享知识、任务交接、Roam Coordinator/Automation 集成和个人记忆在源码路线中是后续步骤，不属于当前已经实现的接口。

## 为什么需要下游补丁

Roam 1.12.0 没有公开设置或插件钩子能替换所有固定发现根：它在打开设置开关前就构造 `~/.config/pi`、工作目录和祖先、`<folder>/.pi` 与祖先 `.git` 链，文件选择器还会在隐藏名过滤前读取目录项元数据。Rill 的约束更窄：

- 项目指令只读当前工作目录的 `AGENTS.md`，缺失时才读 `CLAUDE.md`，不读父目录；
- Skills 只来自项目 `.agents/skills`、`RILL_SKILLS_DIRS`、`~/.rill/skills` 和 `~/.agents/skills`，只接受目录形式并拒绝链接；
- 不监视或读取模板根，不读取机器级和项目级 MCP 配置文件；原生 Settings 添加的 MCP 服务器仍照常工作；
- `.pi` 在读取元数据前被排除。

补丁 README 把 manifest、19 个文件、精确策略 schema、应用步骤和维护条件放在一起；[项目访问策略](https://github.com/carterwayneskhizeine/rill-agent/blob/db6cd0b8c28d521d7761db4a63a742418479c605/docs/reference/pi-roam/project-access.md) 说明 Rill 实际加载的内容和不能保护的内容。升级 Roam 时应先安装新官方版本到独立前缀、新增对应版本的补丁目录并重新验证；版本或哈希不匹配会阻止启动，而不是悄悄运行未完整应用的副本。

## 边界与未验证内容

- 发现策略不是操作系统沙箱。配置的 MCP 程序、模型请求的 Shell 命令和原生工具仍以服务账号权限执行；它限制的是 Pi 的发现、提示词来源和文件列表元数据。
- 补丁只覆盖本地 Node `ExecutionEnv` 以及 1.12.0 内联该实现的 `dist/main.js`、`dist/worker.js`；远程 `ExecutionEnv` 和 Pi Env 守护进程尚未支持排除参数。
- 文件夹路径补全可能对兄弟项目或祖先目录的元数据做 `statx`，但不会列出或读取其指令和 `.pi`；系统检查 `/etc/pi`、`/etc/passwd`、`/etc/group` 仍是只读查询。
- Roam 的公开插件 API 会随上游版本变化；`prompt.ts` 用标记切分静态介绍和动态后缀，并依靠测试锁定“重复渲染不叠加身份”。改变 Roam 版本前要重新检查这一文本边界。
- 截至源码基线，Roam 侧的独立升级/回滚演练、Coordinator、Automation、外部编码代理、远程机器、浏览器/Computer Use 集成和跨界面连续性尚未完成；这些是路线计划，不是当前功能。

继续阅读：[交互式 Midi Rill](../walkthrough/midi-rill.md)、[系统架构](../architecture/overview.md)、[earendil-works 与 Pi 包](./earendil-works.md) 和 [Roam 接入日志](../journal/roam-adoption.md)。
