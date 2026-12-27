---
title: 快速开始
---

以下命令在 Rill 源码目录执行，而不是文档仓库。

```bash
cd /root/Code/rill-agent
npm install --no-package-lock
./rill model --list
./rill model --help
```

## 发送一次模型请求

默认模型是 `deepseek/deepseek-flash`。Rill 从环境变量读取所选供应商的 API 密钥：变量名由供应商名称转成大写、连字符替换为下划线，再加上 `_API_KEY` 后缀。例如 DeepSeek 使用 `DEEPSEEK_API_KEY`。

```bash
read -rs -p 'DeepSeek API key: ' DEEPSEEK_API_KEY
echo
export DEEPSEEK_API_KEY
./rill model 'Reply with exactly RILL_OK.'
```

也可以显式选择模型，或用 `RILL_MODEL` 设置默认模型；`--model` 优先。

```bash
echo 'Reply with exactly RILL_OK.' | ./rill model --model zai-coding-cn/glm-5.3-flash
```

模型回复的文本流式写入 stdout，回合统计 JSON 写入 stderr。按 Ctrl+C 取消当前回合，退出码为 130。只有在正常结束且没有失败或被阻止的工具时，退出码才是 0；参数、模型或工作区无效时退出码为 2。

可以用 `RILL_SYSTEM_PROMPT` 为本次回合提供可信的系统指令。它作为 `system` 消息排在用户消息之前，并在工具调用后的下一次请求中继续保留；它不能替模型获得工具权限。

```bash
RILL_SYSTEM_PROMPT='Only use the tools that are explicitly authorized. Report verified results.' \
  ./rill model 'Call echo once with value RILL_42.'
```

每次调用都会启动一个全新回合，不加载 Pi profile 或个人记忆。模型访问、工具循环和文件/Bash 工具分别来自 Pi 的 npm 包，但 Rill 不启动 Pi CLI，也不读取 `~/.pi`。发送请求会把提示词、系统指令、工具说明以及被授权的工作区内容交给所选模型供应商；不要把密钥或私人资料放进提示词和共享目录。

## 第一次工具调用

不传工作区时，模型只能调用 `echo`。用一个合成值验证工具循环：

```bash
./rill model 'Call the echo tool once with value RILL_42. Reply with only the tool result.'
```

输出中应该能看到 `RILL_42`，stderr 的 JSON 摘要中应有 `"modelCalls":2`、`"toolCalls":1` 和 `"reason":"stop"`。模型先请求调用 `echo`，Rill 执行后把带调用 ID 的工具结果发回模型，模型再给出最终回答。

## 第一次工作区操作

工作区相关权限只在本次调用中有效，每次都需要显式授权：

| 参数 | 权限 |
|---|---|
| `--workspace DIR` | 读取已有 Linux 目录中的 UTF-8 文本文件 |
| `--allow-write` | 允许 `write` 和 `edit`，必须同时提供 `--workspace` |
| `--allow-bash COMMAND` | 允许运行一条精确匹配的命令；可重复传入；必须同时提供 `--workspace` |

下面的例子让模型读取、编辑文件，再运行一条被授权的检查命令，最后由 shell 独立比较文件内容：

```bash
demo=$(mktemp -d)
printf 'color=blue\n' > "$demo/sample.txt"
./rill model --workspace "$demo" --allow-write --allow-bash 'grep -x color=green sample.txt' \
  'Read sample.txt, use edit to change blue to green, then run the authorized grep check. Report the matched line.'
printf 'color=green\n' | cmp - "$demo/sample.txt"
```

`cmp` 没有输出并退出 0，才说明文件真的被改成了 `color=green`，而不仅仅是模型声称成功。Bash 工具需要 Linux 上的 `/usr/bin/bwrap`（Bubblewrap）并支持命名空间；缺少它时 Rill 会报错，不会退回到宿主机直接执行命令。工作区工具在非 Linux 环境不可用。

下一步：阅读 [一次模型请求如何完成](./walkthrough/model-request.md)，然后进入 [工具循环导读](./walkthrough/tool-loop.md)。

## 不需要真实模型即可验证

```bash
npm run typecheck
npm test
```

测试使用脚本化网络响应，不需要真实 API Key。测试会启动真实的 `./rill` 启动器，并用假网络响应检查系统提示词、工具参数、配对结果和权限边界。没有 Bubblewrap 时，依赖沙箱的测试会自动跳过，其余测试仍会运行。测试覆盖什么、没有覆盖什么，见 [如何验证](./engineering/testing.md)。
