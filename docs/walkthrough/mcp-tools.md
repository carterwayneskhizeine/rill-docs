---
title: 本地 MCP 工具
---

源码基线：[`b67370d`](https://github.com/carterwayneskhizeine/rill-agent/tree/b67370d25725dce76c585180d86fcb83f6812efe)。

`rill model`、`rill chat` 和保存任务通过一个显式配置的本地 stdio MCP 服务器调用外部工具。Rill 不自动发现服务器，也不从保存对话恢复授权：启动或本次 attempt 传入 `--mcp-config FILE` 才会启动一个进程，配置中的 `allowedTools` 精确列出允许暴露给模型的服务器工具名。本页从配置校验、协议连接、工具适配读到回合结束、未知结果和测试；Skills 与项目指令见[项目指令与 Skills](./project-instructions-and-skills.md)，后台 worker 的 MCP 继承和等待见[后台任务、工作线与委派](./background-tasks.md)。

:::warning 信任边界
MCP 服务器以当前用户账号运行，**位于工作区文件工具和 Bubblewrap Bash 沙箱之外**。即使状态栏显示 `Read-only` 或 Full Access，服务器程序仍能按自己的权限读写文件或访问网络；模式只控制 Rill 是否派发调用，不沙箱化 MCP 进程。只配置你检查过的程序、参数和环境值，不要把密钥或私人数据放进工具描述、参数或结果，因为它们会发给所选模型，并作为工具调用/结果保存进对话数据库。配置文件和授权不保存为下次可用的权限。
:::

## 1. 为什么用 Pi 的 MCP 客户端

[packages/agent/src/mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/mcp.ts) 使用 `@earendil-works/pi-mcp` 的公开导出处理协议和进程生命周期：`McpClient`、`StdioTransport`、配置校验辅助函数、`createMcpToolName`、`normalizeMcpInputSchema`、`isMcpInputSchemaDeclarable`、`limitMcpContent` 和 `STATELESS_PROTOCOL_VERSION`。Rill 自己保留：

- 配置信任与严格字段限制（只允许一个本地 stdio 服务器和一组显式工具名）；
- 发现和调用超时、分页与数量上限；
- 工具名映射、Schema 子集检查和声明大小上限；
- 参数大小检查、输出清洗、错误分类和 `Outcome unknown` 语义；
- 每回合新建客户端、连接状态事件和会话不继承授权。

Rill 不安装 roots、sampling、permission 或 elicitation 处理器；服务器发来的不支持请求由 Pi 回复 method not found。

## 2. 配置：`readMcpConfig()`

[`readMcpConfig()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/mcp.ts#L27-L59) 只在传入 `--mcp-config` 时读取文件。它要求：

- 路径是绝对路径，并作为普通文件打开：不带 `O_FOLLOW`，`lstat` 检查不是符号链接、是普通文件且硬链接数为 1，大小不超过 32 KiB；
- 顶层 JSON 只有一个 `mcpServers` 字段，其中恰好一个服务器；
- 服务器名最多 48 字符，`validateMcpServerConfig()` 识别为 `stdio`，可选 `type` 必须是 `stdio`；
- `command` 必须是绝对可执行路径；`args` 是字符串数组；`cwd` 可省略（默认 `/`），提供时必须是绝对路径；`env` 键名必须是合法环境变量名且不能是 `__proto__`；以上取值都不能包含 NUL；
- `allowedTools` 必须列出 1–24 个唯一工具名，每个最多 128 个可打印 ASCII 字符且不含空格，禁止 `*` 通配；
- `timeout` 可选，单位为秒，范围 0.1–60，默认 15。

任何不符合都会抛出固定错误 `Invalid MCP config. Use an absolute JSON file path, one local command and explicit allowedTools.`，终端在打开工作区或联系模型前以退出码 2 结束。

Rill 不会展开环境变量、复制供应商 API 密钥、安装包或拼接 shell 命令。子进程明确设置 `PATH=/usr/bin:/bin`、`LANG=C.UTF-8` 和配置中的字面 `env` 值；`StdioTransport` 以 `inheritEnv: false` 启动。

配置示例（仅存在于假想本机）：

```json
{
  "mcpServers": {
    "dispatch": {
      "command": "/opt/dispatch/bin/server",
      "args": ["--stdio"],
      "env": {"DISPATCH_MODE": "test"},
      "allowedTools": ["lookup", "record"],
      "timeout": 15
    }
  }
}
```

## 3. 连接与发现：`connectMcp()`

[`connectMcp()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/mcp.ts#L147-L216) 每个回合创建一个新进程，不跨回合复用：

1. 创建 `McpClient`（`name: "rill"`、真实包版本、连接超时 5 秒、请求超时 65 秒）和 `StdioTransport`（单条消息上限 256 KiB、stderr 最多保留 4 KiB、关闭超时 500 毫秒）。
2. 用 `AbortSignal.any([signal, AbortSignal.timeout(5000)])` 给**连接和工具发现**共用一个 5 秒截止时间；传输错误或截止时间到达时立即关闭客户端。
3. 调用 `client.connect(transport)` 协商协议。Rill 拒绝 `STATELESS_PROTOCOL_VERSION`：无状态扩展协商可能在没有会话的情况下重发请求，因此只接受带会话的初始化握手；同时要求服务器声明支持 `tools` 能力。
4. 调用 `client.listTools({ signal: deadline })` 拉取分页目录。Pi 跟随游标并检测循环；Rill 额外在消息流上计数，发现超过 128 个工具、或已经拉了 8 页后仍有 `nextCursor` 时主动关闭，防止目录异常膨胀。
5. 检查连接仍为 `connected`、工具总数不超过 128、目录中没有重复的服务器工具名。
6. 按 `allowedTools` 的顺序逐个查找工具，通过 `createMcpToolName(server, original, taken)` 生成模型可见的安全别名并去重。缺少授权工具、别名冲突、描述不是字符串、输入 Schema 不是对象、包含 Rill 不支持的约束、标记为 `taskSupport: "required"`，或单个授权工具声明 JSON 超过 8 KiB 时，整次连接失败，前一个工具也不会留给模型。

`McpStatus`（[mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/mcp.ts#L100-L105)）在连接过程中通过回调发出：`state` 从 `connecting` 变为 `connected` 或 `failed`，正常关闭后变为 `closed`；`tools` 记录模型别名和服务器原名的对应关系。[`conversation.run()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/conversation.ts#L308-L564) 把每次状态变化转成 `{ type: "mcp", status, declarations }` 事件，供聊天页脚权限标签、`/session`、上下文估算和模型声明更新使用。连接失败且未取消时，`run()` 发出 `setupFailure()` 的 `finish` 报告，`reason: "error"`，`modelCalls: 0`。

## 4. Schema 子集与工具适配

### 4.1 支持的输入 Schema

`normalizeMcpInputSchema()` 先补齐缺失的对象默认值，`isMcpInputSchemaDeclarable()` 检查属性名是否可声明；随后 [`supportedSchema()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/mcp.ts#L62-L98) 拒绝 `pi-schema` 会忽略的未知关键字，确保声明给供应商的 Schema 与本地校验一致：

- 根节点和嵌套对象：`type`、`description`、`title`、`properties`、`required`、布尔 `additionalProperties`；
- 数组：`items`、`minItems`、`maxItems`；
- 字符串：`minLength`、`maxLength`、字符串 `enum`；
- `integer` / `number`：`minimum`、`maximum`；以及 `boolean`；
- 对象属性名不能是 `__proto__`、`constructor`、`prototype`，`required` 不能引用不存在的属性；
- 嵌套深度最多 6；`$ref`、`pattern`、`oneOf`、`anyOf`、`allOf` 等未列出的关键字导致发现失败。

通过检查后用 `@earendil-works/pi-schema` 编译为本地校验器，参数在执行前按原始 JSON 检查。

### 4.2 `adapt()`：模型看到的工具

[`adapt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/agent/src/mcp.ts#L107-L145) 把每个授权工具包装成 Rill 的 `AgentTool`：

- `name` 是 Pi 生成的别名（测试中为 `mcp__demo__lookup`），`label` 是 `server/original`。
- `constrainedSampling: false`、`replay: "never"`：不启用 Pi 严格采样，并声明该调用不应自动重放。对话适配器把它再包装成 Durable 工具时统一使用 `replay: "unsafe"`，因此重启后也不会自动执行未完成的 MCP 调用。
- 执行前再次检查连接状态为 `connected`；为本次调用创建独立的 `config.timeout` 截止时间，并用 `AbortSignal.any()` 与回合取消信号合并。
- 调用 `client.callTool(original, args, { signal })`。返回内容逐块检查：非 `text` 块替换为 `[Non-text MCP data omitted.]`，`text` 必须是字符串；`structuredContent` 若存在则追加为 JSON 文本；空结果替换为 `[Empty MCP result.]`。最后通过 `limitMcpContent()` 把文本限制在 Pi 的上限内（约 20 KiB 并附截断说明），不把图片、资源链接或附件写入文件。
- 服务器返回 `isError: true` 时作为普通工具错误返回其文本，状态记为 `error`，回合最终失败。
- 连接断开、协议错误、超时或取消时，不抛出通用消息，而是返回固定文本：`MCP <label> <cause>. Outcome unknown. Check the effect before retrying.`，并在 `details` 中标记 `unknown: true`。`cause` 分别指明被取消、超时或连接/协议失败。

## 5. 接入回合：权限、失败与不重试

`conversation.run()` 在资源和工具确定后连接 MCP；本回合工具顺序为 `echo`、工作区工具、`skill`（如有）、实验性 `history`（设置 `RILL_HISTORY=1` 且恢复历史已有摘要时）、MCP 工具、`delegate`（保存对话回合）和 `task_status`（保存对话且曾创建任务）。连接状态会通过 `mcp` 事件发送。`run()` 在回合结束关闭 MCP，`finally` 中兜底关闭；`report.mcp` 记录最后一次状态。

与 MCP 有关的规则由 Durable 工具钩子和 `defineTool()` 包装落实：

- **预算与参数大小**：`GenerationTask.afterResponse` 在整批派发前检查；MCP 调用参数 JSON 超过 16 KiB 时整批阻断并设置 `MCP arguments exceed 16 KiB.`。未在 `allowedTools` 中的工具名不在本轮工具表，按普通未启用工具拒绝。MCP 工具声明和结果都计入输入预算。
- **调用上限**：默认没有模型或工具调用次数上限；只有设置 `RILL_MAX_CALLS` 才限制整回合模型请求与请求的工具数，MCP 与其他工具共用这个上限。
- **事件与结果**：`completedTool()` 记录 `detail: "server/tool"`；MCP 工具名以 `mcp__` 开头，`denied` 只用于非 MCP 工具的 `Denied.` 文本，避免把服务器错误误判成 Rill 拒绝。聊天界面根据工具事件显示可折叠工具块，输出只在显示时经过凭据样式遮罩，不改变发给模型或保存的内容。
- **未知结果停止回合**：`adapt()` 返回 `details.unknown: true` 时，`completedTool()` 设置事件的 `unknown`，工具包装器把 `current.halt` 设为 `An MCP call may have run without returning a result.`，`beforeTool` 阻止同批或后续调用，回合以 `reason: "error"` 结束。即使服务器可能已经执行，Rill 也不自动重试。
- **权限模式**：Read Only 在代码中直接拒绝 MCP 调用；Ask for approval 和 Approve for me 每次调用都弹出显示工具名与参数预览的审批框；Full Access 放行本次 `allowedTools` 白名单。旧授权启动路径没有新模式门禁，继续按显式 `allowedTools` 放行。审批只能决定这一次调用是否派发，不能缩小或改变服务器本身的操作系统权限。
- **保存与恢复**：MCP 的**配置和授权**不写进保存对话；服务器工具声明、调用参数和结果像其他工具一样作为消息保存，可能含敏感数据。恢复对话时如果本次启动或 attempt 不重新传 `--mcp-config`，下一回合工具表没有 MCP 工具，模型请求历史中的 MCP 调用会被当前工具表阻断。保存任务在 `ToolJournal` 中记录 MCP 调用的开始、`[name, args]` 的 SHA-256 指纹和结束状态；没有结果的调用或重启时仍为 `started` 的调用直接记为 `unknown`，跨 attempt 拒绝相同成功指纹，恢复规则见[保存的任务与崩溃恢复](./saved-tasks.md)。
- **后台 worker**：`delegate` 只把当前回合实际连接并授权过的 MCP 工具名（`status.tools.map(tool => tool.original)`）交给 worker，并沿用同一份配置和派发时的权限模式；Read Only worker 拒绝调用，Ask for approval / Approve for me worker 因没有交互客户端而拒绝需要审批的调用，Full Access worker 才能在白名单内派发。worker 的 `allowedTools` 因此不会比源回合宽。worker 过去 attempt 有 MCP 调用时，新 `resume` 必须再次提供 `--mcp-config`，否则任务进入 `waiting` 并休眠；测试验证 MCP 服务器写入了效果但丢失回复后，重启运行时仍只有一条效果、一条未知报告，且不会重放调用。

聊天中，启动时 `mcpStatus` 先显示 `idle`；连接后 `/mcp` 显示服务器、状态、是否为沙箱外的可信程序以及 `original → alias` 映射（连接前只显示启动时允许但未验证的名字）。页脚存在 MCP 时把 `MCP` 放入权限标签；`/session` 显示完整的 `MCP: server · state · N tools`。每个 `send()` 都携带 `mcp` 配置给运行时，因此每个回合重新启动一个服务器进程；`/new` 或 `/resume` 不会沿用之前回合的工具授权或连接。回合结束报告显示 `closed`，连接中断显示 `failed`。tmux 测试覆盖了页脚和 `/session`、取消等待中的 `wait` 调用得到 `Outcome unknown`、之后新回合重新连接，以及 `/new` 后进程退出。

## 6. 配置与命令

保存路径都接受 `--mcp-config FILE`：

```bash
config="$HOME/.config/rill/mcp.json"
./rill model --model opencode-go/deepseek-v4.1-flash --mcp-config "$config" 'Look up parcel P7.'
./rill chat --workspace "$PWD" --mcp-config "$config"
./rill task run "$id" --workspace "$demo" --mcp-config "$config"
```

聊天中输入 `/mcp` 查看当前配置和工具；`/help` 也列出该命令。修改配置文件后需要重启进程或重新启动任务 attempt 才生效。服务器进程在每次回合开始时启动、回合结束时关闭；取消、超时或连接丢失后 Rill 不保留服务器状态，也不提供跨回合缓存。

## 7. 测试与小实验

```bash
cd /root/Code/rill-agent
node --test packages/cli/test/mcp.test.ts
```

[packages/cli/test/mcp.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/mcp.test.ts) 有 8 个测试，配合 [mcp-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/mcp-server.ts) 的真实 stdio 服务器（使用开发依赖 `@modelcontextprotocol/sdk`）和 [mcp-fixture.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/mcp-fixture.ts) 验证：

- 配置必须显式、单服务器、绝对命令、非空且唯一的精确工具名，非法配置在联系模型前返回 2；
- 分页发现、名字过滤与缩短、别名去重、环境只包含少量固定变量、目录项中的未授权工具不进入模型、恢复会话时不带 `--mcp-config` 只剩 `echo` 且旧调用被拒绝，所有子进程在测试结束时退出；
- 未授权名称、无效参数和超过 16 KiB 的参数在派发前被拒绝，服务器没有收到调用；
- 缺失命令、异常退出、无效 JSON-RPC、超大消息、无限分页、超过 128 个工具、重复工具名、不支持的 Schema 和卡死连接都按失败关闭；
- 大输出被截断并保留尾部、服务器错误返回为失败工具结果、资源链接被省略而不泄露 URI；
- MCP 工具声明和结果都计入输入预算（包括很小的窗口）；
- 超时、协议错误、卡死的 `wait` 调用和丢失回复的 `lost` 场景都返回 `Outcome unknown` 且不会重试，已发生的副作用保留一次；聊天显示取消和恢复，后续同会话还能执行另一次调用。

[worker.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/worker.test.ts) 另外验证后台 worker 的 MCP 丢失回复在运行时重启后保持未知且只记录一次效果。真实模型测试 [mcp.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/b67370d25725dce76c585180d86fcb83f6812efe/packages/cli/test/mcp.live.ts) 需要 `OPENCODE_GO_API_KEY`，不在 `npm test` 中自动运行；当前提交只做离线测试，未重新运行实时 MCP。

自己实验时，可以用只包含合成工具的本地服务器测试 `/mcp` 和状态栏；务必确认 `command`、`args`、`env` 是你控制的程序，并观察失败调用后是否确实需要先检查服务器端状态再重试。

思考题：

1. 为什么 Rill 拒绝无状态协议版本和 `taskSupport: "required"`？如果接受它们，哪些调用可能被自动重放而用户无法判断是否已经生效？
2. `allowedTools` 已经限制调用范围，为什么还需要检查输入 Schema 子集和声明大小？Pi Schema 忽略未知关键字会导致什么不一致？
3. `adapt()` 在 `catch` 中把所有异常都改写成 `Outcome unknown`。哪些错误确实可以确定“没有执行”，哪些只能说明“结果未知”？Rill 为什么选择保守处理？
4. MCP 配置和授权为什么不写进保存对话？恢复会话后自动沿用旧 `allowedTools` 会让用户在未重新检查程序的情况下授权什么？
5. 每个回合都重新启动服务器进程，对资源清理、取消和状态一致性有什么好处，又付出什么代价？
6. 后台 worker 为什么只继承源回合实际提供的 MCP 工具名，而不是原样复制配置中的全部 `allowedTools`？如果源回合授权了 `lookup` 和 `record`，但连接时声明只暴露了 `lookup`，worker 会得到什么？

继续阅读：[系统架构](../architecture/overview.md)、[工具循环如何工作](./tool-loop.md)、[后台任务、工作线与委派](./background-tasks.md)、[Phase 2 第四步日志](../journal/phase-2-step-4.md) 和 [参考项目中的 Pi MCP 客户端](../references/earendil-works.md)。
