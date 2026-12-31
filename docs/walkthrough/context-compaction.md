---
title: 上下文预算与压缩
---

源码基线：[`a360db5`](https://github.com/carterwayneskhizeine/rill-agent/tree/a360db5911399266869808a2f39030b27398fb3c)。

模型窗口有限，而当前系统指令、工具声明、项目指令、Skill 目录或选中正文、恢复的历史和本轮工具结果都会进入请求。上下文工程在 Rill 里分成两层：Pi Durable 执行原生压缩任务、选择更早的条目范围并保存压缩条目；Rill 在模型流包装和 `CompactionTask` 钩子里计算预算、决定是否强制压缩、保护当前回合、记录压缩前后的报告，并在仍放不下时停止。模型访问路径见[一次模型请求如何完成](./model-request.md)，保存会话的存储与恢复见[会话保存与恢复](./saved-sessions.md)。

## 1. 预算公式

[packages/agent/src/context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/context.ts#L33-L58) 定义所有位置共用的预算：

```ts
const window = Math.min(contextWindow, windowLimit ?? Infinity);
const outputLimit = Math.min(maxTokens, Math.floor(window / 4));
const margin = Math.ceil(window / 10);
const inputLimit = window - outputLimit - margin;
```

- `window` 是所选模型声明的上下文窗口；环境变量 `RILL_CONTEXT_WINDOW` 经 [`contextWindowLimit()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/execute.ts#L33-L42) 解析为安全正整数，只能调小，不能扩大模型窗口。非法值在联系模型前报错。
- `outputLimit` 为回复和摘要请求保留至多四分之一窗口，且不超过模型的最大输出。
- `margin` 为估算误差保留 10% 窗口。
- `inputLimit` 是实际发送请求的输入上限。

[`contextSnapshot()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/context.ts#L47-L58) 用 Pi AI 的 `estimateMessageTokens()` 估算每条消息内容，并给每条消息加 8 token 的结构开销；返回总 token、`windowPercentLeft` 和 `inputPercentLeft`。供应商实际计费的 token 与本地估算可能不同。

每回合预检使用的上下文由 `createInitialSystemMessage(current.systemPrompt, declarations)` 和当前用户消息构成；当前系统提示词包含内置 Rill 身份、模型 ID 说明、可选的 `RILL_SYSTEM_PROMPT`、工作区路径与文件权限、受信任的项目指令、Skill 元数据目录或选中的 Skill 正文。MCP 工具声明和本轮显式工具也计入；未选中的 Skill 正文和附件不在预算中。压缩前历史投影还会应用 `historicalMessage()` 的旧 Skill/history 省略和截断工具片段清理。

聊天状态栏也在客户端用同一套函数估算：`chat.ts` 的 `updateStatus()` 用当前模型、资源、待选 Skill、工作区工具、`skill`/`history`、已连接的 MCP 声明、`delegate` 和（会话曾有任务时）`task_status` 构造系统消息和历史，交给 `contextSnapshot()`；页脚显示 `Context N% left`，`/session` 的 `formatContext()` 同时显示窗口和输入预算百分比。它们不发送请求，也不改变持久状态。

## 2. 回合开始前：预检与强制压缩决定

[`conversation.run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 在安装 extension 和提交输入之前做两次估算：

```ts
const input = contextSnapshot([system, user], ...);                         // 当前系统提示词 + 工具 + 本次用户输入
const earlier = safeHistory(context.messages, false).filter(notSystem);
const projected = contextSnapshot([system, ...earlier, user], ...);         // 加上恢复的较早历史
```

- 如果 `limits.outputLimit < 1` 或 `input.tokens > limits.inputLimit`，本轮**不联系模型**：关闭刚刚连接的 MCP，直接发出 `finish` 报告，`reason: "error"`，错误为 `Context exceeds the input budget for the current prompt and tools.`，同时带上 `context`（预算与估算值）、`resources` 诊断和可选的 `mcp` 状态。这样超大项目指令被截断、Skill 过长等资源问题仍能出现在结构化报告里，而不是提前变成参数错误（[事故 012](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/012-durable-context-reporting.md)）。
- 否则设置正常的压缩参数交给 Durable：

  ```ts
  reserveTokens   = Math.min(window, window - inputLimit + estimateTextTokens(systemPrompt))
  keepRecentTokens = Math.min(12000, Math.floor(inputLimit / 2))
  backgroundTokens = 0
  ```

  `reserveTokens` 包含为输出、误差余量和当前系统提示词预留的空间；Durable 在选择压缩范围时保留最近的 `keepRecentTokens`。`backgroundTokens: 0` 让 Durable 不在空闲时后台压缩。

- `forceCompaction = projected.tokens > limits.inputLimit`：即使当前单条提示词加工具能放下，加上历史后就超限时，Rill 在 `GenerationTask.beforeRequest()` 钩子里执行一次 `conversation.configure({ compaction: { ...compaction, reserveTokens: selected.contextWindow, keepRecentTokens: estimateMessageTokens(user) } })`，然后在真正发出请求前把开关复位。这要求 Durable 在生成前做原生压缩，并尽量保留当前用户消息；正常参数留给后续回合。

`conversation.commit()` 会把模型、推理档位、扩展和压缩设置作为回合一并保存；输入以 `requestId: turn` 提交，`whenBusy: "reject"`。

## 3. 每次模型请求前的预算闸门

被包装的 `streamSimple` 在每次向供应商发请求前都重新估算，而不只在回合开始时估算一次——工具调用后历史会变长，上下文可能已经不再放得下。

在 [conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L124-L171) 中：

1. 构造 `modelContext(current.systemPrompt, getCurrentTools(request.messages), request.messages)`：用当前系统提示词和本轮工具声明创建系统消息，再接上 `safeHistory(request.messages, true)`。`includeCurrent = true` 时，最后一条 `user` 消息及其之后的内容保持原样，更早消息应用 `historicalMessage()`；系统消息被过滤掉，由当前系统提示词替代。
2. 计算 `contextSnapshot(...)`。第一次请求时初始化 `report.context = { ...limits, estimates: [] }`，每次请求都把 `budget.tokens` 追加到 `estimates`。
3. 如果本回合有压缩报告并且 `tokensAfter` 尚未填写，把这次估算写入 `tokensAfter` 并发出 `compaction: complete` 事件。
4. 如果 `outputLimit < 1` 或 `tokens > inputLimit`，设置 `halt = "The conversation exceeds the configured context window."` 并抛错，供应商不会收到这次请求。
5. 否则调用原始 Pi AI `streamSimple()`，用清理后的 `messages` 替换原请求消息，传入 `maxTokens: outputLimit`、`apiKey: current.key` 和 `maxRetries: 0`，然后累计 `modelCalls`、事件和用量。

所以预算检查覆盖系统提示词、工具声明、较早历史和当前回合的每条新消息；压缩后仍放不下时，本轮失败而不是发送超限请求。

## 4. 原生压缩、当前回合保护与摘要用量

```mermaid
sequenceDiagram
    participant D as Pi Durable
    participant H as CompactionTask 钩子
    participant AI as 包装后的 completeSimple
    participant S as pi-ai 原始 stream
    participant R as 包装后的 streamSimple
    D->>D: 决定压缩，规划保留更早条目的压缩范围
    D->>H: beforeCompact(compaction)
    alt firstKept 会切到当前回合
        H-->>D: decline
    else 允许压缩
        H->>H: 用当前 reply 投影计算 tokensBefore
        H-->>D: 允许
        D->>AI: 摘要请求（无工具，较早历史）
        AI->>S: 原始 stream（不经过聊天事件）
        S-->>AI: 摘要消息与 usage
        AI->>AI: 累加 usage / modelCalls，发出 compaction running/error
        AI-->>D: 摘要结果
        D->>D: 保存 CompactionEntry，原条目保留
        D->>R: 下一次回复请求
        R->>R: 用同一 reply 投影计算 tokensAfter，发出 complete
        R->>S: 发出压缩后的回复请求
    end
```

### 保护当前回合

[`CompactionTask.beforeCompact`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 读取 `LiveDoc`，拿到当前运行的起始条目 `live.run.first`。如果 Durable 计划的 `compaction.firstKept > live.run.first`，说明切点落在当前回合内部，钩子返回 `{ kind: "decline" }`，拒绝这次压缩。这样可以压缩更早的完整回合，但不会把当前用户问题、已经执行的工具或当前回复切掉。

### 压缩前后的同一投影

允许压缩时，钩子用 `modelContext(current.systemPrompt, declarations, history.messages)` 和压缩前的完整历史计算 `current.beforeCompaction`；这就是 [事故 012](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/postmortem/012-durable-context-reporting.md) 修复后的“压缩前 reply 上下文”估算。压缩后，下一次 `streamSimple` 用相同的 `modelContext()` 和清理过的请求消息计算 `tokensAfter`。两者口径一致，报告不会拿独立摘要输入和带当前提示词的回复输入相比。

摘要请求本身走 [`completeSimple`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L62-L91)：

- 只有存在当前 launch 且 `beforeCompaction !== undefined` 时才允许，否则报 `Compaction needs current launch permissions.`；
- 检查 `RILL_MAX_CALLS`，对摘要输入执行 `safeHistory(request.messages, false)` 后再估算；超过 `inputLimit` 时报 `The summary exceeds the configured context window.`，不调用供应商。摘要输入估算作为 `compaction.inputTokens` 单独报告，`tokensBefore` 仍是上面的 reply 投影；
- 建立 `compaction` 报告（`tokensBefore`、`modelCalls`、`inputTokens`、`outputLimit`、`usage`），发出 `compaction: running` 事件，增加 `modelCalls`；
- 调用**原始** `stream()` 而不是实例的 `completeSimple()`：既防止递归调用自身，也让摘要文本不进入聊天的回复流。摘要请求不带工具，只包含压缩所需的历史投影，之前回合成功的 `skill` 正文和 `history` 输出已经替换为省略提示；当前项目指令、选中 Skill 正文和 MCP 声明不进入摘要；
- 摘要消息的 `stopReason` 不是 `stop` 时发出 `compaction: error` 报告；抛出错误时同样如此；错误结果经过 `safeError()` 脱敏。摘要 token 加入本回合 `usage` 并转发 `usage` 事件。

Pi Durable 保存 `CompactionEntry`，原始条目仍保留在数据库。后续请求使用摘要和近期完整历史；摘要可能遗漏细节或写错内容，审计和核对原始证据仍然要看原条目。

### 摘要用量的持久化

Durable 的用量账本包含摘要调用，但摘要没有对应的 assistant 条目，因此重新打开会话时只从回复条目累加会漏掉摘要。`run()` 在提交结束后，如果本次有压缩报告，会把 `{ entry, calls, usage }` 写进会话的 `SummaryUsage` 文档（[conversation.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564)），其中 `entry` 是本轮带用户输入的用户条目 ID。`view()` 找到最后一条含用户消息的条目，只有 `SummaryUsage.entry` 与之匹配时才把摘要调用数和 token 加回 `modelCalls` 与 `usage`。这样重启后 `/session` 的上一回合 token 数和压缩后的上下文百分比仍然一致，而 `/new` 的新会话不会继承旧的摘要用量。

### 手动压缩：`/compact [instructions]`

聊天中的 `/compact` 调用运行时 `compact` 操作，它在 `TurnOptions` 上设置 `manualCompact: true` 并走 `conversation.run()` 的专用分支，而不是正常生成循环：

1. 读取当前会话的 `agent` 配置和有效上下文，用与普通回合相同的 `contextSnapshot()` 估算当前 token，并把当前供应商密钥、系统提示词空字符串、调用上限、窗口限制、事件回调和 `signal` 放进 `Active`。
2. 把 `compaction.keepRecentTokens` 设为当前估算的约四分之一（最少 1、最多 12,000），提交模型和压缩配置后创建 `ProviderDoc.sessionId` 对应的 `Active`。
3. 调用 `conversation.compact(request.prompt || undefined)` 启动 Durable 原生压缩任务；用户给出的文字会作为摘要指令，测试确认 `test cancellation` 也会进入摘要请求。`Esc` 或取消信号通过 `conversation.abort()` 中止任务，错误返回 `Compaction cancelled.`。
4. 等待任务完成并确认 `outcome.status === "completed"`；没有可压缩的早期条目时返回 `No earlier messages to compact.`。若摘要成功且报告里已有压缩条目，立即重新估算当前上下文写入 `tokensAfter`，返回 `{ ...report, reason: "stop" }`。
5. `finally` 恢复调用前的模型和压缩配置，因此手动压缩不会把临时的 `keepRecentTokens` 留到下一回合。原始条目仍保留；下一次打开会话时视图按压缩头重建活跃历史。

运行时再把压缩报告的 `tokensBefore`、`tokensAfter`、摘要用量和会话视图返回给聊天，聊天显示 `Compacted context: <before> → <after> estimated tokens. Summary: <usage> tokens.`。聊天中的预览导出通过 `transcript()` 跳过 `CompactionEntry`，所以压缩前的用户和助手消息仍可导出，但摘要文本不进入导出文件。

## 5. 失败与停止路径

| 情况 | 行为 |
|---|---|
| 当前提示词 + 工具本身超限 | 预检发出带 `context`、`resources`、`mcp` 的结构化 `finish`，零模型请求，退出 1。 |
| 当前能放下，加上历史超限 | `forceCompaction` 让 Durable 在生成前压缩，保留当前用户消息和近期历史。 |
| 摘要输入本身放不下 | `completeSimple` 报 `The summary exceeds the configured context window.`，不调用供应商，回合失败。 |
| 压缩切到当前回合 | `CompactionTask` 返回 `decline`，本次不压缩；如果仍超限，回复请求前的预算闸门会失败。 |
| 摘要请求失败、被取消或输出长度不足 | 发出 `compaction: error`，回合失败/中止；已保存的写入或工具效果不会回滚。 |
| 压缩后仍超过输入预算 | `streamSimple` 设置 halt 并抛错，不发送超限请求。 |
| 达到 `RILL_MAX_CALLS` | 下一次模型请求（包括摘要）前检查失败，报告 `Call limit reached.`。 |

工具调用期间的历史变化也会在每次请求前重新检查；如果当前回合的工具输出把上下文撑到超出预算，同样会在下一次请求前停止。取消信号会传到摘要请求和正常请求。

## 6. 测试与实验

- [packages/cli/test/chat-work.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-work.test.ts) 的上下文测试在 tmux 中比较压缩前、压缩后、`/new` 和新开进程重开会话后的状态，确认摘要调用计入上一回合、百分比一致且新会话不继承旧用量。
- [packages/cli/test/chat-commands.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/a360db5911399266869808a2f39030b27398fb3c/packages/cli/test/chat-commands.test.ts) 验证 `/compact test cancellation` 的摘要指令到达摘要请求后按 Esc 返回 `Compaction cancelled`，以及 `/compact preserve colors` 完成压缩并报告前后 token。
- [packages/cli/test/resources-cli.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/resources-cli.test.ts) 验证 headless 保存会话中的压缩：捕获真实请求体，确认摘要源包含旧用户消息但不含当前项目指令和选中 Skill 正文，压缩后回复包含摘要、当前指令和新提示，旧 Skill 正文和附件没有进入摘要或后续历史，超长项目指令和未选中 Skill 仍计入预算，以及超出预算的预检报告包含资源诊断。
- [packages/cli/test/chat-resources.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/chat-resources.test.ts) 验证聊天压缩保留当前指令和选中 Skill 的提示来源，以及过长选中 Skill 触发结构化预算显示。
- [packages/agent/test/interface.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/interface.test.ts) 直接测试 `contextLimits()`、`contextSnapshot()` 和状态格式化。
- [packages/agent/test/session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/test/session.test.ts) 和相关模型测试验证历史投影与截断工具片段清理。

用临时 HOME 和脚本化 provider 查看压缩报告，或在一个保存会话后用极小窗口复现：

```bash
read -r -p 'Session ID: ' id
RILL_CONTEXT_WINDOW=8192 ./rill model --session "$id" 'What did we verify?'
```

stderr JSON 中的 `context` 含预算和每次请求的 `estimates`，`compaction` 含 `tokensBefore`、`tokensAfter`、摘要 `inputTokens`、`modelCalls`、`usage`（成功时）。没有真实密钥时运行：

```bash
cd /root/Code/rill-agent
node --test packages/cli/test/chat-work.test.ts packages/cli/test/resources-cli.test.ts
```

思考题：

1. 为什么压缩前后都使用 `modelContext(current.systemPrompt, declarations, history)` 估算，而不是直接比较摘要请求的输入 token 和正常回复请求的输入 token？两种口径分别包含什么？
2. `forceCompaction` 为什么要把 `reserveTokens` 设成整个窗口并让 `keepRecentTokens` 等于当前用户消息？如果沿用正常压缩参数，历史超限时会怎样？
3. `CompactionTask.beforeCompact` 为什么可以在 Durable 计划之后拒绝压缩？允许它切掉当前回合会造成哪些无法恢复的错误？
4. 摘要为什么必须使用原始 `stream()` 而不是实例的 `completeSimple()`？思考递归与聊天回复流两个原因。
5. `SummaryUsage` 绑定到“最后一个含用户消息的条目”。如果用户打开会话但还没有发送新消息，为什么不会把上一轮的摘要用量错加到新的对话上？
6. 预检失败和压缩后失败都返回 `reason: "error"`，但它们保存了什么、是否需要重新检查工作区？对照 `run()` 的两条路径说明。

继续阅读：[一次模型请求如何完成](./model-request.md)、[会话保存与恢复](./saved-sessions.md)、[工具循环如何工作](./tool-loop.md) 和 [交互式终端 `rill chat`](./interactive-chat.md)。
