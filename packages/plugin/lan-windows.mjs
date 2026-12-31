import { isIPv4 } from 'node:net'
import { join } from 'node:path'

// Only numeric constants are substituted. Resolve the executable from the
// listening PID locally, including inside the elevated process. No .ps1 on disk.
const inspect = String.raw`
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$PSHOME\Modules"
$nic = @(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $ip)
if ($nic.Count -ne 1 -or $nic[0].PrefixLength -ne $prefix) { throw 'address' }
$connection = @(Get-NetConnectionProfile -InterfaceIndex $nic[0].InterfaceIndex)
if ($connection.Count -ne 1) { throw 'profile' }
$profile = switch ([string]$connection[0].NetworkCategory) {
  'Private' { 2 }
  'Public' { 4 }
  default { 1 }
}
if ($expected -and $expected -ne $profile) { throw 'changed' }
$listener = Get-NetTCPConnection -State Listen -LocalPort $port -OwningProcess $owner |
  Where-Object { $_.LocalAddress -in @('0.0.0.0','::',$ip) }
if (!$listener) { throw 'listener' }
$program = (Get-Process -Id $owner).Path
if (!$program) { throw 'process' }
$fw = New-Object -ComObject HNetCfg.FwPolicy2
function ConvertTo-AddressNumber($value) {
  $bytes = [Net.IPAddress]::Parse($value).GetAddressBytes()
  [array]::Reverse($bytes)
  return [long][BitConverter]::ToUInt32($bytes,0)
}
$first = ConvertTo-AddressNumber $cidr.Split('/')[0]
$last = $first + (1L -shl (32 - $prefix)) - 1
function Test-AddressScope($addresses,$low,$high,$block) {
  foreach ($entry in ([string]$addresses).Split(',')) {
    if ($entry -in @('*','LocalSubnet','LocalSubnet4')) { return $true }
    if ($entry -notmatch '^[0-9.]+([/-][0-9.]+)?$') { continue }
    $parts = $entry.Split('/-'.ToCharArray())
    $start = ConvertTo-AddressNumber $parts[0]
    $end = $start
    if ($entry.Contains('-')) { $end = ConvertTo-AddressNumber $parts[1] }
    if ($entry.Contains('/')) {
      $mask = if ($parts[1].Contains('.')) { ConvertTo-AddressNumber $parts[1] } else { 4294967296L - (1L -shl (32 - [int]$parts[1])) }
      $start = $start -band $mask
      $end = $start + 4294967295L - $mask
    }
    if ($block -and $start -le $high -and $end -ge $low) { return $true }
    if ($start -le $low -and $end -ge $high) { return $true }
  }
  return $false
}
function Check-Policy {
  if (!$fw.FirewallEnabled($profile)) { return 'off' }
  if ($fw.BlockAllInboundTraffic($profile)) { return 'blocked' }
  $allowed = $fw.DefaultInboundAction($profile) -eq 1
  $localIp = ConvertTo-AddressNumber $ip
  foreach ($rule in $fw.Rules) {
    if (!$rule.Enabled -or $rule.Direction -ne 1 -or !($rule.Profiles -band $profile) -or
        $rule.Protocol -notin @(6,256) -or $rule.ServiceName -or $rule.LocalAppPackageId -or
        ($rule.Interfaces -and $nic[0].InterfaceAlias -notin $rule.Interfaces) -or
        ($rule.ApplicationName -and [Environment]::ExpandEnvironmentVariables($rule.ApplicationName) -ne $program)) { continue }
    $ports = [string]$rule.LocalPorts
    if ($ports -and $ports -ne '*' -and !($ports.Split(',') | Where-Object {
      $_ -eq "$port" -or ($_ -match '^(\d+)-(\d+)$' -and $port -ge [int]$Matches[1] -and $port -le [int]$Matches[2])
    })) { continue }
    if (!(Test-AddressScope $rule.LocalAddresses $localIp $localIp $false)) { continue }
    if (!(Test-AddressScope $rule.RemoteAddresses $first $last ($rule.Action -eq 0))) { continue }
    if ($rule.Action -eq 0) { return 'conflict' }
    if ($rule.Action -eq 1) { $allowed = $true }
  }
  if ($allowed) { return 'allowed' }
  if ($profile -eq 1 -or $fw.LocalPolicyModifyState -ne 0) { return 'managed' }
  return 'missing'
}
$status = Check-Policy
`
const add = String.raw`
if ($status -ne 'missing') { exit 2 }
$category = [string]$connection[0].NetworkCategory
$name = "DSH Remote TCP $port ($ip, $cidr, $category)"
New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Enabled True -Protocol TCP -LocalPort $port -LocalAddress $ip -RemoteAddress $cidr -Profile $category -Program $program -ErrorAction Stop | Out-Null
`

const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']
function script({ ip, cidr, port, pid }, expected = 0) {
  const [network, bits] = cidr.split('/')
  if (!isIPv4(ip) || !isIPv4(network) || !/^(1[6-9]|2\d|30)$/.test(bits) ||
      !Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(pid) || pid < 2 ||
      ![0, 2, 4].includes(expected)) throw Error('Invalid firewall target')
  return "$ip='" + ip + "'; $cidr='" + network + '/' + bits +
    "'; $prefix=" + bits + '; $port=' + port + '; $owner=' + pid + '; $expected=' + expected + '\n' + inspect +
    (expected ? add : 'Write-Output "$profile $status"')
}

async function query(target, run) {
  const { code, out } = await run(ps, [...args, script(target)])
  const match = !code && /^([124]) (off|blocked|managed|conflict|allowed|missing)$/.exec(out)
  if (!match) return { engine: 'Windows', status: 'unknown' }
  return { engine: 'Windows', profile: { 1: 'Domain', 2: 'Private', 4: 'Public' }[match[1]], status: match[2] }
}

export async function windowsFirewall(target, run, saved) {
  const before = await query(target, run)
  if (!saved) return before
  if (before.status !== 'missing' || before.profile !== saved.result.profile ||
      !['Private', 'Public'].includes(before.profile)) return { status: 'changed' }
  const encoded = Buffer.from(script(target, before.profile === 'Private' ? 2 : 4), 'utf16le').toString('base64')
  const command = "$ErrorActionPreference='Stop'; try { $p=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe')" +
    " -ArgumentList '-NoLogo -NoProfile -NonInteractive -EncodedCommand " + encoded +
    "' -WorkingDirectory $PSHOME -WindowStyle Hidden -Verb RunAs -PassThru -Wait; exit $p.ExitCode }" +
    " catch { if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.InnerException.NativeErrorCode -eq 1223) { exit 126 }; exit 1 }"
  const { code } = await run(ps, [...args, command], 90000)
  if (code === 126) return { ...before, status: 'cancelled' }
  const after = await query(target, run)
  if (after.status === 'allowed' && after.profile === before.profile) return { ...after, applied: code === 0 }
  return { ...after, status: code === 'timeout' || !code ? 'unverified' : 'failed' }
}
