# Informe: API del reino Prisma (server Express + MySQL/TiDB)

> Documento autocontenido para revisiÃ³n externa (IA o persona). Describe quÃ© es la
> API, quÃ© hace y quÃ© necesita para ser hosteada 24/7. Sin credenciales ni valores
> de entorno: sÃ³lo nombres de variables y su propÃ³sito.
>
> Fecha: 22/12/2026 Â· Repo: Prisma Launcher (Tauri + React + backend Express)

---

## 1. Resumen ejecutivo

- El producto tiene tres "APIs" y **sÃ³lo una necesita hosting**: el API del reino,
  el backend Express que sirve datos a la PCN, la Store, el perfil, la moderaciÃ³n y
  el testing.
- Las otras dos no se hostean: el **fileserver Worker** (Cloudflare Worker + Tigris)
  ya vive gratis en Cloudflare, y el **IPC de Tauri** corre dentro de la app de escritorio.
- La base de datos del reino **ya estÃ¡ hosteada en TiDB Cloud** (protocolo MySQL 8).
  Lo que falta es dÃ³nde corre el proceso Node que habla con ella.
- Tipo de API: **REST pragmÃ¡tico sobre HTTP + JSON** (Express 5). Recursos RESTful en
  lo grueso, con acciones RPC puntuales (`/visibility`, `/complete`, `/retry`, `/login`).
  AutenticaciÃ³n por sesiÃ³n opaca con `Authorization: Bearer`, no JWT en el reino.
- No hay WebSockets, GraphQL, gRPC ni colas: todo es request/response.

## 2. Identidad tÃ©cnica

| Campo | Valor |
|---|---|
| Lenguaje | Node.js 24, ESM (`"type": "module"`) |
| Framework | Express 5 (`server/package.json`: `express ^5.3.0`) |
| Middleware | `cors`, JSON con lÃ­mite 32 MB, logger de mÃ©todo/ruta |
| Base de datos | MySQL 8 por protocolo, vÃ­a `mysql2` (hoy TiDB Cloud) |
| Correo | `nodemailer` (SMTP; en desarrollo escribe en `server/outbox/`) |
| Puerto | `PORT` (default 3000), HTTP plano: TLS se termina delante |
| Entrypoint | `server/index.js` |
| Dependencias del server | `express`, `cors`, `dotenv`, `nodemailer`, `mysql2` |
| Peso | API pequeÃ±a: 1 GB de RAM y 1 vCPU sobran |

## 3. CÃ³mo arranca

1. `dotenv/config` carga `server/.env` (nunca versionado).
2. `validateEnvironment()` falla claro si `PORT` no es entero o falta `MYSQL_PASSWORD`.
3. Corre las **migraciones versionadas** (`server/db/mysql/migrations/001â€¦027`)
   contra la BD, con reintentos con backoff si la BD estÃ¡ dormida (TiDB escala a cero).
4. Resuelve el **tenant** (fila `servers` por slug; `PRISMA_SERVER_SLUG`, default
   `prisma-main`) y lo auto-registra desde `instance-info.json` si falta.
5. Escucha en `PORT`. `/health` responde sin tocar la BD.

Si algo falla, registra el motivo y sale con cÃ³digo 1; el supervisor lo reinicia.

## 4. Multi-reino (multi-tenant)

- Cada reino es una fila en `servers` (slug, nombre, subtÃ­tulo, protocolo) y sus
  datos llevan `server_id`.
- Un mismo proceso sirve un reino; la app apunta al reino activo desde su pestaÃ±a
  ConexiÃ³n (`prisma-servers` / `prisma-active-server` en el cliente).
- Un reino externo no puede mezclar datos con otro: todas las consultas filtran
  por `server_id`.

## 5. AutenticaciÃ³n, roles y protecciones

- Login usuario/correo/@tag + contraseÃ±a; hash **scrypt**.
- Emite una **sesiÃ³n opaca** guardada en la BD (`createSession`) que viaja como
  `Authorization: Bearer <token>`; las rutas sensibles exigen sesiÃ³n y que la
  identidad pedida coincida con la sesiÃ³n.
- Roles: `member`, `activated`, `tester`, `developer`, `administrator`, `Founder`.
  Founder es el Ãºnico rol con privilegios de administraciÃ³n del reino.
- ProtecciÃ³n del fundador: la fila marcada no puede editarse/borrarse por roles
  inferiores; en TiDB no hay triggers y la protecciÃ³n se valida en la aplicaciÃ³n.
- Fundador global: aserciÃ³n firmada por el reino emisor; el cliente verifica la
  firma con la pÃºblica embebida en el nÃºcleo.
