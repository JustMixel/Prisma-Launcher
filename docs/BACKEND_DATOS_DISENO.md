# Backend de datos — Auditoría, inventario y diseño MySQL (Etapas 1–3)

> Fuente: `prompt_requests/small_notes.md` (Fase de Backend de Datos y
> Migración a MySQL). Este documento cubre las **Etapas 1–3** (auditoría,
> inventario y diseño). **No se creó ninguna tabla ni se modificó la
> arquitectura** (regla §10 del spec): los scripts SQL (Etapa 4) se
> generan cuando dj apruebe este diseño.
>
> Entorno verificado: **no hay MySQL/MariaDB instalado** en esta máquina
> (puerto 3306 cerrado, sin servicio) y el backend Node no tiene driver
> MySQL en dependencias (hoy: express + el legacy SQL Server por ODBC en
> `server/db/`, que solo se usa como chequeo de arranque).

---

## Etapa 1 — Auditoría de la arquitectura actual

### Forma general

- **Frontend**: Tauri 2 + React 19 + Vite. Estado local en
  `localStorage` (preferencias, sesión, registros), manifiestos de mods
  instalados en disco (`.prisma/assets/<Mod>/mod.json`, vía comandos
  Rust) y `userData.json` cifrado (nombre + aceptación de términos).
- **Backend de datos del launcher**: proceso Node/Express en
  `server/index.js` con dos routers (`launcherRoutes`, `creatorRoutes`).
  **Todo el dominio vive en memoria** y se pierde al reiniciar, salvo los
  dos almacenes que ya persisten a JSON con escritura atómica.
- **Worker de almacenamiento** (`worker/`, Cloudflare + D1/Tigris): es el
  sistema de archivos del pool de buckets; **no** es la base de datos del
  launcher y no se toca en esta fase (su esquema ya es real).

### Fuentes de datos actuales (inventario de Etapa 2 abreviado)

| # | Fuente | Archivo / estructura | Persistencia hoy | Quién la consume |
|---|--------|----------------------|------------------|------------------|
| 1 | Usuarios PCN | arreglo `users` con objetos literales (ids 1,2,4 + `admin` sembrado §160, `tester2`) | memoria | login, perfiles, moderación, grupos, testing |
| 2 | Proyectos PCN | arreglo `projects` (objetos con `versions[]`, `mediaPublications[]`, `dlcs[]`, `codes[]`, `testers[]`, `kanban{}`, `reports{}` **embebidos**) | memoria | PCN completo, Store (vía media/DLCs), testing |
| 3 | Grupos | arreglo `groups` (`members[]`, `inviteCode`) | memoria | PCN grupos, publicación como grupo |
| 4 | Invitaciones | arreglo `requests` (`group_invite`, estados) | memoria | PCN solicitudes |
| 5 | Registro de moderación | arreglo `moderationLog` + `user.sanctions[accion]` + suspensión de grupo en el objeto grupo | memoria | listas por perfil, menú Store, enforcement |
| 6 | Catálogo Store | `server/data/catalog.js`: `mods`, `assets`, `versions`, `producers`, `devgroups`, `media` (objetos por id) | memoria (código) | Store, ModView, Library updates |
| 7 | Multimedia por mod | `modMedia.js`: publicaciones con items ordenados y `releaseAt/showDates` | memoria | ModView tab Media, Store |
| 8 | DLCs | `modDlcs.js`: entidades con `items[]`, `placement`, `origin`, `releaseAt/showDates` | memoria | Store DLCs, ModView, PCN Actualizar |
| 9 | Reseñas | `modReviews.js` → servicio con **archivo JSON atómico** | **archivo** (tmp+rename) | ModView/DlcView reseñas y rating |
| 10 | Social | `socialStore.js` → `social-store.json` (posts, comentarios, reacciones, reports, bloqueos, rateEvents, notificaciones, insignias, actividad) | **archivo** (tmp+rename) | Comunidad (fuera de release), perfil, notificaciones in-app |
| 11 | Metadatos de instancia | `instanceInfo.js` → `instance-info.json` (`/api/server/info`) | **archivo** | pestaña Conexión (sonda) |
| 12 | Sesión y rol (frontend) | `localStorage prisma-session` (`saveSession`, rol + `globalFounder`) | navegador | toda la UI |
| 13 | Preferencias/estado cliente | ~35 claves `prisma-*` (settings, scroll §198, servidores §196, workshop folders, assets por mod, dlc-seen…) | navegador | toda la UI |
| 14 | Mods instalados | `.prisma/assets/<carpeta>/mod.json` por mod (Rust `save/get_installed_mods`), incl. `origin` de reino §185 | disco (Rust) | Library, Desktop, ModPlayView |
| 15 | Registro de usuario | `.prisma/userData.json` cifrado AES-GCM (nombre + términos) | disco (Rust) | setup §199, gate de términos |
| 16 | Credenciales fileserver | Tauri Stronghold (`fileserver`), nunca en el repo | Stronghold | Worker de almacenamiento |
| 17 | Seeds de prueba | usuarios `dev/tester/tester2/admin`, proyectos/grupos//reportes semilla, banco 15+15 regenerable por script externo | código + scripts en Temp | desarrollo |

