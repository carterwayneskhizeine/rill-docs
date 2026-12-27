---
title: 快速开始
---

当前独立终端支持模型列表与单次流式请求。下面的命令在 Rill 源码目录执行，而不是文档仓库。

```bash
cd /root/Code/rill-agent
npm install --no-package-lock
./rill model --list
./rill model --help
```

选择 DeepSeek 模型并输入自己的 API 密钥：

```bash
read -rs -p 'DeepSeek API key: ' DEEPSEEK_API_KEY
echo
export DEEPSEEK_API_KEY
./rill model 'Reply with exactly RILL_OK.'
```

模型回复会流式写入 stdout，统计信息单独写入 stderr。按 Ctrl+C 取消。发送请求会调用所选远端模型；不要粘贴敏感数据。

无需真实模型即可跑自动化测试：

```bash
npm run typecheck
npm test
```

下一步：阅读 [模型请求源码](./walkthrough/model-request.md)。
