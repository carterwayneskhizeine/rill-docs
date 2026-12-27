---
title: ModelAdapter
---

源码：[src/model.ts @ 9803ab1](https://github.com/carterwayneskhizeine/rill-agent/blob/9803ab1184b2205469f138d79996aabd6e795664/src/model.ts)。

```ts
interface ModelAdapter {
  list(): string[];
  stream(request: ModelRequest, onText: (text: string) => void): Promise<ModelResult>;
}
```

- `list()`：返回所有已登记的 provider/id。
- `stream()`：接收一次模型请求，调用 onText 输出文本增量，结束时返回结果。
- `ModelRequest`：包含 model、sessionId、prompt、AbortSignal。
- `ModelResult`：包含 reason，可选 usage 和 error。
- `TokenUsage`：输入、输出、缓存读写、可选推理与总 token 数。

这里先手动介绍核心接口，不自动生成全量 API；待接口稳定后再考虑 TypeDoc。
