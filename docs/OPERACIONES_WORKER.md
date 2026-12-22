# OPERACIONES_WORKER â€” Fileserver (Worker + D1 + Tigris)

Runbook del almacenamiento de archivos del launcher: quÃ© estÃ¡ desplegado,
cÃ³mo se despliega/rota/migra, cÃ³mo se provisionan cuentas y quÃ© depende
de la red. Verificado el 16/12/2026 (Â§225).

## Estado productivo verificado (16/12/2026)

- **Worker** `prisma-launcher-storage` en `workers.dev`:
  `GET /health` â†’ `200 {"ok":true,"service":"prisma-storage"}`.
  Ãšltimo despliegue conocido: versiÃ³n `c695ae8b` del 2026-12-05
  (`wrangler deployments list`). Sin dominio custom: `workers_dev = true`
  y `PUBLIC_BASE_URL` vacÃ­o en `wrangler.toml`.
- **Secretos presentes por nombre** (`wrangler secret list`, valores sÃ³lo
  en Cloudflare): `DATABASE_AUTH_SECRET`, `FOUNDER_USERNAME`,
  `FOUNDER_PASSWORD_HASH`, `TIGRIS_ACCESS_KEY_ID`,
  `TIGRIS_SECRET_ACCESS_KEY`.
- **D1** `prisma-launcher` (binding `DB`): tablas reales alineadas con
  `worker/schema.sql` + migraciones `002` (distributed uploads) y `003`
  (lease de provisiÃ³n). La 002 **faltaba** en remoto; se aplicÃ³ el
  16/12/2026 con `wrangler d1 execute --remote --file
  worker/migrations/002_distributed_uploads.sql` y se verificÃ³
  (`distributed_objects` creada, columnas `distributed_object_id` /
  `shard_index` presentes).
- **Capacidad real**: 99 cuentas en `storage_accounts`, mÃ¡ximo
  `capacity_bytes` = 5.000.000.000, **0 sobre el tope**.

## Despliegue

Desde la raÃ­z del repo (la config vive ahÃ­; `main = worker/index.js`):

```powershell
npx wrangler deploy
npx wrangler deployments list   # confirmar la versiÃ³n activa
# verificaciÃ³n: GET https://<worker>/health -> 200
```

Rollback: `npx wrangler rollback` vuelve al despliegue anterior.
El cÃ³digo del repo puede ir por delante de lo desplegado: cada release
del launcher debe salir con un `wrangler deploy` fresco del mismo Ã¡rbol.

## Secretos: alta y rotaciÃ³n

Valores **nunca** en el repo (sÃ³lo nombres en `wrangler.toml`):

```powershell
npx wrangler secret put NOMBRE_DEL_SECRETO
```

- `TIGRIS_ACCESS_KEY_ID` / `TIGRIS_SECRET_ACCESS_KEY`: rotan creando una
  key nueva en la consola de Tigris y actualizando las credenciales de
  las cuentas desde el panel (rotate credentials); las ya guardadas
  estÃ¡n cifradas en D1.
- `DATABASE_AUTH_SECRET`: **no rota gratis** â€” de Ã©l derivan las claves
  AES-GCM que cifran las credenciales de buckets guardadas y las
  sesiones. Rotarlo sin re-cifrar esas credenciales las deja
  ilegibles. Cualquier rotaciÃ³n exige un plan de re-cifrado previo.
- `FOUNDER_USERNAME` / `FOUNDER_PASSWORD_HASH`: rotan con `secret put`
  (el hash se genera con el mismo esquema que usa el Worker; nunca el
  texto plano en el repo).

## Esquema D1: migraciones

- Base nueva: `wrangler d1 execute prisma-launcher --remote --file worker/schema.sql`.
- Evoluciones: archivos numerados en `worker/migrations/` (002
  distributed uploads, 003 lease de provisiÃ³n), en orden, con
  `wrangler d1 execute --remote --file <archivo>` o
  `wrangler d1 migrations apply prisma-launcher --remote`
  (`migrations_dir = "worker/migrations"` ya estÃ¡ en `wrangler.toml`).
