# HANDOFF — Prisma Launcher / File Server privado con Worker + Tigris

> Documento de reanudación. Léelo completo antes de seguir.

---

## 1. Tu rol

Eres el programador. killywilly **no** escribe código, **no** ejecuta comandos y **no** prueba nada.

- Lees el repo, editas archivos, ejecutas comandos y verificas tú.
- killywilly da dirección y decide. No le pidas que pegue código ni errores.
- Trabajas en español. Código, símbolos y rutas en inglés; UI en español.
- Nunca imprimas credenciales, tokens, passwords, `authToken`, `nonce`, URLs firmadas ni secretos.

---

## 2. Proyecto y verificaciones

Ruta:

```
E:\Archivos Erick\StoryLines\Launcher\Prisma Studios Launcher\Tauri-Version\Prisma Launcher
```

Rama `dev`. Base: `0a47ff2` (`feat(storage): migrar File Server a Worker privado con Tigris`). El bloque de Dashboard, roles y aprovisionamiento se cierra en el commit de este tramo.

| Cambio | Comando |
|---|---|
| Regresión y contrato Worker | `npm test` |
| Frontend | `npm run build` |
| Rust | `cargo check --manifest-path src-tauri\Cargo.toml` |
| Rust release | `cargo build --manifest-path src-tauri\Cargo.toml` |
| Worker local | `npm run worker:dev` |
| Deploy | `npm run worker:deploy` |

Última corrida válida en este tramo:

- `npm test` ✅ 54 checks de contrato frontend + 32 checks del Worker.
- `npm run build` ✅ Vite 7.3.7, 106 módulos, JS 482.69 kB, CSS 101.51 kB.
- `cargo check` ✅ y `cargo build` ✅; warnings `LNK4099` de `libsodium.pdb`, no afectan el binario.
- Wrangler 4.168.0 con sesión OAuth activa (`erickcj2014@gmail.com`).
- Worker desplegado en `https://prisma-launcher-storage.erickcj2014.workers.dev`, versión `15bc3414-512b-4135-8ac7-b7b0bb9d81c0`.
- `GET /health` ✅ 200 `{"ok":true,"service":"prisma-storage"}`.

---

## 3. Objetivo y arquitectura activa

El bucket Tigris es **privado**. El launcher nunca ve credenciales del proveedor, object keys internos ni URLs firmadas persistidas.

```
Launcher (Tauri/React)
  -> Worker de Cloudflare (D1 + secretos)
     -> Tigris S3 privado (prisma-mods)
```

- Link permanente: `https://prisma-launcher-storage.erickcj2014.workers.dev/mods/{publicId}/download`.
- Ese endpoint hace lookup por UUID público, valida estado y devuelve **302** a un presign GET fresco de **3600 s**.
- La subida es multipart directa cliente -> Tigris: el Worker firma lotes de hasta 4 partes con `x-amz-checksum-sha256` incluido en la firma.
- Cada parte se sube con PUT directo; Tigris valida el SHA-256 por parte. El cierre verifica checksum remoto con `HeadObject`.
- No se guarda ninguna URL firmada en D1 ni en el frontend.
- No hay bucket público, HEAD público ni dominio `t3.tigrisbucket.io`.

### Variables del Worker (`wrangler.toml`)

```
PUBLIC_BASE_URL = ""              # vacío = usar request.origin
TIGRIS_ENDPOINT = "https://t3.storage.dev"
TIGRIS_REGION = "auto"
TIGRIS_BUCKET = "prisma-mods"
DATABASE_URL = "d1:DB"
ALLOWED_ORIGINS = "tauri://localhost,http://localhost:1420,http://localhost:5173"
```

Binding D1: `DB`, database `prisma-launcher`, `database_id = 979fa4fe-d784-4f04-8a11-18902883b094`.

Secretos en Cloudflare, nunca en el repo ni en el chat:

```
TIGRIS_ACCESS_KEY_ID
TIGRIS_SECRET_ACCESS_KEY
DATABASE_AUTH_SECRET
FOUNDER_USERNAME
FOUNDER_PASSWORD_HASH
```

Frontend: `.env.example` define `VITE_STORAGE_WORKER_URL` sin dominio hardcodeado real. El valor se inyecta en el bundle; no es secreto.

---

## 4. Reglas duras

