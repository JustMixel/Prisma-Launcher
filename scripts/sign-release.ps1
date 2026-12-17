# Firma el portable de release con Authenticode + marca de tiempo (§7).
#
# Requiere un certificado de código REAL (OV/EV de una CA pública):
# con un autofirmado (p. ej. CN=localhost) la firma es válida pero
# SmartScreen seguirá tratando el binario como desconocido.
#
# Configuración (una de dos, por entorno):
#   $env:PRISMA_CODESIGN_THUMBPRINT = "<huella del cert en CurrentUser\My>"
#   $env:PRISMA_CODESIGN_PFX        = "ruta\certificado.pfx"
#   $env:PRISMA_CODESIGN_PASSWORD   = "<contraseña del PFX>"
# Opcional:
#   $env:PRISMA_CODESIGN_TIMESTAMP_URL = "http://timestamp.digicert.com"
#
# Uso: powershell -ExecutionPolicy Bypass -File scripts/sign-release.ps1 [-ExePath <ruta>]

param(
    [string]$ExePath = "src-tauri\target\release\prisma-launcher.exe"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $ExePath)) {
    throw "No existe el binario a firmar: $ExePath (compila primero con: npx tauri build --no-bundle --config src-tauri/tauri.release.conf.json)"
}

$signTool = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe" -ErrorAction SilentlyContinue |
    Sort-Object FullName | Select-Object -Last 1
if (-not $signTool) {
    $signTool = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x86\signtool.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName | Select-Object -Last 1
}
if (-not $signTool) {
    throw "No se encontró signtool.exe (Windows SDK). Instala el SDK o ajusta la ruta en este script."
}

$timestampUrl = if ($env:PRISMA_CODESIGN_TIMESTAMP_URL) { $env:PRISMA_CODESIGN_TIMESTAMP_URL } else { "http://timestamp.digicert.com" }

$signArgs = @("sign", "/fd", "SHA256", "/td", "SHA256", "/tr", $timestampUrl)
if ($env:PRISMA_CODESIGN_THUMBPRINT) {
    $signArgs += @("/sha1", $env:PRISMA_CODESIGN_THUMBPRINT.Trim())
} elseif ($env:PRISMA_CODESIGN_PFX) {
    if (-not (Test-Path $env:PRISMA_CODESIGN_PFX)) {
        throw "PRISMA_CODESIGN_PFX no existe: $($env:PRISMA_CODESIGN_PFX)"
    }
    $signArgs += @("/f", $env:PRISMA_CODESIGN_PFX)
    if ($env:PRISMA_CODESIGN_PASSWORD) {
        $signArgs += @("/p", $env:PRISMA_CODESIGN_PASSWORD)
    }
} else {
    throw "Falta el certificado de firma: define PRISMA_CODESIGN_THUMBPRINT (cert en almacén) o PRISMA_CODESIGN_PFX + PRISMA_CODESIGN_PASSWORD. Sin un certificado OV/EV real, SmartScreen seguirá marcando el binario como desconocido."
}
$signArgs += $ExePath

Write-Host "Firmando con $($signTool.FullName) ..."
& $signTool.FullName @signArgs
if ($LASTEXITCODE -ne 0) {
    throw "signtool terminó con código $LASTEXITCODE"
}

$signature = Get-AuthenticodeSignature $ExePath
if ($signature.Status -ne "Valid") {
    throw "La firma no quedó válida (estado: $($signature.Status) - $($signature.StatusMessage))"
}
Write-Host "Firma válida."
Write-Host "Firmante: $($signature.SignerCertificate.Subject)"
Write-Host "Huella:   $($signature.SignerCertificate.Thumbprint)"
Write-Host "SHA256 del binario: $((Get-FileHash $ExePath -Algorithm SHA256).Hash.ToLower())"
