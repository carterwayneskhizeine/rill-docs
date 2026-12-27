---
title: Phase 2 · 第三步：项目指令与 Skills
---

源码基线：[`d26e8d8`](https://github.com/carterwayneskhizeine/rill-agent/tree/d26e8d8625b986fa57247e63ef4103936109af19)。本步骤的实现分布在 [`59ebee9`](https://github.com/carterwayneskhizeine/rill-agent/tree/59ebee9112c219fb68f290eaa523f3c11fb080bf)（加载项目指令与 Skills）、[`7a839f1`](https://github.com/carterwayneskhizeine/rill-agent/tree/7a839f1a8fbec61f737ba89e001ab179913661a6)（把 Skill 读取限制在当前回合并修复路径逃逸）、[`ab572a5`](https://github.com/carterwayneskhizeine/rill-agent/tree/ab572a5b79c8e0fbf77e1f8f537f1dea05bd6d18)（复用 Pi Skill 类型并让每次调用只读一次 `SKILL.md`）；同期的 [`d0dc30a`](https://github.com/carterwayneskhizeine/rill-agent/tree/d0dc30a8d35c74834ba8f4e899078c8d9ac26a1c) 让聊天空闲时按 `Ctrl+C` 不再退出，而是提示使用 `/exit`。

第三步在两个终端客户端共用的回合入口上加载受信任的项目指令和 Skills：系统提示词只放 Skill 目录元数据，正文和附件通过有界的 `skill` 工具按需读取；手动选择支持一次性生效；会话恢复不会带回旧指令或旧 Skill 内容。

## 已完成

- **项目指令与 Skill 发现**：新增 [`packages/agent/src/resources.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/packages/agent/src/resources.ts)。每个回合重新读取工作区根目录 `AGENTS.md`（缺失时才读 `CLAUDE.md`），仅在 `--trust-project` 时加载；指令限制 32 KiB 并附截断说明，拒绝符号链接、硬链接、非普通文件、NUL 和非法 UTF-8，状态区分 `none`、`untrusted`、`loaded`、`rejected`。Skills 来自 `<workspace>/.agents/skills`（需信任）、`RILL_SKILLS_DIRS` 的绝对目录和 `~/.agents/skills`，按作用域先后去重；支持 `SKILL.md` 单目录或多层分组目录，限制 100 个 Skill、约 16 KiB 目录元数据、2,000 个扫描项、4 层深度、64 字符名字、1,024 字符描述和 32 KiB 单文件。Rill 用 Pi 的公开 `parseFrontmatter()` 解析，但自己校验字段、拒绝每一步目录和文件链接。
- **渐进披露与 `skill` 工具**：新增 [`packages/agent/src/skill-tool.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/packages/agent/src/skill-tool.ts)。系统提示词包含 `<available_skills>` 元数据；发现至少一个 Skill 时加入 `skill` 工具，可按名字加载正文并列出最多 50 个附件路径，或在本回合已加载后按相对路径读取一个附件文本（最多 32 KiB），拒绝 `..`、绝对路径、`file://`、`~`、链接和二进制文件。重复加载只返回提示；选中并预加载的正文不重复返回；附件脚本不会自动执行。
- **两个客户端与命令行**：`rill model` 新增 `--trust-project`（需配合 `--workspace`）和 `--skill NAME`；JSON 报告增加 `resources` 摘要（指令状态、文件、字节数、Skills 名单与来源、`projectSkillsSkipped`、`selectedSkill`、诊断）。`rill chat` 新增 `/skills`、`/skill NAME`，状态栏增加第四行显示项目指令状态、Skill 数量、MCP 状态和已选 Skill；工具行显示 `Tool skill · Succeeded · NAME (SOURCE)` 或 `NAME/RESOURCE`。选中 Skill 在下一次提交前按当前文件重新读取，删除或改坏会在模型请求前以退出码 2 拒绝并恢复草稿；回合结束、取消、`/new`、`/resume` 清除选择。
- **会话与当前回合边界**：`session.ts` 的 `historicalMessage()` 在模型历史和压缩投影中把旧回合成功的 `skill` 工具结果替换为一条省略提示，保留调用 ID 配对和本地 JSONL 中的原始正文；当前系统提示词、项目指令和选中 Skill 正文不写入会话，恢复时重新读取当前文件。事故与回归记录见 [`postmortem/004`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/postmortem/004-skill-history-and-paths.md)。
- **预算与读取次数**：项目指令、Skill 目录和选中正文进入同一个上下文预算与压缩检查，但不复制到历史或摘要请求。`ab572a5` 让每次 `skill` 资源调用重新校验当前 `SKILL.md`，并把一次发现加一次正文加载加一次资源读取的 `SKILL.md` 打开次数从五次降到三次（`tests/resources-cli.test.ts` 的 `strace` 断言）。
- **聊天退出键**：`d0dc30a` 把空闲时键盘 `Ctrl+C` 改为显示 `Ctrl+C cancels a running turn. Use /exit to leave chat.`，避免复制操作误退出；回合中的 `Ctrl+C`/`Esc` 仍取消回合，`/exit` 退出。
- **测试**：新增 [`tests/resources.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/tests/resources.test.ts)（6 个单元测试）、[`tests/resources-cli.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/tests/resources-cli.test.ts)（9 个 CLI 场景）和 [`tests/chat-resources.test.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/d26e8d8625b986fa57247e63ef4103936109af19/tests/chat-resources.test.ts)（6 个 tmux 场景），并扩充 `tests/resources.live.ts` 真实模型验收；把现有聊天测试的退出方式改为 `/exit`。

## 验证记录

提交记录中的验证：

- `59ebee9`：`npm run typecheck`；`npm test` 92 个测试通过、0 失败、0 跳过；`bash scripts/check` 检查 333 个链接；`git diff --check`。2026-12-27 运行 `node --test tests/resources.live.ts`（`opencode-go/deepseek-v4.1-flash`、合成临时项目和 HOME）：3 个回合、3 个被跟踪进程、7 次模型请求和 7 条请求记录、5 次工具调用，共 13,074 token（6,408 输入、522 输出、6,144 缓存读取），回合耗时 6,067 + 1,748 + 2,690 ms（合计 10,505 ms），实际墙钟 18,709 ms；验证了规则遵循、自动选择 Skill 和读取 `references/format.md`、编辑文件、规则编辑后重载、无写授权恢复、初始请求不含正文，以及没有访问 `~/.pi`、其诱饵 Skill、真实家目录私人目录或 Pi 可执行文件。
- `7a839f1`：在 `59ebee9` 之上加入替换祖先目录和旧 Skill 历史的回归断言，修复后运行 `npm run typecheck`、`npm test`（94 通过）、`bash scripts/check`（337 个链接）和 `git diff --check`。此前两个新回归断言在 `59ebee9` 上失败。
- `ab572a5`：运行 `npm run typecheck`、`npm test`（96/96）、`node --test tests/resources.live.ts`（合成 OpenCode Go，7 次请求、5 次工具调用，配合 `strace`）、`bash scripts/check` 和 `git diff --check`。
- `d0dc30a`：在 `65d732a` 上运行 `node --test tests/chat.test.ts tests/chat-work.test.ts`（14 通过）和 `git diff --cached --check`。

未运行的部分：实时模型聊天资源验收（TUI 资源行为由脚本化 tmux 测试覆盖，实时资源验收只跑 `rill model`）；其他供应商、模型或终端模拟器；交互式中文输入法组合；长时间无人值守会话；自动 Skill 学习。

## 留下来的经验

1. **信任边界不能只靠路径过滤。** 项目指令和项目 Skills 默认不加载，`--trust-project` 只影响当前进程或调用；Skill frontmatter 的其他字段被忽略，加载 Skill 不会增加工具或权限。
2. **“当前指令”不等于“历史记录”。** 系统提示词、项目指令和选中正文都从当前文件重新构造；旧 Skill 工具结果保留在本地记录和配对里，但在发给模型和压缩请求时替换为省略提示，避免已删除的 Skill 继续影响行为。
3. **复用解析器不等于复用策略。** Pi 的 frontmatter 解析可以复用，但名字、描述、大小、链接、作用域和目录限制必须由 Rill 自己检查；目录打开要逐段固定描述符，否则发现之后替换祖先目录就能越界。
4. **渐进披露降低提示成本，也减少泄露面。** 未选中的 Skill 正文不进入提示词或预算估算，只有模型或用户明确加载时才读取有界文本；附件读取还要求同一回合先加载正文。
5. **界面状态要明确清空条件。** 手动选择的 Skill 只服务一条消息，并被提交、取消、换会话和新建会话重置；选择后文件被删除，必须在发请求前拒绝而不是继续用缓存正文。

## 下一步

Phase 2 第四步在同一共享回合入口上接入一个显式授权的本地 MCP 服务器，见 [第四步：本地 MCP 工具](./phase-2-step-4.md)。实现细节见 [项目指令与 Skills](../walkthrough/project-instructions-and-skills.md)，测试与限制见 [如何验证当前实现](../engineering/testing.md)。
