# Rill Developer Handbook

独立的 Rill 技术学习手册。对应源码目录：`/root/Code/rill-agent`。内容以中文为主，保留原始技术名词。

## 本地启动

```bash
npm ci
npm start
```

开发预览默认监听 `127.0.0.1:7123`。静态生产构建与服务：

```bash
npm run build
npm run serve
```

Cloudflare Tunnel 的 HTTP Origin 使用 `http://host.docker.internal:7123`。当前 Contabo 的 cloudflared 容器将该域名解析为 Docker 网关 `172.17.0.1`，所以生产服务额外监听此地址，不监听公网网卡。公开域名为 https://rill-agent-docs.goldierill.com/；构建时可通过 `RILL_DOCS_URL` 覆盖站点地址。仅包含可公开的项目技术信息，不导入个人记忆、凭据、私人会话或配置。

文档维护规则见 [AGENTS.md](AGENTS.md)。AI Agent 更新手册时使用仓库级 Skill [rill-docs](.agents/skills/rill-docs/SKILL.md)（Codex 中可输入 `$rill-docs`，或直接要求更新 Rill 文档）。源文件在 `docs/`，构建结果在 `build/`；本地全文搜索在构建时生成索引。在生产构建预览中验证搜索。

## 运行管理

```bash
tmux attach -t rill-docs
```

生产服务器在该 tmux 会话中运行。更新内容后，先构建和验证候选目录，再按 [上线流程](.agents/skills/rill-docs/references/deploy.md) 替换正式构建目录，静态服务无需重启。重新启动 VPS 后也需要重新启动服务：

```bash
cd /root/Code/rill-docs
tmux new-session -d -s rill-docs -n local -c /root/Code/rill-docs 'exec /usr/bin/python3 -m http.server 7123 --bind 127.0.0.1 --directory build'
tmux new-window -d -t rill-docs -n tunnel -c /root/Code/rill-docs 'exec /usr/bin/python3 -m http.server 7123 --bind 172.17.0.1 --directory build'
```

生产服务使用 Python 静态 HTTP 服务器，只提供 build/。npm 安装报告的依赖安全警告尚未全部解决；不要将 Docusaurus 开发服务器挂到 Tunnel。
