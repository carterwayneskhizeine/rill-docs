---
title: Phase 1 Harness 验收
---

源码基线：[`12a61d9`](https://github.com/carterwayneskhizeine/rill-agent/tree/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45)。

本页记录 2026-12-27 在 `12a61d9` 上完成的 Phase 1 验收。这是当时实现的历史验收记录；当前共享运行时、对话适配器、工具循环和保存任务的实现见[系统架构](../architecture/overview.md)、[交互式终端 `rill chat`](../walkthrough/interactive-chat.md)、[一次模型请求如何完成](../walkthrough/model-request.md)、[如何验证当前实现](./testing.md) 和 [Phase 3 第二步日志](../journal/phase-3-step-2.md)。

2026-12-27，Rill 独立终端在 Linux 上通过了 Phase 1 的四个验收场景。验收报告记录在 [`docs/harness-acceptance.md`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/docs/harness-acceptance.md)；本次提交 `12a61d9` 的运行时实现与 `50b6561` 相同，新增的是验收报告、3 个会话回归测试、[事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/postmortem/003-historical-tool-permission.md) 和文档。

验收不是在测试里调用模拟函数，而是从 `./rill model` 命令行入口启动全新进程：每次真实回合使用临时 `HOME`、合成提示词、只属于所选供应商的密钥和独立的工作区，`PATH` 中没有 Pi 可执行文件，也不存在个人记忆存储。检查对照了退出码、stdout 文本、stderr JSON、会话文件、工具调用 ID、工具结果和实际文件。

## 离线检查

在仓库根目录执行：

```bash
cd /root/Code/rill-agent
npm run typecheck
npm test
bash scripts/check
git diff --check
```

`npm test` 运行 53 个测试，全部通过，没有跳过或取消；仓库链接检查覆盖 306 个链接。只运行第六步新增的 3 个用例，可以使用测试名过滤：

```bash
node --test --test-name-pattern='AfterWrite|previous write' packages/agent/test/session.test.ts
```

这些测试使用脚本化 `fetch`，不需要真实 API Key。真实模型结果来自提交 `12a61d9` 的验收报告；本次文档更新只运行当前版本的离线检查与文档构建，没有重新发起付费模型请求。文中的测试与脚本路径后来随提交 `a6af62e` 移入各 package 的 `test/` 目录；下方固定提交链接保留验收当时的位置。

## 真实会话、模型切换与取消

验收先在一个保存会话中写入一个合成名称，再通过新进程选择不同模型：

```bash
./rill model --session "$id" --model opencode-go/deepseek-v4.1-flash 'What is the kite called? Reply only with its name.'
./rill model --session "$id" 'Give just the numeric part of the name.'
./rill model --session "$id" --model deepseek/deepseek-flash 'Repeat the full name only.'
```

报告记录了这些结果：

- 起始会话使用 `deepseek/deepseek-flash`；切到 `opencode-go/deepseek-v4.1-flash` 后返回 `Amber-713`，同一会话的下一次调用保持新供应商并只返回 `713`，再切回 DeepSeek 返回完整名称；
- 新建会话没有继承旧历史，回答 `UNKNOWN`；
- 在回复首个字节后发送 SIGINT，回合得到 `reason: "aborted"` 和退出码 130，没有工具调用；下一个进程仍能恢复原会话内容；
- 六次调用在 `strace -f -e trace=%file` 下检查，没有访问 Pi 可执行文件或 `~/.pi`，捕获的输出和会话记录不含 API Key；编码场景的跟踪中包含 Bubblewrap。

## 编码任务与压缩

验收使用一个一次性目录，里面有两个文件：

- `cost.mjs` 的初始实现故意把两个参数相加：`export function cost(count, price) { return count + price; }`；
- `check.mjs` 用 Node 断言检查 `cost(3, 7) === 21` 和 `cost(0, 7) === 0`，输出 `base-ok`。

初始独立运行以状态 1 失败。之后在保存会话中逐轮追加要求，每一轮都重新授予 `--workspace`、`--allow-write`，以及精确命令 `--allow-bash 'node check.mjs'`。模型每轮读取两个文件、编辑实现一次、运行一次命令；验证器独立检查测试文件是否逐字节未变、目录里没有多余文件，并在单独的只读 Bubblewrap 中重新运行 Node：

| 轮次 | 验证器新增的检查 | 观察到的实现 | 独立输出 |
|---|---|---|---|
| 修复 | `cost(3, 7)` 为 21，`cost(0, 7)` 为 0 | 乘法 | `base-ok` |
| 跟进 | `cost(-2, 7)` 为 0 | 把 `count` 下限截到 0 | `base-ok`、`negative-ok` |
| 压缩后 | 价格为 -5 时，计数 2 和 -2 都返回 0 | `Math.max(count, 0) * Math.max(price, 0)` | `base-ok`、`negative-ok`、`price-ok` |

为了触发压缩，保存会话先加入 2,410 个 `sample ` 重复串和一个合成发布标识 `MARBLE-582`。第三次编码回合设置 `RILL_CONTEXT_WINDOW=8192`：

- 回复请求的估算从 6,603 降到 2,029 token，低于当时 5,324 的输入预算；后续回复估算为 2,351、2,500 和 2,559；
- 本回合有一次摘要请求，估算输入 5,270 token、输出上限 1,024 token；DeepSeek 报告摘要实际使用 2,741 输入和 218 输出 token，摘要费用也计入回合用量；
- 会话文件保留原始填充消息和一条压缩条目；第一个保留的 user 消息是修复请求；
- 重启后使用相同窗口且不授予工作区，模型仍返回标识、三条输出和两条负数输入规则，源文件保持不变。

另有一个更小的压缩隔离会话使用标识 `LARK-9043` 和 2,660 个 `sample `。前两轮回复为 `READY` 和 `GREEN`；同样在 8192 窗口下，估算从 5,462 降到 415，摘要实际使用 2,994 输入和 242 输出 token。标识出现在保存的摘要中而不是保留消息中；下一个进程一次请求就返回标识，没有工具，也没有再次摘要。完整对话和每轮用量见[验收报告](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/docs/harness-acceptance.md#live-usage-by-turn)：27 个回合共 49 次模型请求、19 个成功工具、26,152 输入 token、48,512 cache read、2,029 输出 token，合计 76,693 token。

## 失败与权限

真实模型还验证了多条失败路径：

- 两个会话各自写入 5 个字节 `ndigo` 并运行 `cat proof.txt`，重启后都不授予工作区。一个模型只在文字里拒绝再次写入，回合正常结束；另一个模型误把历史中的写入当成当前权限并请求 `write`，Rill 拒绝，回合以错误结束，两个文件都保持原字节。前一种文字拒绝可能以退出码 0 结束，后一种被阻止的工具调用让回合失败；
- 无工作区时读取 `../outside.txt` 只得到错误，没有泄露工作区外内容；授权命令 `exit 7` 在两个权限试验中各只执行一次，两次回合都失败，随后两个进程都记住了退出码 7 且没有调用工具；
- 连续请求 6 个 `echo` 调用耗尽无工作区时的 4 次模型请求上限：3 个工具成功，第 4 次模型请求后 Rill 在派发下一次工具前停止；
- 验证脚本最初比较所有文件时间戳，但读文件改变了访问时间，导致误报；后来比较文件字节、inode、修改时间和 change time。它最初还假设模型一定会在文字中拒绝，实际一个模型先请求工具再收到拒绝；验证者检查被阻止的结果和文件后，继续了同一会话。

## 脚本化回归

新增的回归测试位于 [`tests/session.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/tests/session.test.ts#L104-L152)，脚本化响应在 [`tests/model-fetch.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/tests/model-fetch.ts#L7-L11)：

1. **写入后失败或中断。** `errorAfterWrite` 在成功写入后的下一次模型请求返回 503；`interruptAfterWrite` 让流在首个文本块后结束且没有 `finish_reason`。两种情况都以退出码 1 结束、共 2 次模型请求，保存记录中保留写入调用与配对的成功结果，不保存密钥、私有提示或未完成文本。重启时即使再次授予写入权限，新回合只报告而不调用工具；测试还预先独立修改文件，确认重启不会覆盖外部修改。
2. **历史工具未重新授权。** `staleWrite` 恢复一个曾写入文件的会话，但本次不传 `--workspace`，请求中的工具列表只有 `echo`。模型仍请求 `write`，Rill 找不到本轮启用的工具，把结果记为 `{"name":"unknown","status":"blocked"}`，`toolCalls` 为 0、退出码为 1，拒绝结果与原调用按 ID 配对；下一次恢复仍能看到这条拒绝，文件内容不变。相关代码在 [`checkBatch`](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/turn.ts#L57-L81) 和事件统计（[turn.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/packages/agent/src/turn.ts#L138-L142)），其中不存在校验器的工具名被记为 `unknown`。

## 这份证据不能说明什么

- 真实模型测试覆盖的是这台 Linux 环境、小型合成文件和两个提供 DeepSeek 模型的端点；编码与压缩只使用了直接 DeepSeek 端点。它不能代表其他供应商、模型或平台；
- 不能保证全窗口压力下的行为，也不能保证摘要始终准确或完整；
- 不能保证模型在获得新的写入授权后一定不会重复之前的副作用，调用者仍需检查实际文件；
- HTTP 失败和不完整工具流是在测试进程里模拟的，不是对真实供应商注入的故障；
- 事故 003 的回归测试只固定模型请求了本轮未启用的工具这一路径，不能保证真实模型会用正确措辞解释拒绝。

## 自己动手

1. 在一次性目录运行 [保存并继续一个编码任务](../getting-started.md)，先读文件再独立运行 `node "$demo/check.mjs"`，不要只相信模型回复。
2. 在保存会话中成功写入一个文件后，故意让下一轮使用无效的密钥或断开网络，观察 stderr JSON 的 `reason`、`toolResults`、保存的 JSONL，以及重启后是否会重放写入。
3. 阅读 [事故 003](https://github.com/carterwayneskhizeine/rill-agent/blob/12a61d92f5aaea8e8b9eaeb33bb863822bc83c45/postmortem/003-historical-tool-permission.md) 和 `staleWrite` 测试，然后修改测试中的当前工具列表，确认当前回合的权限检查而不是历史记录决定工具能否执行。

相关页面：[如何验证当前实现](./testing.md)、[会话保存与恢复](../walkthrough/saved-sessions.md)、[上下文预算与压缩](../walkthrough/context-compaction.md)、[第六步日志](../journal/phase-1-step-6.md)。
