---
title: Midi Rill 托管 Coordinator 插件
---

源码基线：[`da31b7a`](https://github.com/carterwayneskhizeine/rill-agent/tree/da31b7ae74602996d83bfa963095383486f2734a)。

这一步在 Midi Rill 已有启动器、私有 profile、发现策略和独立升级的基础上，加入了按允许列表安装和维护官方 Coordinator 插件的能力。Coordinator 没有被 fork 或移植进终端运行时，而是继续作为普通 Roam 插件运行；Rill 负责固定来源与提交、检查兼容性、约束 profile 链接、写备份、执行切换事务并在失败时恢复。实现见[交互式 Midi Rill](../walkthrough/midi-rill.md#4-roam-插件rill-身份插件与托管-coordinator)、[Pi Roam Coordinator 源码研究](../references/pi-roam-coordinator.md)、[系统架构](../architecture/overview.md#midi-rill-与-pi-roam-边界) 和[如何验证当前实现](../engineering/testing.md#4-midi-rill-测试)。

## 实现

### 允许列表、原生布局与私有注册表

- [packages/cli/src/midi-managed.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L30-L43) 定义唯一的受支持插件：`coordinator` / `badlogic.coordinator` 0.2.0，包名 `badlogic-coordinator`，来源 `https://github.com/badlogic/pi-roam-coordinator` 的固定提交 `88d1c893d393c38d6edfe4a3d3b209a8fb2a1213`，MIT，peer 范围 `^1.12.0`，必需 `pi.harness`、`pi.sessions`、`pi.coding`、`pi.transcript`，没有运行时 npm 依赖。
- Rill 不实现自己的插件执行器。安装时调用 Roam 原生 `plugin install git:https://github.com/badlogic/pi-roam-coordinator@<commit> --yes`，由 Roam 写入 `plugin-copies/<copy>/package` 及其 `.pi-roam-copy` 标记、`copy.json` 记录和 `plugin-sources/<link>` 符号链接；Rill 把实际安装结果记录到 profile 根目录的私有 `.rill-managed-plugins.json`。
- [`validateManagedPluginState()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-managed.ts#L390-L447) 只接受允许列表中的完整布局：两个插件目录本身必须是当前用户拥有的普通目录；`plugin-sources` 的每个条目必须是已登记的符号链接，规范化后恰好指向同一 profile 的已登记副本 `package`；`copy.json` 的 source、request、Git commit、部署状态必须匹配；包的 manifests、LICENSE、必需内置插件和运行时依赖必须匹配允许列表；整棵包树不能含符号链接、硬链接、特殊文件或 `.pi` 条目。
- [midi-profile.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-profile.ts#L35-L54) 的 `checkTree()` 只在 profile 根放行 `plugin-sources/` 和 `plugin-copies/`，并且先运行 `validateManagedPluginState()`；profile 中其他链接、硬链接和 `.pi` 规则保持不变。未登记链接、逃出 profile、悬空、嵌套链接和被替换目录都失败关闭。

### 备份、恢复与相对链接

- [midi-backup.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-backup.ts#L188-L238) 在复制 profile 时把 `plugin-sources` 下的受管链接保存为备份内部的相对链接 `../plugin-copies/<copy>/package`，不跟随到外部内容；`manifest.json` 的 `source.managedPlugins` 记录插件与副本对应关系。备份类型新增 `plugin-install-backup` 和 `plugin-update-backup`。
- [`verifyBackup()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-backup.ts#L418-L529) 只接受 `profile/plugin-sources/<name>` 指向匹配 `profile/plugin-copies/<uuid>/package` 的相对链接，并校验目标存在和备份 profile 的受管布局；程序目录之外的任意符号链接、嵌套链接或篡改目标都拒绝。
- [`restoreBackup()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-backup.ts#L586-L626) 用 `copyProfileTree()` 重建相对链接，并在恢复后再次运行 `validateManagedPluginState()`。Roam 的数据库也包含在同一快照中，因此 Coordinator 的工作区、会话、笔记和报告表会与代码一起恢复。

### 安装、开关与更新事务

- [midi.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi.ts#L31-L58) 扩展了 `plugin` 参数白名单：`list [--json]` 转发原生列表；不带名字的 `install`、`on`、`off` 保持 `rill.midi` 的原有行为；带允许列表 ID 时交给 [midi-plugin-lifecycle.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts)。
- [`installManagedPlugin()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L369-L388) 拒绝重复安装；[`updateManagedPlugin()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L390-L435) 要求已安装，并保留插件原有的开关；[`switchManagedPlugin()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L437-L457) 只调用 Roam 原生 `plugin on|off <pluginName>` 并检查加载状态。三者都要求服务正在运行。
- [`runTransaction()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-plugin-lifecycle.ts#L149-L367) 复用升级锁、`state.json` 事务阶段和备份目录：先持有操作锁并在一次性 profile 预检，随后记录配置、停止服务、通过 `createBackupSnapshot()` 写出 `requireHealthy` 备份、在原端口启动当前版本、调用原生安装（更新时先 `plugin remove` 再 `plugin install`）、把实际副本写入注册表、验证布局与插件列表及 HTTP，最后记录完成和备份路径。
- 同版本更新执行真实的原生 remove/install 重装，并明确输出“没有新的已评审 Coordinator 版本，未执行跨版本迁移”。切换后失败时停止服务、把改动现场归档到 `archives/plugin-*-failed-*`，恢复备份、验证补丁和活数据库并重启旧状态；自动恢复失败时保留备份路径并提示 `rill midi rollback`。
- [`rollbackMidi()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L1030-L1176) 能识别插件备份：回滚插件状态时保留快照中匹配的 Pi Roam 版本，仍先归档当前升级后状态；未切换前中断的插件事务会在清理后报告已安装插件状态保持不变。

### 兼容检查与隔离演练

- [`precheckManagedPluginSource()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L998-L1069) 在一次性 profile 中启动当前已打补丁的服务，让 Roam 原生安装固定 Git 请求，验证落盘布局和加载状态，再运行 [`checkManagedPluginCompatibility()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L638-L799)。后者检查 manifests、版本、许可、LICENSE、peer 范围、运行时依赖、候选内置插件，运行候选 `plugin check --json` 和仓库 TypeScript `--noEmit`。
- [`readLiveManagedPlugins()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-upgrade.ts#L322-L332) 从 profile 校验受管布局并读取 `server/store.sqlite` 中的原生插件开关表 `pi.plugin-state.store:pi.plugin-state.switches`。Pi Roam 升级时，所有已安装插件都接受候选兼容检查；已启用的插件包作为本地源加入 [`runIsolatedRehearsal()`](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/src/midi-compat.ts#L899-L996) 的演练 profile，确认 `rill.midi` 与托管插件都加载、内置插件没有失败，且 `.pi` 诱饵文件未改变。

## 验证记录

本次文档更新在干净源码提交 `da31b7ae74602996d83bfa963095383486f2734a` 上运行了完整离线 `npm test`：165 个测试全部通过（0 失败、0 跳过），其中 24 个 Midi 测试全部通过（真实结果见[如何验证当前实现](../engineering/testing.md#4-midi-rill-测试)）；文档仓库的 `npm run typecheck` 和生产构建也已通过。源码仓库 [docs/evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/docs/evaluation.md#midi-rill-coordinator-plugin) 记录了 2026-12-30 在一次性 HOME `/tmp/rill-step21-exp2`、独立 loopback 端口 `43622`、合成数据和真实 npm 1.12.0（Node 26.15.1）上的步骤 2.1 验收：

- **安装与加载**：`plugin install coordinator` 完成一次性预检、停止、备份和原生固定提交安装；`plugin list` 显示 `badlogic.coordinator` 和 `rill.midi` 均为 on 且 `loaded`；profile 中存在原生副本、直接子符号链接和私有注册表。
- **原生 Web 入口**：通过一次性 owner 链接在一次性 profile 的 Web UI 中打开 Coordinator 条目，创建 coordinator workspace 和 session；服务端 store 中出现工作区表。没有配置模型 provider，也没有启动 worker thread。
- **独立开关与重启**：`off coordinator` / `on coordinator` 只改变 Coordinator 的原生开关，`rill.midi` 保持加载；开关在容器重启后保持，工作区标题、对话和表行仍在。
- **备份与恢复**：完整备份保存了注册表、相对源链接、副本和 SQLite 快照；恢复后在目标 profile 内重建链接、通过布局校验并保留工作区和开关。篡改链接、逃逸、嵌套链接、硬链接、未登记链接、路径替换和 `.pi` 条目的回归检查均失败关闭；在活动 profile 植入未登记链接后 `plugin list` 拒绝并报告。
- **Pi Roam 检查与同版本更新**：安装 Coordinator 后 `upgrade --check` 的 plugin 与 rehearsal 项都报告包含 `coordinator` 的通过信息；`plugin update coordinator` 通过原生 remove/install 完成同版本重装并明确没有跨版本迁移。
- **合成版本与不兼容候选**：没有更新的真实 Coordinator 发布。临时本地 HTTPS Git 服务上的合成 0.2.1 走通 0.2.0 → 0.2.1 → 备份恢复 0.2.0；合成 0.2.2 声明 peer `^99.0.0` 时在停止或切换前被预检拒绝，没有创建备份，0.2.0 继续加载。
- **文件访问跟踪**：对真实同版本更新执行完整进程树 `strace`，559 个 trace 文件没有生产 `/root/.pi`、`/root/.config/pi`、`/root/.rill`、`/root/.local/share/rill-midi` 或 `/root/Code/rill-memory` 路径；唯一 `.pi`/`.config/pi` 访问是一次性预检自己创建和核对诱饵文件。

源码仓库新增的测试见 [midi-managed.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/da31b7ae74602996d83bfa963095383486f2734a/packages/cli/test/midi-managed.test.ts) 和 `midi-upgrade.test.ts` 的受管生命周期用例，具体覆盖见[测试说明](../engineering/testing.md#4-midi-rill-测试)。本次文档更新没有发起付费模型请求，也没有对生产 Midi profile 执行插件安装、开关或更新。

## 局限与未验证部分

- 真实生产 Midi 服务（端口 42705）、其 profile、Pi 路径和真实 CLI 记录没有被用于这次安装、开关、更新、回滚或重启。
- 没有真实高于 0.2.0 的已评审 Coordinator 发布，也没有真实跨版本数据库迁移；合成版本只验证机制，不证明某个已发布版本的表结构迁移。
- Coordinator 的 worker 线程创建、模型调用、线程协作和 Activity 视图尚未在真实 Web UI 验收中运行；当前只验证插件安装、加载、开关、备份恢复以及无模型的工作区/会话入口。这些属于后续步骤。
- 命令不接受任意 URL、路径、包名或其他插件；Automation、Browser、Computer Use、Projects、Approvals、Gondolin 等仍是源码阅读清单。
- 没有测试更新过程中强杀进程、Windows/macOS/Termux 路径；失败恢复通过假的 native install 失败、备份恢复和真实 restore 检查验证。
- Coordinator 仍是 Roam 普通插件，使用 Roam 的服务账号、会话默认和项目访问策略，不继承 Rill CLI 的四档权限模式或工作区沙箱，也没有独立于 Roam 数据库的第二套任务存储。

## 留下来的经验

1. **托管外部插件要先接受宿主自己的数据布局。** Coordinator 的原生安装结果由 Roam 写副本和符号链接；Rill 校验并记录这些实际对象，而不是自己复制一份插件代码，才能同时使用 Roam 的加载、升级和开关机制。
2. **链接例外必须逐项验证，不能放宽树检查。** `plugin-sources` 是 profile 中唯一的符号链接例外；只有已登记名称、规范化目标落在同一 profile 的已登记副本、标记和清单匹配时才放行，其余规则保持失败关闭。
3. **备份中的链接要相对且指向备份自己。** 直接复制绝对目标会泄漏外部路径或在恢复后指向旧 profile；保存相对链接并在恢复时验证重建，才能让插件代码与包含其数据的 SQLite 快照一起回滚。
4. **同版本重装和跨版本迁移要分开报告。** 允许列表没有新版本时，真实执行原生 remove/install 能验证安装链路和备份恢复，但必须明确说明没有做跨版本迁移，避免把机制验证误报成语义迁移。
5. **兼容检查要覆盖实际插件，而不只是 Rill 自己的插件。** 升级 Pi Roam 前同时检查每个已安装托管插件的 manifests、peer 范围、内置依赖、`plugin check`、TypeScript 和隔离演练加载，才能在切换前拒绝不兼容候选。

继续阅读：[交互式 Midi Rill](../walkthrough/midi-rill.md)、[Pi Roam Coordinator 源码研究](../references/pi-roam-coordinator.md)、[Pi Roam 参考](../references/pi-roam.md)、[系统架构](../architecture/overview.md)、[快速开始](../getting-started.md) 和[如何验证当前实现](../engineering/testing.md)。
