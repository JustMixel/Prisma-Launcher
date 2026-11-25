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

Rama `dev`. Base ya pusheada: `87f20d6`. Los cambios de esta migración siguen sin commit.

| Cambio | Comando |
|---|---|
| Regresión y contrato Worker | `npm test` |
| Frontend | `npm run build` |
| Rust | `cargo check --manifest-path src-tauri\Cargo.toml` |
| Rust release | `cargo build --manifest-path src-tauri\Cargo.toml` |
| Worker local | `npm run worker:dev` |
| Deploy | `npm run worker:deploy` |

Última corrida válida en este tramo:

- `npm test` ✅ 28 checks de contrato frontend + 19 checks del Worker.
- `npm run build` ✅ Vite 7.3.7, 94 módulos, bundle JS 458.63 kB.
- `cargo check` ✅.
- `cargo build` ✅; warnings `LNK4099` de `libsodium.pdb`, no afectan el binario.
- `wrangler` 4.168.0 instalado como devDependency.

---

## 3. Objetivo y arquitectura activa

El bucket Tigris es **privado**. El launcher nunca ve credenciales del proveedor, object keys internos ni URLs firmadas persistidas.

```
Launcher (Tauri/React)
  -> Worker de Cloudflare (D1 + secretos)
     -> Tigris S3 privado (prisma-mods)
```

- Link permanente: `https://TU-WORKER.workers.dev/mods/{publicId}/download`.
- Ese endpoint hace lookup por UUID público, valida estado y devuelve **302** a un presign GET fresco de **3600 s**.
- La subida es multipart directa cliente -> Tigris: el Worker firma lotes de hasta 4 partes con `x-amz-checksum-sha256` incluido en la firma.
- Cada parte se sube con PUT directo; Tigris valida el SHA-256 por parte. El cierre.verifica checksum remoto con `HeadObject`.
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

Binding D1: `DB`, database `prisma-launcher`, `database_id` pendiente de reemplazar.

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

1. Límites decimales: **9_500_000_000** bytes por archivo (9.5 GB) y **10_000_000_000** bytes totales (10 GB).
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
- `worker/src/repository.js`: D1 con `batch` para reserva/commit/liberación atómicos.
- `worker/src/provider.js`: Tigris S3, multipart, presign de partes y descarga, HEAD con checksum, inventario paginado.
- `worker/src/uploads.js`: initiate, sign-parts, complete, abort, status; duplicados por SHA-256.
- `worker/src/downloads.js`: enlace permanente -> 302 con firma nueva; `/api/mods/{publicId}/verify` hace `Range: bytes=0-0` server-side y responde JSON sin exponer la URL firmada.
- `worker/src/provider.js`: `verifyDownload()` consumes el rango de un byte y cancela el stream.
- `worker/src/admin.js`: cuentas, rotación/revocación, inventario, capacidad y auditoría.
- `tests/worker.test.mjs`: 19 checks del contrato.

### Frontend

- `src/utils/fileserver/s3.js`: `Sha256`, base64, lectura local por chunks, `hashLocalFile`, `readLocalPart`. Sin SigV4.
- `src/utils/fileserver/tigrisClient.js`: cliente HTTP del Worker, token en `localStorage`, URLs permanentes, wrappers admin. Sin AWS SDK.
- `src/utils/fileserver/storageManager.js`: orquestador, límites, multipart por lotes de 4, reintentos, cancelación, abort automático, verificación de link.
- `src/components/Creator.jsx`: login del storage, uso/capacidad, subida con progreso y cancelación, link permanente, verificación real y panel Founder de cuentas.
- `tests/sigv4.test.mjs`: 27 checks del contrato privado, SHA-256, límites decimales y ausencia de firma/credenciales en frontend.
- `.env.example`: `VITE_STORAGE_WORKER_URL`.
- `.gitignore`: `.env.*` con excepción para `.env.example`.

AWS SDK sigue en `package.json` porque lo usa el **Worker** (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`). No se importa desde `src/`.

---

## 6. Estado real fuera del repo

- Cuenta Tigris creada y verificada.
- Bucket `prisma-mods` en región `auto`.
- Access key real con permiso `ReadWrite` sobre ese bucket; valor solo en archivo local del entorno.
- No se evadió CAPTCHA ni anti-bot. No se falsificó información de pago.
- Cloudflare: `wrangler whoami` reportó sesión ausente. `wrangler login` abrió el navegador pero expiró esperando aprobación OAuth; deploy y D1 siguen pendientes. `database_id` sigue siendo placeholder.

---

## 7. Próximo paso concreto

1. Instalar/verificar auth de Wrangler en la máquina local, sin imprimir tokens:

```powershell
node_modules\.bin\wrangler whoami
```

2. Crear la D1 y copiar el `database_id` a `wrangler.toml`:

```powershell
node_modules\.bin\wrangler d1 create prisma-launcher
node_modules\.bin\wrangler d1 execute prisma-launcher --file=worker\schema.sql
```

3. Setear secretos con el valor leído desde el archivo local, sin mostrarlo:

```powershell
Get-Content "<archivo-local-de-credenciales>" | node_modules\.bin\wrangler secret put TIGRIS_ACCESS_KEY_ID
```

Repetir para `TIGRIS_SECRET_ACCESS_KEY`, `DATABASE_AUTH_SECRET`, `FOUNDER_USERNAME` y `FOUNDER_PASSWORD_HASH`.

4. Desplegar:

```powershell
npm run worker:deploy
```

5. Configurar `VITE_STORAGE_WORKER_URL` con la URL real del Worker en el `.env` local y repetir `npm run build`.

---

## 8. Verificación real pendiente

 checks que deben salir bien contra Cloudflare + Tigris:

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
- Rechazo de 9.5 GB + 1 byte y de total >10 GB antes de leer bytes.
- `abort` libera reserva y cancela multipart en Tigris.
- Panel Founder: crear cuenta, rotar/revocar, inventario, auditoría; secretos nunca en logs.
- Bundle `dist/` sin credenciales, `tid_`, `tsec_`, `X-Amz-Signature` ni `@aws-sdk`.

---

## 9. Trampas conocidas

- El bucket es privado: no buscar `HEAD público` ni URLs `t3.tigrisbucket.io`.
- `MAX_PRESIGN_SECONDS` era 7 días en el diseño viejo; ahora es 3600 en los tres módulos.
- `checkUploadSize()` usa decimal GB, no `1024 ** 3`.
- `tigrisClient.js` tiene `setStorageWorkerUrl()` para pruebas embebidas; no guarda dominios en el repo.
- El importador `src-tauri/src/bin/import_fileserver_secret.rs` es legacy de Stronghold; la migración activa no depende de él.
- Base `87f20d6` ya pusheada; no commitear `tools/yeap/` ni credenciales.
