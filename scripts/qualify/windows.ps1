#Requires -Version 5.1
# Qualify an unsigned NowSync pre-release on a clean Windows 11 machine.
# Run as a standard user in 64-bit Windows PowerShell 5.1. No extra modules.
#
# The checks follow the current source, not a guess:
#   cmd/nowsync/install.go, main.go, doctor.go
#   internal/install (program folder, install.json, repair, rollback)
#   internal/nativehost (HKCU native messaging host)
#   internal/ipc/pipe_windows.go (named pipe)
#   internal/paths (queue, settings, workspace)
#   packaging/INSTALL.txt
#
# The builds are unsigned. This is a pre-release. This script does not sign
# them and does not contact a ServiceNow instance.

[CmdletBinding()]
param(
    [string]$OldBuild,
    [string]$NewBuild,
    [string]$Result,
    [switch]$SecondUser,
    [string]$Folder,
    [string]$Pipe,
    [string]$Handoff,
    [int]$WaitForSecondUserSeconds = 0
)

$ErrorActionPreference = 'Stop'

# cmd/nowsync/install.go defaultExtension. Passed explicitly so the manifest
# does not depend on the empty-id fallback.
$script:ExtensionId = 'fkkjlbnipecgbggiglbjmjhidjjemmgp'
# internal/client/rpc.go
$script:Protocol = '1.1'
# internal/nativehost
$script:HostName = 'com.nowsync.host'
$script:HostKeys = @{
    chrome    = 'Software\Google\Chrome\NativeMessagingHosts\com.nowsync.host'
    brave     = 'Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.nowsync.host'
    chromium  = 'Software\Chromium\NativeMessagingHosts\com.nowsync.host'
    edge      = 'Software\Microsoft\Edge\NativeMessagingHosts\com.nowsync.host'
}
# doctor.go problems that a clean machine is allowed to report.
$script:AllowedDoctorProblems = @(
    'no browser is connected',
    'the browser is connected, but to no instance',
    'no editor is connected or configured'
)

$script:failed = $false
$script:steps = @()
$script:touched = $false
$script:startedService = $false
$script:Endpoint = ''
$script:Old = $null
$script:New = $null
$script:Os = $null
$script:ResultOwned = $false
$script:HandoffPath = ''
$script:HandoffWritten = $false
$script:HandoffWrittenUtc = [datetime]::MinValue
$script:DoneMarkerOwned = $false
$script:TestFolder = ''
$script:TestPipe = ''

function Short([string]$text) {
    if ([string]::IsNullOrEmpty($text)) { return '' }
    $text = [regex]::Replace($text, '\s+', ' ').Trim()
    if ($text.Length -gt 360) { return $text.Substring(0, 360) + '...' }
    return $text
}

# PowerShell unrolls a returned array, and @() unrolls a nested array into
# its elements. The leading comma keeps one array as one value.
function As-Array($value) {
    if ($null -eq $value) { return ,@() }
    if ($value -is [System.Array]) { return ,$value }
    return ,@($value)
}

