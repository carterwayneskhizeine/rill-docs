---
title: 本地 MCP 工具
---

源码基线：[`265a373`](https://github.com/carterwayneskhizeine/rill-agent/tree/265a3732307ae1bd759eaad3ecb64c3f76d80b5d)。

Phase 2 第四步让 `rill model` 和 `rill chat` 通过一个显式配置的本地 stdio MCP 服务器调用工具。Rill 不自动发现服务器，也不从会话恢复授权：启动时传入 `--mcp-config FILE` 才会启动一个进程，配置中的 `allowedTools` 精确列出允许暴露给模型的服务器工具名。本页从配置校验、协议连接、工具适配读到回合结束与失败处理；Skills 与项目指令见 [项目指令与 Skills](./project-instructions-and-skills.md)。

:::warning 信任边界
MCP 服务器以当前用户账号运行，**位于工作区文件工具和 Bubblewrap Bash 沙箱之外**。即使状态栏显示 `Read-only`，服务器程序仍能按自己的权限读写文件或访问网络。只配置你检查过程序、参数和环境值的可信服务器，不要把密钥或私人数据放进工具描述、参数或结果，因为它们会发给所选模型并可能保存进会话。
:::

## 1. 为什么用 Pi 的 MCP 客户端

[packages/agent/src/mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts) 使用 `@earendil-works/pi-mcp` 的公开导出处理协议和进程生命周期：`McpClient`、`StdioTransport`、配置校验辅助函数、`createMcpToolName`、`normalizeMcpInputSchema`、`isMcpInputSchemaDeclarable`、`limitMcpContent` 和 `STATELESS_PROTOCOL_VERSION`。Rill 自己保留：

- 配置信任与严格字段限制（只允许一个本地 stdio 服务器和一组显式工具名）；
- 发现和调用超时、分页与数量上限；
- 工具名映射、Schema 子集检查和声明大小上限；
- 参数大小检查、输出清洗、错误分类和 `Outcome unknown` 语义；
- 每回合新建客户端、连接状态事件和会话不继承授权。

Rill 不安装 roots、sampling、permission 或 elicitation 处理器；服务器发来的不支持请求由 Pi 回复 method not found。

## 2. 配置：`readMcpConfig()`

[`readMcpConfig()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts#L27-L59) 只在传入 `--mcp-config` 时读取文件。它要求：

- 路径是绝对路径，并作为普通文件打开：不带 `O_FOLLOW`，`lstat` 检查不是符号链接、是普通文件且硬链接数为 1，大小不超过 32 KiB；
- 顶层 JSON 只有一个 `mcpServers` 字段，其中恰好一个服务器；
- 服务器名最多 48 字符，`validateMcpServerConfig()` 识别为 `stdio`，可选的 `type` 必须是 `stdio`；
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
      "env": { "DISPATCH_MODE": "test" },
      "allowedTools": ["lookup", "record"],
      "timeout": 15
    }
  }
}
```

## 3. 连接与发现：`connectMcp()`

[`connectMcp()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts#L147-L218) 每个回合创建一个新进程，不跨回合复用：

1. 创建 `McpClient`（`name: "rill"`、真实包版本、连接超时 5 秒、请求超时 65 秒）和 `StdioTransport`（单条消息上限 256 KiB、stderr 最多保留 4 KiB、关闭超时 500 毫秒）。
2. 用 `AbortSignal.any([signal, AbortSignal.timeout(5000)])` 给**连接和工具发现**共用一个 5 秒截止时间；传输错误或截止时间到达时立即关闭客户端。
3. 调用 `client.connect(transport)` 协商协议。Rill 拒绝 `STATELESS_PROTOCOL_VERSION`：无状态扩展协商可能在没有会话的情况下重发请求，因此只接受带会话的初始化握手；同时要求服务器声明支持 `tools` 能力。
4. 调用 `client.listTools({ signal: deadline })` 拉取分页目录。Pi 自己会跟随游标并检测循环；Rill 额外在消息流上计数，发现超过 128 个工具、或已经拉了 8 页后仍有 `nextCursor` 时主动关闭，防止目录异常膨胀。
5. 检查连接仍为 `connected`、工具总数不超过 128、目录中没有重复的服务器工具名。
6. 按 `allowedTools` 的顺序逐个查找工具，通过 `createMcpToolName(server, original, taken)` 生成模型可见的安全别名并去重。缺少授权工具、别名冲突、描述不是字符串、输入 Schema 不是对象、包含 Rill 不支持的约束、标记为 `taskSupport: "required"`，或单个授权工具声明 JSON 超过 8 KiB 时，整次连接失败，前一个工具也不会留给模型。

`McpStatus`（[mcp.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts#L100-L105)）在连接过程中通过回调发出：`state` 从 `connecting` 变为 `connected` 或 `failed`，正常关闭后变为 `closed`；`tools` 记录模型别名和服务器原名的对应关系。`execute.ts` 把每次状态变化转成 `{ type: "mcp", status, declarations }` 事件，供聊天页脚权限标签、`/status` 和模型声明更新使用。

## 4. Schema 子集与工具适配

### 4.1 支持的输入 Schema

`normalizeMcpInputSchema()` 先补齐缺失的对象默认值，`isMcpInputSchemaDeclarable()` 检查属性名是否可声明；随后 [`supportedSchema()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts#L62-L98) 拒绝 `pi-schema` 会忽略的未知关键字，确保声明给供应商的 Schema 与本地校验一致：

- 根节点和嵌套对象：`type`、`description`、`title`、`properties`、`required`、布尔 `additionalProperties`；
- 数组：`items`、`minItems`、`maxItems`；
- 字符串：`minLength`、`maxLength`、字符串 `enum`；
- `integer` / `number`：`minimum`、`maximum`；以及 `boolean`；
- 对象属性名不能是 `__proto__`、`constructor`、`prototype`，`required` 不能引用不存在的属性；
- 嵌套深度最多 6；`$ref`、`pattern`、`oneOf`、`anyOf`、`allOf` 等未列出的关键字会导致发现失败。

通过检查后用 `@earendil-works/pi-schema` 编译为本地校验器，参数在执行前按原始 JSON 检查。

### 4.2 `adapt()`：模型看到的工具

[`adapt()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/mcp.ts#L107-L145) 把每个授权工具包装成 Rill 的 `AgentTool`：

- `name` 是 Pi 生成的别名（测试中为 `mcp__demo__lookup`），格式满足模型工具名字符限制；`label` 是 `server/original`。
- `constrainedSampling: false`、`replay: "never"`：不启用 Pi 严格采样，且声明该调用不应自动重放。
- 执行前再次检查连接状态为 `connected`；为本次调用创建独立的 `config.timeout` 截止时间，并用 `AbortSignal.any()` 与回合取消信号合并。
- 调用 `client.callTool(original, args, { signal })`。返回内容逐块检查：非 `text` 块替换为 `[Non-text MCP data omitted.]`，`text` 必须是字符串；`structuredContent` 若存在则追加为 JSON 文本；空结果替换为 `[Empty MCP result.]`。最后通过 `limitMcpContent()` 把文本限制在 Pi 的上限内（约 20 KiB 并附截断说明），不把图片、资源链接或附件写入文件。
- 服务器返回 `isError: true` 时作为普通工具错误返回其文本，状态记为 `error`，回合最终失败。
- 连接断开、协议错误、超时或取消时，不抛给 Pi 通用消息，而是返回固定文本：`MCP <label> <cause>. Outcome unknown. Check the effect before retrying.`，并在 `details` 中标记 `unknown: true`。`cause` 分别指明被取消、超时或连接/协议失败。

## 5. 接入回合：权限、失败与不重试

共享入口 [execute.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/execute.ts#L171-L200) 在模型和资源确定后连接 MCP，然后发出 `start` 并调用 `runTurn(..., workspaceTools, [...skillTools, ...(session?.historyTools ?? []), ...(mcp?.tools ?? [])])`。也就是本回合工具顺序为：`echo`、工作区工具、`skill`（如有）、实验性 `history`（会话已有摘要且 `RILL_HISTORY=1` 时）、MCP 工具。连接失败时返回 `rejected` 和 `status.error`，退出码 1；配置不合法则在 CLI 入口以退出码 2 拒绝，根本不连接服务器。`runTurn()` 结束后 `execute()` 先 `mcp.close()`，再 `session.finish()`，`finally` 中再次兜底关闭进程并释放会话锁；`report.mcp` 记录最后一次状态。

[`runTurn()`](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/agent/src/turn.ts#L137-L381) 中与 MCP 有关的规则：

- 本回合默认没有模型或工具调用次数上限；只有显式设置环境变量 `RILL_MAX_CALLS` 才限制整回合的模型请求数与调用 ID 总数，MCP 调用与其他工具共用这个上限。
- `checkBatch()` 在派发前检查整批调用；MCP 工具的原始参数 JSON 超过 16 KiB 时整批阻断并记录 `MCP arguments exceed 16 KiB.`。未在 `allowedTools` 中的工具名不会进入工具表，因此按普通未启用工具拒绝。
- 工具事件和 `toolResults` 带 `detail: "server/tool"`；MCP 工具名以 `mcp__` 开头，`denied` 标记只用于非 MCP 工具的 `Denied.` 文本，避免把服务器错误误判成 Rill 拒绝。`completedTool()` 把参数、输出文本和 diff 等字段放进事件，聊天界面据此显示可折叠的工具块，输出只会在显示时经过凭据样式遮罩，不改变发给模型或保存的内容。
- 如果结果带 `unknown: true`，`runTurn` 记下 `unknownOutcome`，`finishTurn` 会返回 `{ action: "end" }` 让循环停止；最终回合以 `reason: "error"` 返回这段 `Outcome unknown` 文本。即使服务器可能已经把结果发送出来但 Rill 没收到，也不会自动重试；调用者需要先检查外部系统（例如测试里的 ledger 文件）再决定下一步。
- MCP 工具用法、结果和权限都不写进会话。恢复会话时如果不再次传 `--mcp-config`，工具表只剩 `echo`（及当前工作区/Skill 工具），模型请求历史中的 MCP 调用会被当前工具表阻断。`rill task` 运行 attempt 时还会在任务证据中记录 MCP 调用的开始、参数指纹和结束状态；没有结果的调用直接记为 `unknown`，恢复规则见[保存的任务与崩溃恢复](./saved-tasks.md)。

聊天中，启动时 `mcpStatus` 先显示 `idle`；连接后 `/mcp` 显示服务器、状态、是否为沙箱外的可信程序以及 `original → alias` 映射（连接前只显示启动时允许但未验证的名字）。底部页脚在存在 MCP 时把 `MCP` 放到权限标签中；`/status` 才显示完整的 `MCP: server · state · N tools`。每个 `send()` 都携带 `mcp` 配置给 `executeTurn()`，因此每个回合都重新启动一个服务器进程；`/new` 或 `/resume` 不会沿用之前回合的工具授权或连接。回合结束报告会显示 `closed`，连接中断则显示 `failed`。测试中的 tmux 场景覆盖了页脚和 `/status`、取消等待中的 `wait` 调用得到 `Outcome unknown`、之后新回合重新连接，以及 `/new` 后进程退出。

## 6. 配置与命令

两个客户端都接受 `--mcp-config FILE`：

```bash
config="$HOME/.config/rill/mcp.json"
./rill model --model opencode-go/deepseek-v4.1-flash --mcp-config "$config" 'Look up parcel P7.'
./rill chat --workspace "$PWD" --mcp-config "$config"
```

聊天中输入 `/mcp` 查看当前配置和工具；`/help` 也会列出该命令。修改配置文件后需要重启进程才生效。服务器进程在每次回合开始时启动、回合结束时关闭；如果回合中有取消、超时或连接丢失，Rill 不会保留服务器状态，也不提供跨回合缓存。

## 7. 测试与小实验

脚本化测试不访问真实网络或外部服务器：

```bash
cd /root/Code/rill-agent
node --test packages/cli/test/mcp.test.ts
```

[packages/cli/test/mcp.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/mcp.test.ts#L37-L183) 有 8 个测试，配合 [packages/cli/test/mcp-server.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/mcp-server.ts) 的真实 stdio 服务器（使用开发依赖 `@modelcontextprotocol/sdk`）和 [packages/cli/test/mcp-fixture.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/mcp-fixture.ts) 验证：

- 配置必须显式、单服务器、绝对命令、非空且唯一的精确工具名，非法配置在联系模型前返回 2；
- 分页发现、名字过滤与缩短、别名去重、环境只包含少量固定变量、目录项中的未授权工具不进入模型、恢复会话时不带 `--mcp-config` 只剩 `echo` 且旧调用被拒绝，所有子进程在测试结束时退出；
- 未授权名称、无效参数和超过 16 KiB 的参数在派发前被拒绝，服务器没有收到调用；
- 缺失命令、异常退出、无效 JSON-RPC、超大消息、无限分页、超过 128 个工具、重复工具名、不支持的 Schema 和卡死连接都按失败关闭；
- 大输出被截断并保留尾部、服务器错误返回为失败工具结果、资源链接被省略而不泄露 URI；
- MCP 工具声明和结果都计入输入预算（包括很小的窗口）；
- 超时、协议错误、卡死的 `wait` 调用和丢失回复的 `lost` 场景都返回 `Outcome unknown` 且不会重试，已发生的副作用保留一次。

真实模型测试 [packages/cli/test/mcp.live.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/265a3732307ae1bd759eaad3ecb64c3f76d80b5d/packages/cli/test/mcp.live.ts#L11-L66) 需要 `OPENCODE_GO_API_KEY`，不会由 `npm test` 自动运行。提交记录中的 2026-12-27 实测使用 `opencode-go/deepseek-v4.1-flash` 跑通查询→记录→中断等待→无授权恢复的合成流程：5 次供应商请求、1 条合成 ledger 记录、等待调用被中断后服务器进程退出，恢复时没有工具授权且仍能回答之前的回执；`strace` 确认没有访问 `~/.pi` 或 Pi 可执行文件。该次没有运行实时聊天 MCP、其他供应商、远程服务器或个人/生产工具数据，所以不能据此认为所有服务器或跨主机场景都已验证。

自己动手时，可以用一个只包含合成工具的本地服务器测试 `/mcp` 和状态栏；务必确认 `command`、`args` 和 `env` 是你自己控制的程序，并观察失败调用后是否真的需要先检查服务器端状态再重试。

思考题：

1. 为什么 Rill 拒绝无状态协议版本和 `taskSupport: "required"`？如果接受它们，哪些调用可能被自动重放而用户无法判断是否已经生效？
2. `allowedTools` 已经限制了调用范围，为什么还需要检查输入 Schema 子集和声明大小？Pi Schema 忽略未知关键字会导致什么不一致？
3. `adapt()` 在 `catch` 中把所有异常都改写成 `Outcome unknown`。哪些错误确实可以确定「没有执行」，而哪些只能说明「结果未知」？Rill 为什么选择保守处理？
4. 为什么 MCP 工具授权不写进会话文件？如果恢复会话后自动沿用上次的 `allowedTools`，用户可能在没有再次检查程序的情况下授权什么？
5. 每个回合都重新启动服务器进程，对资源清理、取消和状态一致性有什么好处，又付出了什么代价？

继续阅读：[系统架构](../architecture/overview.md)、[工具循环如何工作](./tool-loop.md)、[Phase 2 第四步日志](../journal/phase-2-step-4.md) 和 [参考项目中的 Pi MCP 客户端](../references/earendil-works.md)。
