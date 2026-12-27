# Rill documentation instructions

For website documentation updates, use the repository skill [rill-docs](.agents/skills/rill-docs/SKILL.md) for source review, teaching-oriented writing, validation and authorized deployment.

- This repository is a learning handbook for Rill. The source project is /root/Code/rill-agent. Its engineering specifications remain the authoritative design.
- Read the actual source files and tests before describing behavior. Include a Git commit and links to relevant paths. Clearly distinguish implemented, tested, planned and retired behavior.
- Use understandable Chinese prose; preserve exact technical names, commands and symbols. Explain why and how, not merely what. Do not invent terms or claim features exist based on plans.
- Prefer Markdown and small Mermaid diagrams. Use runnable examples and exercises when helpful. Keep API reference, architecture explanation and tutorial distinct.
- Do not copy entire engineering specification or private personal memory into this repository. Never write real credentials, local model auth files, personal transcripts or personal knowledge into pages or the build.
- After a change, run npm run typecheck and a production build; use npm run build -- --out-dir build-next while build/ is being served. Inspect affected pages, links and diagrams. Verify search in a production build when relevant.
- Keep the project independently runnable; use port 7123. Bind development to loopback and production to loopback or the specific Docker host gateway for the existing tunnel; never bind to all interfaces. Publishing follows the owner's standing authorization in the [rill-docs skill](.agents/skills/rill-docs/SKILL.md); do not configure Cloudflare or change the existing tunnel configuration.
