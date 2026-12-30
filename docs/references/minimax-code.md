---
title: MiniMax Code
---

[MiniMax Code](https://github.com/MiniMax-AI/minimax-code) 是 Rill Phase 2 终端细化、项目资源加载和 Phase 3 任务协调的参考项目。Rill 的 [源码参考笔记](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/docs/reference/minimax-code/README.md) 和 [技术报告笔记](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/docs/reference/minimax-code/technical-report.md) 记录了阅读时的版本、公开包和源码入口；Rill 没有把 MiniMax Code 作为依赖，也没有运行它或复现它的性能数据。与 Pi 派生项目的并排比较见 [Pi 生态与派生 Harness 调研](./pi-ecosystem.md)。当前实现基线为 [`b67370d`](https://github.com/carterwayneskhizeine/rill-agent/tree/b67370d25725dce76c585180d86fcb83f6812efe)。

## Rill 实际借鉴的部分

以下内容来自 Rill 自己的终端实现，而不是 MiniMax Code 的代码：

- **启动画面与状态栏**：MiniMax Code 的欢迎区和状态栏启发了 Rill 的宽/窄启动画面、空编辑器占位提示和分区状态栏。Rill 的 `brand.ts` 只画自己的标志、真实版本号和两行快捷键，不包含轮播提示、账号通知、changelog 或虚构的更新提示；`status.ts` 只显示真实授权、会话、模型元数据和按共享函数计算的上下文百分比，缺失信息显示 `unknown`。
- **建议下一条消息**：MiniMax Code 使用独立的补全请求、最近三轮文本、无工具无系统提示、答案长度校验和作用域失效。Rill 的 `suggestion.ts` 采用同样的基本思路，但只有单次请求：1,800 token 输入估算上限、1,024 token 输出上限、6 秒超时，在主回合解锁后运行；没有远程开关、缓存、后台队列或遥测，提供本地 `--no-suggestions` 和 `/suggestions off`。
- **工具与权限**：Rill 没有采用 MiniMax Code 的持久权限规则存储。`rill chat` 现在提供四种临时权限模式、替换编辑器的逐次审批框，以及 Approve for me 的显式 Bash 规则分类器；这些规则和模式只属于当前进程，不写入或恢复到保存会话。`rill model` 与 `rill task` 继续只使用启动参数授予的工具和 `operations` 限制。
- **项目指令与 Skills**：MiniMax Code 在 `packages/local-runtime/src/project/instructions.ts` 读取工作区根目录 `AGENTS.md` 并受 32 KiB UTF-8 预算限制，`packages/agent-modules/skills/src/registry.ts` 维护按作用域排序的 Skill 目录、诊断、缓存和目录监视，`agent-skill-preload.ts` 与工具调用复用同一个读取器；它还会记录会话已加载的 Skill，并据此再次启用工具或预加载正文。Rill 只采用这种按需披露的基本思路：`--trust-project` 控制项目指令和项目 Skill 的加载，系统提示词先放目录元数据，模型通过 `skill` 工具按名称读取正文和附件；Rill 只在本回合记录已加载名字以避免重复正文和检查附件请求，加载 Skill 不会增加任何工具或权限。实现见 [项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)。
- **本地 MCP 工具**：MiniMax Code 的 `packages/agent-modules/mcp/src/runtime` 复用并池化 SDK 连接，管理传输和工具名分配；stdio 适配器从宿主环境启动并合并服务器设置，`local-runtime-v2` 的 MCP 服务解析项目和会话配置并把服务器工具映射到运行时名称。Rill 没有复用它的连接池，而是用 `@earendil-works/pi-mcp` 在每个回合启动一个新进程、只接受一份显式配置和很小的固定环境，因此每回合要重新握手和发现，但跨会话不保留空闲服务器，也不继承旧授权。实现见 [本地 MCP 工具](../walkthrough/mcp-tools.md)。
- **Harness 效率**：Rill 第五步仍在进行，目前只有默认关闭的实验性 `history` 检索、较短摘要指令、只向摘要输入缩短旧的大 `read` 结果和可重复的发布任务比较；MiniMax Code 的工具输出处理、缓存友好上下文组装、流完整性和循环检测仍作为后续研究参考，没有被移植为默认行为。实现和测量边界见 [Phase 2 第五步日志](../journal/phase-2-step-5.md)。
- **任务记录与恢复**：Rill Phase 3 的 [`rill task`](../walkthrough/saved-tasks.md) 和[后台任务、工作线与委派](../walkthrough/background-tasks.md) 使用已发布的 Pi Durable 管理任务生命周期、独立 worker conversation 和结果收据，同时保留从 Pi Durable、Orca、GSD Pi 和 Batty 学到的记录形状（意图与结果、任务与 attempt 分离、未知结果、单写者和检查判定），而不是 Bunny 的工作线实现。MiniMax Code 的 workline、assignment queue 和 report batching 启发了 Rill 的工作线分组和任务查询；Rill 当前已有 `workline` 父任务、`delegate`/`rill task dispatch`、两槽并发队列、`task_status`/`rill task wait` 和 `/tasks group`，但没有持续进度流或调度器。

## 尚未采用的参考方向

[工程路线](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/docs/phase.md) 把这些方向列为后续计划或候选，不代表 Rill 已经实现：

- MiniMax Code 的 Pi 派生运行时和 TUI 引擎来自内嵌源码；Rill 目前只使用已发布的 `@earendil-works/pi-*` npm 包。
- 程序化工具调用（PTC）仍被记录为效率研究参考，需要在 Rill 自己的有界工具调度和权限检查下单独评估。
- Bunny 工作线和后台协调是 Rill 第三步命名工作线、Durable 父任务、并发队列、独立取消和当前状态查询的参考；Rill 没有跨会话协调器或调度器。
- MiniMax Code 的公开 `@minimax-ai/code-sdk` 通过启动 `mcode exec` 客户端工作，适合评估为可选外部编码代理；它不会替代 Rill 的对话/任务记录和工具权限。

## 学习建议

阅读 [源码参考笔记](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/docs/reference/minimax-code/README.md) 时对照 [交互式终端 `rill chat`](../walkthrough/interactive-chat.md)、[建议下一条消息如何生成](../walkthrough/suggestions.md)、[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)、[本地 MCP 工具](../walkthrough/mcp-tools.md)、[保存的任务与崩溃恢复](../walkthrough/saved-tasks.md)和[后台任务、工作线与委派](../walkthrough/background-tasks.md)，区分三类事实：MiniMax Code 源码里观察到什么、Rill 实际实现了什么、路线中仍只是计划什么。参考项目的性能数字是作者的评测结果，不是 Rill 的测量。