### Observaciones de integridad (para el diseño)

1. **Anidamiento severo en proyectos**: versiones, media, DLCs, códigos,
   testers, kanban y reportes cuelgan del objeto proyecto (fuente 2). Las
   rutas ya operan como sub-entidades (`/projects/:id/versions/:vid`,
   `/media/:id`, `/dlcs/:id`, `/codes`, `/kanban/sections`, `/reports`…),
   lo que confirma que son entidades propias mal modeladas por anidamiento.
2. **Doble mundo proyecto↔mod**: el proyecto PCN (`prj-*`) y el mod del
   catálogo (`m_id` numérico) son entidades separadas unidas por selector
   manual al publicar media/DLCs (ya anotado en checklist §5). El diseño
   debe **unificarlas** ligando proyecto→mod publicado, no copiar datos.
3. **Identidad por cuerpo de petición**: las rutas mock toman `userId`/
   `creator` del body/query sin sesión firmada (checklist §3). El backend
   real debe derivar el actor del token/sesión en cada operación.
4. **Contraseñas en texto plano** en la semilla `users` (fuente 1).
5. **Estados derivados**: visibilidad de proyecto se persistía mezclada
   con `releaseAt` de versión; en el diseño, `draft|scheduled|published`
   se deriva de `release_at` (nunca se guarda el estado derivado).
6. **Los JSON atómicos ya existentes** (reseñas, social, instance-info)
   demuestran el patrón correcto de persistencia local; MySQL los
   reemplaza en la Etapa 6 sin cambiar contratos HTTP.

## Etapa 2 — Inventario de entidades (resumen)

Convención propuesta: PK `BIGINT UNSIGNED AUTO_INCREMENT` interna +
clave pública opaca `public_id` (UUID/ULID string) para las APIs
(`prj-*`, `grp-*`, handles). Toda entidad de dominio lleva `server_id`
(ver multi-servidor) salvo las globales (`servers`, sujetos de fundador).

### Usuarios y perfiles
`users`: id, `public_id`, `username` (UNIQUE por servidor), email,
`password_hash` (nunca texto plano), `display_name`, `alias`, `avatar mediumtext` (dataURL hoy; archivo después),
`banner`, `bio`, `role` (ENUM por servidor: founder/developer/tester/
administrator/member — el "activado" se modela con `email_verified_at`
+ `activated_at`, no como rol), `status` (active/suspended/deleted,
soft-delete), `sanctions` → tabla propia (abajo), `created_at`,
`updated_at`, `last_login_at`.
`user_follows`: follower_id, followee_id, created_at (UNIQUE par).
`user_comments` (comentarios de perfil): id, author_id, profile_user_id,
body, soft-delete.
Invitado pendiente de §156: `email_verifications` (token hash, expira) —
hoy no existe endpoint de registro; se diseña, no se inventa flujo.

### Grupos e invitaciones
`groups`: id, `public_id`, `server_id`, name, `handle` (UNIQUE por
servidor), description, logo, banner, `owner_id`, `invite_code`,
`suspension_until`, `suspension_by`, timestamps (+ soft delete).
`group_members`: group_id, user_id, joined_at (UNIQUE par).
`group_invitations` (hoy `requests`): id, type, group_id, user_id
(invitado), invited_by, status (pending/accepted/declined),
responded_at, timestamps. Una fila por invitación (reemplaza el arreglo
con su semilla única).