- VerificaciÃ³n post-migraciÃ³n (lecturas):
  `SELECT name FROM sqlite_master WHERE type='table'`,
  `SELECT name FROM pragma_table_info('provision_items')` /
  `('upload_sessions')`.

## ProvisiÃ³n de cuentas/buckets (flujo soportado)

1. **Panel**: `PrismaStorageManager` (dashboard del Fundador) habla con
   los endpoints del Worker `/api/admin/provision/*` (config, run,
   status, next/claim, heartbeat, revive, stop, cancel, history).
   El Worker coordina jobs con **lease server-side** (300 s, heartbeat
   60 s): dos agentes nunca reclaman el mismo Ã­tem.
2. **Agente local** `tools/tigris/provision-agent.cjs`: hace el alta por
   navegador (Camoufox), crea el bucket privado y la access key acotada,
   y reporta por `/complete` o `/fail`. El par de keys se guarda antes
   de asignar permisos; los secretos viven en archivos locales del
   operador y en el Worker, nunca impresos ni en el repo.
3. **Legacy**: `tools/yeap/*` documenta la automatizaciÃ³n manual previa
   (ver su README); no es el camino de producciÃ³n, queda como
   herramienta de ops/respaldo.

El agente corre en la mÃ¡quina del operador (la que tenga navegador y la
conectividad que el alta necesite), no es parte del release.

## Capacidad: 5 GB por bucket/cuenta

- RÃ­gido, sin margen porcentual: `worker/config.js`
  (`DEFAULT_ACCOUNT_CAPACITY_BYTES = MAX_ACCOUNT_CAPACITY_BYTES =
  MAX_FILE_BYTES = 5_000_000_000`; un objeto distribuido suma shards
  acotados cada uno por el mismo tope).
- Worker: `validation.js` rechaza `capacityBytes` sobre el mÃ¡ximo;
  `uploads.js` rechaza archivos mayores que la capacidad disponible de
  la cuenta (usado + reservado).
- Cliente: `uploadPackage` consulta el uso real
  (`checkStorageUsage`) y rechaza antes de subir
  (`checkUploadSize`). Verificado en datos reales el 16/12/2026
  (99 cuentas, tope exacto, ninguna sobre capacidad).

## Conectividad y WARP

- El **runtime no depende de WARP**: el launcher habla HTTPS pÃºblico
  contra el Worker (`VITE_STORAGE_WORKER_URL`, workers.dev) y el Worker
  firma las URLs de Tigris (`https://t3.storage.dev`, buckets privados).
  Verificado: `/health` 200 y `t3.storage.dev` alcanzable (403 sin
  firmar, esperado). Sin referencias a WARP/localhost en `worker/src/`.
- Lo Ãºnico que histÃ³ricamente se apoyÃ³ en la conectividad local es el
  **agente de provisiÃ³n** (alta de cuentas por navegador contra
  Yeap/Tigris, sensible a IP/anti-bot). Si un alta falla desde una red,
  el agente se corre desde una red donde el alta funcione; el release
  (launcher + Worker) no necesita WARP.
- En el entorno de desarrollo el WARP no se apaga (regla del proyecto);
  la verificaciÃ³n de arriba es por anÃ¡lisis de cÃ³digo + endpoints
  reales alcanzables, no por toggle de la VPN.

## Pendiente conocido

- Redesplegado el 22/12 desde el Ã¡rbol actual (versiÃ³n `fe22a667`), con la tabla
  `assets` aplicada en la D1 remota. Cada release del launcher sigue saliendo
  con un `wrangler deploy` fresco del mismo Ã¡rbol.
- Dominio custom para el Worker: **se mantiene `workers.dev`** por ahora
  (gratuito y suficiente); se decide de nuevo junto con el canal de releases (Â§12).
- RotaciÃ³n calendarizada de secretos (con el plan de re-cifrado si toca
  a `DATABASE_AUTH_SECRET`).
- La primera subida real de un paquete contra el Worker desplegado ya se
  verificÃ³ el 22/12 (upload multipart, descarga Ã­ntegra por `Range` y completa,
  `/verify` 206 y borrado administrativo); el cierre end-to-end de la capacidad
  queda hecho.
