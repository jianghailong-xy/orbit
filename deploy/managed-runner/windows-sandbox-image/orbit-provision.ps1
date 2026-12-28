# The bake's provisioning (docs/windows-sandbox-design.md §2). `orbit-win-init bake install` runs it through the agent,
# elevated, after the first logon: the O5 toolchain from this cfg ISO, each installer checked against tools.sha256
# (image.lock's tool lines); the evaluation activated; BitLocker off; a record of what was installed in
# C:\orbit\toolchain.json; and C: compacted and shrunk to about 12 GiB free. Every step can run again on the same disk.
param([Parameter(Mandatory)][ValidateSet('win11-dev')][string]$Profile)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$tools = Join-Path $PSScriptRoot 'tools'

function Step([string]$name, [scriptblock]$body) {
    $t = Get-Date
    "== $name"
    & $body
    "== $name done in $([int]((Get-Date) - $t).TotalSeconds) s"
}

# A native command, failing on a nonzero exit; its output is the result.
function Native([string]$file) {
    & $file @args
    if ($LASTEXITCODE -ne 0) { throw "$file exited with $LASTEXITCODE." }
}

# An installer, retried while another installation holds Windows Installer (1618); 3010 asks for the reboot that the
# capture's cold boot is.
function Install([string]$file, [string[]]$arguments) {
    for ($i = 1; ; $i++) {
        $p = Start-Process -FilePath $file -ArgumentList $arguments -Wait -PassThru
        if ($p.ExitCode -in 0, 3010) { return }
        if ($p.ExitCode -ne 1618 -or $i -ge 5) { throw "$file exited with $($p.ExitCode)." }
        Start-Sleep -Seconds 30
    }
}

function Install-Msi([string]$name) {
    Install msiexec.exe @('/i', (Join-Path $tools $name), '/qn', '/norestart', '/l*v', "C:\orbit\$name.log")
}

$os = Get-CimInstance Win32_OperatingSystem
$edition = @{ 'win11-dev' = 'Windows 11 Enterprise Evaluation' }[$Profile]
if ($os.Caption -notlike "*$edition*") { throw "This is $($os.Caption), not $edition." }
"$($os.Caption) $($os.Version), for $Profile"

$sums = [ordered]@{}
Step 'installers' {
    foreach ($line in Get-Content (Join-Path $PSScriptRoot 'tools.sha256')) {
        $hash, $name = $line.Trim() -split '\s+', 2
        $got = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $tools $name)).Hash.ToLowerInvariant()
        if ($got -ne $hash) { throw "$name has SHA-256 $got, not image.lock's $hash." }
        $sums[$name] = $hash
    }
    "$($sums.Count) installers match image.lock."
}

$git = 'C:\Program Files\Git\cmd\git.exe'
$go = 'C:\Program Files\Go\bin\go.exe'
$node = 'C:\Program Files\nodejs\node.exe'
$sevenZip = 'C:\Program Files\7-Zip\7z.exe'
$pwshDir = 'C:\Program Files\PowerShell\7'
$pwsh = Join-Path $pwshDir 'pwsh.exe'
$vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
$python = { (Get-ItemProperty 'HKLM:\SOFTWARE\Python\PythonCore\3.14\InstallPath' -ErrorAction SilentlyContinue).ExecutablePath }
$vsQuery = { if (Test-Path $vswhere) { Native $vswhere -latest -products '*' -version '[17.0,18.0)' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -format json | ConvertFrom-Json | Select-Object -First 1 } }

Step 'Git' {
    if (-not (Test-Path $git)) { Install (Join-Path $tools 'git.exe') @('/VERYSILENT', '/NORESTART', '/NOCANCEL', '/SP-', '/SUPPRESSMSGBOXES') }
    Native $git --version
}
Step 'Go' {
    if (-not (Test-Path $go)) { Install-Msi 'go.msi' }
    Native $go version
}
Step 'Node.js' {
    if (-not (Test-Path $node)) { Install-Msi 'node.msi' }
    Native $node --version
}
Step 'Python' {
    if (-not (& $python)) { Install (Join-Path $tools 'python.exe') @('/quiet', 'InstallAllUsers=1', 'PrependPath=1', 'Include_test=0') }
    Native (& $python) --version
}
Step '7-Zip' {
    if (-not (Test-Path $sevenZip)) { Install-Msi '7zip.msi' }
    (Get-Item $sevenZip).VersionInfo.ProductVersion
}
Step 'PowerShell 7' {
    if (-not (Test-Path $pwsh)) {
        New-Item -ItemType Directory -Force $pwshDir | Out-Null
        Expand-Archive -LiteralPath (Join-Path $tools 'pwsh.zip') -DestinationPath $pwshDir -Force
    }
    $path = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    if (($path -split ';') -notcontains $pwshDir) { [Environment]::SetEnvironmentVariable('Path', "$path;$pwshDir", 'Machine') }
    Native $pwsh -NoProfile -Command '$PSVersionTable.PSVersion.ToString()'
}
Step 'VS 2022 Build Tools' {
    if (-not (& $vsQuery)) {
        Install (Join-Path $tools 'vs_BuildTools.exe') @('--quiet', '--wait', '--norestart', '--nocache',
            '--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended')
    }
    $vs = & $vsQuery
    if (-not $vs) { throw 'The VS 2022 C++ build tools are missing.' }
    $vs.installationVersion
}

