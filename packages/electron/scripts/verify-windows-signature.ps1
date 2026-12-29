param(
  [string]$DistDir = 'packages/electron/dist',
  [string]$PackageJsonPath = 'packages/electron/package.json',
  [string]$ExpectedPublisher = $(if ($env:WINDOWS_SIGNING_PUBLISHER) { $env:WINDOWS_SIGNING_PUBLISHER } elseif ($env:CERTUM_PUBLISHER_NAME) { $env:CERTUM_PUBLISHER_NAME } else { $env:ESIGNER_PUBLISHER_NAME }),
  [string]$ExpectedThumbprint = $(if ($env:WINDOWS_SIGNING_THUMBPRINT) { $env:WINDOWS_SIGNING_THUMBPRINT } else { $env:CERTUM_THUMBPRINT })
)

$ErrorActionPreference = 'Stop'

$pkg = Get-Content -LiteralPath $PackageJsonPath -Raw | ConvertFrom-Json
$productName = $pkg.build.productName
$version = $pkg.version

if (-not $productName -or -not $version) {
  throw "Could not read build.productName or version from $PackageJsonPath"
}

$resolvedDist = (Resolve-Path -LiteralPath $DistDir).Path
$appExecutable = Join-Path $resolvedDist (Join-Path 'win-unpacked' ($productName + '.exe'))
$installerExecutable = Join-Path $resolvedDist ("SuperWagie-$version-win-x64.exe")

$targets = @($appExecutable, $installerExecutable)
$results = @()

foreach ($target in $targets) {
  if (-not (Test-Path -LiteralPath $target -PathType Leaf)) {
    throw "Expected Windows executable is missing: $target"
  }

  $signature = Get-AuthenticodeSignature -FilePath $target
  if ($signature.Status -ne 'Valid') {
    throw "Invalid Authenticode signature on $target (Status: $($signature.Status); Message: $($signature.StatusMessage))"
  }
  if (-not $signature.SignerCertificate) {
    throw "Missing SignerCertificate on $target"
  }
  if (-not $signature.TimeStamperCertificate) {
    throw "Missing RFC 3161 TimeStamperCertificate on $target"
  }
  if ($ExpectedPublisher -and (
    $signature.SignerCertificate.Subject -notlike "*CN=$ExpectedPublisher*" -and
    $signature.SignerCertificate.Subject -notlike "*CN=`"$ExpectedPublisher`"*"
  )) {
    throw "Signer subject mismatch on $target. Expected CN=$ExpectedPublisher, got: $($signature.SignerCertificate.Subject)"
  }
  if ($ExpectedThumbprint) {
    $expectedNorm = ($ExpectedThumbprint -replace '\s+', '').ToUpperInvariant()
    $actualNorm = ([string]$signature.SignerCertificate.Thumbprint -replace '\s+', '').ToUpperInvariant()
    if ($actualNorm -ne $expectedNorm) {
      throw "Signer thumbprint mismatch on $target. Expected $expectedNorm, got: $actualNorm"
    }
  }

  $results += [ordered]@{
    file = $target
    status = [string]$signature.Status
    subject = $signature.SignerCertificate.Subject
    issuer = $signature.SignerCertificate.Issuer
    thumbprint = $signature.SignerCertificate.Thumbprint
    notAfter = $signature.SignerCertificate.NotAfter.ToString('o')
    timestamper = $signature.TimeStamperCertificate.Subject
  }
}

$results | ConvertTo-Json -Depth 3
