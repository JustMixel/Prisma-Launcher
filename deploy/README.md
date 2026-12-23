# Despliegue del backend Prisma (§12)

Cómo correr el servidor (Node + MySQL) en producción con reinicio
automático, TLS terminado delante y monitoreo básico. El estado al
16/12/2026: empaquetado y procedimientos listos; falta provisionar el
host y el dominio (decisión de costo/dominio de dj).

## Variables de entorno

Toda la configuración vive en `server/.env` (formato en
`server/.env.example`). Al arrancar, el server valida y **falla claro**
si falta `MYSQL_PASSWORD` o si `PORT` no es un entero válido (§230).
Nunca se commitea `server/.env`.

**Privilegios mínimos en producción (§236):** el usuario MySQL de la app
no debe ser `root` ni tener `DROP` (en MySQL, `TRUNCATE TABLE` exige
`DROP`): basta `SELECT, INSERT, UPDATE, DELETE` sobre `prisma_launcher`
con grants por tabla para migraciones sólo durante el despliegue. Así,
ni un proceso comprometido de la app puede vaciar tablas, y la cuenta
fundadora protegida (triggers de la migración 018) ni siquiera puede
tocarse con `UPDATE`/`DELETE` directos. Quien sí tenga root del host/BD
puede siempre borrarlo todo: contra eso defienden las copias fuera del
host y la resiembra idempotente del fundador.

## Opción A — Docker Compose (recomendada)

Desde la raíz del repo, con `MYSQL_PASSWORD` en el entorno o en
`server/.env`:

```powershell
docker compose -f deploy/docker-compose.yml up -d --build
docker compose -f deploy/docker-compose.yml logs -f server   # logs del backend
```

- MySQL 8.4 con volumen `mysql-data` y healthcheck; el server espera a
  que MySQL responda antes de arrancar (las migraciones corren solas).
- `restart: unless-stopped` en ambos servicios (reinicio automático).
- Logs del server rotados por Docker (`json-file`, 10 MB x 5).
- Sembrar un reino nuevo: `PRISMA_SERVER_SLUG=<slug> node db/mysql/seedFromMock.mjs`
  dentro del contenedor server o contra el MySQL publicado.

## Opción B — PM2 en el host (sin Docker)

```powershell
npm ci            # en server/
pm2 start index.js --name prisma-server   # en server/, variables desde .env
pm2 save          # y pm2 startup para que sobreviva reinicios
```

## TLS y dominio (delante del server)

El server escucha HTTP plano en el puerto 3000: el TLS se termina en
un proxy delante, nunca en la app.

- **Caddy** (automático si el dominio resuelve al host):
  `midominio.example { reverse_proxy 127.0.0.1:3000 }`
- **Cloudflare Tunnel** (`cloudflared tunnel --url http://localhost:3000`):
  sin abrir puertos, certificado de Cloudflare en el borde.
- Nginx + certbot: `proxy_pass http://127.0.0.1:3000` con el bloque TLS
  habitual.

Salud: `GET /health` → `{"ok":true,"service":"prisma-server",...}`
(sin tocar la BD; refleja modo y uptime).

## Monitoreo básico y errores

- **Quién mira**: el operador (dj). **Dónde**: la salida del supervisor
  (`docker compose logs` / `pm2 logs`). Los errores no controlados se
  registran con método, ruta y stack (`[error] ...`/`[fatal] ...`) y la
  API responde JSON estable (`internal_error`), nunca HTML de Express.
- **Sonda**: cualquier monitor externo (cron, UptimeRobot, healthchecks)
  pegando a `/health` cada 60 s; si falla 3 veces seguidas, alerta al
  operador. `uncaughtException` sale con código 1 y el supervisor
  (`restart: unless-stopped` / PM2) lo levanta de nuevo.
- **En el cliente**: el `ErrorBoundary` deja los últimos 20 crashes en
  `localStorage["prisma-crash-log"]` del equipo afectado (fecha,
  mensaje y component stack) para adjuntarlos a un reporte. No hay
  telemetría externa: nada sale del equipo sin acción del usuario.