- Rate limits propios en auth, assets, admin, etc. (`server/utils/rateLimit.js`).
- VerificaciÃ³n de correo con cÃ³digo/token y activaciÃ³n de cuenta.

## 6. QuÃ© hace (mapa por dominio)

Los routers viven en `server/Routes/` y se montan en cadena bajo `/api`:

| Router | Dominio | Capacidades representativas |
|---|---|---|
| `mysqlPlatformRoutes` | Plataforma | `/server/info` (identidad de la instancia desde su almacÃ©n) |
| `mysqlCatalogRoutes` | CatÃ¡logo/Store | listado y detalle de mods, versiones, media, reseÃ±as de mods y DLCs |
| `mysqlAuthRoutes` | Cuentas | login, registro, verificaciÃ³n, recuperaciÃ³n de usuario/clave/credenciales, reset, `/auth/me`, logout, usuarios y perfil |
| `mysqlProjectsRoutes` | PCN | proyectos (alta/ediciÃ³n), versiones, visibilidad publicar/ocultar, grupos, invitaciones, solicitudes |
| `mysqlMediaDlcsRoutes` | PCN | multimedia del proyecto y DLCs por proyecto |
| `mysqlTestingRoutes` | Testing | Kanban por proyecto, reportes y secciones de reportes |
| `mysqlModerationRoutes` | AdministraciÃ³n | sanciones, moderaciÃ³n de usuarios/mods/grupos, denuncias |
| `mysqlSocialRoutes` | Social/PCN | publicaciones, comentarios, reacciones, follows, notificaciones, insignias, actividad, recomendaciones, `/assets` (hospedaje de imÃ¡genes) |

Funciones de producto que cubre: Store y detalle de mods, biblioteca/perfil social,
cuenta y privacidad, PCN de creadores (proyectos, versiones, DLCs, media), testing
con Kanban y reportes, moderaciÃ³n administrativa, identidad de reino y recuperaciÃ³n
de credenciales por correo.

## 7. Contrato HTTP

- Respuestas JSON; errores de dominio como `{ "error": "mod_not_found" }` y 404
  JSON estable para rutas inexistentes (nunca HTML de Express).
- LÃ­mite de cuerpo: `express.json({ limit: "32mb" })` para portadas e imÃ¡genes de
  reportes en data URL.
- CORS abierto (el webview del launcher es el cliente).
- `/health` â†’ `{ ok: true, service: "prisma-server", backend, mode, uptimeSeconds }`.
- Errores no controlados: JSON `internal_error`, log `[error]` con mÃ©todo, ruta y stack.
- `uncaughtException` termina el proceso con cÃ³digo 1 (el supervisor lo levanta).

## 8. Lo que la API NO hace

- No guarda los paquetes de mods: eso vive en el fileserver Worker/Tigris.
- No se conecta a Tigris directamente ni maneja credenciales de buckets.
- No tiene WebSockets, GraphQL, gRPC ni tareas en segundo plano.
- No sirve el frontend (la app es Tauri/React).
- No expone credenciales: los secretos sÃ³lo viven en el entorno del server.

## 9. QuÃ© necesita para ser hosteada

### 9.1 Infraestructura
- Un host 24/7 (VM chica) o contenedor siempre activo.
- TLS/dominio delante: Caddy, Nginx + certbot o Cloudflare Tunnel (el server escucha HTTP plano).
- Monitoreo externo de `/health` cada 60 s (UptimeRobot, cron, healthchecks).
- Reinicio automÃ¡tico: Docker `restart: unless-stopped`, PM2 o systemd.

### 9.2 Runtime
- Node 24.
- `npm ci --omit=dev` dentro de `server/` (necesita `server/package-lock.json`).
- Copia de `src/assets` porque `server/index.js` sirve `/static` desde `../src/assets`.
- `server/index.js` como entrypoint; migraciones al arrancar.

### 9.3 Variables de entorno (sÃ³lo nombres)
Obligatorias para arrancar con MySQL: `MYSQL_PASSWORD` (y `PORT` vÃ¡lido si se define).
ConfiguraciÃ³n tÃ­pica:
- Servidor: `PORT`, `PRISMA_DATA_BACKEND`, `PRISMA_SERVER_SLUG`, `PRISMA_INSTANCE_INFO_FILE`.
- Base de datos: `MYSQL_HOST`, `MYSQL_PORT` (TiDB usa 4000), `MYSQL_USER`, `MYSQL_PASSWORD`,
  `MYSQL_DATABASE`, `MYSQL_SSL`, `MYSQL_SSL_CA`, `MYSQL_SSL_VERIFY`, `MYSQL_POOL_LIMIT`,
  `MYSQL_CONNECT_TIMEOUT_MS`, `PRISMA_DB_ENGINE`.
