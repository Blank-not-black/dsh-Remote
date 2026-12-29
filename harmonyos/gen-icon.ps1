# Copy the official HarmonyOS vector to the legacy project without redrawing it.
[CmdletBinding()]
param(
    [string]$Root = $PSScriptRoot,
    [switch]$Check
)

$ErrorActionPreference = 'Stop'
$original = Join-Path (Split-Path -Parent $PSScriptRoot) 'harmonyos-next/AppScope/resources/base/media/remote_icon.svg'
$expected = (Get-FileHash -LiteralPath $original -Algorithm SHA256).Hash
foreach ($directory in 'AppScope/resources/base/media', 'entry/src/main/resources/base/media') {
    $media = Join-Path $Root $directory
    $target = Join-Path $media 'remote_icon.svg'
    if ((Test-Path -LiteralPath $target -PathType Leaf) -and
        (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -eq $expected) {
        continue
    }
    if ($Check) { throw "Official HarmonyOS icon missing or out of sync in $directory" }
    Copy-Item -LiteralPath $original -Destination $target -Force
    if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $expected) {
        throw "Could not sync the official HarmonyOS icon to $directory"
    }
}
Write-Output 'HarmonyOS application and startup icons match the official vector.'