### Proyectos PCN y catálogo (entidades unificadas)
`projects`: id, `public_id`, `server_id`, `creator_id`, `group_id` NULL
(publicar como grupo), name, description (markdown), category, cover,
tags (tabla `project_tags` o JSON validado —se recomienda tabla por
búsquedas), `visibility` (draft/hidden/published), `admin_hidden`
(flag de moderación ortogonal a visibility, §1.2), `published_mod_id`
FK→`mods` NULL (la unificación §5: al publicar se crea/actualiza el mod),
timestamps.
`project_versions`: id, project_id, version (semver texto), `name`
(opcional, hoy va como primera línea del changelog —se extrae a columna),
changelog, `release_at`, `show_dates`, `is_current` derivado (máx.),
lock rule = sólo editable la última o las programadas (validación de
servicio, §150). Incluye `download_url`, `checksum`, `file_size`
(ya en el catálogo), `launch_config` JSON validado.
`mods` (catálogo): id, `server_id`, `project_id` FK NULL,
`public_id` (el id numérico actual pasa a columna `legacy_id` por
servidor), name, description, producer_id, devgroup_id, current_version_id,
`m_releasedate`→ columna de la versión, `countdown_badge` bool,
`status` (visible/oculto-eliminado por moderación: `moderation_state`),
downloads_count (contador), rating se **calcula** de reseñas (no se
guarda el promedio como fuente), accent/shadow color, tags.
`mod_assets`: id, mod_id, type (cover/icon/hover_background/hover_music/
logo), url_ref (dataURL hoy → referencia de archivo después), width,
height, mime, checksum, cache_key, sort. El logo sigue bloqueado (§regla
de assets) por validación de servicio, no por esquema.
`producers`/`devgroups`: id, server_id, name, avatar/logo, enlaces,
`pcn_username` FK→users NULL.

### Multimedia y DLCs
`media_publications`: id, mod_id, title, `release_at`, show_dates,
timestamps. `media_items`: id, publication_id, kind (image/video),
url, caption, `sort_order`, duration_s NULL.
`dlcs`: id, `mod_id` (catálogo), `project_id` NULL, title, description,
cover, `placement` (own/store), `origin` (initial/update —lo fija el
backend, §149), `release_at`, show_dates, download_file_name/path,
timestamps. `dlc_items`: id, dlc_id, kind, url, caption, sort_order.
Estado derivado de `release_at` (`published|scheduled`), nunca guardado.

### Testing
`project_testers`: project_id, user_id, added_by, created_at (UNIQUE par).
`redeem_codes`: id, project_id, code (UNIQUE por proyecto), max_uses,
used_count (contador atómico), expires_at NULL, active, created_by.
`code_redemptions`: code_id, user_id, redeemed_at (UNIQUE = un canje por
usuario; el contador se deriva o se mantiene con transacción).
`kanban_sections`: id, project_id, name, sort_order.
`kanban_cards`: id, project_id, section_id, title, report_id NULL
(hoy las tareas creadas desde reportes pierden el vínculo —el diseño lo
guarda), status (pendiente/progreso/hecho), sort_order, timestamps.
`reports` (testing): id, project_id, author_id, title, section_id
→`report_sections`, visibility, tags JSON, body (markdown saneado),
cover, `created_at`. `report_sections`: id, project_id, name.
`report_media`: id, report_id, url, name, description, kind.

### Social y reseñas
`reviews`: id, `product_type` (mod/dlc), product_id (polimórfica
validada por servicio + índice compuesto; alternativa FKs separadas
descartada por duplicar superficie), author_id, rating (1–5 CHECK),
body, UNIQUE(author, product). Promedio = derivado (`AVG`).
`posts`, `post_comments` (parent_id para respuestas), `reactions`
(UNIQUE post/user/kind), `post_reports`, `user_blocks` (UNIQUE par),
`badges`/`user_badges`, `activity` (índice user+created).
`notifications`: id, key (dedupe por usuario, UNIQUE(user_id,key)),
user_id, type, actor_id, target, message, href, read_at.
`follows` ya definida arriba.

### Moderación
`moderation_log`: id, `server_id`, actor_id, actor_username (snapshot),
action (ban_user/unban_user/hide_mod/unhide_mod/delete_mod/
ban_group/unban_group/sanction/unsanction…), target_type, target_id,
details JSON, created_at. **Inmutable** (sólo INSERT): es la fuente de
las listas por administrador (fuente 5).
`s user_sanctions`: user_id, action (ENUM de `SANCTION_ACTIONS` real:
create_post/comment/reply/send_invitation/create_group/publish_as_group),
`until` NULL=permanente, granted_by, granted_by_username, granted_at
(UNIQUE user+action; vencimiento independiente por acción, §1.4).
Baneo de usuario = `users.status='suspended'` + fila en log (no tabla
aparte: el estado vive en el usuario y el log en el registro).
Ocultar/eliminar mod = `mods.moderation_state`
(visible/hidden/deleted) + log; el creador no puede revertir `hidden`
(la visibility de su proyecto no manda sobre el estado del mod).

