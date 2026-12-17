# RELEASE_CHECKLIST — Lo que falta para que Prisma Launcher esté terminado

> Documento vivo. Cada ítem se borra de esta lista cuando está terminado y verificado.
> Estado al 16/12/2026: el launcher es funcional sobre el backend MySQL real (el mock
> fue retirado a `server/mock/` en §223) y gran parte de lo que falta es de producción
> (hosting, certificado de firma, arte final, revisión legal), no de código pendiente.
> Última auditoría: 16/12/2026 (17 ítems vivos).
>
> **REGLA OPERATIVA (obligatoria, también en `AGENTS.md` y en el encabezado de `HANDOFF.md`):**
> - Al terminar y verificar un ítem de esta lista, **eliminarlo** del archivo (no tacharlo
>   ni marcarlo) y anotar el cierre en `HANDOFF.md`.
> - Todo pendiente nuevo que aparezca trabajando (mock, simulación, placeholder, deuda
>   técnica, verificación con hardware real) se **agrega** acá en la misma sesión, con
>   evidencia (archivo/ruta) y criterio de aceptación.
> - Ningún trabajo se declara terminado si su ítem sigue en esta lista: la lista solo se
>   achica por trabajo verificado, nunca por omisión.

---

## 1. Backend real y persistencia (BLOQUEANTE)


- [ ] Sembrar el primer reino productivo con perfil prod cuando dj decida host/dominio (§12): el mecanismo ya existe (perfiles dev/prod en `seedFromMock.mjs` —prod: sólo fundador desde entorno, sin usuarios semilla ni `prj-1`, catálogo con métricas en cero— y limpieza documentada en `docs/DATOS_SEMILLA.md`, §231). Falta ejecutar la siembra real con la credencial del fundador y decidir si Syndicate/Neon Drift quedan como catálogo de lanzamiento.
- [ ] Programar la copia periódica fuera del host: el mecanismo ya existe (`scripts/backup-db.mjs` con retención verificado en §231, migraciones versionadas con runner `schema_migrations` y despliegue en `deploy/`, §230). Falta la tarea programada (cron/Task Scheduler) y el destino externo que elija dj.

- [ ] Instancia externa real de un reino + fundador global firmado por IdP: la plantilla ya existe (`scripts/provision-realm.mjs` + perfil prod, §231; cada reino sembrado opera aislado con su fundador local). Falta levantar una instancia externa de prueba con ella y sustituir la lista hardcodeada `GLOBAL_FOUNDER_SUBJECTS=["dev"]` (`src/utils/roles.js`) por un sujeto firmado del IdP/Worker, para que ningún reino pueda crear/quitar al fundador global.

## 4. Datos y assets reales

- [ ] Arte final del catálogo: portadas, multimedia y covers definitivos servidos desde el fileserver (hoy placeholders SVG locales de §186; el pipeline de subida de paquetes ya existe desde §224, falta el arte y su carga).
- [ ] Cobertura i18n de los formularios grandes: traducidos navegación, descargas, Store/búsqueda, Library, acceso del PCN, configuración del mod (§224), DlcView, perfil/comunidad, cuenta (§232) y posts, grupos, moderación (modales + etiquetas), dashboard y versiones (§233). Falta: Creator (proyectos/grupos/testing), UpdateMod/Testing/TestingReports/DlcPublishing, cuerpo de Configuración/colores y PrismaStorageManager. Aceptación: elegir cualquier idioma cambia todos los textos visibles, sin claves crudas ni textos en español fijo.

## 5. PCN (Prisma Creator Network) en forma real

- [ ] Subida real de assets multimedia y de DLCs (el paquete del mod ya sube al fileserver desde §224 vía `uploadPackage`): hoy imágenes/video de media y el archivo de DLC viajan como dataURL/URL en JSON; falta el pipeline con límites y validación de tipos/tamaños para esos assets, guardando el link permanente en la BD.
- [ ] Flujo de publicación de punta a punta contra el fileserver real (crear → subir paquete → versionar → publicar → visible en Store → descargar): backend y UI cableados en §224 (publicar crea/actualiza el mod vinculado); falta la corrida con Worker/Tigris reales configurados en el endpoint.


## 6. Fileserver / Worker / provisión

