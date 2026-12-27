---
title: 一次模型请求如何完成
---

源码基线：[`9803ab1`](https://github.com/carterwayneskhizeine/rill-agent/tree/9803ab1184b2205469f138d79996aabd6e795664)。

从命令 `./rill model 'Hello'` 开始，不需要运行真实模型就能阅读完整调用路径。

## 1. 入口与参数

Bash 启动器发现第一个参数是 `model`，就使用 `exec node` 执行 `src/terminal.ts`；这条分支不创建历史 Pi 会话目录。

`main()` 读取模型 ID、位置参数或 stdin，校验模型是否存在，并创建一次请求的随机 UUID、计时器和 AbortController。

## 2. 模型适配

`piAdapter()` 使用 Pi AI 的 `builtinModels()`，通过 provider/id 选择模型。供应商的 API Key 从对应的环境变量读取，不会在两个供应商之间回退。

实际调用 `models.streamSimple()`。它用一个 user 消息构成请求，并传入 API Key、取消信号、请求 ID；`maxRetries: 0` 禁用自动重试。

## 3. 流式事件与退出

```mermaid
sequenceDiagram
    participant U as 用户
    participant T as terminal.ts
    participant A as pi-model.ts
    participant P as Pi AI
    participant M as 模型 API
    U->>T: ./rill model "Hello"
    T->>A: stream(request, onText)
    A->>P: streamSimple()
    P->>M: 发起请求
    loop text_delta
        M-->>P: 流式数据
        P-->>A: 文本增量
        A-->>T: onText(delta)
        T-->>U: stdout
    end
    M-->>P: 完成
    P-->>A: done / error
    A-->>T: ModelResult
    T-->>U: stderr JSON 与退出码
```

正常停止退出码为 0，取消为 130，其他结果为 1；无效参数或未知模型为 2。供应商报错时使用通用错误，不直接暴露响应正文。

## 4. 自己阅读

- [terminal.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/src/terminal.ts)：找到 `adapter.stream()` 的调用。
- [pi-model.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/src/pi-model.ts)：找到 `for await` 事件迭代。
- [model.test.ts](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/tests/model.test.ts)：阅读模拟 provider 如何测试输出、取消与错误。

思考：如果模型返回工具调用，现在程序会做什么？当前版本只处理请求结束状态，不会执行工具。下一步才是 Tool Calling 和 Agent Loop。
