---
title: Phase 1 · 第三步：工作区工具与按次授权
---

源码基线：[`a512927`](https://github.com/carterwayneskhizeine/rill-agent/tree/a512927dcf3622cf57991b6086e965951d3e887a)。

:::note 历史记录
本页保留当时的实现方式：`read.ts`、`write.ts`、`edit.ts`、`edit-diff.ts`、`truncate.ts` 后来已在 [`23b6c69`](https://github.com/carterwayneskhizeine/rill-agent/commit/23b6c69b0e853c29d20278d4e88ccbc48d747e40) 中删除，第 3 步改用 `@earendil-works/pi-coding-agent` 的工具工厂，并用 `RILL_SYSTEM_PROMPT` 提供系统指令。当前实现和事故记录见 [npm 包迁移记录](./phase-1-npm-packages.md)。
:::

## 已完成

- **适配 Pi 文件与 Bash 工具**：新增 `packages/tools`，从 Pi coding-agent 适配 `read`、`write`、`edit`、Bash 工具、截断工具和对应测试，保留 [MIT 许可](https://github.com/carterwayneskhizeine/rill-agent/blob/a512927dcf3622cf57991b6086e965951d3e887a/packages/tools/LICENSE)。
- **按回合授权**：`--workspace DIR` 启用 `read`；`--allow-write` 启用 `write` 和 `edit`；可重复的 `--allow-bash COMMAND` 启用精确命令。写权限和命令权限必须依附于工作区，缺少工作区时在联系模型前退出码 2。
- **路径与文件边界**：通过 Linux 目录描述符和 `/proc/self/fd` 逐段解析相对路径，拒绝 `..`、绝对路径、符号链接、硬链接、非普通文件和越界写入；错误消息不暴露宿主路径。文件读写限制为 UTF-8 文本，读取最多 2,000 行或 50 KiB，写入/编辑最多 8 MiB。
- **可验证的修改**：`write` 和 `edit` 先写同目录临时文件，确认原文件未被并发修改后原子重命名，最后回读校验内容；`edit` 要求唯一、不重叠的精确匹配，并保留 BOM 和混合换行。
- **只读 Bubblewrap 沙箱**：`bash` 只运行白名单中字符串完全相等的命令；使用 `--unshare-all`、只读挂载系统目录与 `/work`、清除环境变量、私有 `/tmp`、禁止 capabilities 和网络；缺少 Bubblewrap 时不回退到宿主机。默认超时 30 秒、上限 60 秒，取消或超时发送 `SIGKILL`，输出只保留尾部 2,000 行或 50 KiB。
- **更一般的批次检查与结果报告**：校验器改为按工具 JSON Schema 编译，整批出现参数错误或未启用工具时阻断整批；执行错误跳过同批剩余调用。`toolResults` 记录每个结果的名字、`ok`/`blocked`/`error` 状态和 Bash 退出码。只要存在非 `ok` 工具结果，即使模型正常停止，回合仍返回错误。
- **循环上限**：有工作区工具时最多 8 次模型请求和 8 个工具调用；没有工作区工具时仍为 4 次。修改文件后允许重新读取和重新检查相同参数。

## 验证记录

提交说明记录：在父提交 `303a156` 上验证了 `git diff --cached --check`、`bash scripts/check`（271 个链接）、`./rill --help`、`npm run typecheck` 和 `npm test`（28 个通过，无跳过）。作者还在 Linux、Node 26.15.1、PATH 中没有 Pi 的临时环境中，用 `deepseek/deepseek-flash` 完成了一次“读取 `sample.txt`、把 `color=blue` 改为 `color=green`、运行授权的 `grep` 检查”的真实回合，耗时 2821 ms、四个请求共 4020 tokens，并用独立字节比较确认文件结果。提交说明明确写着没有运行其他真实供应商、真实故障注入或其他平台。

本次文档更新在当前提交 `a512927` 上重新运行了 `npm run typecheck` 和 `npm test`：28 个测试全部通过，没有跳过；没有发起付费模型请求。

## 留下来的经验

1. **权限要在代码里执行。** 工具描述和提示词可以解释规则，但真正的边界来自参数解析、路径检查、精确命令匹配和 Bubblewrap 参数；缺少隔离工具时直接失败，比“先跑起来再说”安全。
2. **批量中的错误也要逐个配对。** 一个调用失败后，同批剩余调用不能静默消失；它们以 `blocked` 结果和说明返回模型，下一轮请求仍然有完整的 `toolCallId` 对应关系。
3. **模型说成功不等于回合成功。** 工具失败后模型可能继续生成“已完成”的回复。`runTurn` 依据真实工具结果判定失败，调用者还应像示例那样用独立命令比较文件，而不是只看回复。
4. **原子性和回读检查能避免半写文件。** 先写临时文件、检查并发修改、重命名、再回读，能在失败时保留旧内容，并发现写入错误。
5. **某些授权范围比看起来更宽。** 批准一个脚本或解释器命令，也批准了它加载的代码；当模型可以修改工作区时，只应授权可信检查，且不要把有写权限的工作区交给不可信的模型或供应商。

## 下一步

Phase 1 还剩第 4–6 步：

- **Sessions**：保存、恢复和切换会话，重启后保持消息、工具结果和模型选择；新会话不继承旧历史和一次性权限。
- **Context and compaction**：组装项目规则、历史和工具描述，超长时压缩并确认下一请求仍能放下当前目标与未解决调用。
- **Harness acceptance**：通过实际入口完成端到端会话和小型编码任务，同时测试脚本化失败和真实模型。

后续变化：系统提示词已经通过 `RILL_SYSTEM_PROMPT` 实现，工具与 Agent Loop 也已改为 Pi npm 包公开接口，见 [npm 包迁移记录](./phase-1-npm-packages.md)。在这些完成前，当前终端仍然每次调用只运行一个全新回合，不保存会话，也没有上下文压缩或个人记忆。
