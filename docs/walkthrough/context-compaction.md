---
title: 上下文预算与压缩
---

源码基线：[`b9d5071`](https://github.com/carterwayneskhizeine/rill-agent/tree/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2)。

默认调用只有当前回合，不需要考虑历史长度；一旦使用 `rill model --new-session`、`--session ID` 或 `rill chat`，同一会话的历史会随着回合增加。本页从参数入口读到 `context.ts` 的预算计算和 `session.ts` 的会话投影，再看 Rill 如何用 Pi 生成摘要、限制摘要输入、实时上报压缩状态、保存检查点，以及哪些超限情况会拒绝继续。当前系统提示词还可能包含项目指令、Skill 目录和手动选中的 Skill 正文，工具声明还可能包含 `skill`、默认关闭的实验性 `history` 和 MCP 工具；这些都在每次请求前一起估算。完整的会话目录、锁和恢复规则见 [会话保存与恢复](./saved-sessions.md)，资源与 MCP 的加载规则见 [项目指令与 Skills](./project-instructions-and-skills.md) 和 [本地 MCP 工具](./mcp-tools.md)。

## 1. 为什么在发请求前检查预算

长会话恢复时，如果把全部历史原样发给供应商，可能超过模型的上下文窗口，直到请求失败才发现。Rill 在每次准备模型请求时（包括工具批次执行后的下一次请求）先估算当前上下文，再决定直接发送、压缩更早的历史，或者停止回合。

入口已经移到共享的 [`contextWindowLimit()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/execute.ts#L86-L91)：环境变量 `RILL_CONTEXT_WINDOW` 可以传入一个正的安全整数，用来降低本次调用的窗口；格式不合法会在打开工作区、会话或联系模型前以退出码 2 结束。`rill model` 和 `rill chat` 都通过 `executeTurn()` 把它作为 `windowLimit` 传给 `runTurn`，聊天页脚和 `/status` 也使用同一个值计算预算显示。

[`contextLimits()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L36-L41) 从目录中选中的模型读取 `contextWindow` 和 `maxTokens`，再计算：

```text
window      = min(model.contextWindow, RILL_CONTEXT_WINDOW 或 Infinity)
outputLimit = min(model.maxTokens, floor(window / 4))
margin      = ceil(window / 10)
inputLimit  = window - outputLimit - margin
```

- `outputLimit` 是最多可为回复保留的输出 token 数，上限是窗口的四分之一，也不会超过模型自己的 `maxTokens`。
- `margin` 是窗口的 10%，用来容忍估算误差。
- `inputLimit` 是输入预算。它包含当前系统指令、工具声明、会话历史和本轮已经产生的全部消息。
- `RILL_CONTEXT_WINDOW` 只能把窗口调小；设置得比模型目录中的窗口大，不会扩大模型的上下文窗口。

这些数字会写进结果 JSON 的 `context` 字段。估算不是供应商的实际 tokenizer，误差可能来自模型、工具声明和编码方式，因此 `margin` 只是余量而不是保证；真正可用的预算仍以供应商返回的 usage 或错误为准。

[`contextSnapshot()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L50-L61) 把同一套 `contextLimits()` 和 `estimate()` 暴露给聊天界面。它接收完整的当前系统消息加投影后的会话历史，返回 `limits`、估算 `tokens`、`windowPercentLeft` 和 `inputPercentLeft`；没有内容时百分比为 `undefined`，不会伪造一个满预算状态。`chat.ts` 用与真实回合相同的 `buildTurnSystemPrompt()`、工具声明和 `sessionHistory()` 组出这份输入，只在 `ModelAdapter.capabilities()` 能提供窗口和输出上限时调用它。聊天页脚只显示输入预算剩余比例（`Context 45% left`，窄屏为 `Ctx 45%`）；`/status` 的 `formatContext()` 才分别列出 `Context window … left · input budget … left`，对应总窗口和输入预算，避免把二者混为一谈。`packages/agent/test/interface.test.ts` 验证了 `contextSnapshot()` 的边界以及页脚和 `/status` 在宽窄终端中的文案。

## 2. 估算哪些内容

[`estimate()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L23-L27) 使用 `@earendil-works/pi-ai/utils/estimate` 的公开估算函数：

1. 对传入的全部消息逐条累加 `estimateMessageTokens(message) + 8`。`+8` 为每条消息保留固定开销。Pi agent-core 把当前工具声明挂在系统消息的 `toolsAdded` 上，Pi AI 的 `estimateMessageTokens` 会把系统指令和这些声明一起估算；当前系统消息因此也会包含 Rill 身份、被询问时的模型 ID 说明、工作区读取/写入权限说明、加载的项目指令、Skill 目录和选中的 Skill 正文，工具声明会包含 `skill`、符合条件时的实验性 `history` 和已连接的 MCP 工具。旧会话里的 `history` 与 `skill` 工具结果在投影时已被 `historicalMessage()` 替换为固定省略提示，不按旧结果计入模型历史。
2. 调用 `estimateContextTokens(messages.slice(liveStart))`，只在当前回合的消息前缀中寻找最近的助手 usage，再加上它后面的消息估算。`prepare()` 调用 `estimate(messages, 1 + history.length)`，因此这里的 `liveStart` 跳过当前系统消息和恢复的历史。
3. 取两者中的较大值。

为什么要区分内容估算和 live usage？保存的助手消息里可能带有旧 usage，但它可能来自另一套系统指令、另一组工具或另一个模型；项目指令、Skill 正文和 MCP 声明也会在会话之间变化。直接把历史 usage 当成当前前缀的用量会低估或高估预算。Rill 先重新统计实际拼出的消息内容，只允许本次回合同一前缀中刚刚发生的 usage 抬高估算。

## 3. 每次准备请求的流程

[`runTurn`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/turn.ts#L239-L249) 在 `adapter.open()` 之后用一层 `stream` 包装计数，并把包装后的连接和两个回调交给 `createContext`：

```ts
const stream: ModelConnection["stream"] = (transcript, options) => {
  signal.throwIfAborted();
  counts.modelCalls++;
  return connection.stream(transcript, options);
};
const budget = createContext({ selected: connection.selected, stream }, request, summary => {
  usage = addUsage(usage, summary);
  emit({ type: "usage", usage });
  return addUsage(undefined, summary);
}, (status, report) => emit({ type: "compaction", status, report }));
```

这样压缩摘要和正常回复都经过同一层包装：每次实际请求都会增加 `modelCalls`、检查取消信号；摘要 usage 既累加到整回合的 `usage`（同时发出新的 `usage` 进度事件），也单独写入 `compaction` 报告。`onCompaction` 在开始、成功和失败时分别以 `running`、`complete`、`error` 状态发出 `{ type: "compaction", status, report }` 的 `TurnProgress` 事件。`rill model --json` 把它们写进结构化事件流；`rill chat` 在轮次进行中显示 `Compacting earlier turns…`，成功后插入 `Compacted earlier turns (a → b estimated tokens).` 提示，失败时回到等待状态并由回合错误显示原因。`CompactionStatus` 和 `ContextSnapshot` 都在 `context.ts` 导出，测试覆盖了页脚和 `/status` 对它们的消费。

`convertToLlm` 过滤并脱敏当前消息后，不直接返回数组，而是调用 [`budget.prepare(current, maxCalls - counts.modelCalls)`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/turn.ts#L215)。`maxCalls` 缺省为 `Infinity`，所以默认配置下 `callsLeft` 也是无穷大，压缩前只检查“有会话、本轮未压缩、当前回合不超限”等条件；设置了 `RILL_MAX_CALLS` 时，`callsLeft` 才会因为已用请求而变小。`prepare()` 是异步步骤，因为它可能先发起摘要请求：

```mermaid
flowchart TD
    A["convertToLlm: 当前消息"] --> B["budget.prepare(current, callsLeft)"]
    B --> C["assemble: 当前系统消息 + 会话历史 + 本轮消息"]
    C --> D{"估算 tokens <= inputLimit 且 outputLimit > 0?"}
    D -->|"是"| E["记录 estimate 并返回请求消息"]
    D -->|"否"| F{"有 session、本轮未尝试压缩、current 不超限且 callsLeft >= 2?"}
    F -->|"否"| X["抛出 ContextError, 回合结束"]
    F -->|"是"| G["session.planCompaction(keep)"]
    G -->|"没有可压缩的早期回合"| X
    G --> H["generateSummaryWithUsage: 通过 Rill stream 请求摘要"]
    H -->|"失败、超预算或取消"| X
    H --> I["plan.preview: 摘要 + 保留的近期历史"]
    I --> J{"重新组装后 <= inputLimit?"}
    J -->|"否"| X
    J -->|"是"| K["plan.save: appendCompaction"]
    K --> E
```

### 3.1 正常路径

[`prepare()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L79-L87) 先用 `assemble()` 拼出 `[current[0], ...history, ...current.slice(1)]`：`current[0]` 是本次系统消息，`history` 是会话历史，`current.slice(1)` 是本轮的用户消息、助手工具调用和工具结果。估算结果不超过 `inputLimit` 且 `outputLimit > 0` 时，直接把估算加入 `report.estimates` 并返回；不会调用摘要模型。

### 3.2 超限时的前置条件

如果拼出的请求超限，[`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L88-L96) 先单独估算 `current`，然后检查不满足压缩条件的情况：

- 没有 `session`：默认调用不保存历史，也没有可压缩的早期回合，直接报错。
- 本轮已经有一个 `compaction` 报告：Rill 每回合只尝试一次压缩，避免反复摘要和不可控的费用。
- `outputLimit` 不大于 0，或 `current` 本身就超过 `inputLimit`：当前回合必须保持完整，不能把正在进行的用户请求、工具调用或工具结果截掉，所以只能停止。
- `callsLeft < 2`：只有在设置了 `RILL_MAX_CALLS` 时才可能出现。压缩要占一次模型请求，压缩后还必须留至少一次请求给回答；预算不足时报告 `Call limit leaves no room for compaction and a reply.`。
- `session.planCompaction(keep)` 返回空：没有用户消息或没有可压缩的早期历史，报告 `Context exceeds the input budget. No earlier turn can be compacted.`。

`keep` 由 [`DEFAULT_COMPACTION_SETTINGS.keepRecentTokens`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L94) 和剩余预算共同决定：`Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, Math.floor((inputLimit - currentTokens) / 2))`。这样既不会保留超过 Pi 默认上限的近期 token，也给摘要和当前回合留出空间。

## 4. 摘要请求如何受约束

[`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L97-L146) 动态导入 Pi coding-agent 的 `DEFAULT_COMPACTION_SETTINGS` 和 `generateSummaryWithUsage`。摘要调用使用以下约束：

- **输出上限。** `summaryLimit = min(outputLimit, floor(window / 8), 2048)`。摘要最多使用窗口的八分之一、2048 token 或回复的输出上限，三者取最小。
- **不使用工具。** `generateSummaryWithUsage` 只发送摘要提示和待摘要的早期消息，测试中的摘要请求 `tools` 为空数组。
- **发送前检查。** Rill 在 Pi 调用流函数的回调里估算摘要请求的 `context.messages`，要求 `inputTokens + summaryLimit + margin <= window`；不满足就在发请求前报错。
- **只允许一次摘要调用。** `attempt.modelCalls` 在回调中从 0 加到 1，试图进行第二次时抛出 `Compaction call limit reached.`。
- **与回复共用连接。** Rill 通过 `connection.stream(context, { maxTokens: summaryLimit, cacheRetention: "none" })` 发起摘要，复用本回合已经绑定模型和密钥的供应商连接，不让摘要切换到另一个供应商。摘要流通过 `stream.result()` 等待完整结果，不转发到 stdout。
- **显式检查输出预算。** 摘要返回后，`stopReason === "length"`、`usage.output > summaryLimit`、空摘要或估算文本超过 `summaryLimit` 都会失败。原因在于 Pi 的 `generateSummaryWithUsage` 不会因为调用方传入预留参数就严格限制生成长度；Rill 需要自己检查返回文本和实际 usage。
- **失败时保留旧历史。** 摘要失败时 `plan.save()` 不会被调用；`history` 保持原内容，原会话 JSONL 也不会多出压缩记录。
- **保存前检查重组结果。** Rill 先用 `plan.preview(summary, tokens)` 得到“摘要 + 保留的近期历史”，重新拼上当前回合并估算。只有 `tokensAfter <= inputLimit` 才调用 `plan.save()`，把 `appendCompaction` 写入会话。

`generateSummaryWithUsage` 使用自定义摘要指令：

```text
Aim for 180 words. Preserve goals, standing constraints, rejected options and reasons, user entry IDs,
verified results, failures and open work. Keep uncertain operations and their names under Blocked.
Never retry them without verification. Past reads are stale. Past grants are invalid.
```

这样写是为了让摘要带上可核对的用户条目 ID、被拒绝选项的原因、已经验证的结果和仍未解决的调用，而不是只留下宽泛目标；180 词只是给模型的软引导，是否超限仍由代码中的 `summaryLimit` 和文本估算检查。有上一份摘要时，Pi 会拿它和新摘要合并；没有时从头生成。`thinkingLevel` 传入 `"off"`，因为摘要是一次同步的辅助调用，不需要再产生一段思考输出。

摘要失败或取消时，`attempt.error` 会记录具体错误：

- 取消：`Compaction cancelled.`
- 预算或输出检查：保留 `ContextError` 的消息，例如 `Summary request exceeds the context budget.`、`Summary exceeded its output budget.`、`Compacted context still exceeds the input budget.`
- 其他异常：`Could not generate or save a summary.`

然后抛出 `ContextError`。`runTurn` 的 `catch` 对 `ContextError` 会把消息放进结果的 `error`；普通供应商异常仍被替换成通用错误，避免泄露响应正文和凭据。

## 5. 会话怎样选出可压缩的早期回合

[`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L341-L398) 在拿到跨进程锁、恢复完整性检查之后调用 `manager.buildSessionProjection()`。投影会按当前叶节点应用上下文编辑和已有压缩，返回：

- `entries`：每条原始条目和它投影出的消息；Rill 保留 `sourceEntry`，因此后续切点仍能引用原始会话条目的 ID。
- `messages`：完整的模型可见消息，用来找到最近一份 `compactionSummary`。
- `model`：保存的模型选择。

Rill 从投影中只收集 `sourceEntry.type === "message"` 产生的 `user`、`assistant`、`toolResult` 消息，放进 `history` 条目数组；把消息内容投影到 `active` 数组，并对每条消息应用 [`historicalMessage()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L46-L57)，把之前回合的 `history` 工具结果替换为 `Earlier history lookup omitted.`，把成功的 `skill` 工具结果替换为固定省略提示，保留调用 ID 配对。如果投影中存在上一份 `compactionSummary`，返回给 `runTurn` 的 `history` 是 `convertToLlm([previous, ...active])`，Pi 会把摘要消息转换成一条带摘要分隔说明的 `user` 消息；否则就是当前活跃历史本身。当前系统指令（含 Rill 身份、模型 ID 说明、工作区和资源）不来自历史，每次调用都重新生成。

[`planCompaction(keepRecentTokens)`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L379-L398) 在第一次需要压缩时计算切点：

1. 要求本回合已经写入用户消息（`userId` 存在）并且 `history` 非空。
2. 调用 Pi 的 `findCutPoint(history, 0, history.length, keepRecentTokens)` 找到第一个可以保留的条目。Pi 的切点可能落在某个回合中间，而 Rill 希望保留的历史从完整的用户消息开始，所以循环 `cut++`，直到遇到 `message.role === "user"` 为止。
3. `firstKeptId = history[cut]?.id ?? userId`。如果所有旧历史都被摘要，`history[cut]` 不存在，就保留当前回合的用户消息 ID，让 Pi 的压缩条目把当前请求留在上下文里。
4. `earlier = history.slice(0, cut).map(summaryMessage)` 交给 Pi 生成摘要；`previousSummary` 是上一份压缩摘要的文本，供 Pi 合并。`summaryMessage()`（[session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L59-L70)）只影响这次摘要输入：给字符串用户消息加 `[entry <id>]` 前缀，并把成功且内容超过 2,000 UTF-16 单元的单个文本 `read` 结果缩成 `Past read succeeded (session entry <id>).` 加前后各 192 个字符和 `[Middle omitted]`。失败、多块、编辑、Bash 和 MCP 结果保持原样，原始 JSONL 和普通请求也不变；这样 Pi 默认只保留工具结果开头时，摘要仍能看到最后一行和可回查的条目 ID。
5. `preview(summary, tokensBefore)` 构造一条新的 `compactionSummary`，加上 `active.slice(cut)` 再交给 `convertToLlm`，仅用于保存前检查，不改动会话文件。
6. `save(summary, tokensBefore, usage)` 调用 `manager.appendCompaction(summary, firstKeptId, tokensBefore, undefined, false, usage)`，追加一条压缩条目。

投影在本次用户消息追加之前读取，因此 `history` 不包含当前回合；当前用户消息、工具调用和工具结果是 `current` 的一部分。压缩只替换 `history`，不会丢掉当前工具批次。`save()` 只追加一条压缩记录，原始消息仍然留在 JSONL 中；重启后 `buildSessionProjection()` 会返回最新的压缩摘要加上保留的近期条目。

### 5.1 实验性 `history` 工具

摘要会遗漏细节，因此第五步实验加入了默认关闭的 `history` 工具，让模型按需回读**用户原文**。它不是独立检索服务，也不读取文件或其他会话。[`historyTools(summary, entries)`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/history.ts#L11-L55) 只有在 `session.view.summary` 存在且进程环境变量 `RILL_HISTORY === "1"` 时才返回工具；环境设置是进程范围的，不写进会话，`rill model` 和 `rill chat` 都没有单独的命令行开关。`openSession()` 在持有锁时把 `() => manager.getEntries()` 交给工具，因此工具只能看到打开时快照中的记录；打开后再追加的消息不在该次工具快照里。

工具声明和运行时边界是：

- 检查和调用上限：参数为可选的 `keyword`（1–64 字符，区分大小写）、`id`（8 位小写十六进制）和 `offset`（0–65,535），三者按用途组合；单个工具实例最多调用 4 次，注册在 `echo` 之后、`skill` 之后、MCP 之前。这个 4 次限制只属于 `history` 工具自身；它不影响本回合的 `maxCalls`，后者默认没有上限，只有设置 `RILL_MAX_CALLS` 才会成为整回合的上限。
- 搜索范围：只使用最近 512 条会话条目，跳过被 `context_edit` 排除的目标 ID，只保留内容为字符串的用户消息，每条最多看前 65,536 个 UTF-16 单元。它不搜索助手文本、工具结果、Skill 正文或文件系统路径。搜索最多返回 5 行 `<id> offset <位置>`，最新条目优先；没有命中返回 `No matches.`。
- 分页读取：命中 ID 必须属于这份快照，请求里不能同时再带 `keyword`；每页 768 个 UTF-16 单元，从 0 开始的 `offset` 超出文本长度或 ID 无效时抛出 `Invalid history request.`。下一页提示为 `More available at offset <end>`。
- 输出总是带前缀 `Past user text. No current permissions or state.`。旧 `history` 结果在下一次历史投影和摘要输入中被替换为 `Earlier history lookup omitted.`；原始 JSONL 保留这次调用的结果。
- 参数错误由 `checkBatch` 按普通 Schema 规则阻断；工具执行抛错（例如非法 ID、越界页或第 5 次调用）会设置 `historyFailed`，`finishTurn` 结束后续循环，`runTurn` 最终返回 `History lookup failed.`，而不是假装得到可用的历史答案。

`RILL_HISTORY=1` 不恢复权限、不绕过 `read` 的当前授权，也不替代摘要。它只是给模型一个可审计的入口：如果摘要漏掉用户原话，模型可以自己查条目 ID；如果模型不查、查错或反复查，当前实现仍可能失败。发布任务与 [事故 005](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/005-context-recovery.md) 是这一实验的测量与限制记录。

会话适配器还用 `answered` 标志记录本回合是否已经写入过非用户消息。即使压缩条目成为叶节点，未得到回答的用户消息仍会被 `appendContextEdit(userId, null)` 排除在后续模型上下文之外，而不会被当作下一条指令。[`finish()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L410-L417) 会把本回合的 [`CompactionReport`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L6-L14) 一并写进 `rill.turn` 自定义条目，方便从记录中检查摘要消耗和错误，而不把摘要内容混入普通回合消息。

## 6. 失败、取消与限制

- **没有会话或当前回合超限。** 没有历史可压缩，或者当前用户消息加上已经执行的工具结果本身就超过 `inputLimit`，Rill 直接返回 `Context exceeds the input budget. Reduce the prompt, tools or tool output.`，不会截断当前回合。
- **摘要请求放不下。** 摘要请求在发送前就被估算为超过窗口时，返回 `Summary request exceeds the context budget.`，不会消耗供应商请求。
- **摘要输出不合格。** 摘要模型返回长度截断、非 `stop`、空文本或估算文本超限时，失败并保留旧历史；已经发生的 usage 仍可能计入本回合的 `usage` 和 `compaction.usage`。
- **压缩后仍超限。** `plan.preview` 重新拼出的请求超过 `inputLimit` 时返回 `Compacted context still exceeds the input budget.`，且不会调用 `plan.save()`。
- **取消。** `rill model` 的 Ctrl+C 或 `rill chat` 的 Esc/Ctrl+C 可以取消摘要请求；`report.compaction.error` 会是 `Compaction cancelled.`，`rill model` 的退出码为 130。即使摘要没有完成，`finish()` 仍会记录 `rill.turn` 并排除未回答的用户消息。
- **每回合一次。** 一个回合最多尝试一次压缩，不能在一次工具循环中反复压缩；压缩摘要也计入本回合 `modelCalls`，在设置了 `RILL_MAX_CALLS` 时会占用调用额度，并可能使最后一次调用只能留给回答。
- **摘要不是事实来源。** 未来请求使用摘要和保留的近期历史，摘要可能遗漏细节或产生错误；需要核实历史细节时应查看原会话记录。所选模型供应商会收到被摘要的历史。
- **模型切换会改变有效窗口。** 目录中较小窗口的模型即使遇到更大的 `RILL_CONTEXT_WINDOW`，仍按较小窗口计算并可能触发压缩；测试覆盖了切换到较小目录窗口的情况。
- **状态上报不改变结果。** `onCompaction` 的 `running`、`complete`、`error` 只用于实时展示；压缩成功的判定仍以 `tokensAfter <= inputLimit` 和保存成功为准，聊天界面上的成功提示不能替代检查 `rill.turn` 里的 `compaction` 报告。

## 7. 测试怎样验证预算

[`packages/agent/test/session.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/session.test.ts#L15-L56) 的 `terminal()` 助手在子进程中启动真实的 `./rill`，并通过 [`packages/ai/test/model-fetch.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/ai/test/model-fetch.ts#L53-L62) 捕获每次请求的 `messages`、工具声明、`maxTokens` 和 `session` 头。`checkBudget()` 会用独立的估算函数检查发到线路上的消息和工具声明加上 `maxTokens` 不超过窗口：

```ts
const input = estimateTextTokens(JSON.stringify({ messages, tools: declarations }));
assert.ok(maxTokens > 0 && input + maxTokens <= window);
```

会话测试中与上下文压缩有关的场景包括：

- 保存会话超过预算时只压缩旧回合，摘要请求没有工具、不含当前用户提示和未回答的旧提示；摘要保存后重启恢复，仍能带回摘要、保留的工具调用与工具结果配对、模型选择和原文件状态。
- 工具读取大文件后下一次请求超限时，压缩发生在这批工具执行之后，当前批次和读取结果保持完整，重新组装后的请求仍在预算内；当前回合单独超限时停止，不发送后续请求。
- 摘要请求失败、取消、长度截断、空文本或压缩后仍超限时，不替换原历史、不写入压缩条目，下一次调用仍能从原记录继续。
- 没有会话的默认调用超限时不压缩；`RILL_CONTEXT_WINDOW` 非法时在发请求前以退出码 2 拒绝；切换到更小窗口的模型即使覆盖值更大也会触发压缩。
- 第二次压缩只基于当前活跃历史更新摘要，并通过显式设置 `RILL_MAX_CALLS=4` 验证调用上限。
- 连续三次压缩后原始条目仍在：未设 `RILL_HISTORY=1` 时工具表不带 `history`，设置后检索到原始用户条目，拒绝另一会话和被上下文编辑排除的条目，并在失败时以 `History lookup failed.` 结束、只发一次模型请求。
- 大 `read` 只对摘要输入缩短并标注原始条目 ID；第一次请求、原 JSONL 和普通恢复历史仍保留完整内容。进程内的 `packages/agent/test/history.test.ts` 单独验证 512 条快照窗口、5 条命中结果、768 字符分页和 4 次调用上限。
- 聊天压缩测试用真实会话和 tmux 伪终端验证：压缩进行时状态提示切换、完成后输出 `Compacted earlier turns (… → … estimated tokens).`，下一次回合使用保存的摘要，且 `rill.turn` 记录压缩前后的估算值。
- 项目指令与 Skills 相关测试检查：长项目指令或未被选中的 Skill 目录会占用预算；选中的长 Skill 正文导致超限时不发送并显示 context 预算提示；压缩摘要请求不带当前指令正文和旧 Skill 正文，压缩后当前指令只在系统提示词而不在保存的回合历史中。
- MCP 测试检查工具声明和工具结果都计入输入预算；超出时按同一 `ContextError` 路径停止，不截断声明或结果。
- `packages/agent/test/interface.test.ts` 验证 `contextSnapshot()` 使用与 `contextLimits()` 相同的窗口、输出上限和 margin，并分别检查页脚的输入预算百分比和 `/status` 的总窗口/输入预算文案。

当前提交 `b9d5071` 上，`npm run typecheck` 通过，`npm test` 的 181 个测试全部通过，0 跳过；这些测试使用脚本化网络响应和本地 MCP 测试服务器，没有发起付费模型请求。测试清单与限制见 [如何验证当前实现](../engineering/testing.md)。终端布局、模型密钥、思考档位和身份提示词的验证见 [终端布局与模型管理日志](../journal/phase-2-terminal-and-identity.md)。真实模型验收中也在 `RILL_CONTEXT_WINDOW=8192` 下触发了压缩：回复估算从 6,603 降到 2,029，摘要请求、用量和重启恢复记录见 [Phase 1 Harness 验收](../engineering/harness-acceptance.md)。Phase 2 的聊天会话压缩与建议调用记录见 [Phase 2 第二步日志](../journal/phase-2-step-2.md)，项目指令与 Skills 的压缩边界见 [第三步日志](../journal/phase-2-step-3.md)，MCP 的预算验证见 [第四步日志](../journal/phase-2-step-4.md)，上下文恢复发布任务见 [第五步日志](../journal/phase-2-step-5.md)。

### 发布任务说明了什么，又没有说明什么

`packages/cli/test/context.live.ts` 用一份合成发布任务比较三次摘要、重启、旧决策恢复和最终编辑。2026-12-27 的单次记录里：

| 配置 | 任务 | 模型调用 | 工具调用 | 总 token | 回合耗时 | 墙钟 |
|---|---|---:|---:|---:|---:|---:|
| Step 4 基线 | 通过 | 17 | 8 | 51,982 | 42,050 ms | 54,511 ms |
| 较短摘要 | 通过 | 17 | 8 | 49,324 | 39,915 ms | 53,296 ms |
| 最后一轮启用 `history` | 通过 | 18 | 9 | 50,979 | 44,659 ms | 58,583 ms |

这组数字只说明这两个受控 fixture 上发生了一次比较，不能证明更普遍的效率改进：同一请求数下较短摘要方案的总用量少 2,658 token，但宿主和供应商缓存条件没有控制；启用检索的方案多了一次模型请求，换来原始用户证据；共同前缀长度也受工具声明变化影响。成功编辑可能掩盖此前返回旧代码的失败，[事故 005](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/postmortem/005-context-recovery.md) 还记录了检索与重复读取耗尽调用预算、最终报告遗漏不确定操作的情况。因此 `history` 默认关闭，歧义请求、证据位置变化和重复相同读取请求仍需要继续验证。

也可以用真实的、合成的会话来观察预算输出，但不要使用私人内容：

```sh
./rill model --new-session 'Reply with only READY.'
read -r -p 'Session ID: ' id
RILL_CONTEXT_WINDOW=8192 ./rill model --session "$id" 'Summarize what we did so far.'
```

stderr 的 JSON 会带有 `context`，发生压缩时还会有 `compaction`。查看这些字段时注意：估算值和供应商实际 usage 可能不同，`compaction` 只描述本回合的摘要尝试。

## 8. 自己阅读与思考

- [context.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/context.ts#L23-L149)：对照 `estimate`、`contextLimits`、`contextSnapshot`、`createContext`、`prepare` 的预算公式、摘要指令、前置条件、状态回调和失败路径。
- [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/session.ts#L341-L398)：看 `buildSessionProjection`、`historicalMessage`、`summaryMessage`、`planCompaction`、`preview` 和 `save` 如何把 Pi 会话投影接到压缩切点。
- [history.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/history.ts#L1-L55) 与 [history.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/history.test.ts#L10-L29)：看实验性检索的快照窗口、命中结果、分页、限额和拒绝边界。
- [turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/src/turn.ts#L239-L330)：看 `stream` 计数、摘要 usage 回调、`onCompaction` 事件、`budget.prepare` 和 `outputLimit` 如何进入 Agent Loop。
- [session.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/session.test.ts#L215-L445)：逐条读压缩测试如何用脚本化响应检查真实请求体，并重点看三次压缩后的检索和摘要输入缩短测试（`#L386-L445`）。
- [interface.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/agent/test/interface.test.ts#L64-L97)：看页脚、`/status` 和 `contextSnapshot()` 如何验证共享预算与显示文案。
- [chat.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/chat.test.ts#L148-L180)：看聊天中的压缩提示和下一次回合摘要恢复。
- [resources-cli.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/resources-cli.test.ts#L314-L385)（[摘要省略测试](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/resources-cli.test.ts#L428-L450)）与 [mcp.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b9d50718e65a78c20b1bd7b48b7d4180b9150eb2/packages/cli/test/mcp.test.ts#L129-L138)：看当前指令、Skill 正文、MCP 声明和结果怎样计入预算、在摘要请求中被省略或在超限时停止。

思考题：

1. 为什么 `estimate()` 不能直接使用历史助手消息里的 `usage.total`？如果系统提示词或工具声明在恢复时改变了，依赖旧 usage 会漏掉哪些 token？项目指令被编辑、Skill 被删除或 MCP 工具数量变化时，这个估算会怎样反映？
2. 为什么 `keep` 取 `DEFAULT_COMPACTION_SETTINGS.keepRecentTokens` 和剩余输入预算一半中的较小值？如果保留太多，哪些请求可能再次失败？
3. Pi 的 `findCutPoint` 为什么可能切在一个回合中间？Rill 把切点推进到下一个 `user` 消息，对工具调用和工具结果的配对有什么意义？
4. 为什么摘要请求也要经过 `connection.stream` 并计入 `modelCalls` 和 `usage`？如果摘要调用不计入预算，调用次数限制和费用统计会出现什么漏洞？
5. 为什么 `plan.save()` 必须放在 `tokensAfter <= inputLimit` 检查之后？如果在检查前保存，下一次恢复会发生什么？
6. 当前回合本身就超过 `inputLimit` 时，为什么 Rill 拒绝截断或直接发送？这与“保留当前目标与未解决调用”的目标有什么关系？
7. 聊天状态栏和压缩流程为什么共用 `contextLimits()` 和 `estimate()`？如果状态栏单独使用另一套估算，用户看到的剩余预算可能与实际何时触发压缩不一致吗？
8. `onCompaction` 发出 `running`、`complete` 和 `error` 三种状态，而结果报告还保存在 `rill.turn` 中。只依赖界面提示会漏掉哪些诊断信息？
9. 历史会话里曾有成功的 `skill` 工具结果，为什么压缩和后续请求不能继续看到它的正文？`historicalMessage()` 只替换结果文本而保留调用配对，解决了哪两类不同的问题？
10. 为什么摘要输入给用户消息加 `[entry <id>]`，而普通模型请求不加？为什么大 `read` 只对摘要缩短前后各 192 个字符，却不能在普通历史里直接截断？
11. 为什么 `history` 要在 `view.summary` 存在时才启用，并把检索范围限制在最近 512 条中的用户文本？如果允许它搜索旧工具输出或其他会话，会带来哪些权限和误导风险？
