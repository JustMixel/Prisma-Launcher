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
$cliEntry = if ($env:PROVISION_CLI_ENTRY) { $env:PROVISION_CLI_ENTRY } else { "F:\tools\tigris-cli-full\node_modules\@tigrisdata\cli\dist\cli.js" }
$relayScript = Join-Path $stateDir "local-connect-relay.cjs"

$identity = node -e "const a=require(process.env.APPDATA+'/.prisma/tigris-accounts.json'); const l=(Array.isArray(a)?a:(a.accounts||[])).filter(e=>e.password&&e.status==='ready'); console.log(JSON.stringify(l.map(e=>({email:e.email,password:e.password}))));"
if (-not $identity -or $identity -eq "[]") { Write-Output "sin identidades ready en tigris-accounts.json"; exit 1 }
# ConvertFrom-Json en PowerShell 5.1 devuelve un arreglo JSON como un solo
# objeto; se enumera con ForEach-Object para no tratar la lista entera como
# una identidad y armar un HOME con todos los correos concatenados.
$identities = @()
($identity | ConvertFrom-Json) | ForEach-Object { $identities += $_ }
if ($identities.Count -eq 0) { Write-Output "sin identidades ready en tigris-accounts.json"; exit 1 }
$identityIndex = 0
$identityProven = $false

$env:PROVISION_BUCKET_BACKEND = "cli"
$env:PROVISION_CLI_ENTRY = $cliEntry
$env:PROVISION_ORG_PER_ITEM = "1"
$env:PROVISION_PROXIES = if ($env:PROVISION_PROXIES) { $env:PROVISION_PROXIES } else { "http://127.0.0.1:8899" }
$env:PROVISION_HARVEST_ON_START = "0"
if (Test-Path $relayScript) { $env:PROVISION_LOCAL_RELAY = $relayScript }

$countScript = Join-Path $PSScriptRoot "count-accounts.cjs"
$controlScript = Join-Path $PSScriptRoot "run-control.cjs"

# El access token OAuth incrusta todas las organizaciones de la identidad. Con
# ~110 la cabecera Authorization pasa el límite de nginx (8 KB) y la IAM API
# responde "400 Request Header Or Cookie Too Large": la identidad queda
# inservible para listar/crear organizaciones. Se mide el token de su HOME y se
# deja de usar antes de llegar a ese punto.
function Test-IdentitySaturated($identity) {
    $homeName = "cli-home-" + ($identity.email -replace '[^A-Za-z0-9]', '_')
    $cfg = Join-Path (Join-Path $stateDir $homeName) ".tigris\config.json"
    if (-not (Test-Path -LiteralPath $cfg)) { return $false }
    try {
        $j = Get-Content -LiteralPath $cfg -Raw | ConvertFrom-Json
        $tok = [string]$j.oauth.tokens.accessToken
        return ($tok.Length -ge 6500)
    } catch { return $false }
}

# Devuelve -1 si el conteo no se pudo leer (Worker en 503 por CPU): en ese caso
# no se avanza de identidad, se espera y se reintenta.
function Read-PoolCount {
    $out = node $countScript 2>$null
    if ($LASTEXITCODE -ne 0 -or -not ("$out".Trim() -match '^\d+$')) { return -1 }
    return [int]("$out".Trim())
}

while (-not (Test-Path $stopFile)) {
    # Una organización por bucket bajo una identidad existente. Las identidades
    # saturadas se omiten; con todas saturadas el bucle se detiene.
    $identityCount = $identities.Count
    $usable = -1
    for ($step = 0; $step -lt $identityCount; $step++) {
        $candidate = ($identityIndex + $step) % $identityCount
        if (-not (Test-IdentitySaturated $identities[$candidate])) { $usable = $candidate; break }
    }
    if ($usable -lt 0) {
        Write-Output "$(Get-Date -Format o) todas las identidades alcanzaron el tope del token; supervisor detenido"
        break
    }
    $identityIndex = $usable
    $current = $identities[$identityIndex]
    $env:PROVISION_CLI_SHARED_HOME = Join-Path $stateDir ("cli-home-" + ($current.email -replace '[^A-Za-z0-9]', '_'))
    $env:PROVISION_IDENTITY_EMAIL = $current.email
    $env:PROVISION_IDENTITY_PASSWORD = $current.password
    Write-Output "$(Get-Date -Format o) identidad $($identityIndex % $identities.Count + 1)/$($identities.Count)"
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
    $count = Read-PoolCount
    if ($count -lt 0) {
        Write-Output "$(Get-Date -Format o) Worker sin respuesta para contar; esperando 60 s"
        Start-Sleep -Seconds 60
        continue
    }
    Write-Output "$(Get-Date -Format o) cuentas activas: $count / $target (identidad $($identityIndex % $identities.Count + 1)/$($identities.Count))"
    if ($count -ge $target) { Write-Output "meta alcanzada"; break }
    # Con una identidad sin probar se encola un solo item: si no rinde, se pasa a
    # la siguiente sin quemar un lote completo de nombres de bucket.
    $batch = if ($identityProven) { 15 } else { 1 }
    $run = node $controlScript run $batch 2>&1 | Out-String
    if ($run -match "tope diario|excede") {
        Write-Output "$(Get-Date -Format o) tope diario del Worker alcanzado; esperando una hora"
        Start-Sleep -Seconds 3600
        continue
    }
    node (Join-Path $root "tools\tigris\provision-agent.cjs") --loop --max-items=$batch
    $after = Read-PoolCount
    if ($after -lt 0) {
        Write-Output "$(Get-Date -Format o) no se pudo medir el pool; se reintenta con la misma identidad"
        Start-Sleep -Seconds 60
        continue
    }
    if ($after -gt $count) {
        $identityProven = $true
    } else {
        Write-Output "$(Get-Date -Format o) la identidad no rindió ($count -> $after); se pasa a la siguiente"
        $identityIndex += 1
        $identityProven = $false
    }
    Start-Sleep -Seconds 10
}
Write-Output "$(Get-Date -Format o) supervisor detenido"
