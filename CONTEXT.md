## File Server (Storage Manager: Worker privado + Tigris Storage)

Decisión activa: el bucket Tigris `prisma-mods` es **privado**. El launcher habla solo con un Cloudflare Worker; el Worker guarda secretos y credenciales cifradas en D1 y firma bajo demanda. El diseño anterior de bucket público, `t3.tigrisbucket.io` y presign de 7 días quedó descartado.

> Histórico: el diseño pasó por Mail.tm + Yeap Cloud, Tigris público, Backblaze B2 yYeap otra vez. Nada de eso es configuración activa.

### Arquitectura

- Link permanente: `https://prisma-launcher-storage.erickcj2014.workers.dev/mods/{publicId}/download`.
- El Worker busca el UUID público, valida el estado y devuelve 302 a un presign GET de Tigris con **3600 s** de validez.
- Verificación de UI: `GET /api/mods/{publicId}/verify` hace `Range: bytes=0-0` dentro del Worker y devuelve JSON; el launcher nunca sigue el redirect ni negocia CORS con Tigris.
- La URL firmada se genera en cada descarga; nunca se guarda en D1 ni en el frontend.
- Subida multipart directa cliente -> Tigris. El Worker firma lotes de 4 partes con `x-amz-checksum-sha256`; cada parte lleva SHA-256 y el cierre verifica el checksum remoto con `HeadObject`.
- El launcher calcula SHA-256 por streaming con bloques de 4 MiB; partes de 64 MiB; sin archivos completos en RAM ni en el Worker.
- Reservas atómicas en D1: initiate reserva, complete consume la reserva, abort/fallo la libera.
- Duplicados por SHA-256 reutilizan el enlace permanente sin reservar capacidad dos veces.

### Límites y reglas

- Capacidad vigente: **5_000_000_000** bytes totales por bucket/cuenta (5 GB decimales).
- Techo de objeto: 5_000_000_000 bytes; el límite real es la capacidad disponible de la cuenta asignada.
- Sin margen porcentual: se descuentan objetos existentes, reservas activas e inventario real del bucket.
- Rechazo atómico antes de leer o subir cualquier byte que exceda la cuota, aunque sea por 1 byte.
- `MAX_PRESIGN_SECONDS = 3600` en `s3.js`, `tigrisClient.js` y `storageManager.js`.
- Credenciales Tigris nunca en chat, frontend, logs ni URLs. Solo secretos del Worker y archivos locales del entorno.
- Gestión de cuentas solo Founder; AES-256-GCM para secretos en D1; login HMAC + PBKDF2.
- WARP permanece conectado.
- No usar las 3 cuentas Yeap anteriores. No automatizar CAPTCHA/anti-bot. No falsificar pago.

### Archivos activos

- `worker/`: router, D1, provider Tigris, uploads, downloads, admin, crypto, auth y repositorio.
- `wrangler.toml`: variables, binding D1 (`database_id = 979fa4fe-d784-4f04-8a11-18902883b094`) y nombres de secretos.
- `worker/schema.sql`: esquema D1.
- `worker/src/provision.js`: jobs de aprovisionamiento con idempotencia (`manual:${uuid()}` y `scheduled:${day}:${count}`), backoff y cancelación. `/stop` conserva `enabled`; `/cancel` lo desactiva.
- `worker/src/repository.js`: `changes()` lee `result?.changes` o `result?.meta?.changes`; así D1 reporta las mutaciones de `batch()`.
- `src/utils/fileserver/s3.js`: SHA-256 incremental y lectura local por chunks; sin SigV4.
- `src/utils/fileserver/tigrisClient.js`: cliente HTTP del Worker, token, link permanente y wrappers admin; sin AWS SDK.
- `src/utils/fileserver/storageManager.js`: validación de límites, multipart, reintentos, cancelación y verificación de descarga.
- `src/utils/roles.js`: roles `member`/`activated`/`tester`/`developer`/`Founder` y `FEATURE_ROLE_COMBO_ENABLED`.
- `src/components/Creator.jsx`: login del storage, subida, link permanente y panel Founder.
- `src/components/PrismaDashboardManager.jsx`: dashboard con autorización por rol y métricas.
- `src/components/PrismaStorageManager.jsx`: configuración del Worker, ejecución/cancelación e historial de creación sin credenciales; botón único verde suave que alterna a «Cancelar corridas».
- `src/components/PrismaBucketsManager.jsx`: cuentas reales del pool, inventario, paginación de 3 en 3 y revelado de secretos con confirmación.
- `src/utils/fileserver/storageEntries.js`: `mergeEntries()`, `buildHistory()`, renombrado `Bucket #N` y `PAGE_SIZE = 3`. Buckets excluye items sin cuenta creada.
- `src/utils/fileserver/provisionAgent.js`: wrappers Tauri del agente local.
- `src/components/dashboard/`: `PageHeader`, `SecondaryNav`, `TabPanel`, `StatsTab`, `WorkerTab`, `BucketsTab` y `dashboardShell.module.css`. El dashboard vive dentro de `<main className="main-content">`, con sidebar y barra nativa intactas.
- `src-tauri/src/lib.rs`: comandos `start_provision_agent`, `stop_provision_agent` y `provision_agent_status`; la ventana `main` conserva las decoraciones nativas de Tauri, sin comandos own-window.
- `tools/tigris/provision-agent.cjs`: agente Playwright del pool; secretos solo en archivos locales del entorno. `submitSignup()` propaga el `state` de Auth0.
- `.env.example`: `VITE_STORAGE_WORKER_URL`.
- `tests/sigv4.test.mjs`: 54 checks del contrato privado, roles, tabs, filtro de Buckets, historial sin secretos, contención del layout y métricas a 5 GB.
- `tests/worker.test.mjs`: 32 checks del Worker.