- [ ] Redesplegar el Worker con el código actual del repo y cerrar su producción: verificado en §225 (health 200 en workers.dev, secretos presentes por nombre, esquema D1 completo tras aplicar la migración 002 faltante en remoto), pero lo desplegado es la versión c695ae8b del 2026-12-05. Falta: `wrangler deploy` del árbol actual, dominio custom si se decide (hoy workers.dev) y rotación calendarizada de secretos (DATABASE_AUTH_SECRET no rota gratis: cifra las credenciales guardadas). Runbook en `docs/OPERACIONES_WORKER.md`.
- [ ] Subida real end-to-end con una cuenta provisionada contra el Worker desplegado (upload + descarga firmada): la capacidad ya está verificada en datos reales (§225: 99 cuentas, máximo exactamente 5 GB y 0 sobre el tope; clamp en cliente y Worker), falta el upload efectivo de un paquete con una cuenta real.

## 7. Tauri y empaquetado de release

- [ ] Firmar el portable con un certificado de código real (OV/EV) y marca de tiempo: el pipeline ya está listo (`scripts/sign-release.ps1` + `npm run sign:release`, SHA-256 + timestamp y verificación Authenticode al final; probado que sin certificado falla con mensaje claro, §226), pero en esta máquina sólo hay autofirmados (CN=localhost) que no dan confianza en SmartScreen. Falta que dj adquiera/aporte el certificado (PFX o thumbprint en almacén); hoy el binario va NotSigned (verificado).
- [ ] Definir dónde se publica el portable y publicar la primera versión ahí (canal de releases/hosting, §12): el exe único ya está probado arrancando limpio copiado solo en una carpeta sin herramientas de dev ni Vite (§226, verificado por CDP). Los bundles MSI/NSIS no son criterio (decisión §175).

## 8. Legal y contenido

- [ ] Aprobar y someter a revisión legal los textos legales: Términos alineados al producto real (borrador revisado en §227, sin subir TERMS_VERSION) y política de contenido en `docs/POLITICAS_CONTENIDO.md`. Falta: aprobación de dj, revisión legal externa (jurisdicción, retención de evidencia, procedimiento de retiro por titulares, reglas para reinos de terceros), contacto de soporte real (hoy marcador `soporte@prismastudios.example`) y, al aprobar, subir `TERMS_VERSION` en `src/utils/terms.js` junto con la línea de versión del documento.

## 9. Robustez verificada con hardware real (patrón §129–137)

- [ ] Escala real de Windows 125%/150% con sesión reiniciada y trackpad físico: verificado por emulación en §228 (DSF 1.25/1.5 en 3 viewports x 4 vistas sin overflow horizontal ni recortes, tap táctil sintético OK y rueda CDP sobre el contenedor real `.main-content` OK; el resto de la matriz —mouse, teclado, DPI x2, segundo monitor vertical, resize extremo— quedó en §189). Falta la pasada con el SO a esa escala tras cerrar sesión y con un trackpad de hardware (esta máquina está al 100% y no había trackpad disponible).

## 10. Testing y CI

- [ ] Primera corrida remota de CI tras el primer push: el workflow (`.github/workflows/ci.yml`: frontend con `npm ci` + test + build y Rust en Windows con `cargo check`) está verificado en local con esas mismas tres patas en verde (§229: `npm test` completo exit 0 tras reparar las referencias al mock borrado), pero nunca corrió en remoto. Sin commit ni push hasta orden de dj.
- [ ] Comportamiento GUI como job de CI (arrastre/instalación con display): el protocolo de verificación vive mantenido en `scripts/verify-flows.mjs` —15 checks contra MySQL real en verde (§229): niveles de cuenta, suplantación bloqueada y publicar→catálogo— y las sondas CDP de instalación/arrastre (§120-137, §213-218, §227). Falta correr eso como job con servicios (MySQL/display) en el workflow remoto; las suites de contrato en `tests/` no sustituyen la GUI.

## 12. Operación post-lanzamiento

- [ ] Provisionar el hosting real del backend (servidor, dominio y TLS): el empaquetado ya está listo (Dockerfile + Compose con reinicio automático, logs rotados, validación de entorno y `/health`, §230; runbook en `deploy/README.md`). Falta la decisión/compra de host y dominio de dj, terminar TLS delante (Caddy/Cloudflare Tunnel/Nginx) y conectar el monitoreo externo de `/health`.
- [ ] Asignar la primera versión pública y publicar sus notas: el sistema ya existe (`scripts/bump-version.mjs` fija package.json + tauri.conf.json + Cargo.toml —hoy 0.1.0 alineadas— y `CHANGELOG.md` con [Unreleased] acumulado, §230). Falta que dj decida el número de la primera release; al publicar se renombra la sección y se firma el binario (§7).
