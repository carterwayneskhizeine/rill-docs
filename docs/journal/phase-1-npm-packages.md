---
title: Phase 1 · 第 1–3 步的 npm 包迁移
---

当前基线：[`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/tree/23b6c69b0e853c29d20278d4e88ccbc48d747e40)。这一页记录 2026-12-27 把已经实现的第 1–3 步从“复制并适配 Pi 源码”改为“直接依赖 Pi npm 包公开接口”的三次提交。旧的 [第一步](./phase-1-step-1.md)、[第二步](./phase-1-step-2.md)、[第三步](./phase-1-step-3.md) 页面保留为当时的历史记录。

## 三次提交

| 提交 | 结果 |
|---|---|
| [`4017612`](https://github.com/carterwayneskhizeine/rill-agent/commit/4017612a49234cddc45811c891a64214a233bc76) `refactor: verify the Pi AI boundary (the owner: prefer npm packages)` | 审查第 1 步的模型边界：运行时已经通过 `streamSimple` 调用 `@earendil-works/pi-ai`，没有代码改动。新增适配器测试，验证密钥在 `open()` 时绑定、调用方的系统提示词/历史消息/工具声明都会进入请求体；更新 README 和架构文档，明确策略归 Rill、机制用 npm 包。 |
| [`1a39e00`](https://github.com/carterwayneskhizeine/rill-agent/commit/1a39e00907f6f6657bc450535935936bbc32656e) `refactor: run turns through the published Pi agent core` | 第 2 步改用 `@earendil-works/pi-agent-core` 的公开 `runAgentLoop`；删除复制的 `agent-loop.ts` 和 `types.ts`（约 1,500 行）。Rill 自己传入系统消息和工具，在 `convertToLlm` 中过滤 CLI 专用消息并替换被阻断调用的结果文本；`finishTurn` 让取消批次先补齐配对结果；`RILL_SYSTEM_PROMPT` 成为本回合的系统提示词。 |
| [`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/commit/23b6c69b0e853c29d20278d4e88ccbc48d747e40) `refactor: use Pi coding-agent factories for workspace tools` | 第 3 步改用 `@earendil-works/pi-coding-agent` 的 `createReadTool`、`createWriteTool`、`createEditTool`、`createBashTool`；删除复制的 `read.ts`、`write.ts`、`edit.ts`、`edit-diff.ts`、`truncate.ts`。Rill 通过 `operations` 保留路径、原子写入、唯一匹配和 Bubblewrap 约束，并修复可选工具参数在严格采样下的请求 Schema 问题（[事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/postmortem/002-optional-tool-arguments.md)）。 |

## 现在的职责边界

- **Rill 决定 Harness 行为。** 模型与供应商密钥选择、`RILL_SYSTEM_PROMPT`、每轮工具集合、整批参数和重复检查、4/8 次调用上限、失败时跳过同批剩余调用、取消、结果统计和回合退出码都在 Rill 代码中。Rill 依然不启动 Pi CLI，也不读取 `~/.pi`；提交说明记录了脚本化工作区回合的 `strace` 检查没有访问 Pi profile。
- **Pi 包提供机制。** `pi-ai` 处理供应商协议和流式事件；`pi-agent-core` 调度工具、配对结果和发出事件；`pi-coding-agent` 提供工具描述、Schema、读取选行、编辑 diff、截断和退出结果格式化；`pi-schema` 提供参数 Schema 与比较。
- **公开接口不足时才写薄包装。** 第 3 步的包装集中在 [files.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/files.ts) 和 [bash.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/23b6c69b0e853c29d20278d4e88ccbc48d747e40/packages/tools/src/bash.ts)。例如：Pi 的 `edit` 会尝试模糊匹配并把多个匹配视为可替换，Rill 在交给 Pi 之前要求每个 `oldText` 唯一字面匹配；Pi 的 Bash 默认会把超长输出写到宿主机临时文件，Rill 只把尾部交给 Pi 的输出处理器；Pi 的变更队列按 `realpath` 解析键，Rill 传入位于 `/dev/null` 下的虚拟路径避免跟随工作区软链接。
- **许可保留。** 运行时不再包含复制的 Pi 源文件，但适配的测试仍保留 MIT 许可说明（`packages/agent/LICENSE`、`packages/tools/LICENSE`）。

## 验证记录

各次提交说明记录的结果：

- `4017612`：在父提交 `a512927` 上 `npm run typecheck`、`npm test`（29 个通过）、`bash scripts/check`、`git diff --cached --check` 通过；没有发起真实供应商请求，所有模型响应都是脚本化的。
- `1a39e00`：在 `4017612` 上 `npm run typecheck`、`npm test`（32 个通过）、`bash scripts/check` 通过；没有发起真实模型请求。
- `23b6c69`：在 `1a39e00` 上 `npm run typecheck`、`npm test`（40 个通过，无跳过）、`bash scripts/check`（275 个链接）、`git diff --cached --check`、`./rill --help` 和 `./rill model --list` 通过；一次脚本化工作区回合在 `strace` 下没有访问 Pi profile；第二次真实 DeepSeek Flash 回合通过了写入、读取、编辑和 Bash，独立字节比较确认文件内容；提交说明注明没有运行其他真实供应商、真实中断测试或其他平台。

事故 002 记录了迁移过程中的一次真实失败：第一次真实 DeepSeek 回合写入文件后，读取被阻止并重试，最终编辑和检查成功、文件也正确，但 Rill 按失败返回。原因是严格采样把可选数值字段变成必填 `null`。Rill 为 `read` 和 `bash` 设置 `constrainedSampling: false`，并让 `tests/model-fetch.ts` 检查发给供应商的 `required` 列表；旧声明会让这个测试失败，修复后通过。

本次文档更新在当前基线 `23b6c69` 上重新运行了 `npm run typecheck` 和 `npm test`：40 个测试全部通过，没有跳过；没有发起付费模型请求。

## 留下来的经验

1. **用 npm 包不等于把控制权交出去。** 先确认哪些是公开选项、hook 和 operations，再把权限、系统提示词和回合判定留在自己的代码里；复制整个包会带来维护双份实现的成本。
2. **检查实际发出的请求，而不只是本地测试。** 工具 Schema 经供应商、Pi 的严格采样转换后可能改变语义；把 `required` 列表、系统消息位置和工具声明都放进脚本化 `fetch` 断言，才能在付费请求前发现偏差。
3. **库的默认行为可能和 Rill 的边界冲突。** Pi 的模糊编辑、宿主机临时输出文件、CLI 专用消息类型和 Schema 错误回显原始参数都通过小包装显式收紧，而不是依赖库默认值。
4. **安全核心仍然由 Rill 自己实现。** 目录描述符逐段解析、原子写入、并发修改检查、唯一匹配、只读 Bubblewrap 和输出截断不能靠提示词或库默认设置替代。

## 下一步

Phase 1 还剩第 4–6 步：

- **Sessions**：保存、恢复和切换会话，重启后保持消息、工具结果和模型选择；新会话不继承旧历史和一次性权限。优先评估 `pi-coding-agent` 的公开 Session/transcript 接口，但存储位置和可见范围由 Rill 决定。
- **Context and compaction**：组装项目规则、历史和工具描述，超长时压缩并确认下一请求仍能放下当前目标与未解决调用。
- **Harness acceptance**：通过实际入口完成端到端会话和小型编码任务，同时测试脚本化失败和真实模型。

在这些完成前，当前终端仍然每次调用只运行一个全新回合，不保存会话，也没有上下文压缩或个人记忆。
