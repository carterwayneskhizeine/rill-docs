# earendil-works 与 Pi 包

`@earendil-works` npm scope 和 [GitHub 组织](https://github.com/earendil-works) 发布 Pi 及相关项目。Pi 的主要代码集中在 [monorepo](https://github.com/earendil-works/pi)，另外一些 Pi 包从独立仓库发布。本页整理这些包、仓库和入口，方便后续 Harness 开发时先查找已有能力，再决定是否自己实现。信息在 2026-12-27 对照 npm 和 GitHub 核对。

出现在本页不代表 Rill 选择了该包。[系统架构](../architecture/overview.md)记录 Rill 实际复用的部分：终端 Rill 包括 `pi-ai`、`pi-agent-core`、`pi-coding-agent`、`pi-tui`、`pi-schema`、`pi-mcp`、`pi-durable` 和 `chord`；Midi Rill 另外在独立前缀安装 `@earendil-works/pi-roam` 1.12.0，并通过其插件契约和 `@earendil-works/elanor-react` UI 组件扩展 Web 产品，见 [Pi Roam 与 Rill 的接入边界](./pi-roam.md)；[参考项目](./index.md)记录 Pi 等项目的源码阅读笔记；2026-12-28 的 [Pi 生态与派生 Harness 调研](./pi-ecosystem.md) 比较了这些包和派生项目在 Rill 各阶段的作用。

## 入口

| 入口 | 链接 |
|:--|:--|
| scope 内的 npm 包 | [npm search](https://www.npmjs.com/search?q=scope%3Aearendil-works) |
| GitHub 组织 | [github.com/earendil-works](https://github.com/earendil-works) |
| Pi 仓库 | [github.com/earendil-works/pi](https://github.com/earendil-works/pi) |
| Pi 包目录 | [pi/tree/main/packages](https://github.com/earendil-works/pi/tree/main/packages) |
| Pi 文档 | [docs.pi.dev/latest](https://docs.pi.dev/latest) |

npm scope 里也包含与 Pi 无关的项目，包括 Elanor UI 组件和设计令牌、Inkling 协作包、Gondolin 沙箱、djs 和 dquickts 执行引擎、Mailhook 以及语音工具。下面只列出 Pi 包和 Pi 仓库。

## Pi monorepo 中的包

| 包 | 源码目录 | 提供的能力 |
|:--|:--|:--|
| `@earendil-works/pi-ai` | [`packages/ai`](https://github.com/earendil-works/pi/tree/main/packages/ai) | 统一 LLM API，带自动模型发现和供应商配置。 |
| `@earendil-works/pi-agent-core` | [`packages/agent`](https://github.com/earendil-works/pi/tree/main/packages/agent) | 通用 Agent，含传输抽象、状态管理和附件支持。 |
| `@earendil-works/pi-coding-agent` | [`packages/coding-agent`](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) | 编码 Agent CLI，含 read、bash、edit、write 工具和会话管理。 |
| `@earendil-works/pi-tui` | [`packages/tui`](https://github.com/earendil-works/pi/tree/main/packages/tui) | 差分渲染的终端界面库。 |
| `@earendil-works/pi-schema` | [`packages/schema`](https://github.com/earendil-works/pi/tree/main/packages/schema) | 不使用 eval 的 JSON Schema 校验：支持 2020-12 和 draft 7，编译为普通闭包。 |
| `@earendil-works/pi-mcp` | [`packages/mcp`](https://github.com/earendil-works/pi/tree/main/packages/mcp) | 供 Pi 和其他应用使用的独立 Model Context Protocol 客户端。Rill 用它实现[本地 stdio MCP 工具](../walkthrough/mcp-tools.md)。 |
| `@earendil-works/pi-telemetry` | [`packages/telemetry`](https://github.com/earendil-works/pi/tree/main/packages/telemetry) | 供应商中立的遥测协议和类型化 Schema 工具。 |
| `@earendil-works/pi-durable` | [`packages/durable`](https://github.com/earendil-works/pi/tree/main/packages/durable) | Pi 的持久化对话、任务和文档运行时。Rill 用它运行保存对话、原生生成/工具/压缩任务、后台 worker、保存任务、证据文档和共享 SQLite 事务。 |
| `@earendil-works/pi-env` | [`packages/env`](https://github.com/earendil-works/pi/tree/main/packages/env) | Pi Durable 的远程执行环境：通过 SSH 部署的小型守护进程及其执行客户端。 |
| `@earendil-works/pi-codemode` | [`packages/codemode`](https://github.com/earendil-works/pi/tree/main/packages/codemode) | 沙箱化 JavaScript 执行，唯一能力是调用注入的工具。 |
| `@earendil-works/chord` | [`packages/chord`](https://github.com/earendil-works/pi/tree/main/packages/chord) | 跨进程的应用对象运行时：契约、文档、存储、链接、热重载插件以及 HTTP、Web 和终端客户端。Rill 通过它的 `context` 入口提供 Pi Durable 使用的显式上下文。 |
| `@earendil-works/pi-roam` | [`apps/roam`](https://github.com/earendil-works/pi/tree/main/apps/roam) | Pi Roam：每人的 Pi，包含服务端、`pi-roam` 命令和 API 插件。 |
| `@earendil-works/pi-evals` | [`packages/evals`](https://github.com/earendil-works/pi/tree/main/packages/evals) | Pi 的评测框架。它在 monorepo 中是私有包，没有发布到 npm。 |

## 其他已发布的 Pi 包

这些包属于 Pi，但不在 monorepo 当前的包目录中。

| 包 | 记录的源码 | 提供的能力 |
|:--|:--|:--|
| `@earendil-works/pi-voice` | [pi-voice 仓库](https://github.com/earendil-works/pi-voice) | Pi 的本地语音转文字。 |
| `@earendil-works/pi-images` | [pi-images 仓库](https://github.com/earendil-works/pi-images) | Pi 的 WebAssembly 图像解码、缩放和编码；供 `pi-durable` 使用。 |
| `@earendil-works/pi-radius` | [`pi-extensions` 仓库](https://github.com/earendil-works/pi-extensions)（2026-12-27 返回 404） | Pi 的 Radius 供应商、网页搜索和 API 访问。 |
| `@earendil-works/pi-radius-work` | [`pi-extensions` 仓库](https://github.com/earendil-works/pi-extensions)（2026-12-27 返回 404） | Pi 的 Radius Google Workspace 和图像生成扩展。 |
| `@earendil-works/pi-radius-web-search` | [pi-radius-web-search 仓库](https://github.com/earendil-works/pi-radius-web-search) | Pi 通过 Radius 进行网页搜索。 |
| `@earendil-works/pi-protocol` | npm 元数据指向 Pi 仓库的 `packages/protocol`，该目录不在当前 `main` 树中 | 远程 Pi 会话的传输无关 CBOR 协议。 |
| `@earendil-works/pi-client` | npm 元数据指向 Pi 仓库的 `packages/client`，该目录不在当前 `main` 树中 | 远程 Pi 会话的传输无关客户端，使用分帧 CBOR 字节。 |
| `@earendil-works/pi-server` | npm 元数据指向 Pi 仓库的 `packages/server`，该目录不在当前 `main` 树中 | 实验性 Pi 服务端包。 |
| `@earendil-works/pi-storage-sqlite-node` | npm 元数据指向 Pi 仓库的 `packages/storage/sqlite-node`，该目录不在当前 `main` 树中 | `pi-agent-core` 会话的 Node SQLite 存储后端。 |
| `@earendil-works/pi-session-backend-sqlite-node` | npm 元数据指向 Pi 仓库的 `packages/session-backends/sqlite-node`，该目录不在当前 `main` 树中 | `pi-agent-core` 会话的 Node SQLite 会话后端。 |
| `@earendil-works/pi-web-ui` | npm 元数据没有记录源码仓库 | 供 `pi-ai` 驱动的 AI 聊天界面复用的 Web UI 组件。 |

## 其他 Pi 仓库

GitHub 组织中还有 monorepo 之外的独立 Pi 项目。

| 仓库 | 提供的能力 |
|:--|:--|
| [pi-review](https://github.com/earendil-works/pi-review) | Pi 的审查扩展。 |
| [pi-review-loop](https://github.com/earendil-works/pi-review-loop) | Pi 的持久增量 diff 审查循环。 |
| [pi-chat](https://github.com/earendil-works/pi-chat) | 一个 TypeScript Pi 项目；仓库元数据没有描述。 |
| [pi-claude-code](https://github.com/earendil-works/pi-claude-code) | 在 Pi 中访问 Claude Code 订阅的供应商。 |
| [pi-tutorial](https://github.com/earendil-works/pi-tutorial) | Pi 的实验性教程模式。 |
| [pi-demo](https://github.com/earendil-works/pi-demo) | 在 Pi 内录制产品演示：屏幕、摄像头气泡、点击驱动的自动缩放和导出。 |
| [pi-durable-cloudflare](https://github.com/earendil-works/pi-durable-cloudflare) | 运行在 Cloudflare 上的持久 Pi Harness 示例。 |
| [pi-voice](https://github.com/earendil-works/pi-voice) | Pi 内的语音转录；`pi-voice` 包的源码。 |
| [pi-images](https://github.com/earendil-works/pi-images) | Pi 的 WebAssembly 图像解码、缩小和编码；`pi-images` 包的源码。 |
| [explainer](https://github.com/earendil-works/explainer) | Markdown 转书籍风格讲解和浏览器内 Agent 演练，打包为 Pi Skill。 |
| [pi-website](https://github.com/earendil-works/pi-website) | 已归档的 Pi 网站仓库。 |

组织里还有与 Pi 无关的仓库：[gondolin](https://github.com/earendil-works/gondolin)（实验性 Linux microvm 沙箱和 TypeScript 控制面）、[psh](https://github.com/earendil-works/psh)（实验性 box 内的 bash）、[djs](https://github.com/earendil-works/djs) 和 [dquickts](https://github.com/earendil-works/dquickts)（带快照的沙箱化 JavaScript 执行）、[absurd](https://github.com/earendil-works/absurd)（持久性实验）以及 [sts-server](https://github.com/earendil-works/sts-server)（语音转文字和文字转语音服务）。它们不是 Pi 包。
