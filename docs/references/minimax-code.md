---
title: MiniMax Code
---

[MiniMax Code](https://github.com/MiniMax-AI/minimax-code) 是 Rill Phase 2 终端细化和 Phase 3 任务协调的参考项目。Rill 的 [源码参考笔记](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/docs/reference/minimax-code/README.md) 记录了阅读时的版本、公开包和源码入口；Rill 没有把 MiniMax Code 作为依赖，也没有运行它或复现它的性能数据。

## Rill 实际借鉴的部分

以下内容来自 Rill 自己的终端实现，而不是 MiniMax Code 的代码：

- **启动画面与状态栏**：MiniMax Code 的欢迎区和状态栏启发了 Rill 的宽/窄启动画面、空编辑器占位提示和分区状态栏。Rill 的 `brand.ts` 只画自己的标志、真实版本号和两行快捷键，不包含轮播提示、账号通知、changelog 或虚构的更新提示；`status.ts` 只显示真实授权、会话、模型元数据和按共享函数计算的上下文百分比，缺失信息显示 `unknown`。
- **建议下一条消息**：MiniMax Code 使用独立的补全请求、最近三轮文本、无工具无系统提示、答案长度校验和作用域失效。Rill 的 `suggestion.ts` 采用同样的基本思路，但只有单次请求：1,800 token 输入估算上限、1,024 token 输出上限、6 秒超时，在主回合解锁后运行；没有远程开关、缓存、后台队列或遥测，提供本地 `--no-suggestions` 和 `/suggestions off`。
- **工具与权限**：Rill 没有采用 MiniMax Code 的权限规则存储、审批分类器或逐次审批界面。`rill chat` 与 `rill model` 一样，只使用启动参数授予的工作区工具工厂和 `operations` 限制；历史会话不会恢复授权。

## 尚未采用的参考方向

[工程路线](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/docs/phase.md) 把这些方向列为后续计划或候选，不代表 Rill 已经实现：

- MiniMax Code 的 Pi 派生运行时和 TUI 引擎来自内嵌源码；Rill 目前只使用已发布的 `@earendil-works/pi-*` npm 包。
- 程序化工具调用（PTC）被记录为效率研究参考，需要在 Rill 自己的有界工具调度和权限检查下单独评估。
- Bunny 工作线、任务记录和后台协调是 Phase 3 的参考，需要单独设计和验收。
- MiniMax Code 的公开 `@minimax-ai/code-sdk` 通过启动 `mcode exec` 客户端工作，适合评估为可选外部编码代理；它不会替代 Rill 的 Agent Loop 和任务记录。

## 学习建议

阅读 [源码参考笔记](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/docs/reference/minimax-code/README.md) 时对照 [交互式终端 `rill chat`](../walkthrough/interactive-chat.md) 和 [建议下一条消息如何生成](../walkthrough/suggestions.md)，区分三类事实：MiniMax Code 源码里观察到什么、Rill 实际实现了什么、路线中仍只是计划什么。参考项目的性能数字是作者的评测结果，不是 Rill 的测量。