1. Capacidad vigente: **5_000_000_000** bytes totales por bucket/cuenta (5 GB decimales), sin margen porcentual. El archivo debe caber entero en la cuenta asignada.
2. Reservas atómicas en D1; commit al cerrar, liberación en cancelación o fallo.
3. SHA-256 por streaming, sin archivos completos en RAM ni en el Worker.
4. Presign de descarga: **3600 s** (`PRESIGN_SECONDS`, `MAX_PRESIGN_SECONDS`).
5. Autorización en backend. Gestión de cuentas solo Founder. Cifrado AES-256-GCM de secretos en D1.
6. Credenciales Tigris solo en secretos del Worker / archivos locales del entorno. Nunca en frontend, logs ni chat.
7. WARP permanece conectado. No desconectarlo ni proponer desconectarlo.
8. No usar las 3 cuentas Yeap creadas por killywilly. No automatizar CAPTCHA/anti-bot.
9. No falsificar pago. El bucket es privado; ya no hace falta método de pago verificado para descargas.
10. `tools/yeap/` queda fuera del commit de migración.

---

## 5. Estado implementado

### Worker

- `worker/index.js`: router, health, `/api/auth/me`, capacidad, uploads, admin, 404 y errores.
- `worker/schema.sql`: usuarios, cuentas, credenciales cifradas, mods, reservas, sesiones, partes y auditoría.
- `worker/src/crypto.js`: AES-256-GCM, PBKDF2, HMAC, SHA-256 base64/hex, JWT-like HMAC.
- `worker/src/auth.js`: login, sesión, `requireUser`, `requireFounder`, confirmación de password.
- `worker/src/repository.js`: D1 con `batch` para reserva/commit/liberación atómicos. `changes()` lee `result?.changes` o `result?.meta?.changes`; ese era el punto roto del flujo de aprovisionamiento.
- `worker/src/provision.js`: `/run`, `/stop`, `/next`, `/complete`, `/fail`, idempotencia por `manual:${uuid()}` y `scheduled:${day}:${count}`, backoff y cancelación de jobs activos sin items. `/stop` conserva `enabled`; `/cancel` lo desactiva.
- `worker/src/provider.js`: Tigris S3, multipart, presign de partes y descarga, HEAD con checksum, inventario paginado.
- `worker/src/uploads.js`: initiate, sign-parts, complete, abort, status; duplicados por SHA-256.
- `worker/src/downloads.js`: enlace permanente -> 302 con firma nueva; `/api/mods/{publicId}/verify` hace `Range: bytes=0-0` server-side y responde JSON sin exponer la URL firmada.
- `worker/src/provider.js`: `verifyDownload()` consumes el rango de un byte y cancela el stream.
- `worker/src/admin.js`: cuentas, rotación/revocación, inventario, capacidad y auditoría.
- `tests/worker.test.mjs`: 32 checks del contrato.

### Frontend

- `src/utils/fileserver/s3.js`: `Sha256`, base64, lectura local por chunks, `hashLocalFile`, `readLocalPart`. Sin SigV4.
- `src/utils/fileserver/tigrisClient.js`: cliente HTTP del Worker, token en `localStorage`, URLs permanentes, wrappers admin. Sin AWS SDK.
- `src/utils/fileserver/storageManager.js`: orquestador, límites, multipart por lotes de 4, reintentos, cancelación, abort automático, verificación de link.
- `src/components/Creator.jsx`: login del storage, uso/capacidad, subida con progreso y cancelación, link permanente, verificación real y panel Founder de cuentas.
- `tests/sigv4.test.mjs`: 54 checks del contrato privado, SHA-256, límites decimales, roles, dashboard, tabs, filtro de Buckets, historial sin secretos y métricas a 5 GB.
- `.env.example`: `VITE_STORAGE_WORKER_URL`.
- `.gitignore`: `.env.*` con excepción para `.env.example`.

### Dashboard, roles y aprovisionamiento

