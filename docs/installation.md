# Windows 安装与卸载

源码合并后，从最终保留的 `D:\Multi-AgentCooperation` 安装；不要把临时 worktree 作为正式安装引用。运行时只有 Node.js 内置模块与 ESM 入口 `bin/duo.mjs`；要求 Node 22+ 和已安装、已登录的 tclaude/tcodex（也可显式配置 claude/codex）。安装器不会登录或安装 agent，不调用模型。安装完成后的 doctor 与两侧 live smoke 另行验收，见 [验证](validation.md)。

```powershell
Set-Location D:\Multi-AgentCooperation
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
duo config show --json
duo models --agent codex --json
# 若安装未发现模型，使用自身配置/缓存中确认的标识设置：
duo config set --agent codex --model $codexModel --effort high
duo config set --agent claude --model $claudeModel --effort high
duo doctor --json
```

重开终端以获取 USER Path，重开宿主以发现新 skill；在当前 PowerShell 可直接使用 `& .\scripts\duo.ps1 @duoArgs`。没有 setup 命令。config set 只设置 agent 的 executable/configHome/model/effort；通用 defaults 和 runtime 直接编辑用户 config.json。

## 发现与配置

安装器优先保留已有 duo agent 配置，首次从 PATH 发现 tclaude/tcodex，其次 claude/codex。configHome 顺序是显式参数、已有 duo 配置、`CLAUDE_CONFIG_DIR` / `CODEX_HOME`、对应包装器默认目录 `~/.tclaude` / `~/.tcodex`（原生 CLI 回退 `~/.claude` / `~/.codex`）。无法自动识别自定义包装器私有配置时，显式指定根目录。

首次模型/effort 从该根目录的 Claude settings.json（model、effortLevel/effort，或相应 env 值）及 Codex config.toml 的顶层 model/model_reasoning_effort 读取，不把 profile 值误当全局默认。未检测到模型时保留 null 并要求后续配置；未检测到 effort 时用 high。已经配置的模型和 effort 在再次安装时保留。适配器模型缓存只能说明来源，不能证明当前账号可使用某模型或已运行的模型设置。

```powershell
& .\scripts\install.ps1 -ClaudeExecutable $claudeExe -CodexExecutable $codexExe `
    -ClaudeConfigHome $claudeRoot -CodexConfigHome $codexRoot -NodePath $nodeExe
```

Node 首次优先可运行的 PATH node，然后枚举当前用户 `Get-AppxPackage '*Codex*'` 的 InstallLocation，检查 `dependencies/node/bin/node.exe`；显式 NodePath 或已配置 runtime.nodePath 优先保留并验证。没有固定 WindowsApps 版本号。启动器每次验证用户 runtime.nodePath、安装记录 nodePath，失效则重新查 PATH 和包路径，要求实际运行 `--version` 且版本至少 22。

## 持久化

| 位置 | 用途 |
| --- | --- |
| `~/.duo/install.json` | 安装器所有权、repoPath、nodePath、目标目录和是否新增 USER Path 条目 |
| `~/.duo/config.json` | `agents.{claude,codex}.{executable,configHome,model,effort}`、`runtime.nodePath`、defaults |
| 项目 `.duo.json` | 项目覆盖；核心按默认值 → 用户 → 项目 → 本次参数合并 |
| `~/.duo/bin/duo.cmd` | 调用已安装源仓库 `scripts/duo.ps1`，保留退出码 |
| `<codexConfigHome>/skills/duo` | Codex 薄指针 skill 与 agents/openai.yaml |
| `<claudeConfigHome>/skills/duo` | Claude 薄指针 skill |
| `~/.duo/runs`、`run-index` | 核心持久化输入、贡献、事件、报告和恢复状态 |

`DUO_HOME` 或 `-DuoHome` 可选其他 duo 数据根；安装生成的 cmd 与 skill 本机引用绑定该根。默认全局 skill 在 ~/.tcodex/skills/duo 与 ~/.tclaude/skills/duo，实际位置尊重检测到的 configHome。仓库保持可移植，绝对本机路径仅写入生成的 install.json/source.md/cmd，不写入跟踪的模板。

首次安装写入缺失的 defaults：rounds=2、timeout=600 秒、maxExternalCalls=4、language=zh-CN、bridgeEffort=low。重复安装保留用户设置。Claude live 每轮 relay + target 共 2 次模型调用，两轮共 4 次；预算含 relay，不含宿主自身分析。

USER Path 追加 bin 时保留现有条目，不替换整个列表或写 SYSTEM Path；按完整路径比对避免重复，再广播 Environment 变更。安装器不覆盖无所有权标记的非空目标；已有自有文件按 SHA-256 核对，发现本地修改则停止。修改 config.json 前生成唯一备份。全局 skill 只保存 frontmatter、到源仓库的引用及本机启动信息；源仓库需要持续存在。更换 skill 安装根时先用旧清单卸载；移动源仓库后从新位置重新安装即可刷新引用。

## 启动与卸载

duo.ps1 从安装清单读取 repoPath，检查 bin/duo.mjs，然后启动所选 Node。CLI 参数用独立数组转发，PowerShell 7 用 ProcessStartInfo.ArgumentList，Windows PowerShell 5.1 用 Windows 原生引用规则保留空参数、嵌套引号、空格与尾部反斜线。cmd 入口遵守 cmd 的调用者转义规则；包含复杂引号/特殊字符的程序化调用优先直接使用 PowerShell 脚本与数组。百分号、双引号或换行的安装路径无法安全生成 cmd，安装器会拒绝。

```powershell
& .\scripts\uninstall.ps1
```

卸载先检查所有目标解析后的绝对路径，bin 必须是安装根/bin，skill 必须是 configHome/skills/duo，各自所有权标记需匹配安装根；路径包含链接/junction 时停止。只逐个删除清单中的自有且 hash 未变的文件，之后删除空目录，不递归删除未知文件。自有文件若被修改则保留，并保留清单供后续清理。仅移除安装器新增的 USER Path 条目。保留用户 config.json、配置备份、runs、run-index 和 agent 原配置。`-SkipPathUpdate` 用于隔离验证；若卸载跳过了曾新增的 Path 条目，保留清单以便后续移除。
