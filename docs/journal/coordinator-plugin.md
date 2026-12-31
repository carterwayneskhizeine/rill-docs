---
title: Midi Rill Coordinator 插件、协作与 Activity
---

源码基线：[`520fdbf`](https://github.com/carterwayneskhizeine/rill-agent/tree/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0)。

Coordinator 没有被 fork 或移植进终端运行时，而是作为普通 Roam 插件运行：Roam 的原生插件源管理器负责拉取、复制、链接和开关，Coordinator 自己拥有工作区、线程、会话、报告和存储；Rill 只提供主对话与 Activity 入口，并把原生插件纳入 profile 校验、备份和升级兼容检查。实现见[交互式 Midi Rill](../walkthrough/midi-rill.md#4-roam-插件rill-身份插件原生管理与-coordinator)、[Pi Roam Coordinator 源码研究](../references/pi-roam-coordinator.md)、[系统架构](../architecture/overview.md#midi-rill-与-pi-roam-边界) 和[如何验证当前实现](../engineering/testing.md#4-midi-rill-测试)。

## 实现

### 原生安装与 profile 布局

- Coordinator 的源码属于 [badlogic/pi-roam-coordinator](https://github.com/badlogic/pi-roam-coordinator)，本轮核对 0.2.0 提交 `88d1c893d393c38d6edfe4a3d3b209a8fb2a1213`。它通过普通原生插件源安装，例如 `./rill midi plugin install git:github.com/badlogic/pi-roam-coordinator --yes`；安装、更新、移除和开关都由 Roam 自己处理，Rill 不维护 Coordinator 专用允许列表或注册表。
- Roam 把远程源写入 `~/.rill/roam/plugin-copies/<copy>/package`，并创建 `plugin-sources/<link-name>` 直接子符号链接。`checkTree()` 接受这种原生布局：源链接可以指向内部副本或外部本地插件目录，副本目录可以包含包管理器链接；其他位置仍拒绝符号链接、硬链接和 `.pi` 条目。
- 旧 profile 中的 `.rill-managed-plugins.json` 只有在原生源链接都存在时才改名为 `.rill-managed-plugins.migrated.json`；Coordinator 的源、版本、开关、副本、数据库和 Activity 数据保持原样。原生源链接和 Roam 的插件状态才是权威记录。
- `readInstalledPluginSources()` 通过直接子链接和包内 `plugin.json` 识别已安装源，供升级、兼容检查和备份使用，不读取或编辑 Roam 私有 SQLite 表。

### 主对话入口与 Activity

- [packages/midi/coordinator.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/midi/coordinator.ts) 定义 `badlogic.coordinator.app`、工作区种类和报告种类；`coordinatorInstalled()` 与 `coordinatorHref()` 只通过 Roam 公开的 app registry 判断入口是否存在。未安装或关闭 Coordinator 时入口消失，不改变已保存数据。
- [packages/midi/web.tsx](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/midi/web.tsx) 在 Coordinator 注册时于侧栏加入 `Coordinator` 和 `Activity` 链接，并在被星标的主对话 composer 中加入 Coordinator 按钮。主对话和 Coordinator 会话是两个独立 Roam 会话；报告只进入 Coordinator 会话，主对话不订阅线程报告。
- [packages/midi/activity.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/midi/activity.ts) 把公开的会话摘要、待处理请求和 Coordinator 报告条目映射为状态标签。顺序为等待回答、运行中、停止、失败、不确定、报告待处理、未验证完成和空闲；报告解析接受直接 payload 与 Roam 渲染后的 `drawn` 包装，并保留每个线程的最新报告。
- [packages/midi/activity-view.tsx](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/midi/activity-view.tsx) 注册 `rill.midi` 的 Activity 应用，读取 `RolePlaces`、`SessionWorkspace`、工作区摘要、`RequestInbox` 和 `AgentConversation`；行内复用原生 `RequestCard`，`Guide` 以 `whenBusy: "followUp"` 向 worker 追加输入，`Stop` 调用公开的会话 abort。报告中的 Roam document、widget 或 board 渲染为链接，点击后在原生 Coordinator 应用打开。
- Activity 的每个状态都带 `verified: false`，从不把 worker 报告当作验证结果；页面不保存状态、不读 Coordinator 私有表、不发起模型请求。工作区目标、Context、Resolve/Reopen 和折叠的已解决历史留在 Coordinator 原生页面。
- `midi-activity.test.ts` 和 `midi-coordinator.test.ts` 分别覆盖状态映射、排序、报告解析、公开接口与插件打包，以及 Coordinator 入口的注册门控和源码打包。

## 验证记录

本次文档更新在干净源码提交 `520fdbf64183e6a0382ee8b5dcc4b6876e064ea0` 上运行了完整离线 `npm test`：174 个测试全部通过（0 失败、0 跳过），其中 33 个 Midi 测试全部通过（真实结果见[如何验证当前实现](../engineering/testing.md#4-midi-rill-测试)）；文档仓库的 `npm run typecheck` 和生产构建也已通过。源码仓库 [docs/evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/docs/evaluation.md) 记录了以下一次性环境验收，均未使用生产 profile 或生产服务。

### 步骤 2.1：插件生命周期

2026-12-30 在一次性 HOME `/tmp/rill-step21-exp2`、独立 loopback 端口 `43622`、合成数据和真实 npm 1.12.0（Node 26.15.1）上：

- **安装与加载**：通过原生固定提交安装 Coordinator，`plugin list` 显示 `badlogic.coordinator` 和 `rill.midi` 均为 on 且 `loaded`，profile 中存在原生副本和直接子符号链接；原生 Web 入口创建 Coordinator 工作区和会话，没有配置 provider 或启动 worker。
- **独立开关与重启**：关闭和启用 Coordinator 只改变它的原生开关，`rill.midi` 保持加载；开关、工作区标题和对话在重启后保留。
- **备份与恢复**：备份保存内部相对源链接、副本和 SQLite 快照；恢复后在目标 profile 重建链接并通过校验，工作区和开关保留。篡改链接、逃出或嵌套链接、硬链接、未登记条目和 `.pi` 条目的回归检查均失败关闭。
- **升级检查与合成版本**：安装 Coordinator 后 `upgrade --check` 的插件与演练项包含 Coordinator；真实同版本 `update` 完成原生重装并说明没有跨版本迁移。没有更新的真实 Coordinator 发布，合成 0.2.1 走通切换与恢复，声明不兼容 peer 的合成 0.2.2 在停止或切换前被拒绝。
- **文件访问跟踪**：真实同版本更新的完整进程树 `strace` 没有访问生产 `/root/.pi`、`/root/.config/pi`、`/root/.rill`、`/root/.local/share/rill-midi` 或 `/root/Code/rill-memory` 路径；唯一 `.pi` 访问来自一次性预检自己创建并核对的诱饵文件。

### 步骤 2.2：主对话与 worker 协作

2026-12-30 在一次性 HOME `/tmp/rill-step22`、端口 `43710`、合成项目 `/tmp/rill-step22-project` 和真实模型 `opencode-go/deepseek-v4.1-flash` 上，用 Playwright Chromium 驱动真实 Midi Web UI；provider key 从环境传入表单且未打印。共记录 40 次真实模型请求：

- **入口与会话隔离**：主对话星标和侧栏 `Coordinator` 链接都解析到 `/?app=badlogic.coordinator.app`；Coordinator 创建自己的工作区、Coordinator thing 和独立会话。主对话历史没有 worker 报告或 Alpha/Gamma 文件内容，Coordinator 历史包含全部报告条目。
- **父默认模型**：创建 Coordinator 前在 Global Session defaults 设置模型后，Coordinator 复制到相同 provider/model 和 `thinking: medium`，主对话、Coordinator 和四个 worker 的 agent 行都解析到该模型，没有出现 `no_model`。这验证了预先设置父默认值可避免问题；实际首次派发失败没有复现，文档保留检查已有线程再重试的恢复规则。
- **并行派发与无关对话**：一个 Coordinator 回合调用两次 `start`，得到两个不同线程 ID；Alpha 与 Beta 同时运行。Beta 运行时，人对 Coordinator 发送无关的离线加法消息并得到回答，Beta 继续写文件，说明 Coordinator 会话可在子线程运行时处理其他回合。
- **问题卡、追加与停止**：Alpha 通过 `pi__things__workspace__ask` 提问，真实 Threads 视图渲染原生请求卡；选择答案并提交后 Alpha 恢复并写入预期字节。Coordinator 用 `tell` 向同一 Alpha 会话追加，Alpha 在同一会话和请求记录中写入跟进文件并再次报告；Beta 被 `stop` 后 workspace 摘要为 stopped/aborted，Durable 任务结束为 aborted，Alpha 不受影响。
- **报告、唤醒与 resolve**：Alpha 两次运行分别产生带固定 request ID 的报告条目并唤醒 Coordinator；报告文本与独立读取的文件内容一致。Beta 被停止后没有完成报告。原生 Reopen/Resolve 控件改变笔记状态，线程入口显示已回答问题与跟进记录，关闭再打开浏览器上下文后数据仍在。
- **pending 报告跨归档与重启**：Gamma 在 Coordinator 会话被归档后才完成；报告留在 Coordinator store 的待投递表中。服务停止并在原端口重启后，pending 行和 `archived=1` 都保留且无 worker 运行；恢复会话后，60 秒 sweep 投递报告一次并唤醒 Coordinator，Gamma 的文件副作用没有重复。
- **request ID 重放与 missed 报告**：人为把已投递的 Gamma 报告行重新插入 reports 表模拟发送与删除之间的崩溃窗口，重启后同一 request ID 没有产生第二个条目或第二次模型回答，pending 行被删除，文件修改时间不变。关闭 Coordinator 后让 Delta 完成，运行结束钩子没有到达服务端；重新启用 Coordinator 后 sweep 写入一条 `outcome: "missed"` 报告，Delta 没有第二次模型运行，文件副作用保持一次。

没有配置 approvals 插件或测试工具权限卡；上游 pull request 1 保持打开且未应用；没有强杀 worker，也没有在 worker 运行中重启服务。

### 步骤 2.3：Activity

2026-12-30 在一次性 HOME `/tmp/rill-step23`、端口 `43810`、合成项目和脚本化模型 provider 上，用 Playwright Chromium 驱动真实 Web UI；没有使用真实模型或 token：

- **报告不等于验证**：一个线程的报告文本声称 `REPORT-OK`，独立读取文件只有 `REPORT`；Activity 显示 **Complete — reported, not verified**，没有标记 verified。
- **等待与回答**：有待回答问题的线程显示 **Waiting for you** 和原生请求卡；回答后卡片消失且没有重复创建，状态转为未验证完成并显示报告文本。
- **运行、停止与 Guide**：运行中的线程显示 **In progress**；从 Activity 点击 Stop 并确认后，公开会话 abort 生效，状态变为 **Stopped**，目标文件不存在。打开 Guide 发送追加文本后，worker 继续回答，但没有新报告到达 Coordinator，状态显示 **Report pending or missing**。
- **失败与 missed**：合成模型 400 失败显示 **Failed — outcome uncertain**；通过原生插件 off/on 丢失 run-end 钩子的线程显示 **Outcome uncertain** 和 `missed` 报告，都没有被呈现为完成。
- **归档期间的 pending 报告**：Coordinator 会话归档后 worker 完成并写文件；Activity 显示 pending 状态而非完成。服务停止重启后状态保留且没有重复报告；在原生菜单恢复 Coordinator 会话后报告投递一次，Activity 转为未验证完成，文件 mtime 未改变。
- **交付物链接与重载**：线程中创建的 Roam document 在 Activity 渲染为 Document 链接，点击后在原生 Coordinator 应用打开。重载 Activity 页面前后脚本 provider 的请求日志行数不变，确认页面没有产生模型请求。
- **窄屏与已解决历史**：390×844 视口下 Activity 没有水平溢出；原生 Coordinator 窄屏仍显示 Chat、Threads、Context 标签。原生已解决分组和报告在重启后保留；Activity 继续显示已解决线程，因为 resolved 标志不在公开接口中。

## 留下的经验

1. **Coordinator 的数据和生命周期归 Roam 所有。** Rill 只转发原生插件命令并读取公开接口；不 fork、不写私有表，才能让 Coordinator 的升级、会话和报告恢复保持在自己的机制内。
2. **主对话只是入口，不是报告接收者。** 星标偏好只改变链接和 UI，不移动会话或订阅报告；worker 报告进入 Coordinator 会话，主对话可以独立工作。
3. **模型默认值必须在创建 Coordinator 前设置。** Coordinator 复制父工作区默认值，而 make 表单没有模型字段；先设置 Global Session defaults 能避免首次派发 `no_model`，出错后应先检查已创建线程。
4. **报告、missed 和文件内容要分别判断。** 报告是 worker 的陈述，`missed` 只说明 Coordinator 没看到运行结束，文件副作用要独立读取；Activity 因此永远不显示 verified。
5. **pending 报告和 request ID 是恢复边界。** 归档接收者时报告留在待投递表，重启后保留，恢复后只投递一次；固定 request ID 让重放不会重复写入条目或再次唤醒模型。
6. **原生请求卡不是权限系统。** 当前 Coordinator 对请求卡统一处理，approvals 和上游 pull request 1 都不在 Rill 中；线程仍以 Roam 服务账号、会话默认和工具集运行，不继承终端权限模式或沙箱。

## 局限与未验证部分

- 真实生产 Midi 服务、其 profile、Pi 路径和真实 CLI 记录没有用于这些验收；生产 Coordinator 只通过后续升级路径恢复原生源链接，没有重新执行步骤 2.2/2.3 的模型或 UI 验收。
- 没有真实高于 0.2.0 的 Coordinator 发布，没有真实跨版本数据库迁移；合成版本只验证机制。
- 没有真实工具权限卡或 approvals 插件，没有应用上游 pull request 1；没有强杀 worker 或在 worker 运行中重启服务，也没有独立验证协议、外部文件浏览器或结构化验证记录。
- Activity 的已解决状态、目标、Context 和 Resolve/Reopen 仍由 Coordinator 原生页面负责；它不提供通知、阶段、检查清单或跨线程依赖。
- Coordinator 仍是 Roam 普通插件，使用 Roam 的服务账号、会话默认和项目访问策略，不继承 Rill CLI 的四档权限模式或工作区沙箱，也没有独立于 Roam 数据库的第二套任务存储。

继续阅读：[交互式 Midi Rill](../walkthrough/midi-rill.md)、[Pi Roam Coordinator 源码研究](../references/pi-roam-coordinator.md)、[Pi Roam 参考](../references/pi-roam.md)、[系统架构](../architecture/overview.md)、[快速开始](../getting-started.md)、[如何验证当前实现](../engineering/testing.md) 和[原生插件、环境与版本无关适配日志](./midi-native-plugins-and-adaptation.md)。