Step 'activation' {
    # An evaluation that is never activated keeps only its 10-day grace, which restores would refuse (IMAGE_EXPIRED).
    $filter = "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL"
    for ($i = 1; ; $i++) {
        $license = Get-CimInstance -ClassName SoftwareLicensingProduct -Filter $filter | Select-Object -First 1
        $days = $license.GracePeriodRemaining / 1440
        if ($license.LicenseStatus -eq 1 -and $days -ge 60) { break }
        if ($i -gt 10) { throw "The evaluation is not activated: license status $($license.LicenseStatus), $([math]::Round($days, 1)) days left." }
        cscript.exe //nologo C:\Windows\System32\slmgr.vbs /ato
        Start-Sleep -Seconds 30
    }
    "$($license.Name): activated, $([math]::Round($days, 1)) days left"
}

if (Get-Command Disable-ComputerRestore -ErrorAction SilentlyContinue) {
    Step 'System Restore off' {
        Disable-ComputerRestore -Drive 'C:\'
        vssadmin.exe delete shadows /all /quiet | Out-Null
        'No restore points.'
    }
}

Step 'BitLocker' {
    # An encrypted clone would bind every Pod to one TPM state: C: must be fully decrypted before the capture.
    if (-not (Get-Command Get-BitLockerVolume -ErrorAction SilentlyContinue)) { return 'This edition has no BitLocker.' }
    $b = Get-BitLockerVolume -MountPoint C:
    if ($b.VolumeStatus -notin 'FullyDecrypted', 'DecryptionInProgress') { Disable-BitLocker -MountPoint C: | Out-Null }
    $until = (Get-Date).AddHours(1)
    while ((Get-BitLockerVolume -MountPoint C:).VolumeStatus -ne 'FullyDecrypted' -and (Get-Date) -lt $until) { Start-Sleep -Seconds 10 }
    $b = Get-BitLockerVolume -MountPoint C:
    if ($b.VolumeStatus -ne 'FullyDecrypted') { throw "C: is $($b.VolumeStatus)." }
    "C: is fully decrypted, protection $($b.ProtectionStatus)."
}

