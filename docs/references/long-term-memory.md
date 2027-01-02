---
title: 长时记忆研究（MemFS v2）
---

源码基线：[`555cfe1`](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c)。

# 长时记忆研究

Phase 4 步骤 1.2a 的调研比较了三种个人记忆存储路线，并选择 Route C：以 owner 可编辑的 Markdown 文件（MemFS v2 布局）加独立 SQLite 元数据存储，复用 Roam 的公开接口。调研记录与设计文档位于 rill-agent 源码仓库的 [`docs/reference/long-term-memory/`](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/reference/long-term-memory)（[README](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/reference/long-term-memory/README.md)、[options](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/reference/long-term-memory/options.md)、[Letta 对比](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/reference/long-term-memory/letta-comparison.md)、[设计](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/reference/long-term-memory/reflection-design.md) 和 [集成设计](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/docs/reference/long-term-memory/integration-design.md)）。

## 三种路由

| 路由 | Rill 能用什么 | 边界 |
|---|---|---|
| A. Roam 作为记录存储 | Markdown 文档 + 插件表 + 插件 remote | 记录生命周期跟随 Roam；需要显式授权文档或独立查询入口；transcript 搜索不能给出 owner 编辑过的当前事实 |
| B. 独立记忆包或服务（Mem0、Hindsight、Letta Agent SDK 等） | 自带存储、提取策略或服务 | 每个引擎拥有自己的存储、提取策略或服务；需要逐项实现来源校验、删除边界和迁移 |
| C. owner 文件 + 独立 SQLite，使用 Roam 公开接口 | 可编辑 Markdown 树 + SQLite 元数据，通过 Roam 的 Search/Context/Data/Chord/Durable 接口 | 没有新的 npm 包、服务或嵌入模型；Rill 自己实现文件一致性、来源校验、墓碑和迁移 |

Route C 保留了 A 的优势（数据留在 owner 可编辑文件，模型可切换），同时 B 的检索成本与迁移风险没有进入设计。

## Rill 实际借鉴的部分

- **复用 Roam 公开接口**：搜索（`SessionSearch.search` 等）、上下文工具（`SessionSearch` 的 worker 变体）、Markdown 文档契约、Chord 的 SQLite 访问，以及 Durable 的 `GenerationTask.onRunEnd` 和自定义 `defineTask` 后台任务。这些接口提供会话访问校验；Rill 没有读取 Roam 内部搜索索引。
- **MemFS v2 文件格式**：Rill 适配了 Letta Code 的 MemFS v2 编译规则和 frontmatter 辅助（根文件 `human.md`、`persona.md`、`MEMORY.md` 固定为核心；一级外部目录带各自的 `MEMORY.md` 索引；外部文件按需读取）。Letta Code 以 Apache-2.0 发布，许可证与声明保留在 rill-agent 的 [`LICENSES/Apache-2.0.txt`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/LICENSES/Apache-2.0.txt) 和 [`THIRD_PARTY_NOTICES.md`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/THIRD_PARTY_NOTICES.md)。Letta 的客户端和服务器代码没有复制。
- **有界模型调用返回 JSON 编辑**：Hermes 的后台 agent fork 思路被压缩成“当前 chat model 对有界批次返回 JSON edits，服务端校验证据后一次性提交”。Rill 没有把工具赋予 reviewer，也没有引入第二个 reviewer 模型。
- **版本控制与忘记边界**：Git 仓库是版本 authority，SQLite 是可重建元数据；忘记删除当前文件并记录墓碑，旧 Git commit 和已推送历史仍保留被遗忘文本（不重写历史）。
## 检索边界（调研事实）

- 在 13 个合成查询中，字面子串检索和带回退的 trigram 索引各返回 9 个正确段落并正确拒绝 2 个问题，都漏掉 2 个 paraphrase。
- 用真实模型做翻译查询试验时，能找到中文记录，但没有建立通用的召回率。
- 实现后，旧 assistant 回复、memory 结果和压缩摘要会被 worker 在下一次请求前重新校验；被遗忘或失效的证据会被 withheld 提示，而不是静默沿用。

## 当前实现要点

以下要点按源码基线 `555cfe1` 的 committed 源码验证。

