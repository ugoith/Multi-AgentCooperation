[CmdletBinding()]
param(
    [string]$DuoHome,
    [string]$NodePath,
    [string]$ClaudeExecutable,
    [string]$CodexExecutable,
    [string]$ClaudeConfigHome,
    [string]$CodexConfigHome,
    [switch]$SkipPathUpdate
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'duo.ps1')
$owner = 'duo.install.v1'
$installHome = Get-DuoHome $DuoHome
$repoPath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$manifestPath = Join-Path $installHome 'install.json'
$configPath = Join-Path $installHome 'config.json'
Assert-DuoPlainPath $installHome
Assert-DuoPlainPath $manifestPath
Assert-DuoPlainPath $configPath
$previous = @{}
if (Test-Path -LiteralPath $manifestPath) {
    $previous = Read-DuoJson $manifestPath
    if ($previous.owner -ne $owner -or $previous.installHome -ne $installHome) {
        throw "install.json 不属于此 duo 安装，拒绝覆盖：$manifestPath"
    }
}
$config = @{}
if (Test-Path -LiteralPath $configPath) { $config = Read-DuoJson $configPath }
$configChanged = $false
foreach ($section in @('agents', 'runtime', 'defaults')) {
    if (-not $config.ContainsKey($section)) { $config[$section] = @{}; $configChanged = $true }
    if ($config[$section] -isnot [System.Collections.IDictionary]) { throw "config.json 的 $section 必须是对象。" }
}
foreach ($entry in @{ rounds = 2; timeout = 600; maxExternalCalls = 4; language = 'zh-CN'; bridgeEffort = 'low' }.GetEnumerator()) {
    if (-not $config.defaults.ContainsKey($entry.Key)) { $config.defaults[$entry.Key] = $entry.Value; $configChanged = $true }
}

function Find-DuoAgentExecutable {
    param([string]$Explicit, [string]$Existing, [string[]]$Names)
    $candidates = @()
    if ($Explicit) { $candidates += $Explicit }
    elseif ($Existing) { $candidates += $Existing }
    else { $candidates += $Names }
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return [IO.Path]::GetFullPath($candidate) }
        $command = Get-Command $candidate -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { return $command.Source }
    }
    if ($Explicit) { throw "找不到指定的 agent 可执行文件：$Explicit" }
    if ($Existing) { Write-Warning "保留已有 executable，但当前无法解析：$Existing"; return $Existing }
    Write-Warning "未发现 $($Names -join '/')，安装后请配置 executable 再运行 doctor。"
    return $Names[0]
}

function Read-DuoAgentDefaults {
    param([string]$Agent, [string]$Root)
    $defaults = @{}
    if ($Agent -eq 'claude') {
        $path = Join-Path $Root 'settings.json'
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $settings = Read-DuoJson $path
            if ($settings.model) { $defaults.model = [string]$settings.model }
            elseif ($settings.env -and $settings.env.ANTHROPIC_MODEL) { $defaults.model = [string]$settings.env.ANTHROPIC_MODEL }
            if ($settings.effortLevel) { $defaults.effort = [string]$settings.effortLevel }
            elseif ($settings.effort) { $defaults.effort = [string]$settings.effort }
            elseif ($settings.env -and $settings.env.CLAUDE_CODE_EFFORT_LEVEL) { $defaults.effort = [string]$settings.env.CLAUDE_CODE_EFFORT_LEVEL }
        }
    } else {
        $path = Join-Path $Root 'config.toml'
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            # Read only top-level defaults; profile/table values are not global defaults.
            foreach ($line in (Get-Content -LiteralPath $path -Encoding UTF8)) {
                if ($line -match '^\s*\[') { break }
                if ($line -match '^\s*(model|model_reasoning_effort)\s*=\s*(?:"([^"\\]*)"|''([^'']*)'')\s*(?:#.*)?$') {
                    $key = if ($Matches[1] -eq 'model') { 'model' } else { 'effort' }
                    $value = if ($Matches[2]) { $Matches[2] } else { $Matches[3] }
                    $defaults[$key] = $value
                }
            }
        }
    }
    return $defaults
}