Step 'restore-time tasks off' {
    # A restore's set-time moves the clock forward by the image's age, and these tasks, overdue or triggered by the
    # jump, then fired at every restore and starved the guest while PID 1's checks ran (design §9; .3's s9 diagnostics
    # of 2026-12-13). Nothing the sandbox offers needs them. Kept on purpose: licensing (SoftwareProtectionPlatform),
    # OrbitAgent, Defender, Secure-Boot-Update, the certificate tasks and Windows Update's own (UpdateOrchestrator's
    # end at once, its service being off). The README lists them; recheck the list at each monthly rebuild.
    $exact = @(
        '\Microsoft\Windows\Flighting\OneSettings\RefreshCache'
        '\Microsoft\Windows\Flighting\FeatureConfig\BootstrapUsageDataReporting'
        '\Microsoft\Windows\Flighting\FeatureConfig\ReconcileFeatures'
        '\Microsoft\Windows\InstallService\ScanForUpdates'
        '\Microsoft\Windows\InstallService\RestoreDevice'
        '\Microsoft\Windows\LanguageComponentsInstaller\Installation'
        '\Microsoft\Windows\LanguageComponentsInstaller\ReconcileLanguageResources'
        '\Microsoft\Windows\International\Synchronize Language Settings'
        '\Microsoft\Windows\Customer Experience Improvement Program\Consolidator'
        '\Microsoft\Windows\Application Experience\PcaPatchDbTask'
        '\Microsoft\Windows\Device Information\Device'
        '\Microsoft\Windows\Feedback\Siuf\DmClientOnScenarioDownload'
        '\Microsoft\Windows\UsageAndQualityInsights\UsageAndQualityInsights-MaintenanceTask'
        '\Microsoft\Windows\ConsentUX\UnifiedConsent\UnifiedConsentSyncTask'
        '\Microsoft\Windows\WindowsAI\Settings\InitialConfiguration'
        '\Microsoft\Windows\Sustainability\PowerGridForecastTask'
        '\Microsoft\Windows\Windows Error Reporting\QueueReporting'
        '\Microsoft\Windows\DeviceDirectoryClient\RegisterDeviceAccountChange'
        '\Microsoft\Windows\DeviceDirectoryClient\RegisterUserDevice'
        '\Microsoft\Windows\PushToInstall\LoginCheck'
        '\Microsoft\Windows\PushToInstall\Registration'
        '\Microsoft\Windows\Work Folders\Work Folders Logon Synchronization'
        '\Microsoft\Windows\AppListBackup\BackupNonMaintenance'
        # 2026-12-15 (W9/W11, task 35EzXwQ2TVuuHXSORmZcE): the next tier of the restore burst. These also fire on a
        # restored clock jump (measured live: LastRunTime within minutes of ready), and they write and stage-delete
        # gigabytes (Store/appx updates, model caches, NGEN) or churn the volume (chkdsk, cleanup, index maintenance).
        # ScheduledDefrag is the burst itself (run A, 2026-12-16): started 1.5 min after ready with the maintenance
        # batch, its 5-minute defragmentation of C: put 11 GiB into the overlay, because every moved cluster is a new
        # allocation there and the pass's closing retrim never returned the old ones.
        '\Microsoft\Windows\.NET Framework\.NET Framework NGEN v4.0.30319'
        '\Microsoft\Windows\.NET Framework\.NET Framework NGEN v4.0.30319 64'
        '\Microsoft\Windows\Application Experience\StartupAppTask'
        '\Microsoft\Windows\ApplicationData\appuriverifierdaily'
        '\Microsoft\Windows\ApplicationData\DsSvcCleanup'
        '\Microsoft\Windows\AppListBackup\Backup'
        '\Microsoft\Windows\AppxDeploymentClient\Pre-staged app cleanup'
        '\Microsoft\Windows\AppxDeploymentClient\UCPD velocity'
        '\Microsoft\Windows\capabilityaccessmanager\maintenancetasks'
        '\Microsoft\Windows\Chkdsk\ProactiveScan'
        '\Microsoft\Windows\Defrag\ScheduledDefrag'
        '\Microsoft\Windows\Device Information\Device User'
        '\Microsoft\Windows\DeviceDirectoryClient\RegisterDeviceProtectionStateChanged'
        '\Microsoft\Windows\DiskCleanup\SilentCleanup'
        '\Microsoft\Windows\DiskFootprint\Diagnostics'
        '\Microsoft\Windows\DiskFootprint\StorageSense'
        '\Microsoft\Windows\Feedback\Siuf\DmClient'
        '\Microsoft\Windows\Flighting\FeatureConfig\SafeguardsReconciliation'
        '\Microsoft\Windows\Flighting\FeatureConfig\UsageDataReceiver'
        '\Microsoft\Windows\Flighting\FeatureConfig\UsageDataReporting'
        '\Microsoft\Windows\Flighting\FeatureConfig\UsageDataFlushing'
        '\Microsoft\Windows\Hotpatch\Monitoring'
        '\Microsoft\Windows\InstallService\ScanForUpdatesAsUser'
        '\Microsoft\Windows\InstallService\SmartRetry'
        '\Microsoft\Windows\License Manager\TempSignedLicenseExchange'
        '\Microsoft\Windows\MemoryDiagnostic\ProcessMemoryDiagnosticEvents'
        '\Microsoft\Windows\Power Efficiency Diagnostics\AnalyzeSystem'
        '\Microsoft\Windows\Shell\IndexerAutomaticMaintenance'
        '\Microsoft\Windows\Shell\ThemesSyncedImageDownload'
        '\Microsoft\Windows\Speech\SpeechModelDownloadTask'
        '\Microsoft\Windows\StateRepository\MaintenanceTasks'
        '\Microsoft\Windows\Sysmain\WsSwapAssessmentTask'
        '\Microsoft\Windows\WindowsAI\ClickToDo\ModelCachingIdle'
        '\Microsoft\Windows\WindowsAI\ClickToDo\ModelCachingUpdate'
        '\Microsoft\Windows\WOF\WIM-Hash-Validation'
        '\Microsoft\Windows\Work Folders\Work Folders Maintenance Work'
    )
    $all = Get-ScheduledTask
    $tasks = @($all | Where-Object { ($_.TaskPath + $_.TaskName) -in $exact })
    # Edge's updater, OneDrive's per-user tasks (named after the user's SID) and SoftLanding's per-user folder.
    $tasks += @($all | Where-Object {
        ($_.TaskPath -eq '\' -and ($_.TaskName -like 'MicrosoftEdgeUpdateTaskMachine*' -or $_.TaskName -like 'OneDrive *')) -or
        $_.TaskPath -like '\SoftLanding\*' })
    $found = $tasks | ForEach-Object { $_.TaskPath + $_.TaskName }
    $exact | Where-Object { $_ -notin $found } | ForEach-Object { "not on this build: $_" }
    $denied = @()
    foreach ($t in $tasks) {
        try { Disable-ScheduledTask -InputObject $t -ErrorAction Stop | Out-Null } catch { $denied += $t.TaskPath + $t.TaskName }
    }
    if ($denied) {
        # Tasks an administrator may not change are changed by SYSTEM, in a one-off task removed afterwards.
        $cmd = ($denied | ForEach-Object { "schtasks.exe /Change /TN `"$_`" /Disable" }) -join ' & '
        $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $cmd"
        Register-ScheduledTask -TaskName 'OrbitTasksOff' -Action $action -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
        Start-ScheduledTask -TaskName 'OrbitTasksOff'
        $until = (Get-Date).AddMinutes(2)
        while ((Get-ScheduledTask -TaskName 'OrbitTasksOff').State -eq 'Running' -and (Get-Date) -lt $until) { Start-Sleep -Seconds 1 }
        Unregister-ScheduledTask -TaskName 'OrbitTasksOff' -Confirm:$false
    }
    $left = @(Get-ScheduledTask | Where-Object { ($_.TaskPath + $_.TaskName) -in $found -and $_.State -ne 'Disabled' })
    if ($left) { throw "Still enabled: $(($left | ForEach-Object { $_.TaskPath + $_.TaskName }) -join ', ')." }
    # Passing here is not enough: in the 2026-12-19 bake this check passed, yet a guest restored from the image had
    # PcaPatchDbTask, RegisterDeviceAccountChange and RegisterUserDevice enabled. The capture reads this list,
    # disables again what is back on, and checks it just before its snapshot (bake.go's tasksOffScript).
    [IO.File]::WriteAllLines('C:\orbit\tasks-off.txt', [string[]]$found, (New-Object Text.UTF8Encoding $false))
    "$($found.Count) tasks disabled ($($denied.Count) through SYSTEM), listed in C:\orbit\tasks-off.txt."
}

Step 'background services off' {
    # 2026-12-15 (W9/W11): an ephemeral CI guest needs neither search indexing, nor prefetch, nor update delivery.
    # All three write and churn the disk from the moment a restored machine goes idle (the restore burst).
    # DoSvc refuses Set-Service Disabled without erroring (it stays Automatic): the registry value is the
    # supported override for it; the check at the end reads the effective state either way.
    foreach ($s in 'WSearch', 'SysMain') {
        Stop-Service $s -Force -ErrorAction SilentlyContinue
        Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue
    }
    Stop-Service DoSvc -Force -ErrorAction SilentlyContinue
    Set-Service DoSvc -StartupType Disabled -ErrorAction SilentlyContinue
    # DoSvc ignores Set-Service's Disabled startup (it stays Automatic; measured live 2026-12-15): the registry
    # Start value is what it reads. Recheck this in a restored guest of each new image — Windows can re-arm it.
    Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Services\DoSvc' Start 4 -Type DWord
    $stillOn = @()
    foreach ($s in 'WSearch', 'SysMain', 'DoSvc') {
        $st = (Get-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$s" -Name Start -ErrorAction SilentlyContinue).Start
        if ($st -ne 4) { $stillOn += "$s (Start=$st)" }
    }
    if ($stillOn) { throw "Services not disabled: $($stillOn -join ', ')." }
    'WSearch, SysMain and DoSvc disabled.'
}

Step 'NGEN queue drain' {
    # 2026-12-15: on a restored guest, NGEN's tasks fire on the clock jump and regenerate native images. They are
    # not the restore burst (run A of 35EzXwQ2TVuuHXSORmZcE had them off and the burst unchanged: the defrag pass
    # is it), but they are disabled above, so drain the queue here: what the installers queued is compiled once, at
    # bake. A single bad assembly must not fail the bake: log failures and verify what remains, don't throw on a
    # nonzero exit.
    $ngen = 'C:\Windows\Microsoft.NET\Framework\v4.0.30319\ngen.exe'
    $ngen64 = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\ngen.exe'
    foreach ($n in $ngen64, $ngen) {
        if (Test-Path $n) {
            "draining the queue with $n"
            $out = & $n executeQueuedItems 2>&1 | Out-String
            if ($LASTEXITCODE -ne 0) { "ngen executeQueuedItems exited $LASTEXITCODE; assemblies it could not compile:`n$out" }
            & $n queue status 2>&1 | Out-String
        }
    }
}

Step 'record' {
    $vs = & $vsQuery
    $msvc = Get-ChildItem (Join-Path $vs.installationPath 'VC\Tools\MSVC') | Sort-Object { [version]$_.Name } | Select-Object -Last 1
    $sdk = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\Include' | Sort-Object { [version]$_.Name } | Select-Object -Last 1
    $ubr = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').UBR
    $record = [ordered]@{
        profile      = $Profile
        windows      = "$($os.Caption) $($os.Version).$ubr"
        agentSha256  = (Get-FileHash -Algorithm SHA256 C:\orbit\orbit-win-agent.exe).Hash.ToLowerInvariant()
        installers   = $sums
        git          = (Native $git --version)
        go           = (Native $go version)
        node         = (Native $node --version)
        npm          = (Native 'C:\Program Files\nodejs\npm.cmd' --version)
        python       = (Native (& $python) --version)
        pwsh         = (Native $pwsh -NoProfile -Command '$PSVersionTable.PSVersion.ToString()')
        sevenZip     = (Get-Item $sevenZip).VersionInfo.ProductVersion
        vsBuildTools = $vs.installationVersion
        msvc         = $msvc.Name
        windowsSdk   = $sdk.Name
    }
    $json = $record | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText('C:\orbit\toolchain.json', $json, (New-Object Text.UTF8Encoding $false))
    $json
}

Step 'compaction' {
    Remove-Item -Recurse -Force "$env:TEMP\*", 'C:\Windows\Temp\*' -ErrorAction SilentlyContinue
    # Shrink C: to about 12 GiB free (D3's guest-disk cap), as far as its unmovable files allow, then trim what it gave
    # up: a partition over that space, formatted, which trims it, and removed.
    $part = Get-Partition -DriveLetter C
    $vol = Get-Volume -DriveLetter C
    $size = [math]::Ceiling(($vol.Size - $vol.SizeRemaining + 12GB) / 1MB) * 1MB
    $size = [math]::Max($size, (Get-PartitionSupportedSize -DriveLetter C).SizeMin)
    if ($size -lt $part.Size - 1GB) {
        Resize-Partition -DriveLetter C -Size $size
        $tail = New-Partition -DiskNumber $part.DiskNumber -UseMaximumSize
        Format-Volume -Partition $tail -FileSystem NTFS -Confirm:$false | Out-Null
        Remove-Partition -DiskNumber $part.DiskNumber -PartitionNumber $tail.PartitionNumber -Confirm:$false
    }
    # Return C:'s free space to the host. Without TRIM, write it as zeros, which QEMU turns into holes.
    try {
        Optimize-Volume -DriveLetter C -ReTrim
    } catch {
        "TRIM failed ($_); zeroing the free space"
        $sdelete = Join-Path $env:TEMP 'sdelete'
        Expand-Archive -LiteralPath (Join-Path $tools 'SDelete.zip') -DestinationPath $sdelete -Force
        $sig = Get-AuthenticodeSignature (Join-Path $sdelete 'sdelete64.exe')
        if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw 'SDelete is not signed by Microsoft.' }
        Native (Join-Path $sdelete 'sdelete64.exe') -accepteula -nobanner -z C:
        Remove-Item -Recurse -Force $sdelete
    }
    $vol = Get-Volume -DriveLetter C
    "C: is $([math]::Round($vol.Size / 1GB, 2)) GiB with $([math]::Round($vol.SizeRemaining / 1GB, 2)) GiB free."
}
