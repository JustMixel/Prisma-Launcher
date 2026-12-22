# RELEASE_CHECKLIST â€” Lo que falta para que Prisma Launcher estÃ© terminado

> Documento vivo. Cada Ã­tem se borra de esta lista cuando estÃ¡ terminado y verificado.
> Estado al 16/12/2026: el launcher es funcional sobre el backend MySQL real (el mock
> fue retirado a `server/mock/` en Â§223) y gran parte de lo que falta es de producciÃ³n
> (hosting, certificado de firma, arte final, revisiÃ³n legal), no de cÃ³digo pendiente.
> Ãšltima auditorÃ­a: 17/12/2026 (15 Ã­tems vivos).
>
> **REGLA OPERATIVA (obligatoria, tambiÃ©n en `AGENTS.md` y en el encabezado de `HANDOFF.md`):**
> - Al terminar y verificar un Ã­tem de esta lista, **eliminarlo** del archivo (no tacharlo
>   ni marcarlo) y anotar el cierre en `HANDOFF.md`.
> - Todo pendiente nuevo que aparezca trabajando (mock, simulaciÃ³n, placeholder, deuda
>   tÃ©cnica, verificaciÃ³n con hardware real) se **agrega** acÃ¡ en la misma sesiÃ³n, con
>   evidencia (archivo/ruta) y criterio de aceptaciÃ³n.
> - NingÃºn trabajo se declara terminado si su Ã­tem sigue en esta lista: la lista solo se
>   achica por trabajo verificado, nunca por omisiÃ³n.

---

## 1. Backend real y persistencia (BLOQUEANTE)


- [ ] Sembrar el primer reino productivo con perfil prod cuando dj decida host/dominio (Â§12): el mecanismo estÃ¡ verificado en vivo sobre una BD efÃ­mera (Â§235: perfil prod = 1 solo fundador, 0 usuarios semilla, 0 `prj-1`, catÃ¡logo en cero, vÃ­a `scripts/provision-realm.mjs`). Falta ejecutarlo con la credencial real del fundador en el host elegido. DecisiÃ³n de dj (22/12): Syndicate y Neon Drift son proyectos del mockup y NO se siembran en producciÃ³n; el catÃ¡logo de lanzamiento arranca vacÃ­o.
- [ ] Registrar la copia periÃ³dica en el host real y elegir el destino externo: el mecanismo estÃ¡ cableado y verificado en seco (Â§235: `scripts/install-backup-task.ps1` con `-DryRun` para Windows, `deploy/backup.cron` para Linux, `BACKUP_REMOTE_DIR` con salida 1 si la copia falla; nunca guarda la contraseÃ±a). La tarea `Prisma Launcher Backup` quedÃ³ registrada y verificada contra la TiDB de producciÃ³n (22/12: dump gzip de 321 KB, resultado 0, copia externa confirmada en `F:\backup_test` usando el `mysqldump` de `F:\tools\mariadb`; 22/12: corrida manual nueva, dump de 321.905 bytes y tarea con resultado 0). `F:` es otro disco fÃ­sico, asÃ­ que protege ante falla de disco pero no ante pÃ©rdida del equipo: falta un destino realmente fuera del host (OneDrive estÃ¡ sin sesiÃ³n y no hay otra mÃ¡quina o share de red registrado).

## 4. Datos y assets reales

- [ ] Arte final del catÃ¡logo: portadas, multimedia y covers definitivos servidos desde el fileserver (hoy placeholders SVG locales de Â§186; el pipeline de subida de paquetes ya existe desde Â§224, falta el arte y su carga).

## 5. PCN (Prisma Creator Network) en forma real

- [ ] Subida real de assets multimedia y de DLCs (el paquete del mod ya sube al fileserver desde Â§224 vÃ­a `uploadPackage`): hoy imÃ¡genes/video de media y el archivo de DLC viajan como dataURL/URL en JSON; falta el pipeline con lÃ­mites y validaciÃ³n de tipos/tamaÃ±os para esos assets, guardando el link permanente en la BD. Avance 22/12: las imÃ¡genes ya se hospedan por `POST /api/assets` del reino (disco o imgbb) y los formularios de DLC, media y reportes guardan URLs; el archivo del DLC ahora sube por `uploadPackage` y la BD guarda su URL (nunca la ruta local). Avance 22/12: e2e real del protocolo contra el backend del reino y el Worker/Tigris: `POST /api/assets` â†’ 201 con URL, descarga 200 `image/png` con bytes idÃ©nticos y borrado del archivo; paquete de 1 MiB subido al Worker (initiate/sign/PUT/complete) y descargado Ã­ntegro. Falta la corrida desde la app con una cuenta real y los videos/adjuntos.