function Same-Path([string]$left, [string]$right) {
    if ([string]::IsNullOrEmpty($left) -or [string]::IsNullOrEmpty($right)) { return $false }
    $left = $left.TrimEnd('\')
    $right = $right.TrimEnd('\')
    return [string]::Equals($left, $right, [System.StringComparison]::OrdinalIgnoreCase)
}

function Under-Path([string]$child, [string]$parent) {
    if ([string]::IsNullOrEmpty($child) -or [string]::IsNullOrEmpty($parent)) { return $false }
    $child = [System.IO.Path]::GetFullPath($child).TrimEnd('\')
    $parent = [System.IO.Path]::GetFullPath($parent).TrimEnd('\')
    if ([string]::Equals($child, $parent, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
    return $child.StartsWith($parent + '\', [System.StringComparison]::OrdinalIgnoreCase)
}

function Format-CommandLine([string[]]$Words) {
    $quoted = @()
    foreach ($word in $Words) {
        if ([string]::IsNullOrEmpty($word)) { throw 'refusing to pass an empty argument' }
        if ($word.Contains('"')) { throw 'refusing an argument that contains a quote' }
        if ($word.IndexOfAny([char[]]@(' ', "`t")) -ge 0) {
            $quoted += '"' + $word + '"'
        } else {
            $quoted += $word
        }
    }
    return ($quoted -join ' ')
}

function Parse-Json([string]$text) {
    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    $startObj = $text.IndexOf('{')
    $startArr = $text.IndexOf('[')
    $start = $startObj
    if ($startArr -ge 0 -and ($start -lt 0 -or $startArr -lt $start)) { $start = $startArr }
    if ($start -lt 0) { return $null }
    try {
        return ($text.Substring($start) | ConvertFrom-Json)
    } catch {
        return $null
    }
}

# PowerShell does not throw when a native program exits non-zero. Callers
# must read .Code. A timeout is Code -1.
function Invoke-Native {
    param([string]$File, [string[]]$Words)
    $out = ''
    $err = ''
    $code = -1
    $started = $false
    if (-not (Test-Path -LiteralPath $File)) {
        return [pscustomobject]@{ Code = -1; Out = ''; Err = "not found: $File"; Started = $false; Json = $null }
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $File
    $psi.Arguments = (Format-CommandLine $Words)
    $psi.WorkingDirectory = [System.IO.Path]::GetDirectoryName($File)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $psi.StandardOutputEncoding = $utf8
    $psi.StandardErrorEncoding = $utf8
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    try {
        try {
            $started = $proc.Start()
        } catch {
            return [pscustomobject]@{ Code = -1; Out = ''; Err = $_.Exception.Message; Started = $false; Json = $null }
        }
        if (-not $started) {
            return [pscustomobject]@{ Code = -1; Out = ''; Err = 'process did not start'; Started = $false; Json = $null }
        }
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(300000)) {
            try { $proc.Kill() } catch { }
            $proc.WaitForExit()
            $out = [string]$outTask.Result
            $err = 'timed out after 300 seconds ' + [string]$errTask.Result
            return [pscustomobject]@{ Code = -1; Out = $out; Err = $err.Trim(); Started = $true; Json = (Parse-Json $out) }
        }
        $proc.WaitForExit()
        $code = $proc.ExitCode
        $out = [string]$outTask.Result
        $err = [string]$errTask.Result
    } finally {
        $proc.Dispose()
    }
    return [pscustomobject]@{ Code = $code; Out = $out; Err = $err; Started = $true; Json = (Parse-Json $out) }
}

function Read-OsInfo {
    $cv = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $info = @{
        product        = [string]$cv.ProductName
        displayVersion = [string]$cv.DisplayVersion
        build          = [string]$cv.CurrentBuild
        ubr            = [string]$cv.UBR
        arch           = [string]$env:PROCESSOR_ARCHITECTURE
        caption        = ''
        version        = ''
    }
    try {
        $cim = Get-CimInstance -ClassName Win32_OperatingSystem
        $info.caption = [string]$cim.Caption
        $info.version = [string]$cim.Version
    } catch {
        $info.caption = ''
        $info.version = ''
    }
    return $info
}

function Build-Result {
    $mode = 'primary'
    if ($SecondUser) { $mode = 'second-user' }
    $paths = @{
        program    = $script:ProgramDir
        programExe = $script:ProgramExe
        data       = $script:DataDir
        queue      = $script:Queue
        config     = $script:ConfigPath
        workspace  = $script:Workspace
        endpoint   = $script:Endpoint
    }
    if ($SecondUser) {
        $paths = @{
            folder = $script:TestFolder
            pipe   = $script:TestPipe
        }
    }
    $steps = $script:steps
    if ($null -eq $steps) { $steps = @() }
    return [ordered]@{
        unsigned    = $true
        prerelease  = $true
        note        = 'The builds are unsigned. This is a pre-release. This script does not sign them and does not contact a ServiceNow instance.'
        mode        = $mode
        time        = (Get-Date).ToString('o')
        ok          = (-not $script:failed)
        windows     = $script:Os
        powershell  = "$($PSVersionTable.PSEdition) $($PSVersionTable.PSVersion)"
        user        = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        extensionId = $script:ExtensionId
        builds      = @{
            old = $script:Old
            new = $script:New
        }
        paths       = $paths
        steps       = $steps
        resultFile  = $script:Result
    }
}

function Save-Result {
    if ([string]::IsNullOrEmpty($script:Result)) { return }
    try {
        $json = (Build-Result | ConvertTo-Json -Depth 8) + "`r`n"
        $utf8 = New-Object System.Text.UTF8Encoding $false
        if (-not $script:ResultOwned) {
            if (Test-Path -LiteralPath $script:Result) {
                throw 'result file already exists. This script will not overwrite a file it did not create.'
            }
            Write-NewText $script:Result $json
            $script:ResultOwned = $true
            return
        }
        [System.IO.File]::WriteAllText($script:Result, $json, $utf8)
    } catch {
        Write-Host "Could not write result file $($script:Result): $($_.Exception.Message)"
    }
}

function Add-Step([string]$Name, [string]$Result, [string]$Reason) {
    if ($null -eq $Reason) { $Reason = '' }
    $Result = $Result.ToUpperInvariant()
    if ($Result -ne 'PASS' -and $Result -ne 'FAIL' -and $Result -ne 'SKIP') {
        $Reason = "bad step result $Result. $Reason"
        $Result = 'FAIL'
    }
    if ($Result -eq 'FAIL') { $script:failed = $true }
    $script:steps += [ordered]@{ name = $Name; result = $Result; reason = $Reason }
    Write-Host ("{0,-4}  {1,-22}  {2}" -f $Result, $Name, $Reason)
    Save-Result
}

function Invoke-Step([string]$Name, [scriptblock]$Action) {
    if ($script:failed) {
        Add-Step $Name 'SKIP' 'not run because an earlier step failed'
        return
    }
    try {
        $reason = & $Action
        if ($reason -is [System.Array]) { $reason = [string]$reason[-1] }
        Add-Step $Name 'PASS' ([string]$reason)
    } catch {
        Add-Step $Name 'FAIL' (Short $_.Exception.Message)
    }
}

function Get-RegistryDefault([string]$subkey) {
    $key = $null
    try {
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($subkey)
        if ($null -eq $key) { return $null }
        $value = $key.GetValue('')
        if ($null -eq $value) { return '' }
        return [string]$value
    } finally {
        if ($null -ne $key) { $key.Close() }
    }
}

function Get-Sha256([string]$path) {
    return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Assert-Exit($run, [int]$expected) {
    if (-not $run.Started) { throw "did not start: $(Short $run.Err)" }
    if ($run.Code -ne $expected) {
        throw "exit $($run.Code), expected $expected. stdout: $(Short $run.Out) stderr: $(Short $run.Err)"
    }
    if ($null -eq $run.Json) { throw "no JSON on stdout. stderr: $(Short $run.Err) stdout: $(Short $run.Out)" }
}

function Assert-EdgeRegistered([string]$manifestPath, [string]$programPath, [switch]$Exact) {
    $value = Get-RegistryDefault $script:HostKeys['edge']
    if ([string]::IsNullOrEmpty($value)) {
        throw 'HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.nowsync.host is missing'
    }
    # registry_windows.go stores the manifest path as the key's default value.
    # nativehost.Status treats any other string as foreign, and the compare is case-sensitive.
    if ($Exact) {
        if ($value -cne $manifestPath) {
            throw "registry default is '$value' and the program reported '$manifestPath'"
        }
    } elseif (-not (Same-Path $value $manifestPath)) {
        throw "registry default is '$value' and the expected manifest path is '$manifestPath'"
    }
    if (-not (Test-Path -LiteralPath $value)) { throw "manifest file is missing: $value" }
    $manifest = [System.IO.File]::ReadAllText($value) | ConvertFrom-Json
    if ([string]$manifest.name -ne $script:HostName) { throw "manifest name is '$($manifest.name)'" }
    if ([string]$manifest.description -ne 'NowSync native messaging host') { throw "manifest description is '$($manifest.description)'" }
    if ([string]$manifest.type -ne 'stdio') { throw "manifest type is '$($manifest.type)'" }
    if (-not (Same-Path ([string]$manifest.path) $programPath)) {
        throw "manifest program path '$($manifest.path)' is not '$programPath'"
    }
    $want = 'chrome-extension://' + $script:ExtensionId + '/'
    $found = $false
    foreach ($origin in (As-Array $manifest.allowed_origins)) {
        if ([string]$origin -eq $want) { $found = $true }
    }
    if (-not $found) { throw "manifest does not allow $want" }
    foreach ($name in @('chrome', 'brave', 'chromium')) {
        $other = Get-RegistryDefault $script:HostKeys[$name]
        if ($null -ne $other) { throw "HKCU key for $name was not expected" }
    }
}

function Read-InstallRecord {
    $path = Join-Path $script:ProgramDir 'install.json'
    if (-not (Test-Path -LiteralPath $path)) { throw "missing $path" }
    return ([System.IO.File]::ReadAllText($path) | ConvertFrom-Json)
}

function Test-Sums([string]$folder) {
    $sums = Join-Path $folder 'SHA256SUMS'
    $checked = 0
    foreach ($line in @(Get-Content -LiteralPath $sums)) {
        if ($line -match '^\s*$') { continue }
        if ($line -notmatch '^([0-9a-fA-F]{64})  (.+)$') {
            throw "SHA256SUMS has an unexpected line: $(Short $line)"
        }
        $want = $Matches[1]
        $name = ($Matches[2] -replace '/', '\')
        $path = Join-Path $folder $name
        if (-not (Test-Path -LiteralPath $path)) { throw "SHA256SUMS lists missing file $name" }
        $got = Get-Sha256 $path
        if (-not $want.Equals($got, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "checksum mismatch for $name"
        }
        $checked++
    }
    if ($checked -lt 1) { throw 'SHA256SUMS lists no files' }
    return $checked
}

function Invoke-Checksum([string]$name, [string]$folder) {
    if ($script:failed) {
        Add-Step $name 'SKIP' 'not run because an earlier step failed'
        return
    }
    $sums = Join-Path $folder 'SHA256SUMS'
    if (-not (Test-Path -LiteralPath $sums)) {
        Add-Step $name 'SKIP' 'SHA256SUMS is not in the folder'
        return
    }
    try {
        $count = Test-Sums $folder
        Add-Step $name 'PASS' "$count files match SHA256SUMS"
    } catch {
        Add-Step $name 'FAIL' (Short $_.Exception.Message)
    }
}

function Read-BuildVersion([string]$exe) {
    try { Unblock-File -LiteralPath $exe -ErrorAction SilentlyContinue } catch { }
    $run = Invoke-Native $exe @('version', '--json')
    Assert-Exit $run 0
    $version = [string]$run.Json.version
    if ($version -notmatch '^\d+\.\d+\.\d+$') {
        throw "version is '$version'. A release build reports three numbers from packaging/VERSION. 'dev' is not a package."
    }
    $protocol = [string]$run.Json.protocol
    if ($protocol -ne $script:Protocol) {
        throw "protocol is '$protocol', expected $($script:Protocol)"
    }
    return @{
        version  = $version
        commit   = [string]$run.Json.commit
        protocol = $protocol
        exe      = $exe
        sha256   = (Get-Sha256 $exe)
    }
}

function Compare-Version([string]$left, [string]$right) {
    $a = $left.Split('.')
    $b = $right.Split('.')
    for ($i = 0; $i -lt 3; $i++) {
        $ai = [int]$a[$i]
        $bi = [int]$b[$i]
        if ($ai -gt $bi) { return 1 }
        if ($ai -lt $bi) { return -1 }
    }
    return 0
}

function Assert-Stopped([string]$exe) {
    $run = Invoke-Native $exe @('status', '--json')
    Assert-Exit $run 0
    if ([string]$run.Json.state -ne 'stopped') { throw "service state is '$($run.Json.state)', expected stopped" }
}

function Remove-OurFile([string]$path) {
    if ([string]::IsNullOrWhiteSpace($path)) { return }
    if (-not (Test-Path -LiteralPath $path)) { return }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer) { return }
    Remove-Item -LiteralPath $path -Force
}

function Assert-AbsentPath([string]$Label, [string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path)) { throw "$Label path is empty" }
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer) {
        throw "$Label already exists ($Path). This script will not remove a folder it did not create."
    }
    throw "$Label already exists ($Path). This script will not overwrite a file it did not create."
}

# Writes a new file. A path that already exists is left as it is.
# The bytes land in a temp file in the same folder, then that file is moved
# onto the path. Move does not replace a file that appeared in between.
function Write-NewText([string]$Path, [string]$Text) {
    Assert-AbsentPath ([System.IO.Path]::GetFileName($Path)) $Path
    $parent = [System.IO.Path]::GetDirectoryName($Path)
    if ([string]::IsNullOrEmpty($parent)) { throw "refusing to create '$Path' without a folder" }
    $tmpName = 'nowsync-qualify-{0}.tmp' -f ([guid]::NewGuid())
    $tmp = Join-Path $parent $tmpName
    $utf8 = New-Object System.Text.UTF8Encoding $false
    $stream = $null
    $created = $false
    try {
        $stream = [System.IO.File]::Open(
            $tmp,
            [System.IO.FileMode]::CreateNew,
            [System.IO.FileAccess]::Write,
            [System.IO.FileShare]::None)
        $created = $true
        $bytes = $utf8.GetBytes($Text)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
        $stream.Dispose()
        $stream = $null
        [System.IO.File]::Move($tmp, $Path)
        $created = $false
    } catch {
        $caught = $_
        if ($null -ne $stream) {
            try { $stream.Dispose() } catch { }
            $stream = $null
        }
        if ($created) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        }
        throw $caught
    }
}

function Remove-HandoffFiles {
    # The handoff is removed only when this run created it. The done marker
    # is removed only when it showed up after that handoff. An older file stays.
    if ($script:HandoffWritten) {
        Remove-OurFile $script:HandoffPath
    }
    if ($script:DoneMarkerOwned) {
        Remove-OurFile ($script:HandoffPath + '.done')
    }
}

function Remove-MovedFile([string]$path) {
    if ([string]::IsNullOrWhiteSpace($path)) { return }
    $name = [System.IO.Path]::GetFileName($path)
    if (-not $name.StartsWith('nowsync-old-')) {
        throw "refusing to delete '$path' because the name does not start with nowsync-old-"
    }
    if (-not (Test-Path -LiteralPath $path)) { return }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.PSIsContainer) { throw "refusing to delete folder '$path'" }
    Remove-Item -LiteralPath $path -Force
}

function Wait-NowsyncGone {
    $deadline = (Get-Date).AddSeconds(10)
    do {
        $procs = @(Get-Process -Name nowsync -ErrorAction SilentlyContinue)
        if ($procs.Count -eq 0) { return $true }
        Start-Sleep -Milliseconds 200
    } while ((Get-Date) -lt $deadline)
    return $false
}

function Get-DataProblems([string]$root) {
    $allowedDirs = @{
        'browsers'          = $true
        'browsers\chrome'   = $true
        'browsers\brave'    = $true
        'browsers\chromium' = $true
        'browsers\edge'     = $true
    }
    $problems = New-Object System.Collections.Generic.List[string]
    $items = @()
    try {
        $items = @(Get-ChildItem -LiteralPath $root -Force -Recurse)
    } catch {
        $problems.Add("cannot list ${root}: $($_.Exception.Message)")
        return ,$problems.ToArray()
    }
    foreach ($item in $items) {
        $rel = $item.FullName.Substring($root.Length).TrimStart('\')
        $key = $rel.ToLowerInvariant()
        if ($item.PSIsContainer) {
            if (-not $allowedDirs.ContainsKey($key)) { $problems.Add("unexpected data folder: $rel") }
            continue
        }
        $ok = $false
        foreach ($name in @('queue.db', 'queue.db-wal', 'queue.db-shm', 'queue.db-journal', 'queue.db.lock', 'nowsync.owner')) {
            if ($key -eq $name) { $ok = $true }
        }
        if ($key.StartsWith('queue.db.backup-')) { $ok = $true }
        if (-not $ok) { $problems.Add("unexpected data file: $rel") }
    }
    return ,$problems.ToArray()
}

function Get-LeftoverProblems {
    $problems = New-Object System.Collections.Generic.List[string]
    if (Test-Path -LiteralPath $script:ProgramDir) {
        $problems.Add("program folder still exists: $($script:ProgramDir)")
    }
    foreach ($name in @('chrome', 'brave', 'chromium', 'edge')) {
        $value = Get-RegistryDefault $script:HostKeys[$name]
        if ($null -ne $value) { $problems.Add("HKCU\$($script:HostKeys[$name]) still exists") }
    }
    if ($script:startedService -and -not (Test-Path -LiteralPath $script:DataDir)) {
        $problems.Add("data folder is missing: $($script:DataDir)")
    }
    if (Test-Path -LiteralPath $script:DataDir) {
        foreach ($problem in (Get-DataProblems $script:DataDir)) { $problems.Add([string]$problem) }
    }
    if ($script:startedService -and (Test-Path -LiteralPath $script:DataDir) -and -not (Test-Path -LiteralPath $script:Queue)) {
        $problems.Add("queue file is missing: $($script:Queue)")
    }
    if (Test-Path -LiteralPath $script:SettingsDir) {
        $problems.Add("settings folder was created: $($script:SettingsDir)")
    }
    if (Test-Path -LiteralPath $script:Workspace) {
        $problems.Add("workspace was created: $($script:Workspace)")
    }
    $gone = Wait-NowsyncGone
    if (-not $gone) {
        $procs = @(Get-Process -Name nowsync -ErrorAction SilentlyContinue)
        if ($procs.Count -gt 0) {
            $ids = @()
            foreach ($proc in $procs) { $ids += [string]$proc.Id }
            $problems.Add("nowsync is still running (pid $($ids -join ', '))")
        }
    }
    return ,$problems.ToArray()
}

function Find-BuildExe {
    foreach ($candidate in @($script:NewExe, $script:OldExe)) {
        if (-not [string]::IsNullOrEmpty($candidate) -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return $null
}

function Invoke-Cleanup {
    $handoffError = ''
    try {
        Remove-HandoffFiles
    } catch {
        $handoffError = [string]$_.Exception.Message
    }
    if (-not $script:touched) {
        if ($handoffError -ne '') { Add-Step 'cleanup' 'FAIL' (Short $handoffError) }
        return
    }
    $problems = New-Object System.Collections.Generic.List[string]
    if ($handoffError -ne '') { $problems.Add($handoffError) }
    $exe = Find-BuildExe
    if ([string]::IsNullOrEmpty($exe)) {
        $problems.Add('no unpacked nowsync.exe left to stop and uninstall')
        Add-Step 'cleanup' 'FAIL' (Short ($problems -join ' | '))
        return
    }
    $stop = Invoke-Native $exe @('stop', '--json')
    if ($stop.Code -ne 0) { $problems.Add("stop exit $($stop.Code): $(Short $stop.Err) $(Short $stop.Out)") }
    $un = Invoke-Native $exe @('uninstall', '--json')
    if ($un.Code -ne 0) {
        $problems.Add("uninstall exit $($un.Code): $(Short $un.Err) $(Short $un.Out)")
    } else {
        $state = ''
        if ($null -ne $un.Json) { $state = [string]$un.Json.state }
        if ($state -ne 'uninstalled' -and $state -ne 'not installed') {
            $problems.Add("uninstall state '$state'")
        }
        if ($null -ne $un.Json) {
            foreach ($left in (As-Array $un.Json.left)) {
                if (-not [string]::IsNullOrEmpty([string]$left)) { $problems.Add("left behind: $left") }
            }
            foreach ($moved in (As-Array $un.Json.moved)) {
                try {
                    Remove-MovedFile ([string]$moved)
                } catch {
                    $problems.Add($_.Exception.Message)
                }
            }
        }
    }
    if ($null -ne (Get-RegistryDefault $script:HostKeys['edge'])) {
        $removed = Invoke-Native $exe @('host', 'remove', '--browser', 'edge', '--json')
        if ($removed.Code -ne 0) {
            $problems.Add("host remove exit $($removed.Code): $(Short $removed.Err) $(Short $removed.Out)")
        }
    }
    foreach ($problem in (Get-LeftoverProblems)) { $problems.Add([string]$problem) }
    if ($problems.Count -gt 0) {
        Add-Step 'cleanup' 'FAIL' (Short ($problems -join ' | '))
    } else {
        Add-Step 'cleanup' 'PASS' $(if ($script:startedService) { 'service stopped and the program folder is gone; the queue folder was kept' } else { 'service stopped and the program folder is gone' })
    }
}

function Assert-HostFromInstall($run) {
    $program = [string]$run.Json.program
    if (-not (Same-Path $program $script:ProgramExe)) {
        throw "program is '$program', expected $($script:ProgramExe)"
    }
    $edge = $null
    foreach ($hostInfo in (As-Array $run.Json.hosts)) {
        if ([string]$hostInfo.browser -eq 'edge') { $edge = $hostInfo }
    }
    if ($null -eq $edge) { throw 'install JSON has no edge host' }
    if ([string]$edge.state -ne 'installed') { throw "edge host state is '$($edge.state)'" }
    $computed = Join-Path (Join-Path (Join-Path $script:DataDir 'browsers') 'edge') ($script:HostName + '.json')
    if (-not (Same-Path ([string]$edge.path) $computed)) {
        throw "host path '$($edge.path)' is not '$computed'"
    }
    $extensions = As-Array $edge.extensions
    $saw = $false
    foreach ($id in $extensions) {
        if ([string]$id -eq $script:ExtensionId) { $saw = $true }
    }
    if (-not $saw) { throw 'edge host does not list the extension id' }
    Assert-EdgeRegistered ([string]$edge.path) $script:ProgramExe -Exact
    $problems = As-Array $run.Json.problems
    if ($problems.Count -gt 0) { throw "problems: $($problems -join '; ')" }
}

function Test-Denied([System.Exception]$exception) {
    $current = $exception
    while ($null -ne $current) {
        if ($current -is [System.UnauthorizedAccessException]) { return $true }
        $win = $current -as [System.ComponentModel.Win32Exception]
        if ($null -ne $win -and $win.NativeErrorCode -eq 5) { return $true }
        if ($current.Message -match 'Access is denied') { return $true }
        $current = $current.InnerException
    }
    return $false
}

function Assert-StandardHost {
    $script:Os = Read-OsInfo
    if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -lt 1) {
        throw "this script is for Windows PowerShell 5.1. This host is $($PSVersionTable.PSEdition) $($PSVersionTable.PSVersion)."
    }
    if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
        throw 'start 64-bit Windows PowerShell, not the x86 one'
    }
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object System.Security.Principal.WindowsPrincipal($identity)
    if ($principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'this window is elevated. Start Windows PowerShell as a standard user.'
    }
    $build = 0
    if (-not [int]::TryParse([string]$script:Os.build, [ref]$build) -or $build -lt 22000) {
        throw "Windows build '$($script:Os.build)' is not Windows 11 (22000 or newer)"
    }
}

function Resolve-BuildFolder([string]$path, [string]$label) {
    if ([string]::IsNullOrWhiteSpace($path)) { throw "$label folder was not given" }
    if (-not (Test-Path -LiteralPath $path)) { throw "$label folder does not exist: $path" }
    $full = (Resolve-Path -LiteralPath $path).Path
    $exe = Join-Path $full 'nowsync.exe'
    if (-not (Test-Path -LiteralPath $exe)) { throw "$label folder has no nowsync.exe at the top: $full" }
    return $full
}

function Run-Primary {
    Write-Host 'NowSync Windows qualification. The builds are unsigned. This is a pre-release.'
    Invoke-Step 'preflight' {
        Assert-StandardHost
        foreach ($path in @($script:ProgramDir, $script:DataDir, $script:SettingsDir, $script:Workspace, $script:Queue, $script:ConfigPath)) {
            if (-not [System.IO.Path]::IsPathRooted([string]$path)) { throw "refusing a relative qualification path: $path" }
        }
        if (-not [string]::IsNullOrEmpty($env:NOWSYNC_ROOT)) {
            throw 'NOWSYNC_ROOT is set. Unset it. This run uses the real per-user folders and HKCU, not a private root.'
        }
        if ($script:ExtensionId -notmatch '^[a-p]{32}$') { throw 'the extension id constant is not 32 letters from a to p' }
        if ($WaitForSecondUserSeconds -lt 0 -or $WaitForSecondUserSeconds -gt 3600) {
            throw 'WaitForSecondUserSeconds must be from 0 to 3600'
        }
        $script:OldFolder = Resolve-BuildFolder $OldBuild 'old build'
        $script:NewFolder = Resolve-BuildFolder $NewBuild 'new build'
        if (Same-Path $script:OldFolder $script:NewFolder) { throw 'the old and new folders are the same' }
        $script:OldExe = Join-Path $script:OldFolder 'nowsync.exe'
        $script:NewExe = Join-Path $script:NewFolder 'nowsync.exe'
        if ((Under-Path $script:OldFolder $script:ProgramDir) -or (Under-Path $script:NewFolder $script:ProgramDir)) {
            throw 'a build folder is inside the program folder'
        }
        # Separate checks. A list of pairs inside @() unrolls, and the loop
        # would then test one character of the path instead of the folder.
        Assert-AbsentPath 'result file' $script:Result
        Assert-AbsentPath 'program folder' $script:ProgramDir
        Assert-AbsentPath 'data folder' $script:DataDir
        Assert-AbsentPath 'settings folder' $script:SettingsDir
        Assert-AbsentPath 'workspace' $script:Workspace
        foreach ($name in @('chrome', 'brave', 'chromium', 'edge')) {
            $value = Get-RegistryDefault $script:HostKeys[$name]
            if ($null -ne $value) {
                throw "HKCU\$($script:HostKeys[$name]) already exists. This script will not change it."
            }
        }
        $running = @(Get-Process -Name nowsync -ErrorAction SilentlyContinue)
        if ($running.Count -gt 0) {
            throw 'nowsync is already running. This script will not stop a service it did not start.'
        }
        "Windows $($script:Os.build).$($script:Os.ubr) $($script:Os.arch), $($script:Os.product)"
    }

    Invoke-Checksum 'checksum-old' $script:OldFolder
    Invoke-Checksum 'checksum-new' $script:NewFolder

    Invoke-Step 'build-versions' {
        $script:Old = Read-BuildVersion $script:OldExe
        $script:New = Read-BuildVersion $script:NewExe
        if ((Compare-Version $script:New.version $script:Old.version) -le 0) {
            throw "new version $($script:New.version) is not greater than old version $($script:Old.version)"
        }
        "old $($script:Old.version) $($script:Old.commit); new $($script:New.version) $($script:New.commit); protocol $($script:Protocol)"
    }

    Invoke-Step 'clean-install' {
        $script:touched = $true
        $run = Invoke-Native $script:OldExe @(
            'install', '--browser', 'edge', '--extension-id', $script:ExtensionId, '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'installed') { throw "state is '$($run.Json.state)', expected installed" }
        if ([string]$run.Json.version -ne $script:Old.version) { throw "version is '$($run.Json.version)'" }
        if ([string]$run.Json.previous -ne '') { throw "previous is '$($run.Json.previous)' on a clean install" }
        Assert-HostFromInstall $run
        $record = Read-InstallRecord
        if ([string]$record.program.version -ne $script:Old.version) { throw 'install.json version does not match the old build' }
        if ([string]$record.program.sha256 -ne (Get-Sha256 $script:ProgramExe)) { throw 'install.json sha256 does not match nowsync.exe' }
        if ($null -ne $record.previous -and [string]$record.previous.version -ne '') {
            throw 'install.json has a previous program on a clean install'
        }
        "installed $($script:Old.version) at $($script:ProgramExe)"
    }

    Invoke-Step 'version' {
        $run = Invoke-Native $script:ProgramExe @('version', '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.version -ne $script:Old.version) {
            throw "installed version $($run.Json.version), old build $($script:Old.version)"
        }
        if ([string]$run.Json.commit -ne [string]$script:Old.commit) {
            throw "installed commit '$($run.Json.commit)', old build '$($script:Old.commit)'"
        }
        if ([string]$run.Json.protocol -ne $script:Protocol) { throw "protocol $($run.Json.protocol)" }
        if ((Get-Sha256 $script:ProgramExe) -ne [string]$script:Old.sha256) { throw 'installed bytes do not match the old build' }
        "installed program reports $($script:Old.version)"
    }

    Invoke-Step 'host-registration' {
        $manifest = Join-Path (Join-Path (Join-Path $script:DataDir 'browsers') 'edge') ($script:HostName + '.json')
        Assert-EdgeRegistered $manifest $script:ProgramExe
        "HKCU\$($script:HostKeys['edge'])"
    }

    Invoke-Step 'doctor' {
        # doctor must be the installed program. A copy elsewhere would see the host as outdated.
        $run = Invoke-Native $script:ProgramExe @('doctor', '--json')
        if ($null -eq $run.Json) { throw "doctor did not print JSON. exit $($run.Code). $(Short $run.Err)" }
        if ([string]$run.Json.version -ne $script:Old.version) { throw "doctor version $($run.Json.version)" }
        if ([string]$run.Json.service.state -ne 'running') { throw "service state $($run.Json.service.state)" }
        $script:startedService = $true
        if ([string]$run.Json.service.version -ne $script:Old.version) { throw "service version $($run.Json.service.version)" }
        $edge = $null
        foreach ($hostInfo in (As-Array $run.Json.hosts)) {
            if ([string]$hostInfo.browser -eq 'edge') { $edge = $hostInfo }
        }
        if ($null -eq $edge -or [string]$edge.state -ne 'installed') { throw 'doctor does not show the edge host as installed' }
        $bad = @()
        $problems = As-Array $run.Json.problems
        foreach ($problem in $problems) {
            $text = [string]$problem.problem
            $allowed = $false
            foreach ($known in $script:AllowedDoctorProblems) {
                if ($text -eq $known) { $allowed = $true }
            }
            if (-not $allowed) { $bad += $text }
        }
        if ($bad.Count -gt 0) { throw "unexpected doctor problem: $($bad -join '; ')" }
        $expectedCode = 0
        if ($problems.Count -gt 0) { $expectedCode = 1 }
        if ($run.Code -ne $expectedCode) { throw "doctor exit $($run.Code), expected $expectedCode" }
        "service $($run.Json.service.version) running; problems: $($problems.Count)"
    }

    Invoke-Step 'service-start' {
        $stop = Invoke-Native $script:ProgramExe @('stop', '--json')
        Assert-Exit $stop 0
        if ([string]$stop.Json.state -ne 'stopped') { throw "stop state $($stop.Json.state)" }
        Assert-Stopped $script:ProgramExe
        # status --start launches this executable's daemon, so it must be the installed program.
        $run = Invoke-Native $script:ProgramExe @('status', '--start', '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'running') { throw "state $($run.Json.state)" }
        $procId = 0
        if ($null -ne $run.Json.pid) { $procId = [int]$run.Json.pid }
        if ($procId -le 0) { throw 'status did not report a pid' }
        $endpoint = [string]$run.Json.endpoint
        if ($endpoint -notmatch '^\\\\\.\\pipe\\NowSync-[0-9a-f]{64}$') {
            throw "endpoint '$endpoint' is not a NowSync pipe"
        }
        if (-not (Same-Path ([string]$run.Json.queue) $script:Queue)) {
            throw "queue '$($run.Json.queue)' is not $($script:Queue)"
        }
        $script:Endpoint = $endpoint
        $script:startedService = $true
        "pid $procId $endpoint"
    }

    if ($WaitForSecondUserSeconds -gt 0) {
        Invoke-Step 'second-user' {
            if ([string]::IsNullOrEmpty($script:Endpoint)) { throw 'the service endpoint was not recorded' }
            if ([string]::IsNullOrEmpty($Handoff)) {
                $script:HandoffPath = Join-Path $env:PUBLIC 'nowsync-qualify-handoff.json'
            } else {
                $script:HandoffPath = [System.IO.Path]::GetFullPath($Handoff)
            }
            $parent = [System.IO.Path]::GetDirectoryName($script:HandoffPath)
            if ([string]::IsNullOrEmpty($parent) -or -not (Test-Path -LiteralPath $parent)) {
                throw "handoff folder does not exist: $parent"
            }
            $parentItem = Get-Item -LiteralPath $parent -Force
            if (-not $parentItem.PSIsContainer) { throw "handoff folder is not a directory: $parent" }
            $donePath = $script:HandoffPath + '.done'
            Assert-AbsentPath 'handoff file' $script:HandoffPath
            Assert-AbsentPath 'done marker' $donePath
            $payload = [ordered]@{
                folder     = $script:DataDir
                pipe       = $script:Endpoint
                user       = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
                program    = $script:ProgramDir
                oldVersion = [string]$script:Old.version
                oldCommit  = [string]$script:Old.commit
                newVersion = [string]$script:New.version
                newCommit  = [string]$script:New.commit
                protocol   = $script:Protocol
            }
            Write-NewText $script:HandoffPath (([pscustomobject]$payload | ConvertTo-Json -Depth 4) + "`r`n")
            $script:HandoffWritten = $true
            $script:HandoffWrittenUtc = [System.IO.File]::GetLastWriteTimeUtc($script:HandoffPath)
            $scriptPath = $PSCommandPath
            Write-Host "Second account, while this service stays running:"
            Write-Host "  powershell.exe -NoProfile -File `"$scriptPath`" -SecondUser -Handoff `"$($script:HandoffPath)`""
            Write-Host "Waiting $WaitForSecondUserSeconds seconds."
            $deadline = (Get-Date).AddSeconds($WaitForSecondUserSeconds)
            while ((Get-Date) -lt $deadline) {
                if (Test-Path -LiteralPath $donePath) { break }
                Start-Sleep -Seconds 2
            }
            if (-not (Test-Path -LiteralPath $donePath)) {
                throw "timed out after $WaitForSecondUserSeconds seconds; the second account did not finish"
            }
            $doneItem = Get-Item -LiteralPath $donePath -Force
            if ($doneItem.PSIsContainer) {
                throw "done marker is a directory ($donePath). This script will not remove a folder it did not create."
            }
            if ($doneItem.LastWriteTimeUtc -lt $script:HandoffWrittenUtc.AddSeconds(-2)) {
                throw "done marker is older than this handoff ($donePath). An earlier run does not count. This script will not delete it."
            }
            $script:DoneMarkerOwned = $true
            $done = [System.IO.File]::ReadAllText($donePath) | ConvertFrom-Json
            if ($null -eq $done -or -not $done.ok) { throw 'the second account reported a failure' }
            'second account reported ok'
        }
    }

    Invoke-Step 'service-stop' {
        $run = Invoke-Native $script:ProgramExe @('stop', '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'stopped') { throw "state $($run.Json.state)" }
        Assert-Stopped $script:ProgramExe
        if (-not (Wait-NowsyncGone)) { throw 'nowsync is still running after stop' }
        'service stopped'
    }

    Invoke-Step 'update' {
        $run = Invoke-Native $script:NewExe @(
            'install', '--browser', 'edge', '--extension-id', $script:ExtensionId, '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'updated') { throw "state is '$($run.Json.state)', expected updated" }
        if ([string]$run.Json.version -ne $script:New.version) { throw "version is '$($run.Json.version)'" }
        if ([string]$run.Json.previous -ne $script:Old.version) { throw "previous is '$($run.Json.previous)'" }
        if ([string]$run.Json.newer -ne '') { throw "newer is '$($run.Json.newer)'" }
        Assert-HostFromInstall $run
        if ((Get-Sha256 $script:ProgramExe) -ne [string]$script:New.sha256) { throw 'installed bytes are not the new build' }
        $versionRun = Invoke-Native $script:ProgramExe @('version', '--json')
        Assert-Exit $versionRun 0
        if ([string]$versionRun.Json.version -ne $script:New.version) { throw 'installed program does not report the new version' }
        Assert-Stopped $script:ProgramExe
        "updated to $($script:New.version); previous $($script:Old.version)"
    }

    Invoke-Step 'rollback' {
        $run = Invoke-Native $script:OldExe @('install', '--rollback', '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'rolled back') { throw "state is '$($run.Json.state)'" }
        if ([string]$run.Json.version -ne $script:Old.version) { throw "version is '$($run.Json.version)'" }
        if ([string]$run.Json.previous -ne $script:New.version) { throw "previous is '$($run.Json.previous)'" }
        if ([string]$run.Json.newer -ne $script:New.version) { throw "newer is '$($run.Json.newer)', expected $($script:New.version)" }
        if ((Get-Sha256 $script:ProgramExe) -ne [string]$script:Old.sha256) { throw 'rolled back bytes are not the old build' }
        $previousExe = Join-Path $script:ProgramDir 'nowsync-previous.exe'
        if ((Get-Sha256 $previousExe) -ne [string]$script:New.sha256) { throw 'nowsync-previous.exe is not the new build' }
        $versionRun = Invoke-Native $script:ProgramExe @('version', '--json')
        Assert-Exit $versionRun 0
        if ([string]$versionRun.Json.version -ne $script:Old.version) { throw 'installed program does not report the old version' }
        $manifest = Join-Path (Join-Path (Join-Path $script:DataDir 'browsers') 'edge') ($script:HostName + '.json')
        Assert-EdgeRegistered $manifest $script:ProgramExe
        "rolled back to $($script:Old.version); newer $($script:New.version) was kept"
    }

    Invoke-Step 'repair' {
        $stop = Invoke-Native $script:ProgramExe @('stop', '--json')
        Assert-Exit $stop 0
        Assert-Stopped $script:OldExe
        if (-not (Same-Path $script:ProgramExe (Join-Path $script:ProgramDir 'nowsync.exe'))) {
            throw 'refusing to change a file that is not the installed nowsync.exe'
        }
        if ((Get-Sha256 $script:ProgramExe) -ne [string]$script:Old.sha256) {
            throw 'refusing to damage a program that is not the old build'
        }
        [System.IO.File]::WriteAllBytes($script:ProgramExe, [byte[]](0x00, 0x01, 0x02, 0x03))
        $damaged = Invoke-Native $script:ProgramExe @('version', '--json')
        if ($damaged.Started -and $damaged.Code -eq 0) { throw 'the damaged program still ran' }
        $run = Invoke-Native $script:OldExe @(
            'install', '--repair', '--browser', 'edge', '--extension-id', $script:ExtensionId, '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'repaired') { throw "state is '$($run.Json.state)', expected repaired" }
        if ([string]$run.Json.version -ne $script:Old.version) { throw "version is '$($run.Json.version)'" }
        if ((Get-Sha256 $script:ProgramExe) -ne [string]$script:Old.sha256) { throw 'repaired bytes are not the old build' }
        $previousExe = Join-Path $script:ProgramDir 'nowsync-previous.exe'
        if ((Get-Sha256 $previousExe) -ne [string]$script:New.sha256) { throw 'repair replaced nowsync-previous.exe' }
        $record = Read-InstallRecord
        if ([string]$record.program.version -ne $script:Old.version) { throw 'install.json program version changed' }
        if ([string]$record.previous.version -ne $script:New.version) { throw 'install.json previous version changed' }
        $stale = @(Get-ChildItem -LiteralPath $script:ProgramDir -Force -Filter 'nowsync-old-*' -ErrorAction SilentlyContinue)
        if ($stale.Count -gt 0) { throw 'repair left a nowsync-old file' }
        $versionRun = Invoke-Native $script:ProgramExe @('version', '--json')
        Assert-Exit $versionRun 0
        if ([string]$versionRun.Json.version -ne $script:Old.version) { throw 'repaired program does not report the old version' }
        $manifest = Join-Path (Join-Path (Join-Path $script:DataDir 'browsers') 'edge') ($script:HostName + '.json')
        Assert-EdgeRegistered $manifest $script:ProgramExe
        'damaged nowsync.exe was replaced with the old build'
    }

    Invoke-Step 'uninstall' {
        # Run the unpacked program so Windows can delete the installed exe.
        $run = Invoke-Native $script:NewExe @('uninstall', '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'uninstalled') { throw "state is '$($run.Json.state)'" }
        $left = As-Array $run.Json.left
        if ($left.Count -gt 0) { throw "left behind: $($left -join ', ')" }
        foreach ($moved in (As-Array $run.Json.moved)) { Remove-MovedFile ([string]$moved) }
        $hosts = As-Array $run.Json.hosts
        $saw = $false
        foreach ($browser in $hosts) {
            if ([string]$browser -eq 'edge') { $saw = $true }
        }
        if (-not $saw) { throw 'uninstall did not report removing the edge host' }
        $foreign = As-Array $run.Json.foreign
        if ($foreign.Count -gt 0) { throw "foreign host left: $($foreign -join '; ')" }
        if (-not (Same-Path ([string]$run.Json.kept.queue) $script:Queue)) { throw "kept queue '$($run.Json.kept.queue)'" }
        if (-not (Same-Path ([string]$run.Json.kept.config) $script:ConfigPath)) { throw "kept config '$($run.Json.kept.config)'" }
        if (-not (Same-Path ([string]$run.Json.kept.workspace) $script:Workspace)) { throw "kept workspace '$($run.Json.kept.workspace)'" }
        if (Test-Path -LiteralPath $script:ProgramDir) { throw "program folder still exists: $($script:ProgramDir)" }
        'program removed; queue, settings and workspace paths were reported and kept'
    }

    Invoke-Step 'leftovers' {
        $problems = Get-LeftoverProblems
        if ($problems.Count -gt 0) { throw ($problems -join ' | ') }
        if (-not (Test-Path -LiteralPath $script:DataDir)) { throw "data folder is missing: $($script:DataDir)" }
        'only the data folder remains, with queue files and no host manifest'
    }

    Invoke-Step 'reinstall' {
        $run = Invoke-Native $script:NewExe @(
            'install', '--browser', 'edge', '--extension-id', $script:ExtensionId, '--json')
        Assert-Exit $run 0
        if ([string]$run.Json.state -ne 'installed') { throw "state is '$($run.Json.state)', expected installed" }
        if ([string]$run.Json.version -ne $script:New.version) { throw "version is '$($run.Json.version)'" }
        if ([string]$run.Json.previous -ne '') { throw "previous is '$($run.Json.previous)' after a removed program" }
        Assert-HostFromInstall $run
        if ((Get-Sha256 $script:ProgramExe) -ne [string]$script:New.sha256) { throw 'reinstalled bytes are not the new build' }
        $versionRun = Invoke-Native $script:ProgramExe @('version', '--json')
        Assert-Exit $versionRun 0
        if ([string]$versionRun.Json.version -ne $script:New.version) { throw 'reinstalled program does not report the new version' }
        "reinstalled $($script:New.version). Cleanup removes it again."
    }
}

function Write-SecondDone {
    if ([string]::IsNullOrWhiteSpace($Handoff)) { return }
    try {
        $full = [System.IO.Path]::GetFullPath($Handoff)
        $donePath = $full + '.done'
        Assert-AbsentPath 'done marker' $donePath
        $payload = [ordered]@{
            ok   = (-not $script:failed)
            time = (Get-Date).ToString('o')
        }
        Write-NewText $donePath (([pscustomobject]$payload | ConvertTo-Json -Depth 3) + "`r`n")
    } catch {
        Add-Step 'done-marker' 'FAIL' (Short $_.Exception.Message)
    }
}

function Run-Second {
    Write-Host 'NowSync second-account check. The builds are unsigned. This is a pre-release.'
    Invoke-Step 'preflight' {
        Assert-StandardHost
        Assert-AbsentPath 'result file' $script:Result
        if (-not [string]::IsNullOrWhiteSpace($Handoff)) {
            if (-not (Test-Path -LiteralPath $Handoff)) { throw "handoff file does not exist: $Handoff" }
            $handoffItem = Get-Item -LiteralPath $Handoff -Force
            if ($handoffItem.PSIsContainer) { throw "handoff path is a directory: $Handoff" }
            $handoffData = [System.IO.File]::ReadAllText($handoffItem.FullName) | ConvertFrom-Json
            if ([string]::IsNullOrWhiteSpace($Folder)) { $script:TestFolder = [string]$handoffData.folder } else { $script:TestFolder = $Folder }
            if ([string]::IsNullOrWhiteSpace($Pipe)) { $script:TestPipe = [string]$handoffData.pipe } else { $script:TestPipe = $Pipe }
            $script:Old = @{ version = [string]$handoffData.oldVersion; commit = [string]$handoffData.oldCommit; protocol = [string]$handoffData.protocol }
            $script:New = @{ version = [string]$handoffData.newVersion; commit = [string]$handoffData.newCommit; protocol = [string]$handoffData.protocol }
        } else {
            $script:TestFolder = $Folder
            $script:TestPipe = $Pipe
        }
        if ([string]::IsNullOrWhiteSpace($script:TestFolder) -or [string]::IsNullOrWhiteSpace($script:TestPipe)) {
            throw 'pass -Handoff, or both -Folder and -Pipe'
        }
        if (-not [System.IO.Path]::IsPathRooted($script:TestFolder)) { throw 'the folder path must be absolute' }
        $mine = [Environment]::GetFolderPath('UserProfile')
        if (Under-Path $script:TestFolder $mine) {
            throw "the folder is under this account's profile ($mine). Run this mode as the other standard user."
        }
        if ($script:TestPipe -notmatch '^\\\\\.\\pipe\\NowSync-[0-9a-f]{64}$') {
            throw 'the pipe is not a NowSync pipe path from nowsync status'
        }
        "checking $($script:TestFolder)"
    }

    Invoke-Step 'folder' {
        $readable = $false
        $reason = ''
        try {
            foreach ($entry in [System.IO.Directory]::EnumerateFileSystemEntries($script:TestFolder)) {
                $readable = $true
                break
            }
            $readable = $true
        } catch {
            if (Test-Denied $_.Exception) {
                $reason = "access denied ($($_.Exception.GetType().Name))"
            } else {
                throw "the folder was not refused with access denied ($($_.Exception.GetType().Name): $($_.Exception.Message))"
            }
        }
        if ($reason -ne '') { return $reason }
        if ($readable) { throw 'the folder is readable. A second account should be denied.' }
        throw 'the folder check did not finish'
    }

    Invoke-Step 'pipe' {
        $prefix = '\\.\pipe\'
        $name = $script:TestPipe.Substring($prefix.Length)
        $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', $name)
        $opened = $false
        $reason = ''
        try {
            try {
                $client.Connect(3000)
                $opened = $true
            } catch {
                if (Test-Denied $_.Exception) {
                    $reason = "access denied ($($_.Exception.GetType().Name))"
                } else {
                    throw "the pipe was not refused with access denied ($($_.Exception.GetType().Name): $($_.Exception.Message)). The first user's service must be running."
                }
            }
        } finally {
            $client.Dispose()
        }
        if ($reason -ne '') { return $reason }
        if ($opened) { throw 'the pipe accepted this account' }
        throw 'the pipe check did not finish'
    }
}

if ([string]::IsNullOrWhiteSpace($Result)) {
    $leaf = 'nowsync-qualify-windows.json'
    if ($SecondUser) { $leaf = 'nowsync-qualify-second.json' }
    $Result = Join-Path (Get-Location).Path $leaf
}
$script:Result = [System.IO.Path]::GetFullPath($Result)

$local = [Environment]::GetFolderPath('LocalApplicationData')
$roaming = [Environment]::GetFolderPath('ApplicationData')
$profileDir = [Environment]::GetFolderPath('UserProfile')
$script:ProgramDir = Join-Path (Join-Path $local 'Programs') 'NowSync'
$script:ProgramExe = Join-Path $script:ProgramDir 'nowsync.exe'
$script:DataDir = Join-Path $local 'NowSync'
$script:Queue = Join-Path $script:DataDir 'queue.db'
$script:SettingsDir = Join-Path $roaming 'NowSync'
$script:ConfigPath = Join-Path $script:SettingsDir 'config.json'
$script:Workspace = Join-Path $profileDir 'NowSync'
$script:OldFolder = ''
$script:NewFolder = ''
$script:OldExe = ''
$script:NewExe = ''

try {
    if ($SecondUser) {
        Run-Second
    } else {
        Run-Primary
    }
} catch {
    Add-Step 'unexpected' 'FAIL' (Short $_.Exception.Message)
} finally {
    if (-not $SecondUser) { Invoke-Cleanup }
    if ($SecondUser) { Write-SecondDone }
    Save-Result
}

Write-Host "Result: $($script:Result)"
if ($script:failed) { exit 1 }
exit 0
