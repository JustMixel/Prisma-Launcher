# server/mock — Secuestro de fuentes mock (Etapa 6, paso 1)

Creado el 15/12/2026 por aprobación de dj (spec de backend §7): **copias
de seguridad byte-exactas de las fuentes provisionales de datos**, para
que el trabajo de migración a MySQL nunca destruya el camino de vuelta.
**Nada se ha movido ni borrado todavía**: las rutas activas siguen
apuntando a los originales y el launcher funciona en modo mock mientras
`PRISMA_DATA_BACKEND` no sea `mysql`. La eliminación definitiva requiere
la autorización explícita de dj cuando la base de datos esté validada
completa (Etapa 7).

| Fuente mock (activa) | Copia en este directorio | Qué contiene | Equivalente MySQL (Etapa 5) |
|---|---|---|---|
| `server/data/catalog.js` | `catalog.mock-source.js` | mods, assets, versiones, productores y grupos semilla del catálogo | tablas `mods`/`mod_assets`/`project_versions`/`producers`/`devgroups` (migraciones 004–005, 014) |
| `server/Routes/creatorRoutes.js` | `creatorRoutes.snapshot.js` | usuarios semilla, `prj-1`, grupos, invitaciones, reportes/kanban semilla en memoria y toda la lógica mock del PCN | routers `mysqlAuth/Projects/MediaDlcs/Testing/Moderation/SocialRoutes.js` (migraciones 002–016) |
| `server/services/modDlcs.js` | `modDlcs.snapshot.js` | DLCs semilla (`dlc-11`, `dlc-12`) y servicio en memoria | tabla `dlcs`/`dlc_items` (006) |
| `server/services/modMedia.js` | `modMedia.snapshot.js` | publicaciones multimedia en memoria | tabla `media_publications`/`media_items` (006, 012) |
| `server/services/modReviews.js` | `modReviews.snapshot.js` | servicio de reseñas + `SEED_REVIEWS` con su archivo JSON | tabla `reviews` (008, 014) vía `mysqlCatalogRoutes.js` |
| `server/data/social-store.json` | `social-store.snapshot.json` | estado social persistido del mock (posts, comentarios, reacciones, reportes, bloqueos, notificaciones, insignias, actividad) | tablas de 008 vía `mysqlSocialRoutes.js` |
| `server/Routes/launcherRoutes.js` | `launcherRoutes.snapshot.js` | catálogo/servidor/updater del mock (huérfano tras §223: ya nadie lo monta) | `mysqlCatalogRoutes.js` + `mysqlPlatformRoutes.js` |

## Cómo volver atrás

1. **Sin tocar código**: cualquier proceso del backend sin
   `PRISMA_DATA_BACKEND=mysql` sirve el mock original (memoria + estos
   JSON), exactamente como hasta hoy.
2. **Restaurar un snapshot**: copiar el archivo de vuelta sobre su ruta
   activa (p. ej. `catalog.mock-source.js` → `server/data/catalog.js`).
   Los originales activos **no se han modificado** en este paso, así que
   este paso hoy es sólo una red de seguridad documental.

## Estado del secuestro

- Paso 1 (esta carpeta + manifiesto): ✅ 15/12/2026.
- Paso 2 (conmutar el default a MySQL): hecho en §219 (16/12/2026).
- Paso 3 (borrado de las fuentes activas): hecho en §223 (16/12/2026)
  tras el OK explícito de dj. Las rutas que sólo servía el mock
  (grupos, requests, perfil, comentarios de perfil, seguidores,
  `/server/info`, updater e idiomas) migraron antes a routers MySQL;
  `PRISMA_DATA_BACKEND=mock` ya no existe (error explícito al arrancar)
  y un tenant sin sembrar no arranca hasta sembrarlo. Para volver
  atrás: restaurar el snapshot sobre su ruta activa y revertir el
  cableado de `server/index.js`.
