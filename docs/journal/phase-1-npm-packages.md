---
title: Phase 1 · 使用 Pi npm 包
---

源码基线：[`9c874f5`](https://github.com/carterwayneskhizeine/rill-agent/tree/9c874f541ad490fa22a66b34138d25f2032905a1)。

Phase 1 的独立终端通过 Pi 发布的 npm 公开接口实现模型访问、Agent Loop、工具和会话存储。Rill 自己的包保留模型策略、系统指令、权限边界、回合判定、会话目录和锁；`package.json` 的运行时依赖是 `@earendil-works/pi-ai`、`@earendil-works/pi-agent-core`、`@earendil-works/pi-coding-agent`、`@earendil-works/pi-schema` 和 `proper-lockfile`。

## 各包职责

| 包 | Rill 使用的公开接口 | Rill 保留的边界 |
|---|---|---|
| `@earendil-works/pi-ai` | [`pi-model.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/ai/src/pi-model.ts) 使用 `builtinModels()` 和 `streamSimple()` | 模型选择、按供应商绑定 `<PROVIDER>_API_KEY`、会话标识、`maxRetries: 0` 与 `identity: { client: "rill" }` |
| `@earendil-works/pi-agent-core` | [`turn.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/turn.ts) 使用 `runAgentLoop()` 和 `AgentTool` 类型 | 系统消息、每轮工具集合、整批参数与重复检查、模型/工具次数上限、顺序执行、取消时的结果配对、拒绝文本脱敏和回合结果判定 |
| `@earendil-works/pi-coding-agent` | [`files.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/tools/src/files.ts)、[`bash.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/tools/src/bash.ts) 使用 `createReadTool()`、`createWriteTool()`、`createEditTool()`、`createBashTool()`；[`session.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/session.ts) 使用 `SessionManager` | 通过 `operations` 注入路径检查、原子写入、唯一字面匹配和 Bubblewrap 沙箱；会话目录权限、跨进程锁、恢复前完整性检查、历史过滤和回合结果记录 |
| `@earendil-works/pi-schema` | `compile()`、`equal()`、`obj()`、`str()` | 在工具派发前校验模型给出的原始 JSON 参数，并比较重复调用 |
| `proper-lockfile` | `lock(file, { realpath: false })` | 在读取会话活动叶节点之前加锁，并持有到最终追加结束 |

## 职责边界

- **Rill 决定 Harness 行为。** 模型与供应商密钥选择、`RILL_SYSTEM_PROMPT`、每轮工具集合、整批参数和重复检查、4/8 次调用上限、失败时跳过同批剩余调用、取消、结果统计、会话存储位置、保留的历史以及回合退出码都在 Rill 代码中。Rill 不启动 Pi CLI，也不读取 `~/.pi`。
- **Pi 包提供机制。** `pi-ai` 处理供应商协议和流式事件；`pi-agent-core` 调度工具、配对结果和发出事件；`pi-coding-agent` 提供工具描述、Schema、读取选行、编辑 diff、截断、退出结果格式化，以及会话的 JSONL 存储、发现、模型选择历史和上下文重建；`pi-schema` 提供参数 Schema 与比较。
- **公开接口不足时才写薄包装。** 包装集中在 [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/tools/src/files.ts)、[bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/tools/src/bash.ts) 和 [session.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/src/session.ts)。例如：Pi 的 `edit` 会尝试模糊匹配并把多个匹配视为可替换，Rill 在交给 Pi 之前要求每个 `oldText` 唯一字面匹配；Pi 的 Bash 默认会把超长输出写到宿主机临时文件，Rill 只把尾部交给 Pi 的输出处理器；Pi 的变更队列按 `realpath` 解析键，Rill 传入位于 `/dev/null` 下的虚拟路径避免跟随工作区软链接；Pi 接受不完整的会话行并跳过格式错误的 JSON，Rill 在追加前自行检查文件结尾、回合结果和历史链。
- **许可保留。** 运行时直接依赖 npm 包；适配自 Pi 的测试仍保留 MIT 许可说明（[packages/agent/LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/agent/LICENSE)、[packages/tools/LICENSE](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/tools/LICENSE)）。

## 验证记录

本次文档更新在源码基线 `9c874f5` 上运行了 `npm run typecheck` 和 `npm test`：44 个测试全部通过，没有跳过；所有模型响应都来自脚本化 `fetch`，没有发起付费模型请求。

测试和事故记录覆盖的关键点：

- 适配器测试检查 `open()` 时绑定的密钥不会被后续环境变量改写，调用方传入的系统提示词、历史消息和工具声明都会进入实际发往供应商的请求体。
- 工具测试检查脚本化请求中的 `required` 列表：`read` 只要求 `path`、`bash` 只要求 `command`，防止 Pi 的严格采样把可选字段变成必填 `null`（见 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/postmortem/002-optional-tool-arguments.md)）。
- 工作区测试在真实临时目录和 Bubblewrap 中验证路径边界、原子替换、并发修改检测、精确命令授权、超时与取消。
- 会话测试重启真实启动器，验证历史恢复、模型选择、错误与未完成调用不进入下一请求，以及忙碌、损坏和链接会话的拒绝。
- 既有真实模型记录：事故 002 记录了第二次真实 DeepSeek Flash 工作区回合完成写入、读取、编辑和授权 Bash 检查，并由独立字节比较确认文件；脚本化工作区回合在 `strace` 下没有访问 `~/.pi`。没有运行其他真实供应商、真实故障注入或其他平台。

更完整的测试说明见 [如何验证当前实现](../engineering/testing.md)。

## 留下来的经验

1. **优先使用公开接口，把策略留在自己手里。** 先确认 Pi 包提供的公开选项、hook 和 `operations`，再把权限、系统提示词、回合判定和存储规则留在 Rill；只有公开接口无法满足安全要求时才加薄包装。
2. **检查实际发出的请求，而不只是本地测试。** 工具 Schema 经供应商和严格采样转换后可能改变语义；把 `required` 列表、系统消息位置和工具声明都放进脚本化 `fetch` 断言，才能在付费请求前发现偏差。
3. **库的默认行为可能和 Rill 的边界冲突。** Pi 的模糊编辑、宿主机临时输出文件、CLI 专用消息类型、Schema 错误回显原始参数和宽松的会话读取都通过小包装显式收紧，而不是依赖库默认值。
4. **安全核心仍然由 Rill 自己实现。** 目录描述符逐段解析、原子写入、并发修改检查、唯一匹配、只读 Bubblewrap、输出截断和会话完整性检查不能靠提示词或库默认设置替代。

## 下一步

Phase 1 第 1–4 步已经实现，第 4 步见 [Phase 1 · 第四步：会话保存与恢复](./phase-1-step-4.md)。剩余第 5–6 步：

- **Context and compaction**：组装项目规则、历史和工具描述，超长时压缩并确认下一请求仍能放下当前目标与未解决调用。
- **Harness acceptance**：通过实际入口完成端到端会话和小型编码任务，同时测试脚本化失败和真实模型。

当前默认调用不保存会话，也没有上下文压缩或个人记忆。
