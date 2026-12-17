# DATOS_SEMILLA — Perfiles de sembrado y limpieza (§231)

Cómo se siembra un reino sin dejar credenciales de desarrollo en
producción, y cómo limpiar un tenant sembrado en `dev` si hiciera
falta. Mecanismo: `server/db/mysql/seedFromMock.mjs` (idempotente) o
el envoltorio `scripts/provision-realm.mjs`.

## Perfiles

| | `dev` (default fuera de producción) | `prod` |
|---|---|---|
| Usuarios | Semilla con claves conocidas (`dev`, `tester`, `tester2`, `admin`) | **Sólo el fundador**, desde `PRISMA_FOUNDER_USERNAME`/`PRISMA_FOUNDER_PASSWORD` (≥8) |
| Grupos semilla | Sí (Prisma Studios, Nebula Works) | No |
| Proyecto `prj-1` + código `PRISMA-TEST` | Sí | No |
| Catálogo (Syndicate, Neon Drift, assets) | Sí, con descargas y ratings de demostración | Sí, con descargas y ratings **en cero** |
| Reseñas `seed-player-*` | No existen como filas en MySQL (sólo promedios legacy en `mods`) | Los promedios legacy se siembran en null/0 |

Guardas: en `NODE_ENV=production` el perfil debe declararse
explícito (`PRISMA_SEED_PROFILE`) o el script se niega a correr; en
`prod` sin credencial de fundador también se niega, antes de escribir
nada. Sembrar es idempotente: correrlo dos veces no duplica.

> **Fundador global hoy:** la lista del núcleo (`GLOBAL_FOUNDER_SUBJECTS`
> en `src/utils/roles.js`) reconoce por **username** (hoy: `dev`).
> Para que el fundador de un reino nuevo sea también el global, su
> username debe ser `dev` (con la contraseña real de producción).
> Sustituir esa lista por un sujeto firmado de IdP/Worker es el resto
> abierto del ítem de reinos (§1).

## Sembrar un reino nuevo

```powershell
$env:MYSQL_PASSWORD = "<la del MySQL>"
$env:PRISMA_FOUNDER_PASSWORD = "<clave real del fundador>"
node scripts/provision-realm.mjs --slug=mi-reino --name="Mi Reino" --profile=prod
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
de archivos). Queda pendiente programar la copia periódica y guardar
una copia fuera del host (decisión de dj).
