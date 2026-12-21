# RELEASE_CHECKLIST — Lo que falta para que Prisma Launcher esté terminado

> Documento vivo. Cada ítem se borra de esta lista cuando está terminado y verificado.
> Estado al 16/12/2026: el launcher es funcional sobre el backend MySQL real (el mock
> fue retirado a `server/mock/` en §223) y gran parte de lo que falta es de producción
> (hosting, certificado de firma, arte final, revisión legal), no de código pendiente.
> Última auditoría: 17/12/2026 (15 ítems vivos).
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


- [ ] Sembrar el primer reino productivo con perfil prod cuando dj decida host/dominio (§12): el mecanismo está verificado en vivo sobre una BD efímera (§235: perfil prod = 1 solo fundador, 0 usuarios semilla, 0 `prj-1`, catálogo en cero, vía `scripts/provision-realm.mjs`). Falta ejecutarlo con la credencial real del fundador en el host elegido y decidir si Syndicate/Neon Drift quedan como catálogo de lanzamiento.
- [ ] Registrar la copia periódica en el host real y elegir el destino externo: el mecanismo está cableado y verificado en seco (§235: `scripts/install-backup-task.ps1` con `-DryRun` para Windows, `deploy/backup.cron` para Linux, `BACKUP_REMOTE_DIR` con salida 1 si la copia falla; nunca guarda la contraseña). Falta registrar la tarea en el host de producción y que dj elija el destino fuera del host.

## 4. Datos y assets reales

- [ ] Arte final del catálogo: portadas, multimedia y covers definitivos servidos desde el fileserver (hoy placeholders SVG locales de §186; el pipeline de subida de paquetes ya existe desde §224, falta el arte y su carga).
- [ ] i18n de componentes hijos restantes: `CreatorPreview.jsx` (preview del mod dentro de Creator: tabs, paneles de Store, hints y acciones de media) y `CustomFileDialog.jsx` (diálogo de archivos compartido) siguen sin `useLanguage` y con textos fijos en español. Se suma `PostEditor.jsx`: los rótulos de `TOOLS` (Negrita, Cursiva, Tachado…) están fijos en español (el título ya resuelve `labelKey` cuando existe). Evidencia: ambas fuentes sin `useLanguage` al cerrar §251-252 del HANDOFF. Aceptación: mismos criterios que las tandas anteriores (claves en los 15 diccionarios con paridad, contratos de tests actualizados, muestreo por idioma y sin español fijo visible).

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

- [ ] GUI de escritorio como job de CI con display: el protocolo backend ya corre como job `flows` con MySQL real en cada push (verde en la corrida #9, §241: registro→activación, suplantación bloqueada, publicar→catálogo). Falta la parte GUI propiamente dicha —arrastre/instalación por CDP (§120-137, §213-218, §227)— como job remoto: los runners estándar de GitHub no dan sesión interactiva para Tauri/WebView2, así que requiere runner con display dedicado o self-hosted; hoy esas sondas siguen siendo verificación manual documentada.


## 12. Operación post-lanzamiento

- [ ] Provisionar el hosting real del backend (servidor, dominio y TLS): el empaquetado ya está listo (Dockerfile + Compose con reinicio automático, logs rotados, validación de entorno y `/health`, §230; runbook en `deploy/README.md`). Falta la decisión/compra de host y dominio de dj, terminar TLS delante (Caddy/Cloudflare Tunnel/Nginx) y conectar el monitoreo externo de `/health`.
- [ ] Asignar la primera versión pública y publicar sus notas: el sistema ya existe (`scripts/bump-version.mjs` fija package.json + tauri.conf.json + Cargo.toml —hoy 0.1.0 alineadas— y `CHANGELOG.md` con [Unreleased] acumulado, §230). Falta que dj decida el número de la primera release; al publicar se renombra la sección y se firma el binario (§7).

## 13. Aprovisionamiento por organización (20/12)

- [ ] Verificar el free tier por organización con una subida real: la facturación muestra cada organización como cliente propio (`tigris usage`, customerId `to_<org>`), pero falta comprobar con más de 5 GB subidos en una organización nueva que el límite es por organización y no por identidad. Evidencia: `tools/tigris/provision-agent.cjs` modo `PROVISION_ORG_PER_ITEM`. Aceptación: una organización nueva acepta más de 5 GB sin cargo.
- [ ] Exponer en el Launcher la configuración del modo organización por item (identidad y ruta de la CLI): hoy sólo se pasa por entorno (`PROVISION_IDENTITY_EMAIL/PASSWORD`, `PROVISION_CLI_ENTRY`, `PROVISION_CLI_SHARED_HOME`). Aceptación: la UI permite elegir el modo y guardar la identidad sin imprimirla.
- [ ] Retirar o recuperar las cuentas de los buckets borrados por error: `prisma-mods-5` está deshabilitada en el pool y `prisma-mods-1797583543` ya no pertenecía al pool; los nombres están en cuarentena de Tigris. Aceptación: cuentas sin bucket eliminadas del pool o buckets recreados y verificados por S3.
- [ ] Eliminar la organización de prueba `prisma-vanta-mxw4y2t9`: `organizations delete` la rechaza porque contiene `prisma-vanta-test2-1797788942`, que `buckets list` no muestra. Aceptación: organización eliminada con la CLI.

## 14. OPSEC del aprovisionamiento (20/12)

- [ ] Repartir identidades y limitar organizaciones por identidad por día (hoy una sola identidad crea todo el lote). Evidencia: `docs/APROVISIONAMIENTO_TIGRIS_OPSEC.md` §3-4. Aceptación: ≤ 3 orgs por identidad por día.
- [ ] Nombres neutros sin prefijo compartido en organización y key, y prefijo de bucket por lote o identidad. Aceptación: ningún nombre derivable de otro recurso.
- [ ] Una salida de red por organización y jitter temporal entre orgs (hoy todas por la misma salida y en ráfaga). Aceptación: sin dos orgs por IP ni por /64; intervalos aleatorios.
- [ ] Reducir a un login de device flow por organización (explorar refresh token con `organization`). Aceptación: sin segundo device flow por org.

## 15. Respaldo del pool (21/12)

- [ ] Restauración del pool desde el export: el export diario ya está programado (`Prisma Pool Export`, 04:00, registrado con `tools/tigris/ops/register-pool-export.ps1`; corrida manual verificada con 103 activas y 103 credenciales), pero falta probar una restauración desde `%APPDATA%\.prisma\pool-exports\pool-latest.json` sobre D1 limpio. Aceptación: al menos una cuenta restaurada con su key operativa.

## 16. Herramientas del aprovisionamiento (21/12)

- [ ] Instalar `@tigrisdata/cli` en una ruta estable: hoy vive en `F:\Games\Zelda Remake\Triforce\Temp\opencode\tigris-cli-full` y el supervisor la referencia ahí. Evidencia: `tools/tigris/ops/provision-supervisor.ps1`. Aceptación: el supervisor corre igual después de borrar el directorio temporal.
