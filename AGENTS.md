# Rill documentation instructions

For website documentation updates, use the repository skill [rill-docs](.agents/skills/rill-docs/SKILL.md) for source review, teaching-oriented writing, validation and authorized deployment.

- This repository is a learning handbook for Rill. The source project is /root/Code/rill-agent. Its engineering specifications remain the authoritative design.
- Read the actual source files and tests before describing behavior. Include a Git commit and links to relevant paths. Clearly distinguish implemented, tested, planned and retired behavior.
- Use understandable Chinese prose; preserve exact technical names, commands and symbols. Explain why and how, not merely what. Do not invent terms or claim features exist based on plans.
- 文档只描述现有代码和项目状态，以实际看到的项目状况为准；不要描述以前有过什么、后来又改成了什么。被删除的实验和迁移过程不要保留为记录，开发日志也直接记录实际实现、验证和教训。
- Prefer Markdown and small Mermaid diagrams. Use runnable examples and exercises when helpful. Keep API reference, architecture explanation and tutorial distinct.
- Do not copy entire engineering specification or private personal memory into this repository. Never write real credentials, local model auth files, personal transcripts or personal knowledge into pages or the build.
- After a change, run npm run typecheck and a production build; use npm run build -- --out-dir build-next while build/ is being served. Inspect affected pages, links and diagrams. Verify search in a production build when relevant.
- Keep the project independently runnable; use port 7123. Bind development to loopback and production to loopback or the specific Docker host gateway for the existing tunnel; never bind to all interfaces. Publishing follows the owner's standing authorization in the [rill-docs skill](.agents/skills/rill-docs/SKILL.md); do not configure Cloudflare or change the existing tunnel configuration.