## 6. Fileserver / Worker / provisiÃ³n

- [ ] Redesplegar el Worker con el cÃ³digo actual del repo y cerrar su producciÃ³n: **hecho el redeploy** (22/12): `wrangler deploy` del Ã¡rbol actual, health 200 y versiÃ³n final `fe22a667-4fd6-40bf-830b-e12a6e7caa4d` (antes `efe80768-0ea6-47c7-8f13-2e764303a2d8` con el primer deploy del dÃ­a); la D1 remota tenÃ­a 14 tablas y le faltaba `assets`, asÃ­ que se aplicÃ³ `worker/schema.sql` (todo `IF NOT EXISTS`, 29 sentencias) y ahora `GET /assets/<id>` inexistente responde 404 del Worker y `POST /api/assets` sin sesiÃ³n 401. El segundo deploy lleva el reintento de verificaciÃ³n tras completar el multipart (un 403 transitorio de Tigris ya no tumba la subida; hallado en el e2e real). Dominio: se mantiene `workers.dev` (decisiÃ³n 22/12, sin dominio custom). Falta sÃ³lo la rotaciÃ³n calendarizada de secretos (DATABASE_AUTH_SECRET no rota gratis: cifra las credenciales guardadas). Runbook en `docs/OPERACIONES_WORKER.md`.


## 7. Tauri y empaquetado de release

- [ ] Definir dÃ³nde se publica el portable y publicar la primera versiÃ³n ahÃ­ (canal de releases/hosting, Â§12): el exe Ãºnico ya estÃ¡ probado arrancando limpio copiado solo en una carpeta sin herramientas de dev ni Vite (Â§226, verificado por CDP). Los bundles MSI/NSIS no son criterio (decisiÃ³n Â§175). La firma de cÃ³digo quedÃ³ descartada por decisiÃ³n de dj (22/12): el portable se distribuye sin firmar.

## 8. Legal y contenido

- [ ] Aprobar y someter a revisiÃ³n legal los textos legales: TÃ©rminos alineados al producto real (borrador revisado en Â§227, sin subir TERMS_VERSION) y polÃ­tica de contenido en `docs/POLITICAS_CONTENIDO.md`. Falta: aprobaciÃ³n de dj, revisiÃ³n legal externa (jurisdicciÃ³n, retenciÃ³n de evidencia, procedimiento de retiro por titulares, reglas para reinos de terceros), contacto de soporte real (hoy marcador `soporte@prismastudios.example`) y, al aprobar, subir `TERMS_VERSION` en `src/utils/terms.js` junto con la lÃ­nea de versiÃ³n del documento.

## 9. Robustez verificada con hardware real (patrÃ³n Â§129â€“137)

- [ ] Escala real de Windows 125%/150% con sesiÃ³n reiniciada y trackpad fÃ­sico: verificado por emulaciÃ³n en Â§228 (DSF 1.25/1.5 en 3 viewports x 4 vistas sin overflow horizontal ni recortes, tap tÃ¡ctil sintÃ©tico OK y rueda CDP sobre el contenedor real `.main-content` OK; el resto de la matriz â€”mouse, teclado, DPI x2, segundo monitor vertical, resize extremoâ€” quedÃ³ en Â§189). Falta la pasada con el SO a esa escala tras cerrar sesiÃ³n y con un trackpad de hardware (esta mÃ¡quina estÃ¡ al 100% y no habÃ­a trackpad disponible).

## 10. Testing y CI