- Correo: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_REPLY_TO`.
- ImÃ¡genes: `IMGBB_API_KEY` (opcional), `ASSETS_DIR`, `ASSETS_PUBLIC_URL`.
- Fundador global: `PRISMA_GLOBAL_FOUNDER_SUBJECT`, `PRISMA_FOUNDER_SIGNING_KEY_PATH`
  (o `PRISMA_FOUNDER_SIGNING_PRIVATE_KEY_PEM`), `PRISMA_FOUNDER_PUBLIC_KEY_X`.
- Siembra (sÃ³lo al crear un reino): `PRISMA_SEED_PROFILE`, `PRISMA_FOUNDER_USERNAME`,
  `PRISMA_FOUNDER_PASSWORD`, `PRISMA_FOUNDER_DISPLAY_NAME`.
- Backup: `BACKUP_DIR`, `BACKUP_REMOTE_DIR`.
- Desarrollo (nunca en producciÃ³n): `PRISMA_EXPOSE_VERIFICATION_TOKEN`.

### 9.4 Base de datos
- TiDB Cloud ya existente: alcanza con `MYSQL_HOST`/`PORT=4000`/TLS.
- Las migraciones corren solas al arrancar; en TiDB se omite la 019 (triggers).
- Privilegios mÃ­nimos recomendados: `SELECT, INSERT, UPDATE, DELETE` sobre la base;
  `DROP`/DDL sÃ³lo durante el despliegue de migraciones.
- Backups: `scripts/backup-db.mjs` (dump gzip, retenciÃ³n, copia opcional a `BACKUP_REMOTE_DIR`).

### 9.5 Disco persistente
- `ASSETS_DIR` (imÃ¡genes subidas si no hay imgbb), `server/outbox/` si no hay SMTP y logs.
- El dump de backup local si no hay destino externo.

### 9.6 Red y accesos
- Entrada: un puerto pÃºblico (idealmente 443 con TLS delante).
- Salida: TiDB (4000/TLS), SMTP (587), fileserver Worker (443) si se enlazan paquetes, imgbb si se usa.

## 10. Opciones de hosting 24/7 gratis (22/12/2026)

| OpciÃ³n | Â¿24/7 real? | Costo | Requisito |
|---|---|---|---|
| **Oracle Cloud Always Free** (recomendada) | SÃ­ | $0 permanente (2 VM AMD micro o 2 OCPU/12 GB ARM, 200 GB disco) | Tarjeta sÃ³lo para verificar; riesgo de reclamo si la VM queda 7 dÃ­as ociosa |
| Fly.io Free | SÃ­ si no se apaga | $5/mes de uso gratis con tarjeta | Tarjeta; mÃ¡quina mÃ­nima ~$2.19/mes |
| Google Cloud free tier (e2-micro) | SÃ­ en regiones elegidas | $0 dentro del tier | Cuenta con tarjeta |
| Render Free | No: duerme a los 15 min | $0 | SÃ³lo pruebas |
| Railway / Koyeb free | Duermen o exigen plan pago | â€” | Descartadas |
| Cloudflare Workers | SÃ­ | $0 hasta 100k req/dÃ­a | HabrÃ­a que reescribir el API (no corre Express/mysql2) |

## 11. Despliegue propuesto (con TiDB ya existente)

1. Crear la VM (Oracle Always Free, Ubuntu 24.04) y abrir sÃ³lo SSH y 443.
2. Instalar Docker + Compose, copiar el repo.
3. `server/.env` con MySQL TLS a TiDB y el resto de variables.
4. Levantar sÃ³lo el servicio `server` (sin el MySQL local del compose) apuntando a TiDB.
5. Poner Caddy o Cloudflare Tunnel delante para TLS y dominio.
6. Conectar el monitoreo de `/health` y la tarea de backup diaria.
7. Verificar: `/health` 200, login Founder, Store, y una subida real.

## 12. Estado actual y pendientes

- Hoy el API corre en `localhost:3000` en la PC del operador, contra TiDB Cloud.
- Ya desplegado y verificado: fileserver Worker (`fe22a667`, 22/12), migraciones 001â€“027, e2e de publicaciÃ³n completo en un reino efÃ­mero.
- Pendiente para cerrar el hosting: elegir el proveedor (recomendado Oracle Always Free), crear la cuenta/VM y decidir si se usa dominio propio o el tunnel gratuito. Es la decisiÃ³n que bloquea el Ã­tem de release.
