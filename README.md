# duo：Claude Code × Codex

在当前 Claude Code 或 Codex 对话中，请另一方讨论方案或审查指定代码，也可把请求送到按主题选中的已有会话。宿主先写独立分析，再由同一个 Node ESM CLI 调用对方、保存贡献并回收关联回复。V1 支持讨论、审查和 live；业务修改与委派尚不在范围。

## 安装

Windows，需要 Node.js 22+ 与已安装、已登录的 tclaude/tcodex。源码合并到最终目录后，从 `D:\Multi-AgentCooperation` 安装，确保 skill 引用持久源目录：

```powershell
Set-Location D:\Multi-AgentCooperation
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
# 重开终端与两侧宿主后：
duo config show --json
duo models --agent codex --json
# 仅当需要配置/更换时，使用自己的真实模型标识：
duo config set --agent codex --model $codexModel --effort high
duo config set --agent claude --model $claudeModel --effort high
duo doctor --json
```

安装器发现 CLI、配置根与模型默认值，保留已经配置的模型/effort；Node 优先 PATH，回退已安装 Codex 包的依赖目录。生成 ~/.duo/install.json、bin/duo.cmd 及两侧全局 duo 薄指针 skill，向 USER Path 追加入口。配置在 ~/.duo/config.json，项目覆盖在 .duo.json；通用 defaults 直接编辑 config.json。详见 [安装与卸载](docs/installation.md)。

## 快速使用

在宿主里使用 `$duo` 请求“先写我的独立分析，再请另一方讨论”。选已有会话时先按主题查找，使用返回的稳定 key：

```powershell
duo sessions --agent claude --query '缓存设计' --project $project --active --json
duo sessions --agent codex --query '缓存设计' --project $project --json
# $contributionFile 是宿主先独立写好的 UTF-8 分析文件。
duo discuss --agent claude --strategy new --project $project --topic '比较缓存失效方案' `
    --effort low --rounds 1 --contribution $contributionFile --json
duo discuss --agent codex --strategy live --session $targetKey --host-session $hostId `
    --project $project --topic '找出方案反例' --rounds 1 --json
duo review --agent codex --strategy new --project $project --topic '验证并发更新不会丢失' `
    --files 'src/cache.mjs,test/cache.test.mjs' --context 'docs/design.md' --json
```

`--agent` 指对方；`$hostId` 是已知的当前宿主原始 ID，避免自调用。new 新建只读 worker；fork 继承所选历史并可选新模型；live 继承目标模型/effort/权限，skill 省略显式 model/effort。两轮 discuss 必须 contribution：对方先独立分析，再批评宿主原提案。review 固定一轮、使用冻结的明确输入，不能承诺完美盲审。

默认 maxExternalCalls=4：Claude live 每轮 relay + target 两次，两轮四次，额外 relay 调用可见；Codex live 用 queue，既有会话的自动唤醒仍待验证。入队成功不代表完成，本地只读会话/转录来源不能保证实时运行状态。

```powershell
duo status $runId --json
duo report $runId
duo resume $runId --timeout 600 --json
duo record $runId --file $followupContribution --json
duo cancel $runId --json
& .\scripts\uninstall.ps1
```

派发后超时为 delivery_unknown，不自动重发。resume 只收取已派发的 live 回复，completed 返回既有报告；部分回收明确返回剩余轮数，后续另起运行。cancel 不撤回消息、不终止用户会话。卸载只清理自有启动器/skill 和安装器新增的 Path 条目，保留配置、备份与 runs。

命令细节见 [CLI 契约](docs/cli.md)、[宿主协作流程](docs/workflow.md)。duo 源码采用 worktree 开发、验证后本地 main 集成与已配置远端 push，见 [开发流程](docs/development.md)；这不是业务项目的自动合并功能。`node --test`、doctor 与两侧 live smoke 的真实验收状态见 [验证记录](docs/validation.md)，待验证项不代表已通过。
