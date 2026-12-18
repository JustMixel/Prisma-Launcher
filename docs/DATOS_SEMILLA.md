# DATOS_SEMILLA — Perfiles de sembrado y limpieza (§231)

Cómo se siembra un reino sin dejar credenciales de desarrollo en
producción, y cómo limpiar un tenant sembrado en `dev` si hiciera
falta. Mecanismo: `server/db/mysql/seedFromMock.mjs` (idempotente) o
el envoltorio `scripts/provision-realm.mjs`.

## Perfiles

| | `dev` (default fuera de producción) | `prod` |
|---|---|---|
| Usuarios | Semilla con claves conocidas (`dev`, `tester`, `tester2`, `admin`) | **Sólo el fundador**, desde `PRISMA_FOUNDER_USERNAME`; con `PRISMA_FOUNDER_PASSWORD` (≥8) nace activo, sin ella queda **inactivo** y se activa al entrar |
| Grupos semilla | Sí (Prisma Studios, Nebula Works) | No |
| Proyecto `prj-1` + código `PRISMA-TEST` | Sí | No |
| Catálogo (Syndicate, Neon Drift, assets) | Sí, con descargas y ratings de demostración | Sí, con descargas y ratings **en cero** |
| Reseñas `seed-player-*` | No existen como filas en MySQL (sólo promedios legacy en `mods`) | Los promedios legacy se siembran en null/0 |

Guardas: en `NODE_ENV=production` el perfil debe declararse
explícito (`PRISMA_SEED_PROFILE`) o el script se niega a correr; en
`prod` sin `PRISMA_FOUNDER_USERNAME` también se niega, antes de
escribir nada. Sembrar es idempotente: correrlo dos veces no duplica.

> **Activación del fundador (§254):** sin `PRISMA_FOUNDER_PASSWORD` la
> cuenta fundadora nace inactiva con una clave aleatoria que nadie
> conoce. En el reino principal (el que no puede recibir su propia
> aserción) se arranca desde el host con
> `node --env-file=server/.env scripts/set-founder-password.mjs`, que
> pide la contraseña sin mostrarla. En los demás reinos, al intentar
> entrar con la cuenta fundadora la app pide definir la contraseña y
> exige la aserción firmada del reino principal
> (`x-prisma-founder-assertion`), guardada en el equipo aparte de la
> sesión para que sobreviva al logout y al cambio de reino.

> **Fundador global (§235):** la autoridad ya no es el username: es una
> aserción firmada por el emisor oficial (`server/utils/globalFounder.js`).
> Sólo el reino principal con la clave privada acuña; el núcleo verifica
> contra la pública embebida (`GLOBAL_FOUNDER_PUBLIC_KEY_X` en
> `src/utils/roles.js`). Para sembrarlo: el fundador local con username
> `dev` y, en el emisor oficial, `PRISMA_GLOBAL_FOUNDER_SUBJECT=dev` +
> `PRISMA_FOUNDER_SIGNING_KEY_PATH` (generación:
> `scripts/generate-founder-key.mjs`). Un reino externo con un `dev`
> local ya **no** es fundador global por ese hecho.
>
> **Fila protegida (§236):** la siembra marca la fila del fundador con
> `is_protected_founder = 1` (migración 018); triggers de BD + guardas de
> API impiden eliminarla o cambiar rol/estado/username/password salvo
> sesión propia o aserción firmada válida. Otras cuentas con rol
> `Founder` existen sin marca y funcionan normal. `TRUNCATE` plano falla
> por las FKs (1701), pero con root y `FOREIGN_KEY_CHECKS=0` sí vacía:
> la defensa en producción es usuario de app sin `DROP` + backups.

## Sembrar un reino nuevo

```powershell
$env:MYSQL_PASSWORD = "<la del MySQL>"
node scripts/provision-realm.mjs --slug=mi-reino --name="Mi Reino" --profile=prod
# El fundador queda inactivo; actívalo al entrar desde la app (con la
# aserción del reino principal) o en este host:
node --env-file=server/.env scripts/set-founder-password.mjs --slug=mi-reino
```

(`--founder=dev` es el default; ver la nota de arriba.)

## Limpiar un tenant sembrado en dev (si hiciera falta)

Con backup previo (`scripts/backup-db.mjs`) y la base correcta:

```sql
-- Sustituir <server_id> y <founder_id> (el fundador real que conserva).
-- 1) Proyectos semilla fuera (en cascada caen tags/códigos/testers/versiones).
DELETE FROM projects WHERE server_id = <server_id> AND public_id = 'prj-1';
-- Los proyectos sintéticos del catálogo (prj-cat-*) NO se tocan: son el catálogo.
-- 2) Grupos semilla fuera.
DELETE FROM creator_groups WHERE server_id = <server_id> AND public_id IN ('grp-1','grp-2');
-- 3) Reasignar lo que quede creado por las cuentas semilla al fundador.
UPDATE projects SET creator_id = <founder_id>
 WHERE server_id = <server_id> AND creator_id IN (SELECT id FROM users WHERE server_id = <server_id> AND username IN ('dev','tester','tester2','admin') AND id <> <founder_id>);
-- 4) Reseñas de autores sin cuenta (semilla histórica), si existieran.
DELETE FROM reviews WHERE server_id = <server_id> AND author_id IS NULL;
-- 5) Relaciones de las cuentas semilla y, al final, las cuentas.
DELETE FROM user_follows WHERE follower_id IN (SELECT id FROM users WHERE server_id = <server_id> AND username IN ('tester','tester2','admin')) OR followee_id IN (SELECT id FROM users WHERE server_id = <server_id> AND username IN ('tester','tester2','admin'));
DELETE FROM notifications WHERE actor_id IN (SELECT id FROM users WHERE server_id = <server_id> AND username IN ('tester','tester2','admin'));
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE server_id = <server_id> AND username IN ('tester','tester2','admin'));
DELETE FROM users WHERE server_id = <server_id> AND username IN ('tester','tester2','admin');
-- La cuenta 'dev' semilla sólo se borra con la contraseña real ya creada
-- y el fundador global resuelto (ver nota de arriba).
```

## Backups

```powershell
$env:MYSQL_PASSWORD = "..."
node scripts/backup-db.mjs --keep-days=14
```

Genera `backups/prisma-<fecha>.sql.gz` (gitignoreado) vía `mysqldump`
dentro del contenedor MySQL y poda los mayores de N días. Restaurar:
descomprimir el `.sql.gz` y cargarlo con el cliente `mysql` contra la
base destino (con Docker: `docker compose exec -T mysql mysql -uroot
-p<pass> prisma_launcher < archivo.sql` desde un shell con redirección
de archivos). **Programación y copia externa (§235):** Windows registra
la tarea diaria con `scripts/install-backup-task.ps1` (Linux:
`deploy/backup.cron`) y `BACKUP_REMOTE_DIR`/`--remote-dir=` copia el dump
verificado a un destino fuera del host, con salida 1 si la copia falla.
Queda pendiente registrarla en el host real y elegir el destino (dj).
