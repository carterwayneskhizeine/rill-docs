---
title: Midi Rill 原生插件、环境与版本无关适配
---

源码基线：[`520fdbf`](https://github.com/carterwayneskhizeine/rill-agent/tree/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0)。

这一步让 Pi Roam 成为 Midi Rill 唯一的插件管理器，使用不绑定发布版本的适配规则，并让启动器继承用户环境、复用 Tavily CLI 配置以及通过 systemd 用户 unit 管理服务。实现见[交互式 Midi Rill](../walkthrough/midi-rill.md)、[Pi Roam 参考](../references/pi-roam.md)、[系统架构](../architecture/overview.md#midi-rill-与-pi-roam-边界) 和[如何验证当前实现](../engineering/testing.md#4-midi-rill-测试)。

## 实现

### 环境继承与 Tavily 适配

- [packages/cli/src/midi-profile.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-profile.ts) 的 `buildRoamEnvironment()` 从启动进程环境复制变量，移除继承的 `PI_*` 和 `NODE_OPTIONS`，再覆盖 Rill 拥有的私有 `HOME`、XDG 目录、`TMPDIR`、`NODE_COMPILE_CACHE` 和 `PI_ROAM_DISCOVERY`；用户 `PATH` 保留，缺失时使用 Node 目录加 `/usr/bin:/bin`。
- 未导出 `TAVILY_API_KEY` 时，`readTavilyApiKey()` 只打开 owner 真实 HOME 下的 `~/.tavily/config.json`，要求普通文件、当前用户、硬链接数为 1、组和其他用户无权限、大小不超过 64 KiB，只读取字符串 `api_key` 并传入 `TAVILY_API_KEY`。OAuth-only 配置和其他凭据不复制；格式或权限不合格时静默忽略，错误不打印环境值。
- `pi.json` 校验现在保留 Roam 原生 Web/CLI 写入的插件源、开关和更新检查字段，同时强制 host 为 `127.0.0.1` 并确保 `pi.shell-env`、`pi.ssh`、`pi.radius` 在 `plugins.off` 中；旧版锁定配置迁移为当前配置，其他非法内容拒绝。
- systemd 服务使用 unit 的 `Environment` 和 `EnvironmentFile`；交互式终端导出只到达从该终端启动的服务。修改环境文件后需重启用户 unit。

### 原生插件管理

- [packages/cli/src/midi-plugin-lifecycle.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-plugin-lifecycle.ts) 的 `runNativePluginCommand()` 把 `install`、`list`、`sources`、`check-updates`、`update`、`remove`、`retry`、`on`、`off` 转发给适配后的 Roam 可执行文件，带 `--dir` 和 server 环境；修改类动作持有 Rill 操作锁。安装不带 `--yes` 且 stdin 为 TTY 时使用原生交互式预览。
- 原生命令报告需要重启或插件列表出现 pending/refused/changed 状态时，`restartWhenNeeded()` 对 systemd 管理的服务调用 `systemctl --user restart`，对终端启动的实例调用 Roam 原生 restart。`deployMidiPlugin()` 部署 `rill.midi` 后调用原生 `apply`；`runNativeApplyCommand()` 转发 `rill midi apply`。
- [packages/cli/src/midi-managed.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-managed.ts) 提供 `readPluginSourceLinks()`、`readInstalledPluginSources()` 和 `migrateLegacyPluginRegistry()`：前者读取 `plugin-sources/` 直接子符号链接并区分内部副本与外部目录，中者递归查找包内 `plugin.json`，后者只在原生源链接都存在时把 `.rill-managed-plugins.json` 改名为 `.rill-managed-plugins.migrated.json`。
- [packages/cli/src/midi-backup.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-backup.ts) 保存原生多插件源、内部相对链接、外部本地目录记录、包管理器链接、插件开关和副本内 SQLite 快照；恢复时重建内部链接并报告外部目录是否仍可用。
- [packages/cli/src/midi-compat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-compat.ts) 用候选版本的 `plugin check --json` 检查每个已安装源，并在一次性演练 profile 中通过原生 `plugin install <seedDir> --yes` 安装这些源，确认 `rill.midi` 和每个预期插件加载。`rill.midi` 保留公开契约与 TypeScript 检查。

### 版本无关适配规则

- [patches/pi-roam/adaptation/rules.json](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/patches/pi-roam/adaptation/rules.json) 是不带发布版本的单一 manifest，包含两个 bundle 的精确替换、16 个文件的精确上下文 diff 和新增的 `plugins/discovery-policy.ts`，共 19 个路径。每个源文件有 SHA-256，规则集哈希写入暂存 marker。
- [packages/cli/src/midi-patch.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-patch.ts) 校验官方布局，复制到临时目录后应用规则，记录每个被触及文件的上游与适配后哈希到 `.rill-patch.json`，再原子换入暂存前缀。统一 diff 允许行号偏移但要求上下文和删除行精确匹配；bundle 替换要求 `before` 恰好出现一次；`add` 拒绝覆盖已有文件。冲突会使整个 apply 失败并保留旧暂存副本。
- `patch status` 报告 `applied`、`not_applied` 或 `incompatible` 及规则集哈希；启动器在生命周期命令前验证官方布局、marker、全部哈希和当前规则集。`upgrade --check` 把规则直接应用到候选，不匹配在改动活动安装前作为 adaptation 问题拒绝。

### 系统服务与升级事务

- [packages/cli/src/midi-upgrade.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-upgrade.ts) 通过 `systemctl --user list-units` 和 `/proc/<pid>/cmdline` 中的 `--dir` 识别正在管理该 profile 的用户 unit；升级、回滚和需要重启的插件操作通过 `systemctl --user` 停止、启动或重启，临时 profile 仍使用 Roam 原生 start/stop。
- 事务期间普通命令会因未完成锁而拒绝启动，但升级/回滚本身必须在切换后启动服务。`allowServiceStart()`/`serviceStartAllowed()` 的活动标记只允许当前事务启动服务；启动前清除 unit failed 状态并核对 MainPID 确实服务同一 profile。
- `midi-upgrade.test.ts` 新增服务启动权限回归用例，验证只有活动操作能在未完成事务期间启动服务。

## 验证记录

本次文档更新在干净源码提交 `520fdbf64183e6a0382ee8b5dcc4b6876e064ea0` 上运行了完整离线 `npm test`：174 个测试全部通过（0 失败、0 跳过），其中 33 个 Midi 测试全部通过（真实结果见[如何验证当前实现](../engineering/testing.md#4-midi-rill-测试)）；文档仓库的 `npm run typecheck` 和生产构建也已通过。源码仓库 [docs/evaluation.md](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/docs/evaluation.md) 记录了以下验收。

### 本地环境与 systemd

2026-12-30 在一次性 HOME `/tmp/rill-env-accept`、Roam 端口 `44911`、脚本 provider 端口 `43998` 和真实 npm 1.12.0 上：

- **环境到达全部进程**：合成的 marker、`HTTPS_PROXY`、`LANG=C.UTF-8`、`NVM_DIR` 和自定义 PATH 出现在 server、worker 的 `/proc` 环境、Bash 工具回合和 Web UI 创建的原生 Settings stdio MCP 子进程中；继承的 `PI_*` 和 `NODE_OPTIONS` 不在其中。合成 Skill 出现在模型看到的 Skill 元数据中。
- **Tavily 配置复用**：未导出密钥时，私有 `~/.tavily/config.json` 通过启动器适配器提供 `TAVILY_API_KEY`，`tvly auth --json` 报告 `authenticated: true`、`method: env`；带合成代理的真实 `tvly search` 在代理处失败，设置 `NO_PROXY=api.tavily.com` 后返回结果。单元测试还验证已导出密钥优先、0644 配置被忽略、格式错误静默失败且不输出值。
- **一次性 systemd 用户 unit**：unit `rill-env-sd` 使用 `Environment`、`EnvironmentFile` 和端口 `44912`；unit 和文件中的 marker、PATH、locale、HOME 覆盖和密钥存在性进入进程，只在启动 shell 导出的 marker 不进入服务。修改环境文件并 `systemctl --user restart` 后 MainPID 改变、旧 marker 消失、新值出现；stop 后端口不可达。
- **路径与密钥检查**：隔离启动的 40 个跟踪文件、28,542 行系统调用没有匹配 `.pi`、`.config/pi`、`/root/.pi`、`/root/.config/pi`、`/root/.rill` 或 `/root/.local/share/rill-midi` 的访问；诱饵文件字节和时间戳不变。扫描 71,008 个 fixture 文件时，真实 Tavily key 只出现在 fixture 复制的 `~/.tavily/config.json` 中，没有进入日志、启动输出、模型请求或运行文件，且从未打印。
- **生产部署**：`upgrade --check` 七项兼容检查全部 ok，`upgrade` 完成 1.12.0 同版本独立重装并写出备份 `backup-20261230132755985-1521713-e1fadf`。服务改为启用的 `rill-midi.service` 用户 unit，`EnvironmentFile=/root/.config/rill-midi/environment`，`ExecStart=/root/.local/bin/rill midi server --port 42705`；重启后 MainPID 从 `1525197` 变为 `1526013`，端口 `127.0.0.1:42705` HTTP 200，公网域名 302 后跟随为 200，`plugin list --json` 为 45 个插件、42 个加载、0 失败，`rill.midi` 和 `pi.mcp` 加载。生产进程环境包含 unit PATH、locale、NVM、Bun、Conda 和 `TAVILY_API_KEY`，无 agent-session 凭据变量；使用该环境 `tvly auth --json` 认证成功，`tvly search` 返回结果且不显示密钥。

### 步骤 2.4：通用插件管理与升级

2026-12-31 在一次性 HOME `/tmp/rill-step24-cli`、端口 `44024`/`44025`、合成数据和真实 npm 1.12.0（Node 26.15.1）上：

- **CLI 与 Web 原生插件源**：`plugin install git:github.com/badlogic/pi-roam-browser --yes` 安装 Browser 插件，`npm:@andornaut/pi-roam-model-filter` 安装 npm 插件，本地目录 fixture 安装 `acme.local`，本地多插件仓库安装 `acme.alpha` 和 `acme.beta`。原生 Web Plugins 页面查找并安装 Coordinator，显示的源和开关与 `plugin list --json` 一致；CLI 开关、`check-updates`、`update`、`remove` 和重装都作用于同一原生状态，并跨重启保留。
- **不兼容源与旧注册表迁移**：不存在的 Git 源退出 1 并保留已有插件和会话；不含可加载插件的本地目录被拒绝。旧 `.rill-managed-plugins.json` 在原生 Coordinator 源链接存在时改名为 `.rill-managed-plugins.migrated.json`，源链接、副本、开关和已加载 Coordinator 不变。
- **真实升级、备份与回滚**：`upgrade --check` 报告 `adaptation: 19 version-independent discovery rules applied`、`Rill plugin and 5 installed plugin source check(s) pass`，隔离演练加载 `rill.midi`、Browser、Coordinator、npm 和三个本地 fixture 插件。`upgrade` 写出验证过的备份 `backup-20261231040032946-2341288-9fca6a`，保留 Skill、`pi.json`、vault key、内部链接与副本、外部本地目录记录和开关；`rollback` 把修改过的 Skill、marker 和关闭的 Coordinator 开关保存在 `archives/preserved-20261231040120829-2343156-c8aabc`，恢复升级前状态、重建内部相对链接、保留外部目录依赖并重启健康服务。
- **systemd 用户 unit 路径**：一次性 unit `rill-midi-step24.service` 在端口 `44025` 上运行同一隔离 profile；升级和回滚通过 `systemctl --user` 停止/启动 unit，MainPID 改变，HTTP 200，所有插件加载，每个 profile 只有一个 server 进程。演练暴露了两个服务启动失败：切换前失败和回滚重启在事务锁仍存在时无法启动 unit，以及备份 ENOSPC 后 unit 保持停止；加入只允许活动操作启动服务的标记、先清事务再重启和清除 failed 状态的回归测试后，修正后的 systemd 升级与回滚都通过。
- **合成新版本与失败覆盖**：`midi-patch.test.ts` 验证兼容的合成新发布无需版本目录即可应用、上下文行号偏移、冲突拒绝和 add/replace 错误；`midi-upgrade.test.ts` 验证不兼容 Node、接口、适配规则和已安装插件检查、插件加载与启动失败恢复、同版本重装、篡改备份拒绝、中断事务和原生插件迁移/升级；`midi-managed.test.ts` 验证原生链接、包管理器链接、多插件源和外部目录备份/恢复、篡改拒绝和旧注册表迁移。
- **无 Pi 路径访问**：隔离 `plugin list --json` 的 30 个跟踪文件没有访问 `.pi`、`.config/pi`、`/root/.pi`、`/root/.config/pi`、`/root/.rill`、`/root/.local/share` 或 `rill-memory`，诱饵文件字节不变。

### 生产部署

2026-12-31 在提交 `6f102db` 后，生产 `./rill midi upgrade --check` 六项检查全部 ok；`./rill midi upgrade` 把 19 条版本无关规则部署到真实 Pi Roam 1.12.0，写出备份 `backup-20261231042025574-2402589-fc3c62`。部署时运行中的服务缺少 Coordinator，因为其原生 `plugin-sources` 链接不在而副本和工作区数据仍在；只重建链接会在重启后因 Roam 准备空 source 表而被移除，于是用原生命令 `./rill midi plugin install git:https://github.com/badlogic/pi-roam-coordinator@88d1c893d393c38d6edfe4a3d3b209a8fb2a1213 --yes` 重新建立源，Coordinator 从同一提交加载并保留 1 个工作区和 2 条笔记。第二次升级写出包含内部源链接和七个 SQLite 快照的健康备份 `backup-20261231042319098-2405554-71dee3`。

最终状态：`rill-midi.service` active/running，MainPID `2407810`，`ExecStart=/root/.local/bin/rill midi server --port 42705`，`EnvironmentFile=/root/.config/rill-midi/environment`；loopback `127.0.0.1:42705` HTTP 200，公网域名 302 到 Cloudflare Access 并跟随为 200；46 个插件中 43 个加载、3 个关闭、0 个失败，`rill.midi`、`badlogic.coordinator`、`pi.mcp` 和 `pi.prompt` 加载，无测试插件；`.rill-managed-plugins.json` 已迁移为 `.rill-managed-plugins.migrated.json`；profile 数据库通过 `integrity_check`，进程环境保留 unit PATH、`TAVILY_API_KEY` 和 `PI_ROAM_DISCOVERY`，profile 中没有 `.pi` 目录。

## 留下的经验

1. **宿主环境是工具链的一部分。** 清空环境会让本地 CLI、代理和版本管理器失效；只替换 Rill 拥有的路径和 Pi 控制变量，同时过滤 `PI_*` 与 `NODE_OPTIONS`，才能既复用用户工具又不串用另一个 Pi profile。
2. **凭据适配要最小化。** Tavily 适配器只读私有配置中的单个 `api_key` 并转成其原生变量；不复制整个配置文件，不打印值，也不把 `pi.shell-env` 当作通用环境通道。
3. **插件管理交给宿主。** 原生源记录、复制、链接和开关由 Roam 维护；Rill 只验证 profile 安全边界、在备份中区分内部副本与外部依赖，并用原生 `plugin check` 和演练验证候选，避免第二套允许列表和安装器。
4. **规则集要能拒绝不兼容的升级。** 版本无关规则减少维护目录，但不能模糊匹配或覆盖旧文件；精确上下文、恰好一次的替换、源哈希和规则集哈希让不匹配在停止活动服务前失败。
5. **服务启动权限必须与事务配合。** 事务锁阻止普通命令启动服务是对的，但升级/回滚本身需要启动新服务；显式活动标记、先清事务再重启和清除 failed 状态才能同时避免并发启动与自锁。
6. **备份不能跟随外部链接。** 内部插件副本保存为相对链接，外部本地目录只记录依赖并在恢复时报告缺失；这样不会把 profile 外文件复制进备份，也能让 owner 知道哪些目录必须保留。

## 局限与未验证部分

- 没有高于 1.12.0 的真实官方 Pi Roam 发布，跨版本迁移只由合成 fixture 覆盖；生产回滚、破坏性故障注入和新增不兼容插件没有执行。
- 没有在 worker 运行中重启生产服务，没有通过生产聊天回合测试 Tavily；只用 `tvly auth` 和 `tvly search` 验证了环境与凭据。
- 没有测试 Windows、macOS 或 Termux 的路径与服务管理；生产部署只使用 Linux 上的 systemd 用户 unit。
- 第三方插件在用户容器内以服务账号权限运行并能读取进程环境；Rill 不提供插件沙箱，外部 MCP 服务仍需自行授权。
- 远程 `ExecutionEnv` / Pi Env 仍未适配排除规则；`PI_ROAM_DISCOVERY` 只限制发现与列表元数据，不是操作系统沙箱。

继续阅读：[交互式 Midi Rill](../walkthrough/midi-rill.md)、[Coordinator 插件、协作与 Activity 日志](./coordinator-plugin.md)、[Pi Roam 参考](../references/pi-roam.md)、[系统架构](../architecture/overview.md)、[快速开始](../getting-started.md) 和[如何验证当前实现](../engineering/testing.md)。