### Infraestructura multi-servidor
`servers`: id (slug estable, `prisma-main` para el oficial), name,
subtitle, `protocol_version`, `schema_version`, created_at. Es la fila
que hoy sirve `instance-info.json` ⇒ `GET /api/server/info` la expone.
`server_settings`: clave/valor tipado por servidor (registro,
moderación por defecto, etc.).
El **fundador global de Prisma no es un rol en ninguna tabla**: es un
sujeto de identidad verificado fuera de la DB (§3.5/§182; la lista
confiable vive en el cliente y, en producción, la prueba es la firma del
token del IdP — diseño en Etapa 5, sin tocar la DB de reinos).

### Fuera de la DB (no se modela)
Preferencias y estado de UI (localStorage), registro de servidores del
cliente, manifiestos de mods instalados y su `origin` (disco/Rust),
`userData.json` cifrado, credenciales del Worker (Stronghold/D1 del
fileserver, sistema separado y ya real).

## Etapa 3 — Diseño propuesto (para aprobación)

### Decisión multi-servidor: una BD, `server_id` en todo
- **Una sola base MySQL** con `server_id` (FK→`servers`) en toda tabla de
  dominio y **UNIQUEs compuestos con `server_id`** (`UNIQUE(server_id,
  username)`, `UNIQUE(server_id, handle)`…). Se descarta DB-por-instancia
  y schema-por-instancia: triplican migraciones y pooling sin beneficio
  (el aislamiento real lo dan FK + UNIQUEs compuestos + el filtro de
  tenant obligatorio en cada consulta del backend, derivado de la
  conexión/sesión, nunca del body).
- El backend sirve a **todas** las instancias desde el mismo proceso con
  **una conexión identificada por su connection string** (el contrato de
  §3.6 ya implementado en el cliente): el `server_id` sale del registro
  de la instancia que atiende la petición (host/slug), no de un campo
  editable. La fila `servers` alimenta `/api/server/info`.
- Procedencia de Library (§185): el manifiesto del mod ya guarda
  `origin{baseUrl, modId}`; en DB, `mods` conserva su `server_id` +
  `legacy_id` para resolver ese par sin ambigüedad entre reinos.

### Convenciones
InnoDB, `utf8mb4`, PKs `BIGINT UNSIGNED` + `public_id` opaco en APIs,
`DATETIME(3)` en **UTC** (la UI convierte), `created_at/updated_at`
automáticos, soft-delete con `deleted_at` donde el dominio lo exige
(usuarios, posts, comentarios, mods: para conservar historial y
moderación), `JSON` solo para payloads pequeños ya validados
(launch_config, details de auditoría, tags de reportes), ENUMs cerrados
para estados conocidos, CHECKs para rangos (rating 1–5, used≤max).
Sin FKs a usuarios borrados: `ON DELETE RESTRICT` en relaciones de
autoría; cascada solo en dependientes puros (items de una publicación).

### Concurrencia e integridad (patrones reales detectados)
- Canje de códigos: `UPDATE ... SET used_count=used_count+1 WHERE
  active AND (expires_at IS NULL OR expires_at>NOW()) AND used_count<max_uses`
  en transacción (hoy el mock cuenta en memoria sin atomicidad).
- Edición de proyecto/versión: columna `version` optimista
  (`WHERE updated_at=:prev` → 409 si cambió) para dos editores a la vez.
- Sanciones y suspensión de grupo: filas por acción/grupo con
  `until` propio —al vencer, sólo cae esa fila (la UI ya consulta así).
- Contadores (descargas, rating): derivados por agregación o
  actualizados en la misma transacción de la acción; nunca leídos de un
  campo cacheado sin dueño.

### Backend (Etapa 5, esbozo)
Node + `mysql2/promise` (pool, prepared statements siempre), Express
con sesiones opacas: tabla `sessions` (token hasheado, user, server,
expira) emitida al login; el actor de cada operación sale de la sesión
—desaparece el `userId` del body—. Argon2id para `password_hash`
(librería `argon2`; alternativa aceptable: scrypt de Node, cero deps
nuevas —decisión a aprobar—). Rate-limit por IP en login/registro/canje.
Rutas actuales se conservan como contrato (el frontend no cambia);
cambian los repositorios internos. Migraciones versionadas en
`server/db/migrations/` (`001_*.sql`, `002_*.sql`…) aplicadas por un
runner propio al arrancar (tabla `schema_migrations`).