- [ ] GUI de escritorio como job de CI con display: el protocolo backend ya corre como job `flows` con MySQL real en cada push (verde en la corrida #9, Â§241: registroâ†’activaciÃ³n, suplantaciÃ³n bloqueada, publicarâ†’catÃ¡logo). Falta la parte GUI propiamente dicha â€”arrastre/instalaciÃ³n por CDP (Â§120-137, Â§213-218, Â§227)â€” como job remoto: los runners estÃ¡ndar de GitHub no dan sesiÃ³n interactiva para Tauri/WebView2, asÃ­ que requiere runner con display dedicado o self-hosted; hoy esas sondas siguen siendo verificaciÃ³n manual documentada.


## 12. OperaciÃ³n post-lanzamiento

- [ ] Provisionar el hosting real del backend (servidor, dominio y TLS): el empaquetado ya estÃ¡ listo (Dockerfile + Compose con reinicio automÃ¡tico, logs rotados, validaciÃ³n de entorno y `/health`, Â§230; runbook en `deploy/README.md`). AclaraciÃ³n de dj (22/12): Â«el reino y el hosting estÃ¡n en TiDBÂ» â€” la base de datos del reino ya vive en TiDB Cloud, pero el launcher nunca se conecta a TiDB: habla con el API de Express (`server/index.js`), que hoy corre sÃ³lo en `localhost`. Falta decidir si el API se despliega en un host central (entonces sÃ­ hace falta host/dominio/TLS delante y monitoreo externo de `/health`) o si corre en cada equipo, y en ese caso empaquetarlo con el launcher en vez de hosting pÃºblico.
- [ ] Asignar la primera versiÃ³n pÃºblica y publicar sus notas: el sistema ya existe (`scripts/bump-version.mjs` fija package.json + tauri.conf.json + Cargo.toml â€”hoy 0.1.0 alineadasâ€” y `CHANGELOG.md` con [Unreleased] acumulado, Â§230). Falta que dj decida el nÃºmero de la primera release; al publicar se renombra la secciÃ³n y se firma el binario (Â§7).

## 13. Aprovisionamiento por organizaciÃ³n (20/12)

- [ ] Verificar el free tier por organizaciÃ³n con una subida real: la facturaciÃ³n muestra cada organizaciÃ³n como cliente propio (`tigris usage`, customerId `to_<org>`), pero falta comprobar con mÃ¡s de 5 GB subidos en una organizaciÃ³n nueva que el lÃ­mite es por organizaciÃ³n y no por identidad. Evidencia: `tools/tigris/provision-agent.cjs` modo `PROVISION_ORG_PER_ITEM`. AceptaciÃ³n: una organizaciÃ³n nueva acepta mÃ¡s de 5 GB sin cargo.
- [ ] Exponer en el Launcher la configuraciÃ³n del modo organizaciÃ³n por item (identidad y ruta de la CLI): hoy sÃ³lo se pasa por entorno (`PROVISION_IDENTITY_EMAIL/PASSWORD`, `PROVISION_CLI_ENTRY`, `PROVISION_CLI_SHARED_HOME`). AceptaciÃ³n: la UI permite elegir el modo y guardar la identidad sin imprimirla.
- [ ] Retirar o recuperar las cuentas de los buckets borrados por error: `prisma-mods-5` estÃ¡ deshabilitada en el pool y `prisma-mods-1797583543` ya no pertenecÃ­a al pool; los nombres estÃ¡n en cuarentena de Tigris. AceptaciÃ³n: cuentas sin bucket eliminadas del pool o buckets recreados y verificados por S3.
- [ ] Eliminar la organizaciÃ³n de prueba `prisma-vanta-mxw4y2t9`: `organizations delete` la rechaza porque contiene `prisma-vanta-test2-1797788942`, que `buckets list` no muestra. AceptaciÃ³n: organizaciÃ³n eliminada con la CLI.

## 14. OPSEC del aprovisionamiento (20/12)

- [ ] Repartir identidades y limitar organizaciones por identidad por dÃ­a (hoy una sola identidad crea todo el lote). Evidencia: `docs/APROVISIONAMIENTO_TIGRIS_OPSEC.md` Â§3-4. AceptaciÃ³n: â‰¤ 3 orgs por identidad por dÃ­a.
- [ ] Nombres neutros sin prefijo compartido en organizaciÃ³n y key, y prefijo de bucket por lote o identidad. AceptaciÃ³n: ningÃºn nombre derivable de otro recurso.
- [ ] Una salida de red por organizaciÃ³n y jitter temporal entre orgs (hoy todas por la misma salida y en rÃ¡faga). AceptaciÃ³n: sin dos orgs por IP ni por /64; intervalos aleatorios.
- [ ] Reducir a un login de device flow por organizaciÃ³n (explorar refresh token con `organization`). AceptaciÃ³n: sin segundo device flow por org.

## 16. Herramientas del aprovisionamiento (21/12)

- [ ] Instalar `@tigrisdata/cli` en una ruta estable: hoy vive en `F:\Games\Zelda Remake\Triforce\Temp\opencode\tigris-cli-full` y el supervisor la referencia ahÃ­. Evidencia: `tools/tigris/ops/provision-supervisor.ps1`. AceptaciÃ³n: el supervisor corre igual despuÃ©s de borrar el directorio temporal. Avance 22/12: copia completa en `F:\tools\tigris-cli-full` (responde `Tigris CLI 3.21.0`) y el supervisor ya usa esa ruta por defecto; falta la prueba de borrado, bloqueada mientras la corrida de aprovisionamiento activa invoque la CLI desde el directorio temporal.
