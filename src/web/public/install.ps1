# Install the Orbit runner on Windows and register this machine:
#   irm https://orbitd.io/install.ps1 | iex
# Extra arguments go to `orbit register`:
#   & ([scriptblock]::Create((irm https://orbitd.io/install.ps1))) --labels sg --max-concurrent 2
# Set $env:ORBIT_NO_REGISTER = '1' to install without registering.
#
# The Windows counterpart of install.sh. For the account that runs it, with no admin rights, it installs
# orbit.exe and orbit-launcher.exe (the program the runner's logon task starts it through) to
# %LOCALAPPDATA%\orbit\bin, where the runner can replace itself when it updates, after checking each
# download against the sha256 <origin>/dl/version.json names for it. It adds that directory to the
# account's PATH and to this session's, checks for Git for Windows (agents need git and its bash) and
# offers to install it with winget, then hands off to `orbit register`.
#
# Runs in Windows PowerShell 5.1 and PowerShell 7. Keep this file ASCII: Windows PowerShell decodes a
# download whose charset it does not know as Latin-1.
#
# The Windows binaries are not code-signed yet. When Smart App Control, an application control policy or
# Microsoft Defender stops one, this says which and stops, rather than failing without a word.

& {
  $ErrorActionPreference = 'Stop'
  # Windows PowerShell's progress bar makes Invoke-WebRequest many times slower.
  $ProgressPreference = 'SilentlyContinue'
  $registerArgs = @($args)

  $base = 'https://orbitd.io'
  if ($env:ORBIT_BASE_URL) { $base = $env:ORBIT_BASE_URL }
  $base = $base.TrimEnd('/')

  function Stop-Install([string]$message) {
    throw (New-Object System.InvalidOperationException $message)
  }

  # The machine's own processor, not this process's: x64 PowerShell runs emulated on an Arm PC, and then
  # reports AMD64 in its environment. The registry holds the native value, readable without admin.
  function Get-OrbitArch {
    $native = $null
    try {
      $native = (Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment' -Name PROCESSOR_ARCHITECTURE -ErrorAction SilentlyContinue).PROCESSOR_ARCHITECTURE
    } catch { }
    if (-not $native) { $native = $env:PROCESSOR_ARCHITEW6432 }
    if (-not $native) { $native = $env:PROCESSOR_ARCHITECTURE }
    if ($native -ieq 'AMD64') { return 'x64' }
    if ($native -ieq 'ARM64') { return 'arm64' }
    Stop-Install "Orbit has no Windows runner for this processor ($native)."
  }

  function Get-Sha256([string]$path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($path)
    try {
      return -join ($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') })
    } finally {
      $stream.Dispose()
      $sha.Dispose()
    }
  }

  # The Win32 error code inside an exception, or 0. A blocked program surfaces as one, wrapped once or
  # twice by PowerShell.
  function Get-NativeError($exception) {
    for ($e = $exception; $e; $e = $e.InnerException) {
      if ($e -is [System.ComponentModel.Win32Exception]) { return $e.NativeErrorCode }
      if ($e -is [System.IO.IOException] -and ($e.HResult -band 0xFFFF0000) -eq 0x80070000) { return $e.HResult -band 0xFFFF }
    }
    return 0
  }

  # Smart App Control's state: 0 off, 1 on, 2 evaluation (it watches, then turns itself on or off).
  function Get-SmartAppControlState {
    try {
      return [int](Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -Name VerifiedAndReputablePolicyState -ErrorAction SilentlyContinue).VerifiedAndReputablePolicyState
    } catch {
      return 0
    }
  }

  # A plain-English reason for a program Windows would not let run, from the error it gave.
  function Get-BlockedReason([string]$name, [int]$code, [string]$detail) {
    $unsigned = "Orbit's Windows runner is not code-signed yet."
    if ($code -ge 4550 -and $code -le 4590) {
      if ((Get-SmartAppControlState) -ne 0) {
        return "Windows blocked $name. Smart App Control is on, and it stops programs that are not code-signed. $unsigned " +
          "The download matched the sha256 the server published, so it is the file Orbit built. Orbit cannot run on this PC " +
          "while Smart App Control is on. If you choose to turn it off, it is in Windows Security > App & browser control > " +
          "Smart App Control settings; then run this command again."
      }
      return "Windows blocked ${name}: an application control policy on this PC does not allow it. $unsigned " +
        "Ask whoever manages this PC to allow it, then run this command again."
    }
    if ($code -eq 225 -or $code -eq 226) {
      return "Microsoft Defender stopped $name and quarantined or removed it. $unsigned " +
        "The download matched the sha256 the server published, so it is the file Orbit built. " +
        "See Windows Security > Virus & threat protection > Protection history; if you allow it there, run this command again."
    }
    if ($code -eq 1260) {
      return "Windows blocked ${name}: a group policy on this PC (AppLocker or Software Restriction Policies) does not allow it. " +
        "Ask whoever manages this PC to allow it, then run this command again."
    }
    if ($code -eq 2 -or $code -eq 3) {
      return "$name disappeared right after it was written. Antivirus software, Microsoft Defender included, " +
        "removes a program it has flagged. $unsigned Check its history, then run this command again."
    }
    return "Windows could not start ${name}: $detail"
  }

  # Writes the program a .gz holds to $to with .NET's GZipStream.
  function Expand-OrbitGzip([string]$from, [string]$to, [string]$name) {
    $in = [System.IO.File]::OpenRead($from)
    try {
      $gzip = New-Object System.IO.Compression.GZipStream($in, [System.IO.Compression.CompressionMode]::Decompress)
      try {
        $out = [System.IO.File]::Create($to)
        try { $gzip.CopyTo($out) } finally { $out.Dispose() }
      } finally {
        $gzip.Dispose()
      }
    } catch {
      $code = Get-NativeError $_.Exception
      if ($code) { Stop-Install (Get-BlockedReason $name $code $_.Exception.Message) }
      throw
    } finally {
      $in.Dispose()
    }
    # Defender can remove a file it flags a moment after it is written.
    Start-Sleep -Milliseconds 300
    if (-not (Test-Path -LiteralPath $to)) { Stop-Install (Get-BlockedReason $name 2 '') }
  }

  # Runs a program once and returns its exit code and output, or stops the install with why Windows
  # would not run it.
  function Invoke-OrbitProbe([string]$path, [string]$name, [string]$arguments) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $path
    $info.Arguments = $arguments
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    try {
      $process = [System.Diagnostics.Process]::Start($info)
    } catch {
      Stop-Install (Get-BlockedReason $name (Get-NativeError $_.Exception) $_.Exception.Message)
    }
    $output = $process.StandardOutput.ReadToEnd()
    [void]$process.StandardError.ReadToEnd()
    $process.WaitForExit()
    return @{ Code = $process.ExitCode; Output = $output.Trim() }
  }

  # Puts $staged at $target. A running orbit.exe or launcher cannot be overwritten or deleted, but it can
  # be renamed: the old file is moved aside as <name>.old-<n>.exe, as the runner's self-update does, and
  # removed now unless it runs, else at a later install or runner start. A scanner holding a new file
  # makes the move fail for a moment; it is tried again.
  function Install-OrbitFile([string]$staged, [string]$target) {
    $dir = Split-Path -Parent $target
    $stem = [System.IO.Path]::GetFileNameWithoutExtension($target)
    $aside = $null
    for ($try = 1; ; $try++) {
      try {
        if (Test-Path -LiteralPath $target) {
          $aside = Join-Path $dir ('{0}.old-{1}.exe' -f $stem, [DateTime]::UtcNow.Ticks)
          Move-Item -LiteralPath $target -Destination $aside
        }
        Move-Item -LiteralPath $staged -Destination $target
        if ($aside) { Remove-Item -LiteralPath $aside -Force -ErrorAction SilentlyContinue }
        return
      } catch {
        if ($try -ge 10) {
          # The old file goes back, so a failed install leaves what was there.
          if ($aside -and (Test-Path -LiteralPath $aside) -and -not (Test-Path -LiteralPath $target)) {
            Move-Item -LiteralPath $aside -Destination $target -ErrorAction SilentlyContinue
          }
          Stop-Install "Could not put $(Split-Path -Leaf $target) in place in ${dir}: $($_.Exception.Message)"
        }
        Start-Sleep -Milliseconds 500
      }
    }
  }

  # Adds $dir to the account's PATH in the registry (HKCU\Environment), keeping the value's %VARIABLES%
  # unexpanded, and tells open programs the environment changed so a new terminal sees it.
  function Add-OrbitUserPath([string]$dir) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
      $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      $entries = @($raw -split ';' | Where-Object { $_ })
      foreach ($entry in $entries) {
        if ([Environment]::ExpandEnvironmentVariables($entry).TrimEnd('\') -ieq $dir.TrimEnd('\')) { return $false }
      }
      $key.SetValue('Path', (($entries + $dir) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
    } finally {
      $key.Dispose()
    }
    try {
      if (-not ('OrbitInstall.Environment' -as [type])) {
        Add-Type -Namespace OrbitInstall -Name Environment -MemberDefinition @'
[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
'@
      }
      $result = [UIntPtr]::Zero
      # HWND_BROADCAST, WM_SETTINGCHANGE, SMTO_ABORTIFHUNG
      [void][OrbitInstall.Environment]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
    } catch { }
    return $true
  }

  # Git for Windows' install directory, found as the runner finds it (login_path_windows.go
  # gitForWindowsDir), or $null.
  function Find-GitForWindows {
    $candidates = @()
    foreach ($root in 'HKLM:\SOFTWARE\GitForWindows', 'HKCU:\SOFTWARE\GitForWindows') {
      try {
        $dir = (Get-ItemProperty -LiteralPath $root -Name InstallPath -ErrorAction SilentlyContinue).InstallPath
        if ($dir) { $candidates += $dir }
      } catch { }
    }
    if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Git') }
    if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Git') }
    foreach ($dir in $candidates) {
      if (Test-Path -LiteralPath (Join-Path $dir 'cmd\git.exe') -PathType Leaf) { return $dir }
    }
    return $null
  }

  $interactive = [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
  $register = -not $env:ORBIT_NO_REGISTER

  try {
    # PowerShell 7 offers TLS 1.2 already; Windows PowerShell may not.
    if ($PSVersionTable.PSVersion.Major -lt 6) {
      [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    }
    if (-not $env:LOCALAPPDATA) { Stop-Install 'LOCALAPPDATA is not set, so there is no folder of this account to install to.' }
    $arch = Get-OrbitArch
    $binDir = Join-Path $env:LOCALAPPDATA 'orbit\bin'

    # The plan comes before anything changes on the machine, as install.sh gives it.
    if ($register -and $interactive) {
      Write-Host ''
      Write-Host 'Orbit runner setup'
      Write-Host '  Installs Orbit, adds this machine to your account, keeps it running'
      Write-Host '  in the background, and automatically installs an engine when work'
      Write-Host '  needs one.'
      Write-Host ''
    }

    $manifestUrl = "$base/dl/version.json"
    try {
      $manifest = Invoke-RestMethod -Uri $manifestUrl -UseBasicParsing
    } catch {
      Stop-Install "Could not read $manifestUrl ($($_.Exception.Message))."
    }
    $files = @(
      @{ Key = "windows-$arch"; Name = 'orbit.exe' },
      @{ Key = "launcher-windows-$arch"; Name = 'orbit-launcher.exe' }
    )
    foreach ($file in $files) {
      $asset = $null
      if ($manifest.assets) { $asset = $manifest.assets.($file.Key) }
      if (-not $asset -or -not $asset.file -or "$($asset.sha256)" -notmatch '^[0-9a-fA-F]{64}$') {
        Stop-Install "$manifestUrl publishes no Windows runner for $arch with a sha256 to check it against, so nothing was installed. The server may predate Windows support."
      }
      $file.File = $asset.file
      $file.Sha256 = $asset.sha256.ToLowerInvariant()
    }

    Write-Host "Downloading Orbit $($manifest.version) for windows-$arch..."
    $stage = Join-Path ([System.IO.Path]::GetTempPath()) ('orbit-install-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $stage | Out-Null
    try {
      foreach ($file in $files) {
        $url = "$base/dl/$($file.File)"
        $gz = Join-Path $stage $file.File
        try {
          Invoke-WebRequest -Uri $url -OutFile $gz -UseBasicParsing
        } catch {
          # Defender can refuse the download itself as it is written.
          $code = Get-NativeError $_.Exception
          if ($code -eq 225 -or $code -eq 226) { Stop-Install (Get-BlockedReason $file.Name $code '') }
          Stop-Install "Download failed ($url): $($_.Exception.Message)"
        }
        # The digest is of the .gz as served, checked before anything is unpacked.
        $actual = Get-Sha256 $gz
        if ($actual -ne $file.Sha256) {
          Stop-Install "$($file.File) failed verification: its sha256 is $actual, but version.json lists $($file.Sha256). Nothing was installed. Try again in a moment."
        }
        Write-Host "  $($file.File): sha256 $actual matches version.json"
        $file.Gz = $gz
      }

      New-Item -ItemType Directory -Path $binDir -Force | Out-Null
      # Copies earlier installs and self-updates moved aside, removed now unless one still runs.
      Get-ChildItem -LiteralPath $binDir -Filter '*.old-*.exe' -ErrorAction SilentlyContinue |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }

      # Each program is unpacked beside where it goes and run once there, so a program Windows will not
      # run is reported before it replaces anything.
      $version = $null
      foreach ($file in $files) {
        $staged = Join-Path $binDir ('{0}.install-{1}.exe' -f [System.IO.Path]::GetFileNameWithoutExtension($file.Name), [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
          Expand-OrbitGzip $file.Gz $staged $file.Name
          if ($file.Name -eq 'orbit.exe') {
            $probe = Invoke-OrbitProbe $staged $file.Name 'version'
            if ($probe.Code -ne 0) { Stop-Install "orbit.exe version exited with code $($probe.Code): $($probe.Output)" }
            $version = $probe.Output
          } else {
            # Run with no arguments, the launcher exits at once with its usage code (120), and shows nothing.
            [void](Invoke-OrbitProbe $staged $file.Name '')
          }
          Install-OrbitFile $staged (Join-Path $binDir $file.Name)
        } finally {
          if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
        }
      }
    } finally {
      Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }

    $exe = Join-Path $binDir 'orbit.exe'
    $added = Add-OrbitUserPath $binDir
    if (-not (($env:Path -split ';') | Where-Object { $_.TrimEnd('\') -ieq $binDir })) { $env:Path = "$binDir;$env:Path" }

    Write-Host ''
    Write-Host "Orbit $version installed to $exe"
    Write-Host "  with orbit-launcher.exe beside it, which starts the runner in the background."
    if ($added) {
      Write-Host "  Added $binDir to your PATH: this window and new terminals find orbit there."
    } else {
      Write-Host "  $binDir is on your PATH: new terminals find orbit there."
    }

    # Git for Windows: the runner runs agents' git and bash from it.
    if (-not (Find-GitForWindows)) {
      Write-Host ''
      Write-Host 'Orbit needs Git for Windows: agents run git and Git Bash on this machine, and it is not installed.'
      $winget = Get-Command winget -ErrorAction SilentlyContinue
      if ($winget -and $interactive) {
        $answer = Read-Host 'Install it now with winget (winget install Git.Git)? [Y/n]'
        if ($answer -notmatch '^\s*[nN]') {
          # A per-user install needs no admin; when winget offers only the machine-wide one, Windows asks.
          & winget install --id Git.Git --exact --source winget --scope user --accept-package-agreements --accept-source-agreements
          if ($LASTEXITCODE -ne 0) {
            & winget install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements
          }
          $env:Path = (@($binDir, [Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User')) | Where-Object { $_ }) -join ';'
        }
      } elseif ($winget) {
        Write-Host '  Install it with:  winget install Git.Git'
      } else {
        Write-Host '  Install it from https://git-scm.com/download/win'
      }
      if (Find-GitForWindows) {
        Write-Host 'Git for Windows is installed.'
      } else {
        Write-Host 'Git for Windows is still missing. Orbit installs and registers without it, but sessions need it: install it, then run orbit doctor.' -ForegroundColor Yellow
      }
    }

    if (-not $register) {
      Write-Host ''
      Write-Host 'Next:  orbit register'
      return
    }
    # Hand straight off to `orbit register`, so install and connect are one command. ORBIT_INSTALL_PLAN
    # tells it the plan was already shown.
    $env:ORBIT_INSTALL_PLAN = '1'
    try {
      & $exe register @registerArgs
    } finally {
      Remove-Item Env:ORBIT_INSTALL_PLAN -ErrorAction SilentlyContinue
    }
  } catch {
    Write-Host ''
    Write-Host "orbit: $($_.Exception.Message)" -ForegroundColor Red
    $global:LASTEXITCODE = 1
  }
} @args