### Estado real

- Código y tests verdes: `npm test` ✅ (54 + 32 checks), `npm run build` ✅ Vite 7.3.7 / 106 módulos / JS 482.69 kB / CSS 101.51 kB, `cargo check` ✅, `cargo build` ✅ con warnings `LNK4099` de `libsodium.pdb`.
- Cuenta Tigris real creada; bucket `prisma-mods` en `auto`; access key real con permiso `ReadWrite` sobre ese bucket.
- Credenciales reales solo en archivo local del entorno, nunca en el repo ni en el chat.
- D1 creada con `database_id = 979fa4fe-d784-4f04-8a11-18902883b094`; esquema aplicado.
- Wrangler 4.168.0 con sesión OAuth activa. Worker desplegado en `https://prisma-launcher-storage.erickcj2014.workers.dev`, versión `15bc3414-512b-4135-8ac7-b7b0bb9d81c0`; `/health` → 200.
- CDP en vivo: dashboard dentro de `.main-content`, sidebar visible, tabs `Stats`, `Worker`, `Buckets`. Worker: `failed:3`, `redCards:3`, `revealButtons:0`. Buckets: `articleCount:2`, `revealButtons:2`, `runButton:0`. Ningún bucket cancelado aparece en Buckets.
- Botón verde ejecutado y cancelado por CDP: guardar/ejecutar/cancelar conservan los text boxes; reposo `rgb(127, 174, 139)`, corrida `rgba(150, 30, 30, 0.75)`, retorno a verde; `/stop` conservó `enabled:true` con `running:0`.
- DOM del Worker sin secretos: `tigrisId:0`, `tigrisSecret:0`, `awsSignature:0`, `bearer:0`, `passwordLabel:0`, `accessKeyLabel:0`, `revealButtons:0`.
- Escaneo de `dist/` y logs: `scannedFiles:19`, `findings:{}`.
- Config live: `enabled:true`, `intervalHours:24`, `batchSize:1`, `maxPerDay:100`, `bucketPrefix:"prisma-mods-"`, `bucketSuffix:""`.
- Corridas canceladas: `prisma-mods-3` (`form: sin campo #email`), `prisma-mods-4` (`signup: Turnstile sin token`) y `prisma-mods-5` (cancelada por prueba del botón, sin error). Ninguna aparece en Buckets.

### Verificación pendiente

Sólo queda la prueba end-to-end live contra Cloudflare + Tigris; el contrato ya está cubierto en tests:

1. 302 del link permanente con firma fresca de 1 hora.
2. Descarga real con `Range: bytes=0-0` -> 206.
3. Multipart complete con checksum remoto verificado.
4. Duplicados por SHA-256, rechazo de 5 GB + 1 byte y abort sin fugas de reserva.
5. Panel Founder live: crear/rotar/revocar cuentas e inventario real, sin secretos en logs ni bundle.
