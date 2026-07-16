[CmdletBinding()]
param(
  [ValidateRange(1, 65535)]
  [int]$Port = 3000,

  [string]$OutputPath = (Join-Path (Split-Path -Parent $PSScriptRoot) 'network-check-report.txt'),

  [switch]$OpenReport
)

$ErrorActionPreference = 'Stop'
$reportLines = New-Object 'System.Collections.Generic.List[string]'

function Add-ReportLine {
  param([AllowEmptyString()][string]$Text = '')
  [void]$reportLines.Add($Text)
}

function Get-FirewallProfileName {
  param([string]$NetworkCategory)
  switch ($NetworkCategory) {
    'DomainAuthenticated' { return 'Domain' }
    'Private' { return 'Private' }
    'Public' { return 'Public' }
    default { return $NetworkCategory }
  }
}

function Test-QuickTcpPort {
  param(
    [string]$Address,
    [int]$TargetPort,
    [int]$TimeoutMs = 1500
  )

  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $asyncResult = $client.BeginConnect($Address, $TargetPort, $null, $null)
    if (-not $asyncResult.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
      return $false
    }
    $client.EndConnect($asyncResult)
    return $true
  } catch {
    return $false
  } finally {
    $client.Close()
  }
}

try {
  $timestamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz'
  Add-ReportLine 'QuLISTA Network Check'
  Add-ReportLine "Generated: $timestamp"
  Add-ReportLine "Port: $Port"
  Add-ReportLine 'Mode: READ-ONLY (no network or firewall settings are changed)'
  Add-ReportLine

  $connectionProfiles = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue)
  $configurations = @(Get-NetIPConfiguration -ErrorAction SilentlyContinue | Where-Object {
    $_.NetAdapter.Status -eq 'Up' -and $_.IPv4Address
  })

  $adapters = foreach ($configuration in $configurations) {
    $ipv4 = @($configuration.IPv4Address | Where-Object {
      $_.IPAddress -and $_.IPAddress -notlike '169.254.*'
    } | Select-Object -First 1)
    if (-not $ipv4) { continue }

    $profile = $connectionProfiles | Where-Object {
      $_.InterfaceIndex -eq $configuration.InterfaceIndex
    } | Select-Object -First 1
    $alias = [string]$configuration.InterfaceAlias
    $isVirtual = $alias -match '(?i)vEthernet|WSL|Hyper-V|Virtual|VMware|VirtualBox|Docker|Tailscale|ZeroTier|Loopback|Bluetooth'
    $score = 0
    if ($configuration.IPv4DefaultGateway) { $score += 100 }
    if (-not $isVirtual) { $score += 50 }
    if ($alias -match '(?i)Wi-?Fi|WLAN|Wireless|Ethernet') { $score += 20 }
    if ($ipv4[0].IPAddress -like '192.168.*') { $score += 10 }

    [PSCustomObject]@{
      Alias = $alias
      Index = $configuration.InterfaceIndex
      IPv4 = [string]$ipv4[0].IPAddress
      Prefix = [int]$ipv4[0].PrefixLength
      Gateway = [string]($configuration.IPv4DefaultGateway.NextHop | Select-Object -First 1)
      Category = if ($profile) { [string]$profile.NetworkCategory } else { 'Unknown' }
      Profile = if ($profile) { Get-FirewallProfileName ([string]$profile.NetworkCategory) } else { 'Unknown' }
      IsVirtual = $isVirtual
      Score = $score
    }
  }

  $primaryAdapter = $adapters | Sort-Object Score -Descending | Select-Object -First 1

  Add-ReportLine '=== ACTIVE IPV4 ADAPTERS ==='
  if (-not $adapters) {
    Add-ReportLine 'FAIL: No active IPv4 adapter was found.'
  } else {
    foreach ($adapter in ($adapters | Sort-Object Score -Descending)) {
      $kind = if ($adapter.IsVirtual) { 'virtual' } else { 'physical/normal' }
      Add-ReportLine ("- {0}: {1}/{2}; gateway={3}; category={4}; {5}" -f `
        $adapter.Alias, $adapter.IPv4, $adapter.Prefix, $adapter.Gateway, $adapter.Category, $kind)
    }
  }
  Add-ReportLine

  Add-ReportLine '=== RECOMMENDED URL ==='
  if ($primaryAdapter) {
    Add-ReportLine "http://$($primaryAdapter.IPv4):$Port"
    Add-ReportLine "Active profile: $($primaryAdapter.Profile)"
    if ($primaryAdapter.IsVirtual) {
      Add-ReportLine 'WARNING: The selected adapter is virtual. Use the IPv4 of the physical Wi-Fi/Ethernet adapter instead.'
    }
  } else {
    Add-ReportLine 'UNAVAILABLE'
  }
  Add-ReportLine

  $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
  $networkListener = $listeners | Where-Object { $_.LocalAddress -eq '0.0.0.0' -or $_.LocalAddress -eq '::' } | Select-Object -First 1
  $localOnlyListener = $listeners | Where-Object { $_.LocalAddress -eq '127.0.0.1' -or $_.LocalAddress -eq '::1' } | Select-Object -First 1

  Add-ReportLine '=== SERVER LISTENER ==='
  if (-not $listeners) {
    Add-ReportLine "FAIL: Nothing is listening on TCP port $Port. Start QuLISTA first."
  } else {
    foreach ($listener in $listeners) {
      $processPath = 'unknown'
      try {
        $processPath = (Get-Process -Id $listener.OwningProcess -ErrorAction Stop).Path
      } catch {}
      Add-ReportLine ("- address={0}; port={1}; pid={2}; program={3}" -f `
        $listener.LocalAddress, $listener.LocalPort, $listener.OwningProcess, $processPath)
    }
    if ($networkListener) {
      Add-ReportLine 'PASS: QuLISTA is listening in network mode.'
    } elseif ($localOnlyListener) {
      Add-ReportLine 'FAIL: QuLISTA is local-only. Start START.bat, not START-LOCAL.bat.'
    } else {
      Add-ReportLine 'WARNING: The listener is bound to a specific address; verify that it matches the active adapter.'
    }
  }
  Add-ReportLine

  Add-ReportLine '=== LOCAL TCP PROBE ==='
  $loopbackReachable = Test-QuickTcpPort -Address '127.0.0.1' -TargetPort $Port
  Add-ReportLine "127.0.0.1:$Port reachable = $loopbackReachable"
  if ($primaryAdapter) {
    $lanReachable = Test-QuickTcpPort -Address $primaryAdapter.IPv4 -TargetPort $Port
    Add-ReportLine "$($primaryAdapter.IPv4):$Port reachable from this PC = $lanReachable"
  }
  Add-ReportLine

  Add-ReportLine '=== FIREWALL ==='
  $firewallProfiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction SilentlyContinue)
  if ($primaryAdapter) {
    $activeFirewallProfile = $firewallProfiles | Where-Object {
      $_.Name -eq $primaryAdapter.Profile
    } | Select-Object -First 1
    if ($activeFirewallProfile) {
      Add-ReportLine ("Windows Firewall profile {0}: enabled={1}; inbound={2}; localRules={3}" -f `
        $activeFirewallProfile.Name,
        $activeFirewallProfile.Enabled,
        $activeFirewallProfile.DefaultInboundAction,
        $activeFirewallProfile.AllowLocalFirewallRules)
    } else {
      Add-ReportLine "Windows Firewall profile $($primaryAdapter.Profile): not available"
    }
  }

  $portFilters = @(Get-NetFirewallPortFilter -PolicyStore ActiveStore -ErrorAction SilentlyContinue | Where-Object {
    $_.Protocol -eq 'TCP' -and $_.LocalPort -eq [string]$Port
  })
  $matchingRules = @($portFilters | Get-NetFirewallRule -ErrorAction SilentlyContinue | Sort-Object DisplayName -Unique)
  if (-not $matchingRules) {
    Add-ReportLine "WARNING: No active Windows Firewall rule was found specifically for TCP $Port."
  } else {
    foreach ($rule in $matchingRules) {
      Add-ReportLine ("- rule={0}; enabled={1}; action={2}; profiles={3}; status={4}" -f `
        $rule.DisplayName, $rule.Enabled, $rule.Action, $rule.Profile, $rule.PrimaryStatus)
    }
  }

  $thirdPartyFirewalls = @(Get-CimInstance -Namespace root\SecurityCenter2 -ClassName FirewallProduct -ErrorAction SilentlyContinue)
  if ($thirdPartyFirewalls) {
    Add-ReportLine ('Third-party firewall products: ' + (($thirdPartyFirewalls.displayName | Sort-Object -Unique) -join ', '))
  } else {
    Add-ReportLine 'Third-party firewall products: none registered'
  }
  Add-ReportLine

  Add-ReportLine '=== REMOTE COMPUTER TEST ==='
  if ($primaryAdapter) {
    Add-ReportLine 'Run this on the other Windows computer connected to the same approved network:'
    Add-ReportLine "Test-NetConnection $($primaryAdapter.IPv4) -Port $Port"
    Add-ReportLine "Then open: http://$($primaryAdapter.IPv4):$Port"
    Add-ReportLine 'If TcpTestSucceeded is False at work but works at home, the work VLAN, proxy, endpoint policy, or client isolation is blocking peer traffic. Contact IT; do not create a tunnel to bypass policy.'
  } else {
    Add-ReportLine 'Connect this computer to the network and run the utility again.'
  }
  Add-ReportLine

  Add-ReportLine '=== SUMMARY ==='
  if (-not $primaryAdapter) {
    Add-ReportLine 'FAIL: No usable LAN address.'
  } elseif (-not $listeners) {
    Add-ReportLine 'FAIL: QuLISTA is not running.'
  } elseif (-not $networkListener) {
    Add-ReportLine 'FAIL: QuLISTA is not listening for network clients.'
  } else {
    Add-ReportLine 'PASS: QuLISTA is configured to accept network connections on this computer.'
    if ($primaryAdapter.Profile -eq 'Public') {
      Add-ReportLine 'WARNING: The active network is Public. Do not open inbound access without administrator/IT approval.'
    } elseif ($primaryAdapter.Profile -eq 'Domain') {
      Add-ReportLine 'INFO: This is a domain network. Corporate policy may override local firewall rules.'
    }
  }

  $report = $reportLines -join [Environment]::NewLine
  $fullOutputPath = [System.IO.Path]::GetFullPath($OutputPath)
  $outputDirectory = [System.IO.Path]::GetDirectoryName($fullOutputPath)
  if (-not [string]::IsNullOrWhiteSpace($outputDirectory)) {
    [System.IO.Directory]::CreateDirectory($outputDirectory) | Out-Null
  }
  $utf8WithBom = New-Object System.Text.UTF8Encoding($true)
  [System.IO.File]::WriteAllText($fullOutputPath, $report + [Environment]::NewLine, $utf8WithBom)
  [System.Console]::Out.WriteLine($report)
  [System.Console]::Out.WriteLine('')
  [System.Console]::Out.WriteLine("Report saved: $fullOutputPath")

  if ($OpenReport) {
    Start-Process -FilePath 'notepad.exe' -ArgumentList @($fullOutputPath)
  }
  exit 0
} catch {
  [System.Console]::Error.WriteLine("QuLISTA network check failed: $($_.Exception.Message)")
  exit 1
}
