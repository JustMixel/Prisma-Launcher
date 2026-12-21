# Supervisor del aprovisionamiento por organización.
#
# Encadena lotes del Worker hasta llegar a la meta de cuentas activas
# (cada cuenta = 5 GB; 300 cuentas = 1.5 TB). Se detiene con el archivo
# $stateDir\provision-stop.txt o al alcanzar la meta.
#
# Uso: powershell -ExecutionPolicy Bypass -File tools/tigris/ops/provision-supervisor.ps1
# Entorno:
#   PROVISION_STATE_DIR      directorio de estado (default: F:\...\Temp\opencode\provision-agent)
#   PROVISION_CLI_ENTRY      ruta a dist/cli.js de @tigrisdata/cli
#   PROVISION_ORG_TARGET     meta de cuentas activas (default 300)
# La identidad de la CLI se toma de la primera cuenta "ready" de
# %APPDATA%\.prisma\tigris-accounts.json y nunca se imprime.
$ErrorActionPreference = "Continue"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$stateDir = if ($env:PROVISION_STATE_DIR) { $env:PROVISION_STATE_DIR } else { "F:\Games\Zelda Remake\Triforce\Temp\opencode\provision-agent" }
$stopFile = Join-Path $stateDir "provision-stop.txt"
$target = if ($env:PROVISION_ORG_TARGET) { [int]$env:PROVISION_ORG_TARGET } else { 300 }
$cliEntry = if ($env:PROVISION_CLI_ENTRY) { $env:PROVISION_CLI_ENTRY } else { "F:\Games\Zelda Remake\Triforce\Temp\opencode\tigris-cli-full\node_modules\@tigrisdata\cli\dist\cli.js" }
$relayScript = Join-Path $stateDir "local-connect-relay.cjs"

$identity = node -e "const a=require(process.env.APPDATA+'/.prisma/tigris-accounts.json'); const l=(Array.isArray(a)?a:(a.accounts||[])).filter(e=>e.password&&e.status==='ready'); console.log(JSON.stringify({email:l[0].email,password:l[0].password}));"
if (-not $identity) { Write-Output "sin identidad ready en tigris-accounts.json"; exit 1 }
$identityObject = $identity | ConvertFrom-Json

$env:PROVISION_BUCKET_BACKEND = "cli"
$env:PROVISION_CLI_ENTRY = $cliEntry
$env:PROVISION_ORG_PER_ITEM = "1"
$env:PROVISION_CLI_SHARED_HOME = if ($env:PROVISION_CLI_SHARED_HOME) { $env:PROVISION_CLI_SHARED_HOME } else { Join-Path $stateDir "cli-home" }
$env:PROVISION_IDENTITY_EMAIL = $identityObject.email
$env:PROVISION_IDENTITY_PASSWORD = $identityObject.password
$env:PROVISION_PROXIES = if ($env:PROVISION_PROXIES) { $env:PROVISION_PROXIES } else { "http://127.0.0.1:8899" }
$env:PROVISION_HARVEST_ON_START = "0"
if (Test-Path $relayScript) { $env:PROVISION_LOCAL_RELAY = $relayScript }

$countScript = Join-Path $PSScriptRoot "count-accounts.cjs"
$controlScript = Join-Path $PSScriptRoot "run-control.cjs"

while (-not (Test-Path $stopFile)) {
    # El relay local puede caerse entre corridas: sin él la CLI no tiene salida.
    $relayUp = $false
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $client.Connect("127.0.0.1", 8899)
        $relayUp = $client.Connected
        $client.Close()
    } catch {
        $relayUp = $false
    }
    if (-not $relayUp -and (Test-Path $relayScript)) {
        Start-Process -FilePath "node" -ArgumentList "local-connect-relay.cjs" -WorkingDirectory $stateDir -WindowStyle Hidden | Out-Null
        Start-Sleep -Seconds 2
    }
    $count = [int](node $countScript)
    Write-Output "$(Get-Date -Format o) cuentas activas: $count / $target"
    if ($count -ge $target) { Write-Output "meta alcanzada"; break }
    $run = node $controlScript run 15 2>&1 | Out-String
    if ($run -match "tope diario|excede") {
        Write-Output "$(Get-Date -Format o) tope diario del Worker alcanzado; esperando una hora"
        Start-Sleep -Seconds 3600
        continue
    }
    node (Join-Path $root "tools\tigris\provision-agent.cjs") --loop --max-items=15
    Start-Sleep -Seconds 10
}
Write-Output "$(Get-Date -Format o) supervisor detenido"
