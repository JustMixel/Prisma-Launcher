# Programa la copia diaria de la base (§1) en el Programador de tareas.
# La contrasena NUNCA se escribe en este script ni en la tarea: la tarea
# hereda el entorno del usuario, asi que MYSQL_PASSWORD debe existir como
# variable de usuario (setx MYSQL_PASSWORD "..." fuera del repo) o en un
# .env que la sesion cargue antes de registrar la tarea.
#
# Uso:
#   powershell -File scripts/install-backup-task.ps1 [-Hour 3] [-RemoteDir X]
#   powershell -File scripts/install-backup-task.ps1 -DryRun
#   powershell -File scripts/install-backup-task.ps1 -Unregister
param(
    [int]$Hour = 3,
    [int]$Minute = 15,
    [string]$RemoteDir = "",
    [int]$KeepDays = 14,
    [string]$TaskName = "Prisma Launcher Backup",
    [string]$EnvFile = "",
    [string]$Mode = "",
    [string]$Mysqldump = "",
    [switch]$DryRun,
    [switch]$Unregister
)

$ErrorActionPreference = "Stop"
$repo = Split-Path $PSScriptRoot -Parent
$script = Join-Path $repo "scripts\backup-db.mjs"

if ($Unregister) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Tarea '$TaskName' eliminada (si existia)."
    exit 0
}

if (-not $env:MYSQL_PASSWORD) {
    Write-Warning "MYSQL_PASSWORD no esta en el entorno de esta sesion: la tarea correra sin ella y backup-db.mjs fallara claro. Definela como variable de usuario (setx) fuera del repo antes de la primera corrida."
}

$extra = "--keep-days=$KeepDays"
if ($RemoteDir) { $extra += " --remote-dir=`"$RemoteDir`"" }
if ($Mode) { $extra += " --mode=$Mode" }
if ($Mysqldump) { $extra += " --mysqldump=`"$Mysqldump`"" }
$envArg = if ($EnvFile) { "--env-file=`"$EnvFile`" " } else { "" }
$action = New-ScheduledTaskAction -Execute "node" -Argument "$envArg`"$script`" $extra" -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Daily -At ("{0:D2}:{1:D2}" -f $Hour, $Minute)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew

$when = "{0:D2}:{1:D2}" -f $Hour, $Minute
if ($DryRun) {
    Write-Host "DryRun: no se registra nada."
    Write-Host "Tarea:    $TaskName"
    Write-Host "Accion:   node `"$script`" $extra   (wd: $repo)"
    Write-Host "Trigger:  diario a las $when"
    exit 0
}

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
    -Description "Dump diario de prisma_launcher a backups/ (y copia externa si se configuro). Ver scripts/backup-db.mjs." -Force | Out-Null
Write-Host "Tarea '$TaskName' registrada: diaria a las $when. Proxima corrida: ver Get-ScheduledTaskInfo."