- **Backups**: `node scripts/backup-db.mjs` vuelca la base a
  `backups/prisma-<fecha>.sql.gz` con poda por antigüedad (14 días por
  defecto; requiere Docker y `MYSQL_PASSWORD`). Restaurar: descomprimir
  el `.sql.gz` y cargarlo con `docker compose exec -T mysql mysql -uroot
  -p<pass> prisma_launcher < archivo.sql`.
  - **Programación diaria** (§1): en Windows,
    `powershell -File scripts/install-backup-task.ps1` registra la tarea
    «Prisma Launcher Backup» (03:15, `-DryRun` para previsualizar,
    `-Unregister` para quitarla); en Linux, `deploy/backup.cron` trae la
    línea de cron equivalente. La contraseña nunca vive en el script ni
    en la tarea: va por el entorno (`MYSQL_PASSWORD`).
  - **Copia fuera del host** (§1): con `BACKUP_REMOTE_DIR` (o
    `--remote-dir=`) el dump verificado se copia además a ese destino
    (disco externo, SMB/UNC, mount de red); si la copia falla, el script
    sale con código 1. El destino concreto lo elige dj al provisionar.

## Opción C — BD administrada (TiDB Cloud Starter, Azure, Railway…)

El server usa `mysql2` contra cualquier servidor que hable el protocolo
MySQL. Para un proveedor administrado:

```env
MYSQL_HOST=<host del proveedor>
MYSQL_PORT=4000            # TiDB Cloud usa 4000; MySQL estándar, 3306
MYSQL_USER=<usuario>
MYSQL_PASSWORD=<password>
MYSQL_DATABASE=prisma_launcher
MYSQL_SSL=1                # obliga TLS (servidores administrados)
MYSQL_SSL_CA=C:\ruta\ca.pem # CA del proveedor, si la valida
MYSQL_POOL_LIMIT=10
```

- **TiDB Cloud Starter**: MySQL-compatible, 5 GiB gratis, endpoint
  público TLS. No soporta triggers: `runMigrations` detecta TiDB y
  registra `019_protected_founder_triggers` como aplicada sin ejecutarla.
  La protección de la cuenta fundadora queda en las verificaciones de
  la aplicación (sesión propia o aserción firmada) y en los privilegios
  mínimos del usuario. Si esa base se migra luego a MySQL real, borrar
  esa fila de `schema_migrations` para que los triggers se creen.
- Las migraciones corren al arrancar; el arranque reintenta con backoff
  si la BD está dormida (TiDB escala a cero).
- Backups con modo TCP (requiere `mysqldump` local):

```powershell
$env:MYSQL_PASSWORD="..."; $env:MYSQL_SSL="1"; $env:MYSQL_SSL_CA="C:\ruta\ca.pem"
node scripts/backup-db.mjs --mode=tcp --host=<host> --port=4000 --user=<usuario> --remote-dir=<destino externo>
```

## Actualizar

```powershell
docker compose -f deploy/docker-compose.yml up -d --build   # reconstruye y reinicia
```

## Opción D — Enzonic panel (en espera)

Alternativa gratuita evaluada el 22/12: el panel de Enzonic ofrece `node.js generic`
(512 MB RAM, 1 GB disco). El plan gratis se mantiene online con un check-in semanal;
el 24/7 automático es un add-on pago. Al registrarse, los servidores free entran en
**lista de espera**: hasta que se active el server no hay URL ni puerto que configurar.

Cuando se active, el despliegue es el mismo que en cualquier host Node:

1. Subir `server/` completo (con `package.json` y `package-lock.json`), `src/assets`
   para `/static` y el archivo CA de TiDB si se usa `MYSQL_SSL_CA`.
2. Cargar las variables de `server/.env` en el panel (nunca en el repo ni en el chat),
   con `PORT` igual al puerto asignado por el panel.
3. `npm ci --omit=dev` y arrancar `node index.js` desde `server/`.
4. Verificar `GET /health`, login del fundador, Store y una subida real.

El acceso ideal es una **API key del panel** (Pterodactyl-like: `Authorization: Bearer`),
para configurar archivos, entorno y arranque desde la terminal sin operar la UI web.
