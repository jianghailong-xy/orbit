# The first logon's setup (autounattend's FirstLogonCommands, elevated, as the autologon user "orbit"): the virtio
# guest tools, the agent as a logon task with highest privileges in this desktop session, permanent autologon, a quiet
# desktop, and Windows Update off. It ends by starting the agent; the bake then provisions the rest through it
# (orbit-provision.ps1).
param([Parameter(Mandatory)][ValidateSet('win2025-dev', 'win11-dev')][string]$Profile)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force C:\orbit, C:\work | Out-Null
Start-Transcript -Path C:\orbit\setup.log -Append | Out-Null
$cfg = $PSScriptRoot
$vio = Get-PSDrive -PSProvider FileSystem | Where-Object { Test-Path (Join-Path $_.Root 'virtio-win-gt-x64.msi') } |
    Select-Object -First 1
if (-not $vio) { throw 'No drive carries the virtio-win guest tools.' }

# The virtio drivers Setup did not need (balloon, pvpanic, input, display) and their services.
$p = Start-Process msiexec.exe -Wait -PassThru -ArgumentList '/i', (Join-Path $vio.Root 'virtio-win-gt-x64.msi'),
    '/qn', '/norestart', '/l*v', 'C:\orbit\virtio-win-gt.log'
if ($p.ExitCode -notin 0, 3010) { throw "The virtio-win guest tools failed with $($p.ExitCode)." }

# The agent, started at every logon of orbit in its desktop session, with the profile it was baked as.
Copy-Item (Join-Path $cfg 'orbit-win-agent.exe') C:\orbit\orbit-win-agent.exe -Force
$action = New-ScheduledTaskAction -Execute 'C:\orbit\orbit-win-agent.exe' -Argument "--profile $Profile"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User 'orbit'
$principal = New-ScheduledTaskPrincipal -UserId 'orbit' -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'OrbitAgent' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

# Autologon for good: without a count, Winlogon never turns it off.
$winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Set-ItemProperty $winlogon AutoAdminLogon '1'
Set-ItemProperty $winlogon DefaultUserName 'orbit'
Remove-ItemProperty $winlogon AutoLogonCount -ErrorAction SilentlyContinue

# A quiet desktop: no lock screen, screensaver, sleep, hibernation (and so no fast startup), Server Manager at logon,
# shutdown tracker or Edge first-run pages.
New-Item -Force 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization' | Out-Null
Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization' NoLockScreen 1 -Type DWord
New-Item -Force 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Reliability' | Out-Null
Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Reliability' ShutdownReasonOn 0 -Type DWord
Set-ItemProperty 'HKCU:\Control Panel\Desktop' ScreenSaveActive '0'
powercfg /change monitor-timeout-ac 0
powercfg /change standby-timeout-ac 0
powercfg /hibernate off
Get-ScheduledTask -TaskName ServerManager -ErrorAction SilentlyContinue | Disable-ScheduledTask | Out-Null
New-Item -Force 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' | Out-Null
Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' HideFirstRunExperience 1 -Type DWord

# Windows Update off: the images are rebuilt instead.
foreach ($s in 'wuauserv', 'UsoSvc') {
    Stop-Service $s -Force -ErrorAction SilentlyContinue
    Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue
}
New-Item -Force 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' | Out-Null
Set-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' NoAutoUpdate 1 -Type DWord

# Defender: no scheduled scans, and none of the build trees and caches (§2).
$local = 'C:\Users\orbit\AppData\Local'
Add-MpPreference -ExclusionPath 'C:\work', "$local\go-build", 'C:\Users\orbit\go', "$local\npm-cache",
    'C:\Users\orbit\AppData\Roaming\npm-cache', "$local\Temp", 'C:\Windows\Temp'
Set-MpPreference -ScanScheduleDay 8 -DisableCatchupFullScan $true -DisableCatchupQuickScan $true

# IPv4 only, as the outer Pod is, on a private network profile.
Get-NetAdapterBinding -ComponentID ms_tcpip6 | Disable-NetAdapterBinding -ComponentID ms_tcpip6
Get-NetConnectionProfile | Set-NetConnectionProfile -NetworkCategory Private

Start-ScheduledTask -TaskName 'OrbitAgent'
'The agent is started.'
Stop-Transcript | Out-Null
