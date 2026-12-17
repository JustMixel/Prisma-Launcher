# Changelog — Prisma Launcher

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/).
El versionado del launcher se fija con `node scripts/bump-version.mjs <x.y.z>`
(package.json + tauri.conf.json + Cargo.toml) y cada versión publicada
lleva su sección aquí, ya renombrada desde `[Unreleased]`.

## [Unreleased]

Todo el trabajo hasta aquí está sin publicar (la primera release
pública asignará versión con el bump). Resumen de lo acumulado:

### Agregado
- Launcher completo: Escritorio, Tienda, Biblioteca, Descargas,
  Panel del Fundador y Prisma Creator Network.
- Backend de datos MySQL (migraciones versionadas, sesiones opacas con
  scrypt, reinos con `server_id`) como único motor; mock retirado a
  `server/mock/`.
- Registro de cuentas con verificación de correo, niveles
  pendiente/activado y rate-limit por IP; autorización por sesión.
- Instalación real de mods y DLCs (descarga verificada SHA-256/tamaño,
  extracción segura, overlay de parches, reanudación por rangos,
  reintentos, desinstalación guardada, errores de disco claros).
- Auto-updater portable propio (manifiesto + SHA-256 + staging con .bak).
- Publicación PCN que crea/actualiza el mod del catálogo, con subida
  de paquetes al fileserver (Worker/Tigris, capacidad 5 GB por cuenta).
- 15 idiomas de interfaz (español único neutral por defecto): navegación,
  descargas, Store/búsqueda, Library, arranque, panel de acceso del PCN,
  configuración del mod, DLCs, perfil/comunidad, cuenta, posts, grupos,
  moderación, dashboard y versiones (§179-§233).
- Despliegue del backend con Docker Compose (`deploy/`), `/health`,
  errores JSON estables y crash-log local de la app.
- Empaquetado y operación: validación de entorno al arrancar, log de
  despliegue y backend versionados (`scripts/bump-version.mjs` +
  este CHANGELOG), backups con retención (`scripts/backup-db.mjs`) y
  perfiles de siembra dev/prod (`docs/DATOS_SEMILLA.md`).
- Plantilla de reinos nuevos (`scripts/provision-realm.mjs`) y runbook del
  fileserver (`docs/OPERACIONES_WORKER.md`, migración D1 002 aplicada en
  producción, capacidad 5 GB verificada en datos reales).
- Pipeline de firma Authenticode listo (`scripts/sign-release.ps1`),
  pendiente de certificado real.

### Verificado
- Suites de contrato del repo en verde (36 suites, §233) y protocolo de
  flujos críticos contra MySQL real (`scripts/verify-flows.mjs`, §229):
  niveles de cuenta, suplantación bloqueada, verificación de correo y
  publicación→Store.
- Portable único probado en carpeta vacía sin herramientas de dev, y el
  primer arranque completo (nombre→términos→launcher) en limpio
  (§226-§227).

### Seguridad
- Escaneo de secretos en repo y binario; binario de release sin
  credenciales ni referencias de desarrollo (override
  `tauri.release.conf.json`).
