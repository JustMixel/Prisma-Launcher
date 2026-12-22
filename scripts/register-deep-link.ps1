# Registra el esquema prisma:// en Windows para que el enlace del correo
# abra el launcher (vista de recuperación).
#
# Uso:
#   powershell -File scripts/register-deep-link.ps1                 # exe de dev (target\debug)
#   powershell -File scripts/register-deep-link.ps1 -Exe "C:\ruta\prisma-launcher.exe"
#   powershell -File scripts/register-deep-link.ps1 -Unregister
#
# Escribe en HKEY_CURRENT_USER (no requiere administrador) y es reversible.
param(
    [string]$Exe = "",
    [switch]$Unregister
)

$ErrorActionPreference = "Stop"
$scheme = "prisma"
$root = "HKCU:\Software\Classes\$scheme"

if ($Unregister) {
    Remove-Item -Path $root -Recurse -Force -ErrorAction SilentlyContinue
    Write-Output "esquema ${scheme}:// eliminado (si existía)."
    exit 0
}

if (-not $Exe) {
    $repo = Split-Path $PSScriptRoot -Parent
    $Exe = Join-Path $repo "src-tauri\target\debug\prisma-launcher.exe"
}
if (-not (Test-Path -LiteralPath $Exe)) {
    throw "No existe el ejecutable: $Exe (compilá con 'npm run tauri dev' o pasá -Exe)"
}
$Exe = (Resolve-Path -LiteralPath $Exe).Path

New-Item -Path $root -Force | Out-Null
New-ItemProperty -Path $root -Name "(Default)" -Value "URL: Prisma Launcher recovery" -PropertyType String -Force | Out-Null
New-ItemProperty -Path $root -Name "URL Protocol" -Value "" -PropertyType String -Force | Out-Null
New-Item -Path "$root\shell\open\command" -Force | Out-Null
New-ItemProperty -Path "$root\shell\open\command" -Name "(Default)" -Value "`"$Exe`" `"%1`"" -PropertyType String -Force | Out-Null

Write-Output "esquema ${scheme}:// -> $Exe"
Write-Output "probá: Start-Process 'prisma://recover?mode=pass&token=test'"
