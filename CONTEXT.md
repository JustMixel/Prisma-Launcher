## File Server (Storage Manager: Worker privado + Tigris Storage)

Decisión activa: el bucket Tigris `prisma-mods` es **privado**. El launcher habla solo con un Cloudflare Worker; el Worker guarda secretos y credenciales cifradas en D1 y firma bajo demanda. El diseño anterior de bucket público, `t3.tigrisbucket.io` y presign de 7 días quedó descartado.

> Histórico: el diseño pasó por Mail.tm + Yeap Cloud, Tigris público, Backblaze B2 yYeap otra vez. Nada de eso es configuración activa.

### Arquitectura

- Link permanente: `https://TU-WORKER.workers.dev/mods/{publicId}/download`.
- El Worker busca el UUID público, valida el estado y devuelve 302 a un presign GET de Tigris con **3600 s** de validez.
- Verificación de UI: `GET /api/mods/{publicId}/verify` hace `Range: bytes=0-0` dentro del Worker y devuelve JSON; el launcher nunca sigue el redirect ni negocia CORS con Tigris.
- La URL firmada se genera en cada descarga; nunca se guarda en D1 ni en el frontend.
- Subida multipart directa cliente -> Tigris. El Worker firma lotes de 4 partes con `x-amz-checksum-sha256`; cada parte lleva SHA-256 y el cierre verifica el checksum remoto con `HeadObject`.
- El launcher calcula SHA-256 por streaming con bloques de 4 MiB; partes de 64 MiB; sin archivos completos en RAM ni en el Worker.
- Reservas atómicas en D1: initiate reserva, complete consume la reserva, abort/fallo la libera.
- Duplicados por SHA-256 reutilizan el enlace permanente sin reservar capacidad dos veces.

### Límites y reglas

- **9_500_000_000** bytes por archivo (9.5 GB decimal).
- **10_000_000_000** bytes totales (10 GB decimal).
- Rechazo antes de leer o subir cualquier byte.
- `MAX_PRESIGN_SECONDS = 3600` en `s3.js`, `tigrisClient.js` y `storageManager.js`.
- Credenciales Tigris nunca en chat, frontend, logs ni URLs. Solo secretos del Worker y archivos locales del entorno.
- Gestión de cuentas solo Founder; AES-256-GCM para secretos en D1; login HMAC + PBKDF2.
- WARP permanece conectado.
- No usar las 3 cuentas Yeap anteriores. No automatizar CAPTCHA/anti-bot. No falsificar pago.

### Archivos activos

- `worker/`: router, D1, provider Tigris, uploads, downloads, admin, crypto, auth y repositorio.
- `wrangler.toml`: variables, binding D1 y nombres de secretos. `database_id` pendiente.
- `worker/schema.sql`: esquema D1.
- `src/utils/fileserver/s3.js`: SHA-256 incremental y lectura local por chunks; sin SigV4.
- `src/utils/fileserver/tigrisClient.js`: cliente HTTP del Worker, token, link permanente y wrappers admin; sin AWS SDK.
- `src/utils/fileserver/storageManager.js`: validación de límites, multipart, reintentos, cancelación y verificación de descarga.
- `src/components/Creator.jsx`: login del storage, subida, link permanente y panel Founder.
- `.env.example`: `VITE_STORAGE_WORKER_URL`.
- `tests/sigv4.test.mjs`: 27 checks del contrato privado.
- `tests/worker.test.mjs`: 18 checks del Worker.

### Estado real

- Código y tests verdes: `npm test` ✅, `npm run build` ✅, `cargo check` ✅, `cargo build` ✅.
- Cuenta Tigris real creada; bucket `prisma-mods` en `auto`; access key real con permiso `ReadWrite` sobre ese bucket.
- Credenciales reales solo en archivo local del entorno, nunca en el repo ni en el chat.
- Wrangler 4.168.0 instalado. `wrangler login` expiró esperando aprobación OAuth; Cloudflare auth, D1 y deploy **pendientes**.

### Verificación pendiente

Antes de dar por terminado: crear D1, aplicar `worker/schema.sql`, setear secretos, desplegar Worker, configurar `VITE_STORAGE_WORKER_URL` y comprobar en vivo:

1. 302 del link permanente y firma fresca de 1 hora.
2. Descarga real con `Range: bytes=0-0` -> 206.
3. Multipart complete con checksum verificado.
4. Duplicados, límites y abort sin fugas de reserva.
5. Panel Founder sin secretos en logs ni bundle.