### Secuestro de lo mock (Etapa 6, plan —no ejecutar aún)
Al aprobarse el diseño: crear `server/mock/` como ubicación central
única (semillas actuales de `creatorRoutes`/`catalog.js`/`modDlcs`
copiadas tal cual, con manifiesto), y la app pasa a leer de MySQL con
`PRISMA_DATA_BACKEND=mysql|mock` para tener rollback. **Nada se borra**
hasta la autorización explícita de dj (§7 del spec): los originales en
`server/Routes` y `server/data` quedan hasta entonces, intocados, y el
modo mock sigue siendo el fallback ejecutable.

### Orden de implementación propuesto (Etapas 4–7)
1. **SQL (4):** scripts por módulo (`000_bootstrap`, `010_servidores`,
   `020_usuarios`, `030_grupos`, `040_proyectos`, `050_catalogo`,
   `060_testing`, `070_social`, `080_moderacion`, `090_instalacion`)
   + runner de migraciones. Requiere instalar MySQL 8 local (o MariaDB
   11 compatible —a aprobar—) y agregar `mysql2` a dependencias.
2. **Backend (5):** pool + repositorios por módulo tras las mismas rutas;
   auth con sesiones; hashing; tenant por conexión.
3. **Migración (6):** backfill desde las semillas actuales a MySQL
   (script idempotente, no destruye las fuentes mock) y conmutación por
   entorno; el frontend no cambia.
4. **Validación (7):** suite de contrato contra MySQL real repitiendo
   los checks actuales (login, CRUD PCN, canjes concurrentes simulados,
   reinicio del server con datos persistidos, aislamiento entre
   `prisma-main` y una segunda instancia de prueba).

### Preguntas para la aprobación de dj
1. ¿MySQL 8 (instalar local) o MariaDB 11? ¿Dónde vivirá el servidor en
   producción (hosting §12) — la misma máquina del backend Node?
2. ¿`argon2` como dependencia nueva o scrypt nativo de Node (cero deps)?
3. ¿Sesiones opacas en tabla (revocables) o JWT corto + refresh?
4. Assets (covers, media, logos): ¿`MEDIUMTEXT` dataURL en MySQL como
   interim (igual que hoy) o archivos en disco/`/static` desde el día
   uno, dejando los objetos a Tigris para la fase de archivos reales?
5. ¿Se aprueba el secuestro de lo mock en `server/mock/` sin borrar
   nada hasta tu OK final (Etapa 6 del spec)?

## Decisiones aprobadas por dj (15/12/2026) y Etapa 4 ejecutada

Manifestadas: **1. MySQL** · **3. Lo más efectivo y seguro** · **4.
Primero subir los assets al fileserver y guardar en la DB el link
permanente de descarga** · **5. Sí, secuestro mock sin borrar nada**.
La 2 quedó delegada con explicación (argon2 vs scrypt son dos recetas
modernas para hashear contraseñas de forma lenta y segura; se eligió
**scrypt** por venir en Node sin dependencias nuevas).

- **Motor:** MySQL 8 en contenedor Docker local
  (`prisma-mysql-dev`, volumen `prisma-mysql-data`, BD
  `prisma_launcher`); en producción vivirá junto al backend Node (§12).
- **Sesiones:** opacas revocables en tabla `sessions` (sólo el SHA-256
  del token), denegación inmediata por cierre de sesión o cambio de rol.
- **Assets:** se suben **primero al fileserver** (Worker/Tigris, el
  sistema ya real) y la DB guarda `url` (link permanente) +
  `storage='fileserver'`, mime, tamaño y checksum. Lo que hoy es dataURL
  se marca `dataurl-legacy` sólo durante la migración.
- **Scripts (Etapa 4):** `server/db/mysql/migrations/` con 10 archivos
  por módulo (`001_bootstrap` … `010_server_settings`), aplicados y
  verificados contra MySQL 8.4 real: **44 tablas, 90 FKs**, semilla
  `prisma-main`, y una prueba transaccional completa (servidor→usuario→
  sesión→grupo→proyecto→versión→mod→reseña→log de moderación, UNIQUE por
  servidor y rollback limpio). Nota: `groups` es palabra reservada en
  MySQL 8, por eso la tabla es `creator_groups`.
- Sigue sin tocarse el código del launcher ni las fuentes mock (Etapa 5
  en adelante, tras esta aprobación).
