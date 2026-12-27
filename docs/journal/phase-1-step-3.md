---
title: Phase 1 · 第三步：工作区工具与按次授权
---

源码基线：[`9c874f5`](https://github.com/carterwayneskhizeine/rill-agent/tree/9c874f541ad490fa22a66b34138d25f2032905a1)。

第三步让模型通过显式授权检查和修改工作区：文件与 Bash 工具使用 `@earendil-works/pi-coding-agent` 的工具工厂，Rill 通过 `operations` 注入路径边界、原子写入、精确匹配和 Bubblewrap 沙箱。

## 已完成

- **按回合授权**：`--workspace DIR` 启用 `read`；`--allow-write` 启用 `write` 和 `edit`；可重复的 `--allow-bash COMMAND` 启用字符串完全相等的命令。写权限和命令权限必须依附于工作区，缺少工作区时在联系模型前退出码 2；授权不跨调用生效。
- **工作区句柄与路径边界**：`openWorkspace()` 只接受 Linux 目录，并通过目录描述符和 `/proc/self/fd` 逐段解析相对路径；拒绝 `..`、绝对路径、符号链接、硬链接、非普通文件和越界写入，错误消息不暴露宿主路径。文件读写限制为 UTF-8 文本，读取最多 2,000 行或 50 KiB，写入/编辑最多 8 MiB。
- **Pi 工具工厂与 Rill operations**：[`files.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/tools/src/files.ts) 使用 `createReadTool()`、`createWriteTool()`、`createEditTool()`；[`bash.ts`](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/packages/tools/src/bash.ts) 使用 `createBashTool()`。
- **可验证的修改**：`write` 和 `edit` 先写同目录临时文件，确认原文件没有在操作期间被替换后再原子重命名，最后回读校验内容；`edit` 要求每个 `oldText` 唯一字面匹配，并保留 BOM 和混合换行。
- **只读 Bubblewrap 沙箱**：`bash` 只运行精确授权的命令；使用 `--unshare-all`、只读挂载系统目录与 `/work`、清除环境变量、私有 `/tmp`、丢弃 capabilities 和网络；缺少 Bubblewrap 或隔离失败时不回退到宿主机。默认超时 30 秒、上限 60 秒，取消或超时发送 `SIGKILL`，输出只保留尾部 2,000 行或 50 KiB 且不写宿主机临时文件。
- **批次结果与可验证性**：整批出现参数错误或未启用工具时阻断整批；执行错误跳过同批剩余调用；`toolResults` 记录名字、`ok`/`blocked`/`error` 状态和 Bash 退出码。只要存在非 `ok` 工具结果，即使模型正常停止，回合仍返回错误。
- **可选参数 Schema 回归**：`read` 和 `bash` 设置 `constrainedSampling: false`，防止 Pi 的严格采样把可选数值参数变成必填 `null`；`tests/model-fetch.ts` 检查实际发往供应商的 `required` 列表，详见 [事故 002](https://github.com/carterwayneskhizeine/rill-agent/blob/9c874f541ad490fa22a66b34138d25f2032905a1/postmortem/002-optional-tool-arguments.md)。

## 验证记录

本次记录在 `9c874f5` 上运行 `npm run typecheck` 和 `npm test`：44 个测试全部通过，没有跳过；没有发起付费模型请求。

相关测试和既有验证记录：

- `packages/tools/test/tools.test.ts` 在真实临时目录和子进程中验证路径限制、链接与硬链接、读取与截断、编辑匹配、并发修改检测、原子替换、Bubblewrap 环境变量与只读工作区、输出限制、超时和取消。没有 Bubblewrap 时，沙箱相关测试按条件跳过。
- `tests/model.test.ts` 从真实 CLI 入口验证完整的 `write → read → edit → read → bash` 链路，以及 `denied`、`traversal`、`malformed`、`invalidTimeout`、`invalidEdit`、`invalidRange`、`unauthorized`、`failed` 批次如何返回配对错误。
- 事故 002 记录了第二次真实 DeepSeek Flash 工作区回合完成写入、读取、编辑和授权 Bash 检查，并由独立字节比较确认文件；脚本化工作区回合在 `strace` 下没有访问 `~/.pi`。没有运行其他真实供应商、真实故障注入或其他平台。

## 留下来的经验

1. **权限要在代码里执行。** 工具描述和提示词可以解释规则，但真正的边界来自参数解析、路径检查、精确命令匹配和 Bubblewrap 参数；缺少隔离工具时直接失败，比“先跑起来再说”安全。
2. **批量中的错误也要逐个配对。** 一个调用失败后，同批剩余调用不能静默消失；它们以 `blocked` 结果和说明返回模型，下一轮请求仍然有完整的 `toolCallId` 对应关系。
3. **模型说成功不等于回合成功。** 工具失败后模型可能继续生成“已完成”的回复；`runTurn` 依据真实工具结果判定失败，调用者还应像示例那样用独立命令比较文件，而不是只看回复。
4. **原子性和回读检查能避免半写文件。** 先写临时文件、检查并发修改、重命名、再回读，能在失败时保留旧内容，并发现写入错误。
5. **库的默认行为可能和 Rill 的边界冲突。** Pi 的模糊编辑、宿主机临时输出文件、CLI 专用消息类型和 Schema 错误回显原始参数都通过薄包装显式收紧，而不是依赖库默认值。
6. **某些授权范围比看起来更宽。** 批准一个脚本或解释器命令，也批准了它加载的代码；当模型可以修改工作区时，只应授权可信检查，且不要把有写权限的工作区交给不可信的模型或供应商。

## 下一步

进入 [第四步：会话保存与恢复](./phase-1-step-4.md)。完整源码导读见 [工作区工具与权限隔离](../walkthrough/workspace-tools.md)。
