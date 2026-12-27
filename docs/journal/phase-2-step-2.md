---
title: Phase 2 · 第二步：授权工作区与终端完善
---

源码基线：[`65d732a`](https://github.com/carterwayneskhizeine/rill-agent/tree/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2)。本步骤的运行时和界面实现位于 [`674e4ed`](https://github.com/carterwayneskhizeine/rill-agent/tree/674e4ed011742a2d53e05318d79c8967c7e22157)，随后的 [`65d732a`](https://github.com/carterwayneskhizeine/rill-agent/tree/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2) 把包版本改为日期形式 `YY.MMDD.N` 并记录规则，没有改变运行时行为。

第二步把 `write`、`edit` 和精确命令 `bash` 通过启动参数带入 `rill chat`，让状态栏反映当前真实权限和上下文预算，并加入可选的“建议下一条消息”。权限、工具工厂和沙箱仍与 `rill model` 完全共用；会话恢复不会恢复授权。

## 已完成

- **聊天的启动授权**：[`chat.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/packages/cli/src/chat.ts#L389-L452) 接受 `--allow-write` 和可重复的 `--allow-bash COMMAND`，一次调用 `prepareWorkspace()` 后在整个进程内复用同一组工具和权限摘要。`execute.ts` 的 `TurnWorkspace` 记录 `write` 与 `commands`，供状态栏显示；恢复会话时工具表只由本次启动参数决定。`chat.test.ts` 与 `chat-work.test.ts` 验证了授权写入和运行 `node check.mjs`，以及新进程不带授权恢复时显示 `Read-only`、模型请求 `write`/`bash` 得到 `Denied` 且文件不变。
- **状态栏与共享估算**：[`packages/cli/src/status.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/packages/cli/src/status.ts#L1-L122) 格式化工作区（家目录缩为 `~`）、git 分支或 `detached @commit`、权限范围、会话 ID、模型与支持的推理档位、上下文窗口和输入预算百分比、工具列表、上一回合 token/耗时/速度以及建议开关。[`context.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/packages/agent/src/context.ts#L36-L61) 导出 `contextLimits()` 和 `contextSnapshot()`，让压缩、切换模型、`/new` 和恢复会话都使用同一个估算函数。`pi-model.ts` 的 `capabilities()` 和 [model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/packages/ai/src/model.ts#L33-L55) 的 `ModelCapabilities` 提供模型元数据，缺失时显示 `unknown`。
- **品牌画面与工具结果**：新增 [`packages/cli/src/brand.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/packages/cli/src/brand.ts#L1-L97)，用基于 Rill 标志的方块字标、真实包版本和快捷键替换简单欢迎语；窄终端切换紧凑单行，`NO_COLOR` 或 `TERM=dumb` 关闭颜色。工具行显示 `Checking` / `Running` / `Succeeded` / `Failed` / `Denied`、(Bash 退出码) 以及恢复会话后的历史结果；取消或中断的未完成工具显示 `Interrupted`。
- **建议下一条消息**：新增 [`packages/agent/src/suggestion.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/packages/agent/src/suggestion.ts#L1-L167)。正常结束的回合在保存结果和释放会话锁后，用所选模型发一次受限请求：最近三轮用户与助手文本、约 1,800 token 输入上限、最多 1,024 token 输出、6 秒超时、无系统提示和工具。答案经过控制字符清洗和 120 字符限制；空编辑器空闲时显示，`Tab` 只填入编辑器不发送；输入、切换会话或模型、新回合和关闭开关都会取消并拒绝迟到结果。用量单独统计，不写入会话，`--no-suggestions` 和 `/suggestions off` 控制开关。
- **版本号**：[`package.json`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/package.json) 使用日期版本 `YY.MMDD.N`（本基线为 `26.1227.1`），启动画面显示 `v26.1227.1`，`tests/interface.test.ts` 断言格式与 `package.json` 一致。
- **测试**：新增 [`tests/chat-work.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/tests/chat-work.test.ts)（9 个伪终端场景）和 [`tests/interface.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/65d732ab2523596b869bd5fdeb54d6da8dd7a9f2/tests/interface.test.ts)（7 个单元测试），扩充 `chat.live.ts` 的工作区与建议实测；`npm test` 共 75 个测试。

## 验证记录

提交 `674e4ed` 的记录：在 `581c053` 上应用改动后运行 `npm run typecheck`、`npm test`（75 个测试通过，0 失败，0 跳过；原有 59 个加新增 16 个）、`bash scripts/check`（322 个链接；AGENTS.md 10,131/12,000 字节，指令链 10,131/16,384 字节）、`git diff --check` 和 `git diff --cached --check`。`65d732a` 上再次运行 `npm test`（75 通过）、`npm run typecheck`、`bash scripts/check` 和 `git diff --check`。

2026-12-27 的两次 OpenCode Go 实测（`tests/chat.live.ts`，`opencode-go/deepseek-v4.1-flash`）：

- 工作区与建议场景：两个主回合共五次模型请求，回合用量 5,243 和 1,404 token，耗时 6,038 ms 和 1,023 ms；一次建议请求使用 443 token（156 输入、287 输出），耗时 2,272 ms，且没有进入会话；重启后在没有授权的新进程中各用一次请求追问，保存 963 和 1,028 token，模型没有调用写入或 Bash；独立运行 Node 检查输出 `check-ok`，跟踪启动没有访问 `~/.pi` 或 Pi 可执行文件。
- 读取与回忆场景：四个回合、六次模型请求、两次读取，回合用量 1,088 / 1,322 / 772 / 856 token，两次跟踪启动均正常退出并恢复终端模式。

脚本化的错误、超时、过期建议和会话竞争场景没有在真实模型上运行；其他供应商、终端模拟器和交互式中文输入法组合也没有验证。本次手册更新在 `65d732a` 上重新运行了 `npm run typecheck`、`npm test`（75 个测试全部通过，0 跳过）、`bash scripts/check`（322 个链接）和 `git diff --check`，没有重新发起付费模型请求。

## 留下来的经验

1. **权限只在启动进程内有效。** 聊天的 `--allow-write` 和 `--allow-bash` 只是本次进程的启动授权，不写入会话记录、不从历史恢复；恢复会话后模型请求旧工具必须被当前工具表拒绝，并用状态栏如实显示 `Read-only`。
2. **状态栏要显示可验证的事实。** 上下文百分比复用回合预算的 `contextLimits()` 和 `contextSnapshot()`，权限摘要来自 `prepareWorkspace()` 的实际授权，git 信息只用固定只读命令；没有模型元数据时显示 `unknown`，不猜测权限或数值。
3. **建议请求不能持有会话锁。** 它发生在回合保存并解锁之后，用独立的会话标识和用量统计；内容只取近期用户与助手文本，结果不写会话，作用域和回合 ID 用来丢弃迟到回答。
4. **文本输入组件要尊重原有行为。** 建议通过 `ComposerEditor` 在空编辑器上叠加显示，`Tab` 只填充可见建议；斜杠补全、选择框、多行编辑和路径输入保持原有处理路径。
5. **推理模型上的建议可能静默失败。** 输出额度包含内部推理，可能没有可见文本或超时；请求仍被计数并单独报告，不应因此中断主对话。

## 下一步

Phase 2 后续的项目指令与 Skills、MCP 工具已经完成，见 [第三步：项目指令与 Skills](./phase-2-step-3.md) 和 [第四步：本地 MCP 工具](./phase-2-step-4.md)；第五步的 Harness 效率仍在进行，目前只有默认关闭的实验性检索和发布任务比较，见 [第五步：Harness 效率（进行中）](./phase-2-step-5.md)。本步骤的交互与建议实现细节见 [交互式终端 `rill chat`](../walkthrough/interactive-chat.md) 和 [建议下一条消息如何生成](../walkthrough/suggestions.md)，测试方法见 [如何验证当前实现](../engineering/testing.md)。
