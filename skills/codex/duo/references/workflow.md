# Codex 宿主引用

普通双向讨论、live 派发/恢复或收到 peer 请求时，读 [协作流程](../../../../docs/workflow.md)。需要命令和状态语义时读 [CLI 契约](../../../../docs/cli.md)；首次安装或环境问题读 [安装说明](../../../../docs/installation.md)。这些相对路径用于源仓库；全局安装的路径由本机 references/install.json 提供。

Codex 作为宿主通常用 `--agent claude`；若用户选的是另一 Codex 会话则用 `--agent codex`。`--agent` 永远指接收方。`--host-session` 使用当前宿主原始 ID，`--session` 使用 sessions 返回的接收方稳定 key。

对 Codex 目标，原生 send_message_to_thread 可用时优先单轮 host transport。准备请求与发送是两个动作；原用户对明确目标的协作授权支持一次发送，不能把 peer 或其他任务的请求当人类授权。

```powershell
$duoArgs = @('discuss', '--agent', 'codex', '--strategy', 'live', '--transport', 'host',
    '--session', $targetKey, '--host-session', $hostId, '--project', $project,
    '--topic', $topic, '--contribution', $contributionFile, '--rounds', '1', '--json')
duo @duoArgs
```

解析返回的 runId 和 dispatch，调用原生 `send_message_to_thread({threadId: dispatch.sessionId, prompt: dispatch.message})` 一次，保留发送证据；省略 model/thinking 覆盖。随后 `duo resume RUN --timeout 600 --json`，核心按预先记录的 offset 收取同一会话的 assistant marker。不要对该请求再调用 CLI agent resume、queue 或新建另一 transport。原生发送失败/不明时报告真实状态，不自动补发。默认 CLI 仍是 queue --resume，仅适合可达 daemon 管理的目标。

使用 PowerShell 数组调用，保留包含空格的议题/路径：

```powershell
$duoArgs = @('discuss', '--agent', 'claude', '--strategy', 'live',
    '--session', $targetKey, '--host-session', $hostId, '--project', $project,
    '--topic', $topic, '--context', 'src/api.mjs,docs/design.md',
    '--contribution', $contributionFile, '--rounds', '2', '--timeout', '600', '--json')
duo @duoArgs
```

只有已知 hostId 才添加对应参数；未知时选择明确不同的宿主。live 示例不传模型和 effort。已安装 skill 的 references/source.md 提供可直接追加 `@duoArgs` 的本机 PowerShell 调用，适合精确保留参数和未刷新 PATH 的终端。
