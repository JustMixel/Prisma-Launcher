# Registra la tarea programada que exporta el pool de cuentas cada día.
#
# El export (tools/tigris/export-pool.cjs) vuelca el pool con sus credenciales
# S3 a %APPDATA%\.prisma\pool-exports para sobrevivir a un reset de D1.
#
# Uso: powershell -ExecutionPolicy Bypass -File tools/tigris/ops/register-pool-export.ps1
#   -At "04:00"   hora local de la corrida diaria (default 04:00)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$exportScript = Join-Path $root "tools\tigris\export-pool.cjs"
if (-not (Test-Path $exportScript)) { throw "no existe $exportScript" }
$node = (Get-Command node -ErrorAction Stop).Source
$at = if ($args.Count -ge 2 -and $args[0] -eq "-At") { $args[1] } else { "04:00" }
$taskName = "Prisma Pool Export"
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$exportScript`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $at
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description "Exporta el pool de cuentas Tigris a %APPDATA%\.prisma\pool-exports" -Force | Out-Null
Write-Output "tarea programada '$taskName' diaria a las $at -> `"$node`" `"$exportScript`""
