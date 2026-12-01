# Shared installer helpers are loaded by dot-sourcing this file. Direct execution
# is the launcher: $args is deliberately unbound so CLI options remain literal.
function Get-DuoHome {
    param([string]$Path)
    if (-not $Path) { $Path = $env:DUO_HOME }
    if (-not $Path) { $Path = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.duo' }
    return [IO.Path]::GetFullPath($Path)
}

function ConvertTo-DuoMap {
    param($Value)
    if ($null -eq $Value) { return $null }
    if ($Value -is [System.Collections.IDictionary]) {
        $map = @{}
        foreach ($key in $Value.Keys) { $map[$key] = ConvertTo-DuoMap $Value[$key] }
        return $map
    }
    if ($Value -is [pscustomobject]) {
        $map = @{}
        foreach ($property in $Value.PSObject.Properties) { $map[$property.Name] = ConvertTo-DuoMap $property.Value }
        return $map
    }
    if ($Value -is [array]) { return ,@($Value | ForEach-Object { ConvertTo-DuoMap $_ }) }
    return $Value
}

function Read-DuoJson {
    param([string]$Path)
    $value = ConvertTo-DuoMap (Get-Content -LiteralPath $Path -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop)
    if ($value -isnot [System.Collections.IDictionary]) { throw "JSON 必须是对象：$Path" }
    return $value
}

function Assert-DuoPlainPath {
    param([string]$Path)
    $cursor = [IO.Path]::GetFullPath($Path)
    while ($cursor) {
        if (Test-Path -LiteralPath $cursor) {
            $item = Get-Item -LiteralPath $cursor -Force -ErrorAction Stop
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "安装路径包含链接或 junction，无法确认所有权：$cursor"
            }
        }
        $parent = [IO.Path]::GetDirectoryName($cursor)
        if ($parent -eq $cursor) { break }
        $cursor = $parent
    }
}

function Get-DuoChildPath {
    param([string]$Root, [string]$Relative)
    $base = [IO.Path]::GetFullPath($Root).TrimEnd([char[]]'\/')
    $target = [IO.Path]::GetFullPath((Join-Path $base $Relative))
    if (-not $target.StartsWith($base + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "路径超出安装目标：$Relative"
    }
    Assert-DuoPlainPath $base
    Assert-DuoPlainPath $target
    return $target
}

function Write-DuoText {
    param([string]$Path, [string]$Content)
    Assert-DuoPlainPath $Path
    $parent = [IO.Path]::GetDirectoryName($Path)
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    $temporary = Join-Path $parent ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temporary, $Content, [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath $temporary -Destination $Path -Force -ErrorAction Stop
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }
}

function Get-DuoTextHash {
    param([string]$Content)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($Content)))).Replace('-', '').ToLowerInvariant() }
    finally { $algorithm.Dispose() }
}

function Test-DuoNode {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    try {
        $version = & $Path --version 2>$null
        return ($LASTEXITCODE -eq 0 -and "$version" -match '^v(\d+)\.' -and [int]$Matches[1] -ge 22)
    } catch { return $false }
}

function Find-DuoNode {
    param([string[]]$Preferred = @())
    foreach ($candidate in $Preferred) {
        if (Test-DuoNode $candidate) { return [IO.Path]::GetFullPath($candidate) }
    }
    $command = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command -and (Test-DuoNode $command.Source)) { return $command.Source }
    if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
        $packages = @(Get-AppxPackage '*Codex*' -ErrorAction SilentlyContinue | Sort-Object Version -Descending)
        foreach ($package in $packages) {
            if (-not $package.InstallLocation) { continue }
            $candidate = Join-Path $package.InstallLocation 'dependencies/node/bin/node.exe'
            if (Test-DuoNode $candidate) { return $candidate }
        }
    }
    throw '未找到可运行的 Node.js 22+。请安装 Node，或重新运行 install.ps1 -NodePath 指定路径。'
}

function ConvertTo-DuoNativeArgument {
    param([AllowEmptyString()][string]$Value)
    # Windows CRT quoting, used by Windows PowerShell 5.1 where ArgumentList
    # is unavailable. Preserve empty values, embedded quotes and trailing \.
    $builder = [Text.StringBuilder]::new()
    [void]$builder.Append('"')
    $slashes = 0
    foreach ($character in $Value.ToCharArray()) {
        if ($character -eq '\') { $slashes++; continue }
        if ($character -eq '"') {
            [void]$builder.Append(('\' * (2 * $slashes + 1)))
            [void]$builder.Append('"')
        } else {
            [void]$builder.Append(('\' * $slashes))
            [void]$builder.Append($character)
        }
        $slashes = 0
    }
    [void]$builder.Append(('\' * (2 * $slashes)))
    [void]$builder.Append('"')
    return $builder.ToString()
}

function Send-DuoEnvironmentChange {
    if (-not ('Duo.EnvironmentBroadcast' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Duo {
    public static class EnvironmentBroadcast {
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
            UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
    }
}
'@
    }
    $result = [UIntPtr]::Zero
    [void][Duo.EnvironmentBroadcast]::SendMessageTimeout([IntPtr]0xffff, 0x001a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
}

function Test-DuoPathEntry {
    param([string]$Entry, [string]$Target)
    try {
        if (-not $Entry.Trim()) { return $false }
        $expanded = [Environment]::ExpandEnvironmentVariables($Entry.Trim().Trim('"'))
        return [IO.Path]::GetFullPath($expanded).TrimEnd([char[]]'\/').Equals(
            [IO.Path]::GetFullPath($Target).TrimEnd([char[]]'\/'), [StringComparison]::OrdinalIgnoreCase)
    } catch { return $false }
}

function Invoke-DuoLauncher {
    param([AllowEmptyCollection()][object[]]$Arguments)
    $installPath = Join-Path (Get-DuoHome) 'install.json'
    if (-not (Test-Path -LiteralPath $installPath -PathType Leaf)) { throw "找不到 $installPath，请先运行 scripts/install.ps1。" }
    $install = Read-DuoJson $installPath
    if (-not $install.repoPath) { throw 'install.json 缺少 repoPath，请重新安装。' }
    $entry = Join-Path ([IO.Path]::GetFullPath($install.repoPath)) 'bin/duo.mjs'
    if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw "核心入口尚未集成或仓库已移动：$entry" }
    $preferred = @()
    $configPath = Join-Path (Get-DuoHome) 'config.json'
    if (Test-Path -LiteralPath $configPath -PathType Leaf) {
        $config = Read-DuoJson $configPath
        if ($config.runtime -and $config.runtime.nodePath) { $preferred += [string]$config.runtime.nodePath }
    }
    if ($install.nodePath) { $preferred += [string]$install.nodePath }
    $node = Find-DuoNode -Preferred $preferred
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $node
    $start.UseShellExecute = $false
    $start.WorkingDirectory = (Get-Location).ProviderPath
    $values = @($entry) + @($Arguments)
    if ($start.PSObject.Properties['ArgumentList']) {
        foreach ($value in $values) { $start.ArgumentList.Add([string]$value) }
    } else {
        $start.Arguments = (@($values | ForEach-Object { ConvertTo-DuoNativeArgument ([string]$_) }) -join ' ')
    }
    $process = [Diagnostics.Process]::Start($start)
    try { $process.WaitForExit(); return $process.ExitCode }
    finally { $process.Dispose() }
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    try { exit (Invoke-DuoLauncher -Arguments @($args)) }
    catch { [Console]::Error.WriteLine("duo：$($_.Exception.Message)"); exit 1 }
}
