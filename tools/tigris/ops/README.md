# tools/tigris/ops — operación del aprovisionamiento

Auxiliares para correr y vigilar el aprovisionamiento por organización
(`PROVISION_ORG_PER_ITEM`) sin depender de archivos temporales.

## Requisitos
- La CLI de Tigris instalada (`@tigrisdata/cli`) y `PROVISION_CLI_ENTRY` apuntando
  a su `dist/cli.js`.
- Un HOME de la CLI con una sesión OAuth ya iniciada
  (`PROVISION_CLI_SHARED_HOME`; por defecto `<estado>\cli-home`). El agente
  renueva la sesión con device flow si vence.
- Identidad en `%APPDATA%\.prisma\tigris-accounts.json` (primera cuenta `ready`).
- Estado del agente en `PROVISION_STATE_DIR` (por defecto
  `F:\Games\Zelda Remake\Triforce\Temp\opencode\provision-agent`).

## Correr el aprovisionamiento
```powershell
powershell -ExecutionPolicy Bypass -File tools/tigris/ops/provision-supervisor.ps1
```
Encadena lotes de 15 hasta `PROVISION_ORG_TARGET` (300 por defecto) cuentas
activas. Se detiene creando `provision-stop.txt` en el directorio de estado.

Piezas sueltas:
```powershell
node tools/tigris/ops/count-accounts.cjs        # cuentas activas del pool
node tools/tigris/ops/run-control.cjs run 15    # encola un lote
node tools/tigris/ops/run-control.cjs stop      # detiene el job activo
node tools/tigris/ops/watch-completions.cjs     # toasts por cada bucket nuevo
node tools/tigris/export-pool.cjs               # respaldo del pool con sus keys
powershell -ExecutionPolicy Bypass -File tools/tigris/ops/register-pool-export.ps1  # tarea diaria 04:00
```

La tarea programada `Prisma Pool Export` corre `export-pool.cjs` cada día a las
04:00 (hora local) y deja `pool-<fecha>.json` + `pool-latest.json` en
`%APPDATA%\.prisma\pool-exports`.

## Avisos de cuentas nuevas (toast)

`watch-completions.cjs` muestra un toast de Windows por cada bucket nuevo que
entra **activo** al pool:

- El primer arranque toma una foto del pool sin avisar (baseline); después cada
  cuenta nueva produce el aviso y una línea en `<estado>\completions.log`.
- Sondea cada 20 s y guarda lo ya avisado en `<estado>\seen-accounts.json` para
  no repetir avisos tras un reinicio.
- `node tools/tigris/ops/watch-completions.cjs <jobId>` sigue ese job y termina
  con el aviso «La corrida terminó» cuando cierra; sin argumento queda
  permanente.
- El toast lo dibuja `notify-toast.ps1`, así que necesita una sesión de Windows
  interactiva (no funciona en un servicio sin escritorio).
- Ante un 401 del Worker renueva la sesión sola; el token además se cachea en
  `<estado>\worker-session.json` (12 h) para no repetir el PBKDF2 del login.

## Depurar la app
`npm run tauri dev` levanta la app; con
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222` se puede
inspeccionar su DOM y localStorage por CDP (ver `cdp-eval` en las notas de la
sesión del HANDOFF). La app guarda su sesión de storage en
`prisma-storage-token` y la llave de Fundador aparte en
`prisma-storage-founder-token`.
