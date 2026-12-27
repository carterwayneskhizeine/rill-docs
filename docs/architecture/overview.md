---
title: 当前架构
---

源码基线：[`9803ab1`](https://github.com/carterwayneskhizeine/rill-agent/tree/9803ab1184b2205469f138d79996aabd6e795664)。

独立终端和历史 Pi 终端是两个不同的入口。以下流程仅描述新终端。

```mermaid
flowchart TD
    A["./rill model"] --> B["src/terminal.ts"]
    B --> C["ModelAdapter 接口"]
    C --> D["src/pi-model.ts"]
    D --> E["@earendil-works/pi-ai"]
    E --> F["模型供应商 API"]
    F --> E
    E --> D
    D -->|"text_delta"| G["stdout"]
    D -->|"结果与用量"| B
    B --> H["stderr + 退出码"]
```

| 文件 | 职责 |
|---|---|
| [rill](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/rill) | 分流 `model` 命令与旧 Pi CLI |
| [src/terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/src/terminal.ts) | 参数解析、取消信号、输出及退出码 |
| [src/model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/src/model.ts) | Rill 自己的 ModelAdapter 类型 |
| [src/pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/src/pi-model.ts) | 通过 Pi AI 调用供应商，转换流式事件 |

Rill 不重复实现各家 HTTP/流式协议。将来 Agent Loop 可以依赖 Rill 的接口，而无需绑定 Pi CLI。接口目前只传入单个 prompt，未来多轮消息与工具协议需要扩展。
