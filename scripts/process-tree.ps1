param(
    [ValidateSet('Identity', 'Watch')][string]$Mode = 'Identity',
    [int]$RootId,
    [string]$StartedAt
)
$ErrorActionPreference = 'Stop'

function Creation-Key($value) {
    return $value.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.ffffff'Z'")
}

if ($Mode -eq 'Identity') {
    try {
        $item = Get-CimInstance Win32_Process -Filter "ProcessId=$RootId"
        $key = if ($null -ne $item) { Creation-Key $item.CreationDate } else { $null }
        @{ creationTime = $key } | ConvertTo-Json -Compress
    } catch { '{"creationTime":null}' }
    exit
}

function Shared-Process($item) {
    # Treat known agent/node daemon entrypoints as shared and exclude their entire branch.
    $safeName = $item.Name -match '^(?:tcli|tclaude|tcodex|claude|codex|node)(?:[-.]?(?:daemon|gateway))?\.exe$'
    $daemonCommand = $item.CommandLine -match '(?i)(?:^|[\s"/\\-])(?:daemon|gateway)(?:$|[\s"/\\.=:-])'
    $daemonName = $item.Name -match '(?i)^(?:tcli|tclaude|tcodex|claude|codex)[-.](?:daemon|gateway)\.exe$'
    return $safeName -and ($daemonCommand -or $daemonName)
}

$records = @{}
$rootEnded = $false
$minimumStart = [DateTime]::Parse($StartedAt).ToUniversalTime().AddSeconds(-1)
$control = [Console]::OpenStandardInput()
$buffer = New-Object byte[] 4096
$pending = ''
$read = $control.ReadAsync($buffer, 0, $buffer.Length)
try {
    while ($true) {
        if (-not $rootEnded) {
            $snapshot = @(Get-CimInstance Win32_Process)
            $root = $snapshot | Where-Object { $_.ProcessId -eq $RootId } | Select-Object -First 1
            if ($null -ne $root -and $root.CreationDate.ToUniversalTime() -ge $minimumStart -and -not (Shared-Process $root)) {
                $rootKey = Creation-Key $root.CreationDate
                if (-not $records.ContainsKey($RootId)) {
                    $records[$RootId] = @{ pid = $RootId; creationTime = $rootKey; depth = 0 }
                }
                if ($records[$RootId].creationTime -eq $rootKey) {
                    $queue = [System.Collections.Queue]::new()
                    $queue.Enqueue($root)
                    $seen = @{}
                    while ($queue.Count -gt 0) {
                        $parent = $queue.Dequeue()
                        $parentId = [int]$parent.ProcessId
                        if ($seen.ContainsKey($parentId)) { continue }
                        $seen[$parentId] = $true
                        foreach ($item in $snapshot) {
                            if ($item.ParentProcessId -ne $parentId -or $item.CreationDate -lt $parent.CreationDate -or (Shared-Process $item)) { continue }
                            $itemId = [int]$item.ProcessId
                            $key = Creation-Key $item.CreationDate
                            if (-not $records.ContainsKey($itemId)) {
                                $records[$itemId] = @{ pid = $itemId; creationTime = $key; depth = $records[$parentId].depth + 1 }
                            }
                            if ($records[$itemId].creationTime -eq $key) { $queue.Enqueue($item) }
                        }
                    }
                } else { $rootEnded = $true }
            } else { $rootEnded = $true }
        }
        while ($read.IsCompleted) {
            $count = $read.GetAwaiter().GetResult()
            if ($count -eq 0) { exit }
            $pending += [Text.Encoding]::UTF8.GetString($buffer, 0, $count)
            $commands = $pending.Split([char]10)
            $pending = $commands[$commands.Length - 1]
            for ($index = 0; $index -lt $commands.Length - 1; $index++) {
              $command = $commands[$index].TrimEnd([char]13)
              if ($command -eq 'finish') { exit }
              if ($command -eq 'root-exited') { $rootEnded = $true }
              if ($command -eq 'stop') {
                foreach ($record in ($records.Values | Sort-Object depth -Descending)) {
                    try {
                        $current = Get-CimInstance Win32_Process -Filter "ProcessId=$($record.pid)"
                        if ($null -eq $current -or (Creation-Key $current.CreationDate) -ne $record.creationTime -or (Shared-Process $current)) { continue }
                        $target = [System.Diagnostics.Process]::GetProcessById($record.pid)
                        try {
                            # Recheck the process handle identity immediately before terminating one PID.
                            if ((Creation-Key $target.StartTime) -eq $record.creationTime) { $target.Kill() }
                        } finally { $target.Dispose() }
                    } catch { }
                }
                exit
              }
            }
            $read = $control.ReadAsync($buffer, 0, $buffer.Length)
        }
        Start-Sleep -Milliseconds 100
    }
} catch { exit 1 }
