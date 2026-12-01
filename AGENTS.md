# duo development

Use Node.js built-in modules, ESM and node:test. Do not add runtime dependencies without a concrete requirement. Keep credentials, local configuration, transcripts and run data outside this repository. Human-facing output is Chinese; identifiers are English.

Run npm test (or node --test) before integration. Tests must use temporary directories and fake CLIs/transcripts; real model smoke checks require the active user's authorization. Never write an agent's database or transcript. Read-only local compatibility adapters must report their source and unknown fields honestly.

Live mode sends a correlated request to an explicitly selected existing session. Queue success is not task completion. Timeout after dispatch is delivery_unknown, with no automatic retry. Cancel only owned subprocess trees; do not kill a user session or shared daemon. Do not silently change a live session's model or permissions.

Develop on codex/* in a worktree, integrate verified changes into local main and push only the configured remote. Worktree isolation does not enforce process or credential permissions.