- `src/utils/roles.js`: bloque `member`, `activated`, `tester`, `developer`, `Founder`; `FEATURE_ROLE_COMBO_ENABLED` como interruptor único de UI y Worker.
- `src/components/dashboard/PageHeader.jsx`: título "Dashboard", cuatro botones cuadrados y franja separadora. El dashboard se monta dentro de `<main className="main-content">`; sidebar y barra nativa quedan intactas.
- `src/components/dashboard/SecondaryNav.jsx`: columna fija con "Storage" seleccionado.
- `src/components/dashboard/TabPanel.jsx`: pestañas Stats/Worker/Buckets con subrayado amarillo `#ffd400`.
- `src/components/dashboard/StatsTab.jsx`: métricas del launcher, capacidad, reservas y aprovisionamiento.
- `src/components/dashboard/WorkerTab.jsx`: envuelve `PrismaStorageManager` (configuración e historial).
- `src/components/dashboard/BucketsTab.jsx`: envuelve `PrismaBucketsManager` (cuentas reales y credenciales).
- `src/components/PrismaDashboardManager.jsx`: shell del dashboard, autorización por rol y carga de métricas.
- `src/components/PrismaStorageManager.jsx`: configuración del Worker, ejecución/cancelación e historial de creación sin credenciales. Botón único verde suave que alterna a «Cancelar corridas»; los text boxes no se re-sincronizan tras ejecutar ni al guardar.
- `src/components/PrismaBucketsManager.jsx`: cuentas del pool, inventario, paginación de 3 en 3 y revelado de secretos con confirmación.
- `src/utils/fileserver/storageEntries.js`: renombrado `Bucket #N`, paginación, `mergeEntries()` y `buildHistory()`.
- `src/utils/fileserver/provisionAgent.js`: wrappers Tauri `start_provision_agent`, `stop_provision_agent` y `provision_agent_status`.
- `worker/src/provision.js`: jobs de aprovisionamiento, idempotencia, backoff y cancelación. No hay comandos own-window; se conserva la decoración nativa de Tauri.
- `tools/tigris/provision-agent.cjs`: agente Playwright que crea bucket y access key en Tigris y reporta `/complete` o `/fail`; secretos bajo `PROVISION_STATE_DIR`/`WORKER_SECRETS_PATH`, nunca impresos.
- `worker/src/auth.js` + `/api/auth/select-role`: emite token con el rol real elegido, no con el rol declarado por el cliente.
- `src-tauri/src/lib.rs`: comandos `start_provision_agent`, `stop_provision_agent` y `provision_agent_status`; la ventana `main` conserva decoración nativa, sin comandos own-window.

