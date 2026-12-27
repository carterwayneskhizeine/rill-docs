# 构建、验证与上线

仅在文档维护任务涉及构建、预览或上线时阅读。服务器参数以仓库 README 和实际运行状态为准。

## 构建候选版本

在文档仓库根目录运行。先确认工作区和当前服务，若依赖尚未安装或锁文件改变，运行 `npm ci`。不要为了消除 audit 提示无关升级依赖。

```bash
npm run typecheck
npm run build -- --out-dir build-next
test -s build-next/index.html
test -s build-next/search-index.json
```

以上命令会写入忽略的 `build-next/`，不改动在用的 `build/`。先确认没有其他维护任务正在使用同一输出目录；存在未完成的候选版本时，保留或使用独立输出目录而不是覆盖别人的工作。

选择未占用的本地预览端口（例如 7124），运行：

```bash
python3 -m http.server 7124 --bind 127.0.0.1 --directory build-next
```

检查首页、改动页面和搜索索引返回 HTTP 200；浏览器内看正文、侧边栏、链接、Mermaid 是否真正渲染，检查浏览器控制台。用有预期命中的中文与英文关键词检查搜索。涉及界面时再看窄屏。验证完成停止本次预览服务，不停止生产服务。

## 已授权上线

现有 Contabo 生产目录为 `/root/Code/rill-docs/build/`。生产服务在 tmux 的 `rill-docs` 中，Python 静态服务器监听 `127.0.0.1:7123` 及 `172.17.0.1:7123`，Cloudflare Tunnel 指向 `http://host.docker.internal:7123`。当前公开域名见 README。核对实际监听和进程后再操作：

```bash
tmux list-windows -t rill-docs
ss -ltn '( sport = :7123 )'
```

只有候选构建和相关页面验证通过后，才替换正式目录。确认路径均为本次仓库内的普通目录，没有另一个部署正在进行。先将已有 `build-prev/` 移至独立临时备份目录（如用 `mktemp -d` 创建的目录），保留它；然后将 `build/` 改名为 `build-prev/`，再把候选版本改名为 `build/`。两次改名之间可能短暂无法访问，不能宣称零停机。若第二次改名失败，立即将 `build-prev/` 恢复为 `build/`。

正常情况下静态服务器无需重启，会自动读到新文件。只有服务未运行时才按 README 中的 tmux 命令启动缺失的服务；不要重复启动同端口进程。不要绑定 0.0.0.0、公开 Docusaurus 开发服务器或擅自修改 Cloudflare 配置。

上线后：

- 用 `curl --fail` 验证本地 7123、公开域名和改动页面，检查返回的不只是 HTTP 200，还包含预期新内容。
- 检查搜索索引、关键静态资源和实际浏览器显示；确认不是 Cloudflare 返回的旧页面或错误页。缓存异常先排查，不擅自调整账户设置。
- 上线验证失败时保留出错构建，把已知正常的 `build-prev/` 恢复到 `build/`，再次检查网站并报告情况。
- 构建与 Git 推送是两件事：向 GitHub 推送不会自动刷新服务器。只有实际验证了相应结果才报告已上线或已推送。不要提交 `build/`、`build-next/` 或 `build-prev/`。