- `memory-worker` 的 `experiences` 查询：等待后台 worker 就绪（冷启动等待）、总搜索时间有界；query 替代词最多 6 个（每个命中 +4）、分词词最多 24 个（每个命中 +1），文本超过 800 字符或含 secret/注入特征的 entry 被跳过，返回最多 3 条。`verifySource` 校验证据，要求 entry 存在、作者是该 person、quote 出现在其文本中。
- `memory_recall` 工具命中多个候选时由一个有界的 read-only recall agent 选出最强的单条证据，工具结果只保留该条。
- recall 只返回已登记私有输入的私有会话证据；会话转为共享或证据被撤销后，旧证据即作废，不再沿用。
- Reflection 是有界的多步工具对话：系统提示改为 Rill 的 private Reflection agent 指导（Initialize / Maintain core memory / Maintain deferred memory / Procedures / Tools），用 `read_memory`、`stage_memory`、`commit_memory` 工具逐步构建 draft，`stage_memory` 的 evidence 必须是某个 user message 的精确子串，`procedures/` 不得包含代码块或 shebang，`commit_memory` 提交后才产出 edits；总 token 预算 48000，单步最多 2400 tokens，最多 8 个步骤，最多 48 个工具调用；可通过 `RILL_REFLECTION_MODEL` 覆盖 Reflection 使用的模型。
- **暂存内容持久化**：每次 stage 和 commit 准备都会把 draft（staged edits、ready 标记、原始输出、已完成步数、累计用量）写进运行中的 `runs` 行。恢复只继承同一批次、快照与触及路径仍匹配的过期/失败/取消 run 的 draft；owner 编辑、批次变化或 forget 会丢弃它，成功与冲突在一次受检提交后清除。已完成的 draft 在重启后直接整合，不再发一次模型请求。draft 端点限制在自己的运行会话内并遵守暂停。
- **Memory 页面 Graph 标签**：图逻辑在纯模块 [`packages/midi/graph.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/packages/midi/graph.ts)，没有引入 d3-force、d3-zoom 或图表依赖。分组盒放在互不重叠的 envelope 内，成员按标签感知网格加力分离放置；节点从分组内随机位置出发，经确定性力步进沉降，图在两帧动画后用 420 ms 淡入缩放进入。7 秒数据轮询在文件、链接与 Skill 未变时保留布局与位置；`prefers-reduced-motion` 直接显示沉降后的图。按钮与键盘缩放锚定视图中心，滚轮与双击锚定指针，双指捏合保持中点世界坐标，重置恢复适配视图，拖拽把节点限制在分组内。
- **路径与 Git 加固**：路径归一化拒绝每一个点前缀段（不只是 `.pi`），并仍拒绝绝对路径、父级穿越、过深层级与 Skill 路径。暂存后 Git 提交会移除 worktree 对象缺失、非常规文件、符号链接或硬链接的缓存条目，因此 `git ls-tree` 不会出现 `120000` 条目。存储读取与搜索跳过链接，只导入根内的常规文件。
- 推送前校验解析后的目标必须是私有 GitHub 仓库或私有本地 bare 仓库。

## 教训（postmortem）

| 编号 | 标题 | 要点 |
|---|---|---|
| [029](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/postmortem/029-memory-agent-tools-and-cold-recall.md) | 模拟工具调用掩盖了缺失的 provider 声明，冷 Recall 漏掉证据 | Pi AI 从首条 system message 读 `toolsAdded`，写在那里会被忽略；首个请求只广播 draft 工具，一次显式 completion 结束 run；recall 等待源 harness 与 settings 就绪并限制搜索时间。 |
| [030](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/postmortem/030-memory-draft-interruption.md) | 中断的 Reflection run 丢掉暂存 draft | run 记录只存状态、游标、用量和快照，不存 staged edit 列表；现在已完成的中间工作在确认前先落盘。防重复测试不能证明重启后有用工作还在。 |
| [031](https://github.com/carterwayneskhizeine/rill-agent/blob/555cfe177f4a45a24aa85cf205a6e18335f54c5c/postmortem/031-memory-hidden-path-and-symlink.md) | Memory Git 可以暂存符号链接，隐藏路径逃过归一化 | 只检查单个禁用段而不是所有点前缀段；在写 Git 对象的边界上检查解析后的文件系统对象类型，字符串路径检查不是约束检查。 |

## 当前实现与未实现

当前实现（Midi Rill 的个人记忆）见[记忆 API](../api/memory.md)、[主对话入口与个人记忆](../walkthrough/midi-rill.md#主对话入口与个人记忆)和[交互式 Midi Rill](../walkthrough/midi-rill.md)。未实现：嵌入向量检索、语义搜索、主动跟进、跨界面交接。

## 参考

- 调研本身没有安装、构建或运行这些项目；所有结论来自源码阅读和合成数据实验。
