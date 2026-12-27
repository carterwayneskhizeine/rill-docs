---
title: 如何验证模型适配器
---

源码基线：[`9803ab1`](https://github.com/carterwayneskhizeine/rill-agent/tree/9803ab1184b2205469f138d79996aabd6e795664)。

在 Rill 仓库执行：

```bash
npm run typecheck
npm test
```

单元/集成测试使用 `tests/model-fetch.ts` 提供脚本化的网络响应，不需要真实 API Key；`model.test.ts` 用独立子进程调用实际启动器。它测试：

- 两个供应商的文本流及用量；
- 首个文本增量后 Ctrl+C 取消；
- provider 错误不会泄露私人请求或密钥；
- 缺失一个供应商密钥不会使用另一个供应商的密钥。

测试能检查确定性的程序行为，但不能替代真实模型的验收。不要仅凭页面或日志声称尚未运行的测试通过。

版本更新时应检查文档中指向的源文件、函数、命令、测试以及 Mermaid 的行为描述是否仍准确。
