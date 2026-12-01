# Claude Code 宿主引用

普通双向讨论、live 派发/恢复或收到 peer 请求时，读 [协作流程](../../../../docs/workflow.md)。需要命令和状态语义时读 [CLI 契约](../../../../docs/cli.md)；首次安装或环境问题读 [安装说明](../../../../docs/installation.md)。这些相对路径用于源仓库；全局安装的路径由本机 references/install.json 提供。

Claude Code 作为宿主通常用 `--agent codex`；若用户选的是另一 Claude Code 会话则用 `--agent claude`。`--agent` 永远指接收方。`--host-session` 使用当前宿主原始 ID，`--session` 使用 sessions 返回的接收方稳定 key。

Claude 宿主可能没有 Codex 原生 connector：默认 CLI queue --resume 要求目标由可达 daemon 管理，不保证 Desktop 隔离 app-server 被唤醒。当前提权宿主不能启动 daemon，遇到该限制应报告未送达/交付未知的实际状态，不能宣称 live 完成。

若确有原生消息 connector 且原用户明确授权该目标，用 `--transport host --rounds 1 --json` 准备，按 dispatch.sessionId 一次发送 dispatch.message 原文，省略模型/effort 覆盖，再 `duo resume RUN --json`。host-dispatch-required 尚未发送；resume 只读回复。不得同时 queue、另做 CLI agent resume 或在发送不明后切换 transport 重发。

使用 PowerShell 数组调用，保留包含空格的议题/路径：

```powershell
$duoArgs = @('discuss', '--agent', 'codex', '--strategy', 'live',
    '--session', $targetKey, '--host-session', $hostId, '--project', $project,
    '--topic', $topic, '--context', 'src/api.mjs,docs/design.md',
    '--contribution', $contributionFile, '--rounds', '2', '--timeout', '600', '--json')
duo @duoArgs
```

只有已知 hostId 才添加对应参数；未知时选择明确不同的宿主。live 示例不传模型和 effort。已安装 skill 的 references/source.md 提供可直接追加 `@duoArgs` 的本机 PowerShell 调用，适合精确保留参数和未刷新 PATH 的终端。
