---
title: Pi Roam Coordinator 源码研究
---

源码基线：[`da31b7a`](https://github.com/carterwayneskhizeine/rill-agent/tree/da31b7ae74602996d83bfa963095383486f2734a)。

本页整理 Pi Roam 官方插件 Coordinator 的源码结构、调用链和在 Midi Rill 中的边界。Coordinator 的代码属于 [badlogic/pi-roam-coordinator](https://github.com/badlogic/pi-roam-coordinator)，核对提交为 `88d1c893d393c38d6edfe4a3d3b209a8fb2a1213`（插件 `badlogic.coordinator` 0.2.0），运行宿主为 Pi Roam 1.12.0。源码仓库的完整研究笔记在 [rill-agent/docs/reference/pi-roam-coordinator](https://github.com/carterwayneskhizeine/rill-agent/tree/da31b7ae74602996d83bfa963095383486f2734a/docs/reference/pi-roam-coordinator)；Rill 实际上传和托管它的命令见[交互式 Midi Rill](../walkthrough/midi-rill.md#托管-coordinator允许列表与原生布局) 与[托管 Coordinator 插件日志](../journal/coordinator-plugin.md)。

## 为什么读它

Coordinator 已经提供一个协调工作区：一个 coordinator 会话，加上若干普通子会话作为线程。coordinator 的模型通过工具启动、告诉、停止、读取和解决线程；每个线程是拥有自己的 worker、模型、位置和对话记录的独立会话。线程一次运行结束后，插件保存报告并把报告送回 coordinator 会话，必要时唤醒它继续工作。报告在服务重启后保留，目标会话或线程暂时不可用时等待，并用每个会话与运行的固定 request ID 去重。

Rill 因此不需要为 Midi 再实现一套任务数据库或编排运行时：Coordinator 的线程和工作区就是 Roam 原生会话，报告和状态保存在 Roam 的插件存储与 Durable 条目里。Rill 只负责把它作为受管插件安装、校验、备份和更新。

## 一个插件，三个 facet

Coordinator 没有独立进程，也没有运行时 npm 依赖。Roam 把仓库中的文件分别加载到服务端、每个会话 worker 和每个浏览器页面：

| 部分 | 文件 | 职责 |
|---|---|---|
| 清单与名字 | `plugin.json`、`plugin.ts` | 声明插件 `badlogic.coordinator`、版本和必需内置插件；创建共享名字 |
| 共享契约 | `contract.ts` | `CoordinatedWorkspace`、`CoordinatorKind`、`CoordinatorToolsKind`、`Results`、`ReportEntry` 等类型和消息形状 |
| 服务端 | `server.ts`、`store.ts`、`threads.ts`、`reports.ts`、`standing.ts`、`own-session.ts`、`turns.ts` | 协调工作区、Coordinator thing、线程操作、报告投递、扫描和 coordinator 会话维护 |
| 会话 worker | `worker.ts`、`tools.ts`、`thread-messages.ts`、`run-end.ts`、`history.ts`、`prompts.ts` | 给 coordinator 会话添加提示词和协调工具，给线程添加 note 工具和问题记录；在运行结束时读取条目并上报 |
| 浏览器页面 | `web.tsx`、`app.tsx`、`workspace-screen.tsx`、`panel.tsx`、`overview.tsx`、`context.tsx`、`home.tsx`、`report-entry.tsx` | 注册 Home 条目、Coordinator 工作区页面、线程面板、Context 标签和报告渲染 |

Coordinator 不打开自己的数据库。它的一切状态都在一个 Roam 插件本地存储 `CoordinatorStore` 中；对话、条目、任务、worker 和请求仍由 Roam 与 Pi Durable 管理。

## 存储与对象

`contract.ts` 定义了四类主要对象：

- **`CoordinatedWorkspace`**：一种非叶工作区。创建时继承最近 `SessionDefaults` 的模型、位置和视图默认值，强制 `shared: true`，并在同一提交中创建一个 `SessionDefaults` 和一个 `Coordinator` thing。打开协调工作区会进入 `CoordinatorApp`。
- **`CoordinatorKind`**：一个 thing，状态保存 `goal`、自己的 coordinator session ID、最大工作线程数 `limit` 和调用者可见的线程笔记；方法有 `setGoal`、`setLimit`、`setResolved`、`start`、`tell`、`stop`、`look`、`answers`、`messages`、`message`、`note` 和 `ended`。不同角色只能调用各自被允许的方法：viewer 只读，participant 可标记，editor 可配置，coordinator 会话可协调，线程只从自己的会话上报。
- **`CoordinatorToolsKind`**：控制是否给 agent 提供创建另一个协调工作区的 `make` 工具。
- **`Results`** 与 **`ReportEntry`**：`Results` 是工作区中 `DocumentKind`、`WidgetKind`、`BoardKind` 的最新优先选择，供 Context 标签读取；`ReportEntry` 携带 `{ thread, outcome, text, made? }`，在 coordinator 对话中渲染报告。

`store.ts` 通过版本化表和 `evolveTable` 保存状态：`workspaces` 每行一个协调器（最近 `by_session`），`notes` 每行一个线程笔记（索引 `by_session`、`by_here`），`reports` 每行一次线程运行报告（索引 `by_session`、`by_at`）。线程记录和待投递报告在同一事务写入，投递成功后删除报告。

## 从派发到报告的调用链

```mermaid
sequenceDiagram
    participant Coord as Coordinator 会话 worker
    participant Server as Roam server / threads + reports
    participant Store as CoordinatorStore
    participant Thread as 线程会话 worker
    participant Control as SessionControl

    Coord->>Server: chord 调用 start / tell / look / read 等工具
    Server->>Store: 写线程笔记和待处理状态
    Server->>Control: send 启动线程输入（request id coordinator:start:<thread>）
    Control->>Thread: 通过正常提交路径开始独立运行
    Thread->>Thread: Durable GenerationTask.onRunEnd
    Thread->>Thread: readRun 读取条目、最终回答、问题和结算
    Thread->>Server: chord 调用 ended(run)
    Server->>Store: 更新线程并插入待投递报告
    Server->>Control: answer/send 报告到 coordinator（request id coordinator:report:<session>:<run>）
    Control->>Coord: 作为 queueable/followUp 输入唤醒或排队
```

具体过程：

1. coordinator 会话调用 `start` 等工具时，工具通过 `chord` 调用服务端上的 `CoordinatorKind` 方法；服务端在 `threads.ts` 里检查线程上限，用 `makeWorkspace(... SessionWorkspace ...)` 创建共享子会话，写入线程笔记，再通过 `SessionControl.send` 把 brief 提交给子会话。工具调用在输入放入后就返回线程 ID，不等待线程完成。
2. 线程作为独立会话运行。Durable 的 `GenerationTask.onRunEnd` 调用 worker 的 `runEnded`，读取本轮条目，提取最终回答、人的消息、问题与结算，以及是否真正做了工作；随后通过 `chord` 把 ran 记录发回服务端。
3. 服务端在 `reports.ts` 校验线程仍在协调工作区中，更新笔记并写入待投递报告；`deliver` 检查 coordinator 会话仍可用、线程仍共享，调用 `SessionControl.answer` 唤醒 coordinator worker，再用每个 session/run 固定的 request ID 发送报告文本和 `ReportEntry`。发送成功后删除待处理报告行。
4. coordinator 收到的报告是普通可排队输入：空闲时启动新模型回合，忙碌时等当前回合结束。模型读到普通报告文本，浏览器通过 `ReportBody` 渲染；coordinator 可继续 `read`、`message`、`answers`、`look`，再决定 `tell`、`resolve` 或 `stop`。

如果插件被禁用、线程 worker 崩溃或线程在运行时离开工作区，`onRunEnd` 不会到达服务端。服务端每分钟运行的 `sweep` 会发现会话的 `touchedAt` 有新变化，等待 30 秒到达窗口后写入一条 `missed` 报告并告诉 coordinator 应查看哪个线程；它不重建丢失的结果。`sweepOne` 还负责恢复或创建 coordinator 自己的会话、读取存活子会话、对残留忙碌但没有 worker 的会话调用一次 `SessionControl.answer`、标记离开的线程并投递积压报告。

## 权限与工作区边界

Coordinator 的线程继承协调工作区的会话默认值，并和 coordinator 一起在同一个工作区文件夹中以 Roam 服务账号运行，使用 Roam 默认的工具集。它没有创建 Git worktree 或文件系统沙箱；代码修改线程的提示词会建议自己建立 worktree，但插件不会替它创建或清理。私有会话对 coordinator 不可见，但 guest 和线程仍会在提示词中得到工作区目标。可选的 Approvals 插件只覆盖 Bash 命令，不是完整的权限系统。

因此，在 Midi Rill 中安装或启用 Coordinator 不会让 Midi 工作获得终端 Rill CLI 的 Ask for approval、Approve for me、Full Access、Read Only 四档权限模式，也没有工作区 Bubblewrap 沙箱。Coordinator 的数据留在 Roam profile，而不是终端的 `~/.rill/runtime.sqlite`。Rill 当前的托管流程只保证它的源码身份、兼容性、加载、备份和恢复；线程真正运行模型后的协作行为还需要在后续验收中观察。

## 与 Rill 的兼容性

Coordinator 的 `package.json` 声明 `@earendil-works/pi-roam` peer 范围 `^1.12.0`，`plugin.json` 要求 `pi.harness`、`pi.sessions`、`pi.coding`、`pi.transcript`。它只导入 Roam 公开的 `v1` 子路径以及 React/Elanor 包；Rill 的 1.12.0 补丁只改发现、MCP 文件来源、文件列表和 Durable Node 环境，不改变 Coordinator 导入的会话、harness、Web 或存储契约。静态类型检查已经在这组版本上通过；实际安装与加载由 Midi Rill 的[受管插件生命周期](../walkthrough/midi-rill.md#命令与事务)验证。

一个后续升级要重新检查的细节是：Coordinator 使用 `switchesTools` 的 `own` 回调，并构建一个 `make` 工具，其执行闭包通过捕获函数读取会话当前对象。这些接口存在于 1.12.0，但上游工具开关 worker 实现在其后版本有变化；升级 Pi Roam 前必须重跑 `plugin check`、类型检查和受管插件的兼容检查，Rill 的 `upgrade --check` 已经把这些检查纳入候选验证。

## 学习问题

1. Coordinator 为什么不自己创建任务表，而是复用 Roam 的会话和 Pi Durable 的条目？如果要为线程增加“等待另一个线程”状态，应该改哪一层？
2. `sweep` 发现线程的 `touchedAt` 变化但没收到 `onRunEnd` 时，为什么只写 `missed` 报告而不尝试从对话记录重建答案？
3. 如果在 Rill CLI 中给 Midi 启用 Coordinator，为什么现有的四档权限模式不能自动约束 Coordinator 的线程？你会如何设计一个显式的交接或授权边界？
4. 受管插件校验为什么要求 `copy.json` 中的 commit 与允许列表完全相同，而不是只检查 `plugin.json` 的版本号？

继续阅读：[Pi Roam 参考](./pi-roam.md)、[交互式 Midi Rill](../walkthrough/midi-rill.md)、[托管 Coordinator 插件](../journal/coordinator-plugin.md) 和[系统架构](../architecture/overview.md)。
