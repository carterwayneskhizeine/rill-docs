---
title: 记忆 API
---

源码基线：[`555cfe1`](https://github.com/carterwayneskhizeine/rill-agent/tree/555cfe177f4a45a24aa85cf205a6e18335f54c5c)。

# 记忆 API

Midi Rill 通过 Roam 插件 remote 暴露个人记忆接口。所有接口都要求操作者绑定到私有 owner（每个 owner 一个记忆目录 `~/.rill/memory/<owner hash>/`），且 memory 系列请求在 owner 处于暂停（`set-paused`）时被拒绝。recall 系列只返回已登记私有输入的私有会话证据；会话转为共享或证据被撤销后，旧证据即作废。

## Remote 一览

| Remote | 版本 | 参数/绑定 | 用途 |
|---|---|---|---|
| `main-chat` | 1 | 无参数 | 打开或解析 Rill 主对话（每 owner 一个，名称 "Rill"） |
| `memory` | 3 | 无参数 | 记忆管理：`manage` action |
| `recall` | 2 | 需 `session` 绑定 | recall 搜索、目录、读取、历史、校验证据 |
| `learning` | 1 | 需 `session` 绑定 | 自动学习任务的 recover/config/read/draft/claim/finish |
| `memory-worker` | 2 | 需 `session` 绑定 | 后台 worker 的 catchUp/experiences/verifySource |

## 模型可见工具

这些工具由 memory 插件注册为 model 工具（`direct: true`，仅模型调用），每个工具都只有一个 `query: string` 参数：

| 工具 | query 语义 |
|---|---|
| `memory_search` | 最多 4 个短字面替代词（用 `\|` 分隔，含中英文翻译） |
| `memory_catalog` | 空 query 列出记忆文件路径和简短描述（最多 60 个文件） |
| `memory_read` | 从 `memory_catalog` 或 `memory_search` 获得的精确路径读取一个文件；超出约 14KiB 的单文件报 too_large |
| `memory_history` | 某个活动记忆文件的原始私有聊天证据（需先 `verifySource`） |
| `memory_recall` | 找早先的私人经历，最多 6 个短字面替代词；命中多个候选时由一个有界的 read-only recall agent 选出最强的单条证据 |
| `memory_remember` | 立即保存明确的 durable 事实或偏好；query 是 `path\|text` 或纯文本 |
| `memory_correct` | 立即修正现有记忆文件；query 是 `path\|替换文本` |
| `memory_forget` | 立即忘记一个记忆文件并阻止自动重建；query 是精确路径 |

## `main-chat`

`open` 无参数，返回 session id（存在则复用名为 "Rill" 的私有 session，且被序列化，不会并发打开）。`resolve` 参数 `{ person: string }`，返回状态字符串：`ok` / `none` / `pending` / `retired` / `invalid` / `denied` / `error`。

## `memory.manage` actions

`manage` 的参数集合为 `action`、`path`、`title`、`description`、`content`、`links`、`expectedVersion`、`changeId`、`side`、`query`、`paused`、`text`、`limit`、`newPath`、`sha`、`remote`、`commitPath`。

| action | 含义 |
|---|---|
| `status` | 记忆状态（文件数、目录、Git 状态等） |
| `files` | 列出记忆文件路径与描述 |
| `file` | 读取指定记忆文件 |
| `search` | 按 query 搜索记忆（替代词用 `\|` 分隔） |
| `save` | 保存/更新一个记忆文件（需完整参数） |
| `delete` | 删除一个记忆文件 |
| `rename` | 重命名一个记忆文件 |
| `delete-all` | 删除所有记忆 |
| `history` | 查看记忆变更历史 |
| `restore-change` | 恢复一条变更 |
| `export` | 导出备份（JSON） |
| `restore-backup` / `import-backup` | 恢复/导入备份 |
| `set-paused` | 设置暂停（暂停时内存请求被拒） |
| `git-history` / `git-commit` / `git-status` / `restore-git-commit` | Git 仓库操作 |
| `configure-remote` | 配置可选私有 Git remote |
| `skills` | 列出可加载的 Skill |

## `recall.resolve`

参数 `{ person, provider, operation, query, turn }`，operation 为 `access`、`recall`、`core`、`search`、`catalog`、`read`、`history`、`recheck`、`remember`、`correct`、`forget`。`access` 以当前 turn 为锚点记录私有输入并决定可见性；`recall` 在最多 8 个有私有输入的会话里调用 `memory-worker.experiences` 搜索，每会话最多 64 个 entry、总计最多 6 条记录、总时限 12 秒。写类操作（`remember`/`correct`/`forget`）会先做 `access`/`recheck` 校验；`recheck` 用于把已过期的旧结果重新校验证据。整组 recall 请求在 owner 暂停时以 `blocked` 拒绝。

## `learning.resolve`

参数 `{ person, operation, data }`，operation 为 `recover`、`config`、`read`、`draft`、`claim`、`finish`。

- `recover` 重置本会话过期、失败或取消的 run；`config` 返回暂停状态与学习游标。
- `read` 读取某个 run 的 draft 源文件，用于 Reflection 在中断后读回自己暂存的内容。
- `draft` 把一次 Reflection 的暂存 edits、ready 标记、原始输出、步数和用量写进 `runs` 行；暂停时返回 `status: "paused"`，缺少 `runId` 或 `runId` 超过 120 字符时返回 `status: "rejected"`。恢复只继承同一批次、快照与触及路径仍匹配的 draft，owner 编辑、批次变化或 forget 会丢弃它。
- `claim` 领取一个学习批次（`fromCursor`/`toCursor`/`entryCount` 必须是合法整数，`entryCount ≤ 200`），`finish` 以 `ok`/`error`/`cancelled`/`timeout` 结算并记录用量。

## `memory-worker`

`catchUp` `{ person }` 触发后台学习任务补跑；`experiences` `{ person, entries, query }` 查询指定 entry id（最多 64 个）对应的 owner 输入文本，用 query 替代词（最多 6 个，每个匹配 +4）和分词词（每个匹配 +1）打分，返回最多 3 条；`verifySource` `{ person, entry, quote }` 校验证据：entry 必须在主会话中存在、作者是该 person、且 quote 出现在该 entry 的用户文本/消息文本中（不允许 secret 和注入）。

## 相关文档

- 调研与设计：[长时记忆研究](../references/long-term-memory.md)
- 主对话入口与个人记忆：[交互式 Midi Rill](../walkthrough/midi-rill.md#主对话入口与个人记忆)
