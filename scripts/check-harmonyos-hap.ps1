[CmdletBinding()]
param(
  [Parameter(Mandatory)]
  [string]$Hap,
  [Parameter(Mandatory)]
  [string]$DevEcoHome,
  [string]$PreviousHap,
  [string]$ExpectedBundleName = 'com.dshremote.app',
  [switch]$AllowUnsigned
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$java = Join-Path $DevEcoHome 'jbr/bin/java.exe'
$signer = Join-Path $DevEcoHome 'sdk/default/openharmony/toolchains/lib/hap-sign-tool.jar'
if (!(Test-Path -LiteralPath $java -PathType Leaf) -or !(Test-Path -LiteralPath $signer -PathType Leaf)) {
  throw '无法找到 DevEco Studio 自带的 Java 或 HAP 签名工具。'
}

function Read-HapManifest([string]$File) {
  $package = [System.IO.Compression.ZipFile]::OpenRead($File)
  try {
    $entries = @($package.Entries | Where-Object FullName -CEQ 'module.json')
    if ($entries.Count -ne 1 -or $entries[0].Length -gt 512KB) {
      throw 'HAP 中缺少唯一、可读取的 module.json。'
    }
    $reader = [System.IO.StreamReader]::new($entries[0].Open(), [System.Text.Encoding]::UTF8)
    try {
      return $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable
    } finally {
      $reader.Dispose()
    }
  } finally {
    $package.Dispose()
  }
}

function Read-SigningInfo([string]$File) {
  $temp = [System.IO.Directory]::CreateTempSubdirectory('dsh-hap-check-').FullName
  $chain = Join-Path $temp 'chain.cer'
  $profile = Join-Path $temp 'profile.p7b'
  $details = Join-Path $temp 'profile.json'
  try {
    $log = (& $java -jar $signer verify-app -inFile $File -outCertChain $chain -outProfile $profile 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0 -or $log -notmatch 'verify-app success' -or $log -match '\bERROR\s+-') {
      if ($AllowUnsigned -and $log -match 'No Hap Signing Block before ZIP Central Directory') {
        return @{ state = 'unsigned' }
      }
      throw 'HAP 验签未通过。请使用 DevEco 签名工具核对详细原因。'
    }
    if (!(Test-Path -LiteralPath $chain -PathType Leaf) -or !(Test-Path -LiteralPath $profile -PathType Leaf)) {
      throw '验签工具没有导出完整的证书链和 Profile。'
    }
    & $java -jar $signer verify-profile -inFile $profile -outFile $details *> $null
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $details -PathType Leaf)) {
      throw 'HAP 中的 Profile 验证失败。'
    }
    $verification = Get-Content -LiteralPath $details -Raw | ConvertFrom-Json -AsHashtable
    if ($verification.verifiedPassed -ne $true) { throw 'HAP 中的 Profile 验证失败。' }
    $content = $verification.content
    if ($content -is [string]) { $content = $content | ConvertFrom-Json -AsHashtable }
    $bundleInfo = $content['bundle-info']
    $validFrom = $content.validity['not-before']
    $validUntil = $content.validity['not-after']
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    if ($content.type -notin @('debug', 'release') -or !$bundleInfo['bundle-name'] -or
        !$validFrom -or !$validUntil -or [long]$validFrom -gt $now -or [long]$validUntil -le $now) {
      throw '签名 Profile 的类型、包名或有效期无效。'
    }
    # The SDK can export a root-first chain. A shared CA must never identify the app.
    $certificates = [Security.Cryptography.X509Certificates.X509Certificate2Collection]::new()
    try {
      $certificates.ImportFromPem([IO.File]::ReadAllText($chain))
      $leaves = @($certificates | Where-Object {
        $constraints = $_.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.19' }
        !$constraints.CertificateAuthority
      })
      if ($leaves.Count -ne 1) { throw '签名证书链必须包含唯一的非 CA 证书。' }
      $der = $leaves[0].RawData
    } finally {
      foreach ($cert in $certificates) { $cert.Dispose() }
    }
    return @{
      state = 'verified'
      type = $content.type
      bundleName = $bundleInfo['bundle-name']
      appIdentifier = $bundleInfo['app-identifier']
      fingerprint = [Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData($der)).ToLowerInvariant()
    }
  } finally {
    foreach ($fileToRemove in @($chain, $profile, $details)) {
      if (Test-Path -LiteralPath $fileToRemove -PathType Leaf) { Remove-Item -LiteralPath $fileToRemove }
    }
    try { [System.IO.Directory]::Delete($temp) } catch [System.IO.IOException] {}
  }
}

function Read-Package([string]$Path) {
  $file = Get-Item -LiteralPath $Path
  if ($file -isnot [System.IO.FileInfo] -or $file.Extension -ne '.hap') { throw '请提供一个 HAP 文件。' }
  $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
  $manifest = Read-HapManifest $file.FullName
  $app = $manifest.app
  if ($app.bundleName -cne $ExpectedBundleName) { throw "HAP 包名与预期包名 $ExpectedBundleName 不匹配。" }
  $versionCode = $app.versionCode
  if ($manifest.module.type -ne 'entry' -or $app.versionName -isnot [string] -or !$app.versionName.Trim() -or
      ($versionCode -isnot [long] -and $versionCode -isnot [int]) -or $versionCode -le 0) {
    throw 'HAP 的入口模块或版本信息无效。'
  }
  $minApi = [long]$app.minAPIVersion % 1000
  $targetApi = [long]$app.targetAPIVersion % 1000
  if ($minApi -le 0 -or $targetApi -lt $minApi) { throw 'HAP 的系统兼容版本无效。' }
  $signing = Read-SigningInfo $file.FullName
  if ($signing.state -eq 'verified' -and $signing.bundleName -cne $app.bundleName) {
    throw '签名 Profile 的包名与 HAP 包名不匹配。'
  }
  if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $hash) {
    throw 'HAP 在检查过程中被改动，请等待构建完成后重试。'
  }
  return @{
    metadata = [ordered]@{
      bundleName = $app.bundleName
      version = $app.versionName
      versionCode = $versionCode
      minApi = $minApi
      targetApi = $targetApi
      sha256 = $hash.ToLowerInvariant()
      signing = $signing.state
      profileType = $signing.type
      certificateSha256 = $signing.fingerprint
    }
    signing = $signing
  }
}

$candidate = Read-Package $Hap
$result = [ordered]@{ candidate = $candidate.metadata }
if ($PreviousHap) {
  $previous = Read-Package $PreviousHap
  if ($candidate.metadata.versionCode -le $previous.metadata.versionCode) {
    throw '候选包的版本码必须高于旧版。'
  }
  $old = $previous.signing
  $next = $candidate.signing
  if ($old.state -ne 'verified' -or $next.state -ne 'verified') {
    throw '比较覆盖签名身份需要两份通过验签的 HAP。'
  }
  if ($old.appIdentifier -or $next.appIdentifier) {
    if (!$old.appIdentifier -or !$next.appIdentifier -or $old.appIdentifier -cne $next.appIdentifier) {
      throw '新旧 Profile 的应用标识不完整或不一致。'
    }
    $identity = 'app-identifier'
  } else {
    if ($old.fingerprint -ne $next.fingerprint) {
      throw '新旧 HAP 的签名证书不同，且 Profile 没有可比对的应用标识。'
    }
    $identity = 'signing-certificate'
  }
  $result.previous = $previous.metadata
  $result.identityMatch = $identity
}
$result | ConvertTo-Json -Depth 5
