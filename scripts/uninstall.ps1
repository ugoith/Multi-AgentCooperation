[CmdletBinding()]
param([string]$DuoHome, [switch]$SkipPathUpdate)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'duo.ps1')
$installHome = Get-DuoHome $DuoHome
Assert-DuoPlainPath $installHome
$manifestPath = Join-Path $installHome 'install.json'
if (-not (Test-Path -LiteralPath $manifestPath)) { Write-Host '没有 duo 安装清单，无需卸载。'; return }
$manifest = Read-DuoJson $manifestPath
if ($manifest.owner -ne 'duo.install.v1' -or $manifest.installHome -ne $installHome) { throw '安装清单所有权不匹配，拒绝卸载。' }
$targets = @()
foreach ($target in @($manifest.targets)) {
    if ($target.kind -notin @('bin', 'skill-claude', 'skill-codex')) { throw '安装清单包含未知目标，拒绝卸载。' }
    $root = [IO.Path]::GetFullPath([string]$target.root)
    if ($target.kind -eq 'bin') {
        if ($root -ne (Get-DuoChildPath $installHome 'bin')) { throw 'bin 目标不在安装目录。' }
        $allowed = @('duo.cmd')
    } else {
        # A config home may live outside DUO_HOME, but its install target must
        # resolve to exactly configHome/skills/duo and have its own ownership marker.
        $skillsParent = [IO.Path]::GetDirectoryName($root)
        $configRoot = [IO.Path]::GetDirectoryName($skillsParent)
        if ($root -ne (Get-DuoChildPath $configRoot 'skills/duo')) { throw 'skill 目标不是 configHome/skills/duo。' }
        $allowed = @('SKILL.md', 'references/install.json', 'references/source.md')
        if ($target.kind -eq 'skill-codex') { $allowed += 'agents/openai.yaml' }
    }
    Assert-DuoPlainPath $root
    if (-not (Test-Path -LiteralPath $root)) { continue }
    $markerPath = Get-DuoChildPath $root '.duo-owned.json'
    if (-not (Test-Path -LiteralPath $markerPath -PathType Leaf)) { throw "缺少所有权标记：$root" }
    $marker = Read-DuoJson $markerPath
    if ($marker.owner -ne 'duo.install.v1' -or $marker.installHome -ne $installHome -or $marker.kind -ne $target.kind) {
        throw "所有权标记不匹配：$root"
    }
    $files = @()
    foreach ($file in @($marker.files)) {
        if ($file.relative -notin $allowed) { throw "所有权清单包含非 duo 文件：$($file.relative)" }
        $path = Get-DuoChildPath $root ([string]$file.relative)
        $files += @{ path = $path; sha256 = $file.sha256 }
    }
    $targets += @{ root = $root; markerPath = $markerPath; files = $files }
}
# Resolve and validate every target before any deletion. Delete recorded files
# individually; no recursive removal can consume a user's unrelated files.
$retained = $false
foreach ($target in $targets) {
    $changed = $false
    foreach ($file in $target.files) {
        if (-not (Test-Path -LiteralPath $file.path)) { continue }
        if ((Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) {
            Write-Warning "保留本地修改文件：$($file.path)"; $changed = $true; $retained = $true; continue
        }
        Remove-Item -LiteralPath $file.path -Force -ErrorAction Stop
    }
    if (-not $changed) { Remove-Item -LiteralPath $target.markerPath -Force -ErrorAction Stop }
    foreach ($relative in @('references', 'agents')) {
        $directory = Get-DuoChildPath $target.root $relative
        if ((Test-Path -LiteralPath $directory -PathType Container) -and @(Get-ChildItem -LiteralPath $directory -Force).Count -eq 0) {
            Remove-Item -LiteralPath $directory -Force -ErrorAction Stop
        }
    }
    if ((Test-Path -LiteralPath $target.root -PathType Container) -and @(Get-ChildItem -LiteralPath $target.root -Force).Count -eq 0) {
        Remove-Item -LiteralPath $target.root -Force -ErrorAction Stop
    }
}
if (-not $SkipPathUpdate -and $manifest.pathEntryAdded) {
    $binRoot = Get-DuoChildPath $installHome 'bin'
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = [Collections.Generic.List[string]]::new()
    foreach ($entry in @($userPath -split ';')) { $entries.Add($entry) }
    for ($i = $entries.Count - 1; $i -ge 0; $i--) {
        if (Test-DuoPathEntry $entries[$i] $binRoot) { $entries.RemoveAt($i); break }
    }
    [Environment]::SetEnvironmentVariable('Path', ($entries -join ';'), 'User')
    $env:Path = (@($env:Path -split ';' | Where-Object { -not (Test-DuoPathEntry $_ $binRoot) }) -join ';')
    Send-DuoEnvironmentChange
    $manifest.pathEntryAdded = $false
}
if ($retained -or ($SkipPathUpdate -and $manifest.pathEntryAdded)) {
    Write-DuoText $manifestPath (($manifest | ConvertTo-Json -Depth 20) + "`n")
    Write-Host '保留 install.json 以便后续清理本地修改文件或 PATH。'
} else { Remove-Item -LiteralPath $manifestPath -Force -ErrorAction Stop }
Write-Host 'duo 自有启动器和 skill 已清理；config.json、配置备份和 runs 均保留。'