AWS SDK sigue en `package.json` porque lo usa el **Worker** (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`). No se importa desde `src/`.

---

## 6. Estado real fuera del repo

- Cuenta Tigris creada y verificada. Bucket `prisma-mods` en región `auto`, privado.
- Access key real con permiso `ReadWrite` sobre ese bucket; valor solo en archivo local del entorno.
- Cloudflare: sesión OAuth activa, esquema D1 aplicado y Worker desplegado en la URL indicada arriba. `VITE_STORAGE_WORKER_URL` apunta a ese Worker.
- Config live: `enabled:true`, `intervalHours:24`, `batchSize:1`, `maxPerDay:100`, `bucketPrefix:"prisma-mods-"`, `bucketSuffix:""`, actualizada `2026-11-26T00:53:43.353Z`.
- Corrida `76037e4c-...` / item `0a999360-...` (`prisma-mods-3`): cancelada con `form: sin campo #email`. Causa corregida propagando el `state` de Auth0 en `submitSignup()`.
- Corrida `08f02958-...` / item `303bb0e4-...` (`prisma-mods-4`): cancelada con `signup: Turnstile sin token`. No se automatiza CAPTCHA ni anti-bot. `/stop` dejó `enabled:true` y `nextRunAt` en el siguiente intervalo.
- Corrida `ec9a3481-...` / item `9d85e979-...` (`prisma-mods-5`): creada por la prueba del botón verde y cancelada con `/stop`, sin error. No se automatiza CAPTCHA ni anti-bot.
- Los tres buckets cancelados no aparecen en Buckets; quedan sólo en el historial de Worker con borde rojo y su razón (`prisma-mods-5` sin error).
- Estado final del Worker: `running:0`, `enabled:true`. No ejecutar más corridas live salvo que se pida.
- No se usaron las 3 cuentas Yeap previas. No se falsificó pago.
- `prisma-storage/wrangler.jsonc` (Worker TypeScript independiente) todavía tiene `database_id = "REPLACE_WITH_D1_DATABASE_ID"`; no es la ruta activa del launcher.

---

## 7. Estado de cierre y próximo paso concreto

1. El Worker ya está desplegado. Para redeployar tras un cambio:

```powershell
npm run worker:deploy
```

2. Reiniciar la instancia de Tauri dev para cargar los comandos Rust nuevos:

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9223'; npm run tauri dev
```

Comprobaciones cerradas en este tramo:

- CDP en vivo después del reinicio: `dashboardOpen:true`, `insideMain:true`, `sidebarVisible:true`, tabs `Stats`/`Worker`/`Buckets`. Worker: `failed:3`, `redCards:3`, `revealButtons:0`, `articleCount:3`. Buckets: `revealButtons:2`, `articleCount:2`, `pagination:1`, `runButton:0`.
- Botón único: `saveKeptInputs:true`, `runKeptInputs:true`, `cancelKeptInputs:true`. Reposo `rgb(127, 174, 139)`; en corrida «Cancelar corridas» con `rgba(150, 30, 30, 0.75)`; vuelve a verde al cancelar. `/stop` conservó `enabled:true` y `running:0`.
- DOM del Worker sin credenciales: `tigrisId:0`, `tigrisSecret:0`, `awsSignature:0`, `bearer:0`, `passwordLabel:0`, `accessKeyLabel:0`, `revealButtons:0`.
- Escaneo de `dist/` y logs del entorno: `scannedFiles:19`, `findings:{}` para `tid_`, `tsec_`, `X-Amz-Signature`, `X-Amz-Credential`, `Bearer` y `authToken`.

---

## 8. Verificación real pendiente

Checks que deben salir bien contra Cloudflare + Tigris:

- `GET /health` sin auth.
- `POST /api/auth/login` con Founder y token sin hash.
- `GET /api/storage/capacity` con `totals.inventoryObjects`.
- `POST /api/uploads/initiate` con reserva atómica y `downloadUrl` permanente.
- `sign-parts` con `expiresIn = 3600` y `x-amz-checksum-sha256` firmado.
- PUT directo de cada parte y ETag devuelto.
- `complete` con checksum remoto coincidente y reserva convertida en uso.
- `GET /mods/{publicId}/download`: **302**, `Location` firmado fresco, sin persistir la URL.
- `GET /api/mods/{publicId}/verify`: `Range: bytes=0-0` server-side -> JSON `available: true`, `status: 206`.
- Duplicado por SHA-256 sin reservar capacidad dos veces.
- Rechazo de 5 GB + 1 byte y de cualquier exceso de cuota antes de leer bytes.
- `abort` libera reserva y cancela multipart en Tigris.
- Panel Founder: crear cuenta, rotar/revocar, inventario, auditoría; secretos nunca en logs.
- Bundle `dist/` sin credenciales, `tid_`, `tsec_`, `X-Amz-Signature` ni `@aws-sdk`.
- Dashboard dentro de `.main-content`: sidebar visible, barra de título e icono nativos sin cambios, encabezado, columna Storage y pestañas Stats/Worker/Buckets; el subrayado sigue a la pestaña activa y usa el acento configurable del launcher. Buckets excluye items sin cuenta creada.
- Ventana con decoraciones nativas: arrastre, minimizar, maximizar/restaurar y cerrar controlados por el sistema.

---

## 9. Trampas conocidas

- El bucket es privado: no buscar `HEAD público` ni URLs `t3.tigrisbucket.io`.
- `MAX_PRESIGN_SECONDS` era 7 días en el diseño viejo; ahora es 3600 en los tres módulos.
- `checkUploadSize()` usa decimal GB, no `1024 ** 3`.
- `tigrisClient.js` tiene `setStorageWorkerUrl()` para pruebas embebidas; no guarda dominios en el repo.
- El importador `src-tauri/src/bin/import_fileserver_secret.rs` es legacy de Stronghold; la migración activa no depende de él.
- Base `87f20d6` ya pusheada; no commitear `tools/yeap/` ni credenciales.
- `mergeEntries()` sólo crea entradas a partir de cuentas reales del pool; un item pendiente, fallido o cancelado nunca debe aparecer en Buckets.
- `buildHistory()` deriva hitos y razones de datos públicos del item; no incluye credenciales.
- D1 devuelve `meta.changes` en `batch()`; leer sólo `result.changes` rompe la reserva y el aprovisionamiento.
- El signup de Tigris necesita el `state` de Auth0; sin él responde «Oops!, something went wrong». Turnstile sin token no se automatiza.