$roots = @{}
foreach ($agent in @('claude', 'codex')) {
    if (-not $config.agents.ContainsKey($agent)) { $config.agents[$agent] = @{}; $configChanged = $true }
    $settings = $config.agents[$agent]
    if ($settings -isnot [System.Collections.IDictionary]) { throw "agents.$agent 必须是对象。" }
    $explicitExe = if ($agent -eq 'claude') { $ClaudeExecutable } else { $CodexExecutable }
    $names = if ($agent -eq 'claude') { @('tclaude', 'claude') } else { @('tcodex', 'codex') }
    $executable = Find-DuoAgentExecutable $explicitExe $settings.executable $names
    if ($explicitExe -or -not $settings.executable) {
        if ($settings.executable -ne $executable) { $settings.executable = $executable; $configChanged = $true }
    }
    $root = if ($agent -eq 'claude') { $ClaudeConfigHome } else { $CodexConfigHome }
    if (-not $root) { $root = $settings.configHome }
    if (-not $root) { $root = if ($agent -eq 'claude') { $env:CLAUDE_CONFIG_DIR } else { $env:CODEX_HOME } }
    if (-not $root) {
        $isWrapped = [IO.Path]::GetFileNameWithoutExtension($executable) -eq $names[0]
        $folder = if ($isWrapped) { '.' + $names[0] } else { '.' + $agent }
        $root = Join-Path ([Environment]::GetFolderPath('UserProfile')) $folder
    }
    $root = [IO.Path]::GetFullPath($root)
    $roots[$agent] = $root
    if ($settings.configHome -ne $root) { $settings.configHome = $root; $configChanged = $true }
    $defaults = Read-DuoAgentDefaults $agent $root
    foreach ($field in @('model', 'effort')) {
        if (-not $settings.ContainsKey($field) -or $null -eq $settings[$field] -or $settings[$field] -eq '') {
            $value = $defaults[$field]
            if (-not $value -and $field -eq 'effort') { $value = 'high' }
            if ($settings[$field] -ne $value -or -not $settings.ContainsKey($field)) {
                $settings[$field] = $value; $configChanged = $true
            }
        }
    }
}
if ($roots.claude -eq $roots.codex) { throw '两侧 configHome 相同，无法安装独立的 duo skill。' }
if ($NodePath) {
    if (-not (Test-DuoNode $NodePath)) { throw "指定的 Node 无法运行或版本低于 22：$NodePath" }
    $node = [IO.Path]::GetFullPath($NodePath)
} else {
    $node = Find-DuoNode -Preferred @([string]$config.runtime.nodePath)
}
if ($config.runtime.nodePath -ne $node) { $config.runtime.nodePath = $node; $configChanged = $true }

function New-DuoTarget {
    param([string]$Kind, [string]$Root, [hashtable]$Contents)
    Assert-DuoPlainPath $Root
    $markerPath = Get-DuoChildPath $Root '.duo-owned.json'
    $marker = @{}
    if (Test-Path -LiteralPath $markerPath) {
        $marker = Read-DuoJson $markerPath
        if ($marker.owner -ne $owner -or $marker.installHome -ne $installHome -or $marker.kind -ne $Kind) {
            throw "安装目标不属于此 duo：$Root"
        }
    } elseif (Test-Path -LiteralPath $Root) {
        if (@(Get-ChildItem -LiteralPath $Root -Force).Count -gt 0) { throw "目录已有无所有权标记的文件，拒绝覆盖：$Root" }
    }
    $files = @()
    foreach ($relative in $Contents.Keys) {
        $path = Get-DuoChildPath $Root $relative
        if (Test-Path -LiteralPath $path) {
            $record = @($marker.files | Where-Object { $_.relative -eq $relative })
            if ($record.Count -ne 1 -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $record[0].sha256) {
                throw "文件缺少所有权记录或已被本地修改，拒绝覆盖：$path"
            }
        }
        $files += @{ relative = $relative; sha256 = Get-DuoTextHash $Contents[$relative] }
    }
    # Retain records for previously installed files that this version no longer emits.
    foreach ($record in @($marker.files)) {
        if ($record -and -not $Contents.ContainsKey([string]$record.relative)) { $files += $record }
    }
    return @{ kind = $Kind; root = $Root; contents = $Contents; markerPath = $markerPath;
        marker = @{ owner = $owner; installHome = $installHome; kind = $Kind; files = @($files) } }
}

$binRoot = Get-DuoChildPath $installHome 'bin'
$launcherScript = Join-Path $repoPath 'scripts/duo.ps1'
# cmd expands % even inside quotes; reject paths that cannot be represented safely.
foreach ($path in @($installHome, $launcherScript)) {
    if ($path -match '[%"\r\n]') { throw "cmd 启动器不支持路径中的百分号、引号或换行：$path" }
}
$cmd = "@echo off`r`nsetlocal DisableDelayedExpansion`r`nset `"DUO_HOME=$installHome`"`r`n`"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoLogo -NoProfile -ExecutionPolicy Bypass -File `"$launcherScript`" %*`r`nexit /b %errorlevel%`r`n"
$targets = @(New-DuoTarget 'bin' $binRoot @{ 'duo.cmd' = $cmd })
foreach ($agent in @('claude', 'codex')) {
    $sourceRoot = Join-Path $repoPath "skills/$agent/duo"
    $sourceSkill = Join-Path $sourceRoot 'SKILL.md'
    if (-not (Test-Path -LiteralPath $sourceSkill -PathType Leaf)) { throw "缺少源 skill：$sourceSkill" }
    $text = Get-Content -LiteralPath $sourceSkill -Raw -Encoding UTF8
    if ($text -notmatch '(?s)\A---\r?\n.*?\r?\n---') { throw "源 skill frontmatter 无效：$sourceSkill" }
    $frontmatter = $Matches[0]
    $pointer = $frontmatter + "`n`n# duo`n`n使用前读取 [本机安装引用](references/source.md)，再读取其中的源 SKILL.md。详细流程和 CLI 契约由源仓库维护。路径与启动信息在 [install.json](references/install.json) 中；源文件缺失时停止并重新安装。`n"
    $reference = @{ owner = $owner; agent = $agent; repoPath = $repoPath; sourceRoot = $sourceRoot;
        sourceSkill = $sourceSkill; installPath = $manifestPath; launcherScript = $launcherScript; installHome = $installHome }
    $quotedScript = $launcherScript.Replace("'", "''")
    $quotedHome = $installHome.Replace("'", "''")
    $sourceDoc = @"
