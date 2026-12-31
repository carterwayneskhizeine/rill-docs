---
title: 全局 Rill、权限模式与 Midi 独立升级
---

源码基线：[`520fdbf`](https://github.com/carterwayneskhizeine/rill-agent/tree/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0)。

这一组提交把终端入口和权限控制补成日常可用的一体：`rill` 不带子命令即可在当前目录打开聊天；交互式聊天提供 Ask for approval、Approve for me、Full Access、Read Only 四种只属于当前进程的权限模式，写文件、Bash 和 MCP 调用由代码门禁与 TUI 审批框共同决定；可见思考默认展开；Midi Rill 增加独立的候选检查、备份、切换、失败恢复和回滚流程。实现见[权限模式与审批](../walkthrough/permissions.md)、[交互式终端 `rill chat`](../walkthrough/interactive-chat.md)、[工作区工具与权限隔离](../walkthrough/workspace-tools.md)、[交互式 Midi Rill](../walkthrough/midi-rill.md)、[系统架构](../architecture/overview.md) 和[如何验证当前实现](../engineering/testing.md)。

## 实现

### 全局 `rill` 与当前目录聊天

- [`rill`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/rill#L33-L50) 保留 `chat`、`model`、`task`、`runtime`、`midi` 子命令。参数不以已知子命令开头时检查是否已有 `--workspace`：有则直接交给 `chat.ts`，否则自动补上 `--workspace "$PWD"`。其他标志如 `--permissions`、`--trust-project`、`--allow-all`、`--model` 原样透传。
- 全局入口仍由同一个 Bash 启动器执行，清除 Pi TUI 调试变量，不启动 Roam、不调用上游 Pi CLI，也不读取 `~/.pi`。

### 权限模式与审批门禁

- [packages/tools/src/permissions.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/tools/src/permissions.ts) 定义 `PermissionMode`（`read-only`、`ask`、`approve`、`full` 以及内部兼容用的 `legacy`）、标签与说明、`parsePermissionMode()`、`modeGrant()`、`createPermissionGate()` 和 `classifyBash()`。
- [`createPermissionGate()`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/tools/src/permissions.ts#L63-L160) 在每次工具调用前执行：只读工具（`echo`、`read`、`skill`、`history`、`task_status`、`delegate`）直接放行；Read Only 拒绝其他副作用；Ask for approval 对写、编辑、Bash、MCP 都询问；Approve for me 自动允许工作区内写入/编辑和 `classifyBash()` 判定为 routine 的命令，其余询问；Full Access 放行当前工具集和白名单 MCP。`classifyBash()` 用显式允许/禁止程序和语法分段判断，拒绝命令替换、变量展开、绝对/家目录路径、越界重定向、后台运算符、危险程序、网络客户端、安装命令和内联 Node 等。
- [packages/cli/src/chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/chat.ts#L768-L856) 解析 `--permissions`，拒绝与 `--allow-all` / `--allow-write` / `--allow-bash` 组合；`--allow-all` 是 Full Access 的旧写法并优先于旧标志。`/permissions` 打开选择框或直接解析参数，切换后立即更新工具声明、页脚和当前运行时连接。
- 运行时为每条 socket 连接维护 [`Channel`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/runtime-server.ts#L61-L94)：`turn` 初始化模式，`{ permission: { mode } }` 更新后续工具调用的模式，审批请求以 `{ approval: request }` 发回客户端，`{ approval: { id, decision } }` 回应。客户端 [`requestApproval()`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/chat.ts#L353-L382) 用替换编辑器的选择框提供 Approve once、Deny 和 Cancel turn；Ctrl+C 或 AbortSignal 会取消当前回合。`conversation.ts` 在工具执行前调用 `gate.authorize()`，并用 `executedCalls` 阻止同一调用 ID 重复运行。
- 权限状态不写入会话。`/new` 和 `/resume` 保留当前进程选择，新进程恢复旧 Full Access 会话仍从该进程的启动参数开始。后台 worker 在 [`delegate`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/agent/src/conversation.ts#L392-L414) 派发时复制当前 `permissionMode`；`readOnly: true` 在每次 `startTask()` 强制只读。没有交互客户端的 worker 遇到需要审批的操作会失败。

### Bash 工作区沙箱与默认展开思考

- [packages/tools/src/bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/tools/src/bash.ts#L8-L129) 的 `BashCommands` 类型是 `readonly string[] | "host" | "workspace"`。精确命令仍使用只读、无网络 Bubblewrap；`"workspace"` 使用 `--bind-fd 3 /work` 可写挂载工作区、`--share-net`、只读系统目录、私有 `/tmp`、清空环境、`--cap-drop ALL` 和隔离的 `/proc` 视图，不暴露宿主机家目录或 `~/.rill`。Full Access 和通过审批的模式 Bash 都走这个沙箱；`"host"` 只保留为内部兼容分支，当前 CLI 标志不会选择它。
- [`ChatView`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/chat-view.ts#L170-L179) 把 `thinkingExpanded` 默认设为 `true`、`toolExpanded` 设为 `false`，所以含可见思考的回复默认展开，工具块默认折叠；点击单个区块或按 `Ctrl+O` 调整展开状态。
- [`status.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/status.ts#L64-L83) 在模式启动时显示模式标签，在旧授权路径保留 `Read-only`、`Write enabled`、`Bash allowed`、`Workspace Bash` 或内部 `Host Bash`。

### Midi Rill 独立升级与恢复

- [packages/cli/src/midi-profile.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-profile.ts) 提供 profile 校验、保留原生字段的 `pi.json` 配置、Skill 根、`midiPolicy()`、继承环境和私有 Tavily 配置适配；[midi-compat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-compat.ts) 负责 npm 元数据、tarball/安装完整性、Node 范围、公开导出、内置插件、版本无关适配规则、已安装原生插件源检查和一次性 profile 演练；[midi-backup.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-backup.ts) 负责停止后 SQLite `VACUUM INTO` 快照、`integrity_check`、Skills、vault key、适配规则、原生插件源/副本/开关和两套程序目录的清单、校验与恢复；[midi-upgrade.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-upgrade.ts) 实现带锁事务、systemd 用户 unit 控制、切换、健康检查、失败恢复和回滚。
- `rill midi upgrade --check` 只暂存和检查候选，不改动活动安装、profile 或服务；npm 最新版本等于当前版本时执行独立重装验证并明确没有跨版本迁移。`upgrade` 在切换前停止服务并写备份，切换后检查 HTTP、服务状态、数据库完整性和已安装插件；切换后失败会自动归档失败现场并恢复备份。`rollback` 验证选定备份、停止当前服务、归档升级后状态，再恢复程序、匹配 vault key、内部插件链接并报告缺失的外部本地目录；未完成事务期间普通 `rill midi` 命令会被 [`assertNoIncompleteUpgrade()`](https://github.com/carterwayneskhizeine/rill-agent/blob/520fdbf64183e6a0382ee8b5dcc4b6876e064ea0/packages/cli/src/midi-upgrade.ts) 阻断。

## 验证记录

本次文档更新在干净的源码提交 `520fdbf64183e6a0382ee8b5dcc4b6876e064ea0` 上运行：

```text
cd /root/Code/rill-agent && npm test -- --test-concurrency=2
tests 174, pass 174, fail 0, skipped 0, duration_ms 316222
```

套件包含 8 个 CLI 权限测试、8 个 tools 权限测试和 33 个 Midi 测试（8 个启动器、1 个身份、5 个适配规则、4 个原生插件布局、5 个 Activity、2 个 Coordinator 入口、8 个升级/恢复集成）。源码仓库记录的验收范围更广：

- 脚本化 tmux 测试覆盖全局 `rill` 从当前目录启动与恢复、四种模式、审批框的批准/拒绝/取消、重复调用阻止、Approve for me 规则、Full Access 工作区沙箱、Read Only、无交互客户端拒绝、Ctrl+C/SIGTERM 处理以及后台 worker 继承模式。
- 真实模型验收通过全局链接的 `rill` 在一次性 HOME 和合成项目运行 Ask for approval 与 Full Access：Ask 的写文件和 Bash 都经过审批框，独立读取确认文件内容；Full Access 的 Bash 在工作区沙箱中写入 `bash.txt` 并完成中文回复；退出码 0，临时目录没有 `.pi`。未运行实时模型拒绝、取消或后台 worker 派发。
- Midi Rill 的 2026-12-30 至 2026-12-31 验收覆盖真实 npm 1.12.0 的升级/回滚、隔离 systemd unit、环境继承/Tavily、原生插件源、真实模型 Coordinator 协作和 Activity；生产服务已通过升级路径部署版本无关适配并恢复 Coordinator。具体记录见 [Coordinator 插件、协作与 Activity 日志](./coordinator-plugin.md) 与[原生插件、环境与版本无关适配日志](./midi-native-plugins-and-adaptation.md)。没有真实高于 1.12.0 的发布，因此没有跨版本数据库迁移的真实记录，也没有对生产服务执行回滚或破坏性故障注入。

文档仓库本次运行 `npm run typecheck`、`npm run build -- --out-dir build-next`，并在构建产物中检查页面、链接、Mermaid 和本地搜索；这些检查只验证文档呈现，不代表重新运行了真实模型或真实升级验收。

## 局限与未验证部分

- 权限模式只存在于交互式 `rill chat` 当前进程；`rill model` 和 `rill task` 继续使用显式 `--workspace`、`--allow-write`、`--allow-bash`。Full Access 也只允许工作区内操作和沙箱内 Bash，不是宿主机系统权限；MCP 进程始终在沙箱外。
- 审批框只在当前聊天进程有交互客户端时可用。后台 worker 和脚本客户端遇到需要审批的操作会拒绝，不会等待或自动批准。审批规则按命令字符串和显式规则判断，不分析脚本最终执行的代码；批准脚本也批准其加载的依赖。
- 工作区 Bash 的隔离依赖 Linux Bubblewrap 和命名空间支持；非 Linux 或缺少 Bubblewrap 时失败关闭。`"host"` 内部兼容分支不在当前 CLI 公开路径中，也没有单独的端到端测试承诺。
- 权限模式、审批结果和 Full Access 都不写入保存会话；恢复旧会话不会恢复授权。工具结果仍可能包含敏感数据，终端遮罩只影响显示。
- Midi 升级已在一次性 HOME、真实 npm 1.12.0 和隔离 systemd unit 上验证同版本重装、合成跨版本切换、回滚和生产部署；没有真实更高官方发布，升级过程中被强杀、网络文件系统和外部副作用不可回滚等情形未验证。
- Windows/Termux 转发、公网浏览器登录和 PWA 未验证；Automation、外部代理、个人记忆和跨界面交接仍未实现。

## 留下来的经验

1. **权限要由代码在工具调用前执行。** 提示词、项目指令、模型输出和审批预览都可能被误解或伪造；把模式检查放在 `createPermissionGate()`，并把结果与工具调用配对，才能保证拒绝的调用没有副作用。
2. **批准一次不等于持久授权。** 权限模式只属于当前进程，恢复会话和切换进程必须重新授权；同一调用 ID 重复请求还要阻止，避免审批过的操作在同回合被重复执行。
3. **工作区沙箱让“自动放行”有边界。** Full Access 和 Approve for me 可以省去逐次确认，但 Bash 仍只能看到 `/work`、只读系统程序和私有 `/tmp`，不能读取宿主家目录或密钥目录；MCP 在沙箱外，因此始终单独受模式和审批控制。
4. **备份必须包括凭据和已验证的一致性快照。** 只依赖应用自己的备份会漏掉 vault key；直接复制运行中的 SQLite 可能得到不一致页面。先停止服务、用 `VACUUM INTO` 生成快照并检查 `integrity_check`，再写带哈希的私有清单，失败恢复才有可验证的依据。
5. **回滚不能悄悄丢弃升级后的数据。** 恢复旧版本前先把当前 profile、Skills、vault key、程序和适配规则保存为独立归档，并验证备份再停服务；未完成事务必须显式清理或回滚，普通命令不能越过它继续写入。
6. **同版本重装也是有效的升级检查。** 没有新版本时，仍能验证 npm 完整性、适配规则、已安装插件检查、隔离演练、备份和恢复；同时必须明确说明没有发生跨版本迁移，不能把同版本成功描述成跨版本迁移已验证。

继续阅读：[权限模式与审批](../walkthrough/permissions.md)、[交互式终端 `rill chat`](../walkthrough/interactive-chat.md)、[工作区工具与权限隔离](../walkthrough/workspace-tools.md)、[交互式 Midi Rill](../walkthrough/midi-rill.md)、[系统架构](../architecture/overview.md)、[快速开始](../getting-started.md) 和[如何验证当前实现](../engineering/testing.md)。
