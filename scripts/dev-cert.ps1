# 生成本地自签名 HTTPS 证书（certs/dev-cert.pem + certs/dev-key.pem）。
# 用途：让局域网里的学生用 https://<IP>:5173 打开页面，从而可以使用语音输入
# （浏览器只允许安全上下文调用麦克风，localhost 除外）。
#
# 用法（Windows PowerShell 5.1 或 PowerShell 7）：
#   powershell -ExecutionPolicy Bypass -File scripts\dev-cert.ps1
#   可选：-ExtraIp 192.168.1.20

param(
  [string]$ExtraIp = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$certDir = Join-Path $root 'certs'
$certPath = Join-Path $certDir 'dev-cert.pem'
$keyPath = Join-Path $certDir 'dev-key.pem'
$pfxPath = Join-Path $certDir 'dev.pfx'

New-Item -ItemType Directory -Force -Path $certDir | Out-Null

$ips = @('127.0.0.1', '::1')
if ($ExtraIp) { $ips += $ExtraIp }
Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notmatch '^127\.' -and $_.IPAddress -notmatch '^169\.254\.' } |
  ForEach-Object { $ips += $_.IPAddress }
$ips = $ips | Select-Object -Unique

$dnsNames = @('localhost') + $ips
$cert = New-SelfSignedCertificate `
  -Subject 'CN=localhost' `
  -DnsName $dnsNames `
  -CertStoreLocation 'Cert:\CurrentUser\My' `
  -NotAfter (Get-Date).AddDays(825) `
  -KeyAlgorithm RSA `
  -KeyLength 2048 `
  -KeyExportPolicy Exportable `
  -HashAlgorithm SHA256

$pwd = ConvertTo-SecureString -String 'dev-cert-password' -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath $pfxPath -Password $pwd | Out-Null

# PFX → PEM（证书 + 私钥）
$pfx = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new(
  $pfxPath,
  'dev-cert-password',
  [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable
)

function ConvertTo-Pem([byte[]]$bytes, [string]$label) {
  $b64 = [Convert]::ToBase64String($bytes)
  $lines = for ($i = 0; $i -lt $b64.Length; $i += 64) {
    $b64.Substring($i, [Math]::Min(64, $b64.Length - $i))
  }
  "-----BEGIN $label-----" + [Environment]::NewLine +
    ($lines -join [Environment]::NewLine) + [Environment]::NewLine +
    "-----END $label-----" + [Environment]::NewLine
}

$rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($pfx)
# Windows PowerShell 5.1 的 RSACng 只提供 PKCS#1 导出
$keyBytes = $rsa.ExportRSAPrivateKey()

[System.IO.File]::WriteAllText($certPath, (ConvertTo-Pem $pfx.RawData 'CERTIFICATE'), [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::WriteAllText($keyPath, (ConvertTo-Pem $keyBytes 'RSA PRIVATE KEY'), [System.Text.UTF8Encoding]::new($false))

Remove-Item $pfxPath -Force
Remove-Item "Cert:\CurrentUser\My\$($cert.Thumbprint)" -Force -ErrorAction SilentlyContinue

Write-Host ''
Write-Host '证书已生成：'
Write-Host "  证书 $certPath"
Write-Host "  私钥 $keyPath"
Write-Host "  覆盖地址：$($dnsNames -join ', ')"
Write-Host ''
Write-Host '在 .env 里启用：'
Write-Host '  HTTPS_CERT=certs/dev-cert.pem'
Write-Host '  HTTPS_KEY=certs/dev-key.pem'
Write-Host '  HOST=0.0.0.0'
Write-Host ''
Write-Host '然后重启服务；浏览器首次打开会提示证书不受信任，点「高级 → 继续访问」即可。'
