# duo 源码开发与集成

这是 duo 软件自身的开发流程；discuss/review 不自动修改业务项目、委派实现、合并业务 main 或 push。遵循仓库 AGENTS.md：Node 内置模块、ESM、node:test；凭证、本地配置、转录和 run 数据留在仓库外。安装器产生的机器绝对路径也仅保存在本机。

在 codex/* 分支的 worktree 开发。多人协作时按分配的路径范围编辑，保留其他人的未提交工作。验证通过后将相应源码变更集成到本地 main，再推送已配置的远端；只有用户要求该集成/推送时才执行。worktree 提供源码隔离，不能代替进程或凭证权限限制。

当前源码工作树在 codex/duo-live 分支，正式本地源码目录 D:\Multi-AgentCooperation 使用 main；已配置 origin 的 fetch/push 均为 `https://github.com/ugoith/Multi-AgentCooperation.git`。集成负责人在授权范围内汇总各切片，检查 worktree 与 main 的差异并保留已有编辑，将已验证源码纳入 main，复跑 npm test / doctor 后推送 origin main。推送前再次核对 git remote -v，不能猜测其他仓库或远端。

正式安装在完整源码集成到 D:\Multi-AgentCooperation 后执行，由该目录提供 install.json 的 repoPath 与全局 skill 来源；不要把开发 worktree 注册为长期来源。之后 worktree 的文档/skill 更新仍需集成回 main，已安装薄指针读的是正式来源；UI 元数据等安装副本可通过重复安装刷新。

```powershell
# 在自己的 worktree 中；检查当前分支和变更范围。
git branch --show-current
git diff --check
node --test test/*.test.mjs
node --check bin/duo.mjs
# 安装到临时 duo/config 根，避免验证覆盖真实用户安装。
& .\scripts\install.ps1 -DuoHome $testDuoHome -ClaudeConfigHome $testClaudeHome `
    -CodexConfigHome $testCodexHome -SkipPathUpdate
```

安装/卸载验证需覆盖配置保留、备份、所有权冲突、链接逃逸、精确参数数组及退出码；测试使用临时目录和假 CLI/转录，不通过真实模型调用模拟单元测试。core 的 doctor 与 Claude/Codex live smoke 是独立验收步骤，真实模型 smoke 需要当前用户授权。结果记录在 [validation.md](validation.md)，缺失或失败的检查明确标为待验证，不宣称安装成功就已完成运行验收。

源码集成遵循上述流程，合并到最终 D:\Multi-AgentCooperation 后再执行正式安装。npm test 使用 `node --test test/*.test.mjs`；若当前终端只有捆绑 Node 而没有 npm，直接运行同一 Node 命令。
