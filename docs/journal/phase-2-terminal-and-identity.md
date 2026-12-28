---
title: Phase 2 · 终端布局与模型管理
---

源码基线：[`c065967`](https://github.com/carterwayneskhizeine/rill-agent/tree/c065967dfa921f945c6d961f5574430a29a05344)。

这一组提交补齐交互式终端的日常使用条件：本机保存的供应商密钥、聊天内的 `/login` 与 `/logout`、模型目录中的密钥来源、思考档位、可选回合调用上限、Pi 渲染的可见思考与工具结果、终端页脚与 `/status` 的职责划分，以及固定 Rill 身份和模型/工作区信息的系统提示词。以下按实际代码描述已实现的行为、验证边界和仍未覆盖的部分；源代码基线提交为 `c065967dfa921f945c6d961f5574430a29a05344`。

## 已实现

### 本地密钥、模型目录与思考档位

- [`packages/ai/src/auth.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/ai/src/auth.ts#L13-L130) 管理 `~/.rill/auth.json`。目录必须解析到真实主目录且不允许链接，目录权限 `0700`、文件 `0600`；存储操作固定目录描述符，检查所有者、硬链接、模式、大小和 JSON 对象形状，入口用 `proper-lockfile` 加锁，再以临时文件 `fsync`、原子 `rename` 和目录 `fsync` 完成替换。密钥值必须匹配 `^[!-~]{1,8192}$`，空值、空白和控制字符被拒绝。任何失败的公开错误统一为 `Cannot access ~/.rill/auth.json. Check ownership, permissions, file format and concurrent updates.`。
- `credential()` 与 `sources()` 按“本地文件优先，其次 `<PROVIDER>_API_KEY` 环境变量”解析，返回密钥值与来源标签。`updateKey()` 写入或删除本机值。`checkWorkspace()` 拒绝把等于或包含 `~/.rill` 的真实路径作为工作区，防止工作区工具读到 `auth.json`；`prepareWorkspace()` 在打开目录后调用它。
- [chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/cli/src/chat.ts#L172-L260) 提供 `/login`、`/logout`，分别写入和删除当前支持的供应商本机密钥；命令要求不带多余参数，交互输入不会在屏幕或会话中显示明文。错误存储或格式会显示上述固定错误。`/model` 的目录只列支持 API Key 登录的供应商与模型，并显示每个供应商的配置来源（本机、环境变量名或未配置）；切换已配置的供应商需要确认。
- [`packages/ai/src/pi-model.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/ai/src/pi-model.ts#L12-L59) 的 `piAdapter(thinking?)` 暴露 `providers`、`thinking()` 和 `setThinking()`。`open()` 在打开连接时校验模型、供应商是否支持 API Key 登录、推理档位是否被当前模型支持，并绑定当时读取到的密钥和规范化档位（`off` 规范化为 `undefined`）；错误提示包括 `Set <VAR> or use /login in chat.`、`Choose a thinking level from ...` 和 `This model does not support thinking settings.`。`capabilities()` 增加模型显示名 `name`，连接对象增加可选的 `reasoning`。
- 两个客户端都支持 `--thinking LEVEL`，聊天中可用 `/thinking [LEVEL]` 查看或设置。档位只在当前进程与当前连接生效，不写入会话，也不会随 `--session` 或 `/resume` 恢复；切换模型后若档位不受支持，聊天会放弃该档位并提示使用默认值。
- `credentialFilter()` 为显示层收集当前环境变量中名称匹配 `(API_KEY|TOKEN|SECRET|PASSWORD)$` 的值和本机密钥，按长度从长到短替换为 `[hidden]`。它只影响终端呈现，不改变发给模型的请求或保存的会话。

### 终端布局、可见思考与工具结果

- 聊天使用 Pi TUI 的 `ProcessTerminal` 和 `TuiAltScreen`（[chat.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/cli/src/chat.ts#L75-L76)），启用鼠标选择和滚轮支持，并在退出时恢复备用屏幕和终端状态。`PageUp`/`PageDown` 滚动记录，`Ctrl+O` 切换展开思考与工具块；`NO_COLOR` 和 `TERM=dumb` 时关闭颜色与用户消息色带。
- 品牌拼写固定为 `Rill`：宽屏显示完整文字标识，窄屏显示紧凑字符标记 `▐██ Rill`，同时保留真实版本号 `YY.MMDD.N`（[brand.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/cli/src/brand.ts)）。手机宽度下输入提示和页脚按 40/60/80/120 列重排。
- 页脚由 [`statusLines()`](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/cli/src/status.ts#L139-L176) 生成，只保留路径、空间允许时的 git 分支、权限标签（`Read-only`、`Write`、`Bash`、`MCP`）、模型名与 `Effort default|off|level` 以及输入预算剩余百分比（宽屏 `Context N% left`，窄屏 `Ctx N%`）。完整会话、模型/推理能力、`Context window … left · input budget … left`、工具、上一回合用量、建议开关、项目指令、Skills、MCP 和选中 Skill 放在 `/status` 的 `statusReport()` 中（[status.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/cli/src/status.ts#L119-L135)）。
- [`TurnProgress`](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/agent/src/turn.ts#L24-L30) 增加带当前助手消息的 `thinking` 增量、`thinking_end`，并让 `reply_end` 携带完整消息；`runAgentLoop` 收到 `connection.reasoning`，使显式思考档位进入 Pi 请求（[事故 006](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/postmortem/006-thinking-level.md)）。
- `ToolProgress` 与 `completedTool()`（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/agent/src/turn.ts#L52-L84)）记录参数、输出文本、edit 的 diff、时长、退出码、拒绝/未知结果和 `detail`。聊天通过 [`toolBlock()`](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/cli/src/tool-view.ts#L29-L66) 使用 Pi coding-agent 的 `ToolExecutionComponent` 与 `renderDiff()` 渲染，状态标签包括 `Checking`、`Running`、`Succeeded`、`Failed`、`Denied`、`Cancelled`、`Interrupted` 和 `Outcome unknown`；默认最多显示 4 行并提示 `… N more lines · Ctrl+O`。助手与用户消息使用 Pi 的 `AssistantMessageComponent` 和 `UserMessageComponent`（[chat-view.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/cli/src/chat-view.ts#L1-L12)）。保存会话恢复时，重放已保存的可见文本、思考和工具结果。
- `chat-view.ts` 在显示层对工具参数、输出、diff 和文本应用凭据遮罩；`toolBlock()` 还会把 MCP 参数中键名像 `key`、`auth`、`pass`、`secret`、`token`、`cookie`、`credential`、`header` 的字段替换为 `[hidden]`。这些遮罩不修改发送给模型或写入会话的内容。

### 可选调用上限与系统身份提示词

- `RILL_MAX_CALLS` 是两个终端客户端共享的可选环境变量。`execute.ts` 读取原始字符串并作为 `maxCalls` 传给 `runTurn()`；未设置时 `maxCalls = Infinity`，回合不设固定调用次数上限。设置时必须为正的安全整数，否则 `runTurn()` 在打开模型连接之前返回 `reason: "error"` 和 `RILL_MAX_CALLS must be a positive integer.`，`rill model` 退出码为 1。`checkBatch()` 用同一个值分别检查已累计的模型请求数和调用 ID 总数，超过后返回 `Call limit reached.`。摘要请求计入 `modelCalls`，并必须为回答保留至少一次请求，否则返回 `Call limit leaves no room for compaction and a reply.`。实验性 `history` 工具自身每次实例最多调用 4 次，这个数字独立于回合上限；过去回合的调用 ID 仍不占用本回合数量。测试 `agent-loop.test.ts` 覆盖了不传 `maxCalls` 时连续 10 次不同文件检查、11 次请求才回答的场景。
- [`packages/agent/src/system-prompt.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/packages/agent/src/system-prompt.ts#L11-L33) 是系统提示拼接入口，固定先输出 Rill 身份说明与本次 `provider/model ID`，再按需追加非空的 `RILL_SYSTEM_PROMPT`（`Additional instructions:`）、工作区真实路径与只读/读写权限、已加载的项目指令、`<available_skills>` 元数据以及选中的 Skill 正文。没有附加说明和资源时系统消息仍非空，避免模型把自身身份归因于底层供应商（[事故 007](https://github.com/carterwayneskhizeine/rill-agent/blob/c065967dfa921f945c6d961f5574430a29a05344/postmortem/007-assistant-identity.md)）。`execute.ts` 和聊天页脚/`/status` 的上下文估算都调用同一函数，因此空闲估算与实际回合使用相同的系统提示。
- 系统提示词中的工作区说明使用真实路径，并明确 `read-only` 或 `read and write this turn`；它只是告知模型当前权限，实际工具表仍需由 `--workspace`、`--allow-write` 等参数授予。项目指令和 Skill 仍被限定为指导，不能改变身份、权限、预算或工作区限制。

## 验证记录

在干净副本的 `c065967dfa921f945c6d961f5574430a29a05344` 上：

```text
npm run typecheck    通过
npm test             116 个测试一次性全部通过（0 失败，0 跳过）
bash scripts/check   365 个链接通过
git diff --check     通过
```

测试文件分布：`model` 22、`session` 15、`chat` 6、`chat-work` 9、`chat-resources` 8、`interface` 7、`execute` 1、`mcp` 8、`resources-cli` 9、`resources` 6、`providers` 5、`history` 1、`agent-loop` 7、`tools` 12。覆盖包括：

- `tests/providers.test.ts`（5 个）：本机密钥存储的链接、权限、并发、非法值和损坏文件拒绝；`/login`、替换、思考档位请求体、模型切换、重启后 `--thinking` 和 `/logout` 回退；空供应商目录与不支持档位；手机/桌面宽度页脚与紧凑标记重排；`NO_COLOR` 无彩色色带。
- `tests/chat.test.ts`（6 个）：可见思考与工具结果在流式、`Ctrl+O` 切换、翻页和会话恢复中的行为，以及备用屏幕/终端模式恢复。
- `tests/chat-resources.test.ts`（8 个）：headless 与聊天发送一致的 Rill 身份和有序系统提示；无资源时仍带身份；`/status` 显示项目指令与 Skills。
- `packages/agent/test/agent-loop.test.ts`（7 个）：不设置 `maxCalls` 时 10 次不同文件检查、11 次请求完成；显式 `maxCalls: 8` 仍触发超预算。
- `tests/interface.test.ts` 与 `tests/model.test.ts` 覆盖新的品牌拼写、页脚/`/status` 分隔、`RILL_MAX_CALLS=4` 场景和缺少密钥提示。

本次没有发起付费模型请求，也没有运行 `tests/chat.live.ts`、`tests/resources.live.ts`、`tests/mcp.live.ts`、`tests/context.live.ts`、`tests/identity.live.ts` 和 `tests/thinking.live.ts`。`identity.live.ts` 和 `thinking.live.ts` 需要在有真实密钥时单独运行，不能从本次离线验证推导真实模型结果。

## 限制与未验证部分

- 终端布局和按键行为仅在 Linux tmux 伪终端中验证，没有在实体手机、Termux、SSH 客户端、Windows Terminal 或其他终端模拟器上实测；鼠标支持依赖终端协议。
- 本机密钥存储的并发和损坏文件测试使用合成密钥和隔离的主目录，没有使用真实供应商凭据验证；也没有证明所有平台的 `/proc/self/fd` 和目录 `fsync` 行为，当前实现仍以 Linux 为主。
- 推理档位只在 `opencode-go/deepseek-v4.1-flash`（以及脚本化请求）上验证请求字段与事件流；其他供应商、其他推理模型和所有档位组合未逐一验证。`tests/thinking.live.ts` 和 `tests/identity.live.ts` 未在本次离线运行。
- 凭据过滤是基于当前环境与本机文件值的显示层遮蔽，不是完整的秘密检测系统；同样文本出现在未被列出的变量名或未识别的格式中时仍可能显示。它不能替代不在公开终端展示真实密钥的操作习惯。
- `RILL_MAX_CALLS` 没有会话持久化，也没有单独的命令行开关；它只控制单回合的模型请求和工具调用 ID 数量，不限制工具内部耗时，工具自身仍受工作区、MCP 与超时规则约束。
- 系统提示词的身份测试只检查文本组成与一个合成实时对话，不能证明所有模型或所有提示上下文中都会稳定区分 Rill、底层模型、Pi 组件和 Orca 集成。

## 留下来的经验

1. **密钥必须同时限制存储和可达性。** 文件权限、描述符、锁和原子替换防止本机密钥被篡改或泄漏；工作区拒绝包含 `~/.rill`，避免工具权限把密钥文件暴露给模型。
2. **凭据优先级和显示过滤是两件事。** 本地密钥优先于环境变量，但终端输出和工具块仍需独立的显示层过滤；过滤不能反过来改变请求或保存内容。
3. **用户看到的进度要由真实数据支撑。** 把推理档位传进 Pi 请求与 `thinkingLevel`，再用 Pi 组件渲染思考和工具结果，才能让“正在思考/运行/失败/未知”与真实状态一致。
4. **页脚只回答高频问题，完整状态按需查询。** 页脚在窄屏下保留模型、推理档位和输入预算比例；完整资源、权限、MCP 与窗口信息放到 `/status`，避免状态栏挤占手机宽度。
5. **默认不限制次数不等于没有保护。** 取消、整批校验、重复调用检查、上下文预算和显式工具限制仍起作用；需要严格预算时由调用者用 `RILL_MAX_CALLS` 显式设置并测试。

继续阅读：[交互式终端 `rill chat`](../walkthrough/interactive-chat.md)、[项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)、[上下文预算与压缩](../walkthrough/context-compaction.md)、[ModelAdapter](../api/model-adapter.md)、[如何验证当前实现](../engineering/testing.md) 和 [第五步日志](./phase-2-step-5.md)。