# 本机 duo 引用

读取同目录 install.json 的 sourceSkill；该文件是完整 skill。按需读取 sourceRoot/references/workflow.md 与 repoPath/docs/cli.md。

本机 PowerShell 调用（后面按数组传入 CLI 参数）：

``````powershell
`$env:DUO_HOME = '$quotedHome'
& '$quotedScript' @duoArgs
``````

sourceSkill：$sourceSkill
配置和运行目录：$installHome

本文件由安装器生成；不将这些本机路径复制回版本库。先写宿主独立贡献，再调用 discuss/review；宿主会话不能作为 live 目标。
"@
    $contents = @{ 'SKILL.md' = $pointer; 'references/install.json' = ($reference | ConvertTo-Json -Depth 20) + "`n";
        'references/source.md' = $sourceDoc + "`n" }
    if ($agent -eq 'codex') {
        $yaml = Join-Path $sourceRoot 'agents/openai.yaml'
        if (-not (Test-Path -LiteralPath $yaml -PathType Leaf)) { throw "缺少 Codex UI 元数据：$yaml" }
        $contents['agents/openai.yaml'] = Get-Content -LiteralPath $yaml -Raw -Encoding UTF8
    }
    $skillRoot = Get-DuoChildPath $roots[$agent] 'skills/duo'
    $targets += New-DuoTarget "skill-$agent" $skillRoot $contents
}
foreach ($oldTarget in @($previous.targets)) {
    if ($oldTarget -and -not (@($targets | Where-Object { $_.root -eq $oldTarget.root -and $_.kind -eq $oldTarget.kind }).Count)) {
        throw '安装目标已变化。请先用旧 install.json 卸载，再重新安装；config.json 和 runs 会保留。'
    }
}

# Complete all collision checks before writing configuration or owned files.
if ($configChanged) {
    if (Test-Path -LiteralPath $configPath) {
        $backup = "$configPath.backup-$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfff'))-$([Guid]::NewGuid().ToString('N').Substring(0, 8))"
        Copy-Item -LiteralPath $configPath -Destination $backup -ErrorAction Stop
        Write-Host "配置备份：$backup"
    }
    Write-DuoText $configPath (($config | ConvertTo-Json -Depth 50) + "`n")
}
foreach ($target in $targets) {
    Write-DuoText $target.markerPath (($target.marker | ConvertTo-Json -Depth 20) + "`n")
    foreach ($relative in $target.contents.Keys) {
        $path = Get-DuoChildPath $target.root $relative
        if (-not (Test-Path -LiteralPath $path) -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne (Get-DuoTextHash $target.contents[$relative])) {
            Write-DuoText $path $target.contents[$relative]
        }
    }
}
$pathEntryAdded = [bool]$previous.pathEntryAdded
if (-not $SkipPathUpdate) {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = @($userPath -split ';')
    if (-not (@($entries | Where-Object { Test-DuoPathEntry $_ $binRoot }).Count)) {
        $updated = if (-not $userPath) { $binRoot } elseif ($userPath.EndsWith(';')) { $userPath + $binRoot } else { $userPath + ';' + $binRoot }
        [Environment]::SetEnvironmentVariable('Path', $updated, 'User')
        $pathEntryAdded = $true
    }
    if (-not (@($env:Path -split ';' | Where-Object { Test-DuoPathEntry $_ $binRoot }).Count)) { $env:Path += ';' + $binRoot }
    Send-DuoEnvironmentChange
}
$manifest = @{ owner = $owner; installHome = $installHome; repoPath = $repoPath; nodePath = $node;
    pathEntryAdded = $pathEntryAdded; targets = @($targets | ForEach-Object { @{ kind = $_.kind; root = $_.root } }) }
Write-DuoText $manifestPath (($manifest | ConvertTo-Json -Depth 20) + "`n")
Write-Host "duo 已安装：$binRoot"
Write-Host "Node：$node"
foreach ($agent in @('claude', 'codex')) { Write-Host "$agent skill：$(Join-Path $roots[$agent] 'skills/duo')" }
if (-not (Test-Path -LiteralPath (Join-Path $repoPath 'bin/duo.mjs'))) { Write-Warning '核心 bin/duo.mjs 尚待集成，安装成功不代表 CLI 或 live 已验收。' }
Write-Host '重新打开终端和宿主以刷新 PATH/skill，随后运行 duo doctor。'
