# Auditoría técnica de la interfaz del Prisma Launcher

**Fecha:** 2026-11-27  
**Alcance:** interfaz de escritorio Tauri 2 + React 19, estado, persistencia, temas, bridge nativo, accesibilidad, rendimiento y deuda técnica.  
**Método:** lectura estática exhaustiva del repositorio, trazado de flujos entre componentes, utilidades, contexto global y comandos Rust. No se modificó código fuente.  
**Convención:** `archivo:línea` señala el punto exacto del hallazgo. Cuando un_intervalo aparece como `a-b`, indica el bloque completo leído.

---

## 0. Resumen ejecutivo

La interfaz es una SPA de React montada dentro de una ventana Tauri con un shell de dos columnas: sidebar fija de 240 px y área principal con fondo configurable. El arranque depende de dos comandos nativos (`initialize_launcher`, `get_window_label`) y de un evento (`prisma-setup-complete`). El primer arranque crea una ventana `setup` separada, sin decoraciones, que cifra el nombre con AES-256-GCM usando una clave derivada de `USERNAME`/`COMPUTERNAME` y después muestra la ventana `main`.

El sistema visual está gobernado por variables CSS `--c-*` definidas en `src/App.css:7-86` e inyectadas como estilo inline en `.container` desde `src/App.jsx:164`. El motor de temas (`src/utils/colors.js`) genera escalas HSL a partir de un color elegido, mantiene 10 presets, 11 grupos y 34 overrides heredados, y convive con una biblioteca propia de hasta 24 temas (`src/utils/themeLibrary.js:7`).

La UI principal se reparte entre siete pantallas (`Home`, `Store`, `Library`, `Downloads`, `Configuration`, `Creator`, `Dashboard`) y un conjunto de vistas de detalle (`ModView`, `ModPlayView`, `AddLocalMod`, `RedeemProject`, `CustomFileDialog`). El estado global de descargas vive en `DownloadsContext`, mientras que preferencias, tema, sesión y pestaña activa viven en `localStorage` y los mods instalados en manifiestos `mod.json` bajo `%APPDATA%\.prisma\assets`.

Hallazgos estructurales prioritarios:

1. **API rígida y no encapsulada.** `http://localhost:3000/api` aparece repetido en `Home`, `Store`, `Library`, `ModView`, `Creator` y `RedeemProject` sin capa de servicio ni configuración de entorno.
2. **Descargas simuladas.** `DownloadsContext` usa un intervalo de 500 ms y `durationSeconds: 12`; no descarga bytes y el botón "ACTUALIZAR" solo abre una URL (`ModPlayView`).
3. **Dos implementaciones de búsqueda divergentes.** `Store` reimplementa filtros que `useModSearch` ya resuelve para `Library`, con semánticas distintas (`matchesTokens` vs `includes`, `onlyInstalled`, persistencia).
4. **Accesibilidad incompleta y sistemática.** No hay `:focus-visible` en los módulos auditados, hay `<div onClick>`, tabs sin `role="tab"`, listas sin `listbox`, paneles sin `dialog` y preview oculta con `aria-hidden`.
5. **Sin responsive real.** No hay reglas `@media` ni `prefers-reduced-motion` en `App.css` ni en los 11 CSS Modules de la UI principal. Los anchos son fijos (sidebar 240 px, cards 220×320, panel 260 px).
6. **Secretos y sesión con superficies dispares.** El nombre se cifra con clave derivada del equipo, los secretos del file server viven en Stronghold con maestro en el keyring de Windows, pero la sesión y el rol efectivo se leen de `localStorage` sin reactividad ni verificación criptográfica en el frontend.
7. **Capacidades Tauri mínimas y CSP desactivado.** `src-tauri/capabilities/default.json:5-10` solo habilita `core:default`, `opener:default` y `dialog:default` para `main`; `src-tauri/tauri.conf.json:23` deja `csp: null`.
8. **Deuda de limpieza.** Temporizadores de búsqueda, intervalos de countdown por tarjeta y `setTimeout` de descarga no se cancelan al desmontar.
9. **Contraste dependiente del usuario.** El panel de apariencia calcula WCAG, pero nada impide guardar combinaciones que fallen; los overrides se inyectan sin validación aguas arriba.
10. **Datos de catálogo acoplados al mock.** `m_link` apunta al ZIP, `ModPlayView` usa logo y fondo hardcodeados, y las pestañas "Videos"/"Reviews" son textos estáticos.
11. **Sesión dividida.** `Creator.jsx:453-462` limpia `prisma-session`, pero no `prisma-storage-token` (`tigrisClient.js:8`, `27-37`); el JWT del Worker sobrevive al logout.
12. **Límites de configuración divergentes.** La UI admite `maxPerDay` hasta 1000 (`PrismaStorageManager.jsx:47`) y el Worker hasta 500 (`worker/config.js:37`); el prefijo/sufijo solo se recorta con `trim()` (`PrismaStorageManager.jsx:48-49`) frente a longitud y regex del Worker (`worker/src/validation.js:201-219`).
13. **Agente local sin supervisión fiable.** `agent_alive` solo comprueba un PID (`lib.rs:1189-1212`), `start_provision_agent` envía stdout y stderr a `null` (`:1317-1319`) y el watchdog ignora `actionBusy`, `busy` y `confirmClear` (`PrismaStorageManager.jsx:124-167`).
14. **Métricas que silencian fallos.** `localJson()` convierte un JSON inválido en `[]` y muestra ceros (`PrismaDashboardManager.jsx:20`, `30-35`, `67-81`), mientras `/users` y `/creator/projects` no exigen sesión (`server/Routes/creatorRoutes.js:328`, `389-403`).

---

## 1. Stack, entrada y configuración de arranque

### 1.1 Dependencias y scripts

`package.json:18-35` fija el stack:

- React `^19.1.0`, ReactDOM `^19.1.0`, Vite `^7.0.4`, `@vitejs/plugin-react` `^4.6.0`.
- Tauri API `^2.12.5`, CLI `^2.12.6`, plugins `opener` y `dialog`.
- Utilidades: `dompurify`, `marked`, AWS SDK S3, `undici`, `wrangler`.
- Scripts: `dev`, `build`, `test`, `tauri`, `worker:dev`, `worker:deploy`, `provision:agent`, `provision:agent:loop` (`package.json:6-16`).

`src/main.jsx:5-9` monta `<App />` dentro de `React.StrictMode`. En desarrollo, `StrictMode` duplica efectos, por lo que cualquier efecto sin guard `cancelled` puede ejecutar dos veces; la mayoría de los efectos de red revisados sí usan el flag.

`vite.config.js:15-29` fija puerto 1420 con `strictPort`, HMR por WebSocket solo cuando `TAURI_DEV_HOST` existe, e ignora `src-tauri` en el watcher. Esto evita recargas por cambios Rust, pero no aísla el frontend de errores de compilación nativa.

### 1.2 Configuración Tauri

`src-tauri/tauri.conf.json:13-21` define una única ventana `main` de `1289×630`, `visible: false` y con `--autoplay-policy=no-user-gesture-required`. Ese último dato explica por qué el audio de hover puede iniciarse sin interacción; aun así `Home` registra un listener global de `pointerdown` como respaldo.

La seguridad queda en `src-tauri/tauri.conf.json:22-30`:

- `csp: null`: no hay Content Security Policy.
- `assetProtocol.enable: true` con scope `$HOME/AppData/Roaming/.prisma/**`.

`src-tauri/capabilities/default.json:5-10` restringe la capability `default` a la ventana `main` y concede `core:default`, `opener:default`, `dialog:default`. La ventana `setup` creada en Rust no figura en `windows` (`lib.rs:1394-1401`), por lo que no recibe esos permisos de plugin. Los comandos propios no pasan por capabilities: `save_user_name`, `start_window_drag`, `complete_setup` y `exit_app` están en `generate_handler!` (`lib.rs:1409-1442`) y siguen disponibles desde setup.

### 1.3 Secuencia de boot en el frontend

`src/App.jsx:263-338` implementa el arranque:

| Paso | Código | Resultado |
|---|---|---|
| 1 | `useState(null)` para `launchState`, `windowLabel`, `bootError` (`265-267`) | Pantalla de arranque |
| 2 | `Promise.all([invoke("initialize_launcher"), invoke("get_window_label")])` (`274-277`) | Estado nativo + etiqueta de ventana |
| 3 | `setLaunchState`, `setWindowLabel` si no hubo cancelación (`278-281`) | Transición de estado |
| 4 | `catch` guarda `String(error)` (`282-285`) | Pantalla de error con botón "Reintentar" (`312-320`) |
| 5 | `listen("prisma-setup-complete")` reinvoca `initialize_launcher` (`293-310`) | Actualiza nombre tras el setup |
| 6 | `windowLabel === "setup"` renderiza `<FirstRunSetup />` (`326-328`) | Sin `DownloadsProvider` |
| 7 | En otro caso monta `<DownloadsProvider><AppContent .../></DownloadsProvider>` (`330-337`) | Launcher completo |

La pantalla de arranque es `.boot-screen` (`src/App.css:314-333`) y el error usa `.boot-error`. El mensaje de error se muestra crudo (`String(error)`), sin mapa de errores ni traza controlada.

### 1.4 Primer arranque nativo

En Rust, `build_state()` (`src-tauri/src/lib.rs:125-135`) llama a `prisma_dir()`, que crea `%APPDATA%\.prisma\assets` (`60-72`) y lee `userData.json`. `read_user_name()` (`98-123`) valida versión 1, nonce de 12 bytes, AES-256-GCM y un nombre con más de 2 caracteres y al menos una letra (`is_valid_name`, `93-96`). Si no hay nombre, `needs_setup: true` (`132`).

La clave se deriva en `encryption_key()` (`78-91`) como SHA-256 de `prisma-launcher::<USERNAME>::<COMPUTERNAME>::v1`. Es una ofuscación ligada al equipo, no un KDF con sal aleatoria; el nonce sí es aleatorio (`OsRng`, `155-157`).

`save_user_name` (`142-176`) valida, cifra y escribe el JSON. `complete_setup` (`188-203`) cierra la ventana `setup`, muestra y enfoca `main`, y emite `prisma-setup-complete`. En el frontend, `FirstRunSetup` llama a ambos comandos en orden (`src/components/FirstRunSetup.jsx:35-36`). Define `onComplete` (`16`, `37-39`), pero `App.jsx:327` lo renderiza sin props: la transición depende exclusivamente del evento nativo y de que la ventana `main` ya exista.

La ventana de setup se crea en `run()` (`src-tauri/src/lib.rs:1394-1401`) con `620×210`, `resizable(false)`, `decorations(false)` y `center()`. Si no hay setup, se muestra `main` (`1402-1405`). El plugin Stronghold se inicializa antes con Argon2 sobre `stronghold.salt` (`1382-1389`).

`FirstRunSetup.module.css` acompaña un panel con `role="dialog"` y `aria-modal="true"` (`src/components/FirstRunSetup.jsx:62`), barra de arrastre con `start_window_drag` (`46-49`, `63`) y botón de cierre que invoca `exit_app` con fallback `window.close()` (`51-58`). No hay focus trap ni cierre con Escape.

---

## 2. Shell visual, navegación y temática global

### 2.1 Estado de `AppContent`

`src/App.jsx:39-63` construye el estado de settings desde `localStorage` a través de `readSetting`. El mapa `SETTINGS_STATE_KEYS` (`24-37`) traduce claves persistentes a nombres de estado. `customGradient`, `colorOverrides` y `savedThemes` se parsean al arrancar (`47-49`).

El rol activo se resuelve con `normalizedRole(settings.activeRole || getSession()?.role || "member")` (`55`). `savedTab` se lee de `prisma-last-tab` y solo se respeta si `prisma-remember-tab === "true"` y está en `TABS` (`56-57`). Si la pestaña recordada es `dashboard` y el rol no puede abrirla, cae a `home` (`58`).

La autorización del dashboard es asíncrona: `authorizeDashboard()` (`65-79`) llama a `selectStorageRole(activeRole)` y guarda `dashboardUser` o `dashboardError`. `openDashboard()` (`81-86`) cambia de pestaña solo tras autorización. El efecto `94-112` vigila `activeTab === "dashboard"`, vuelve a `home` si el rol cambia y cancela la autorización si el componente se desmonta.

`handleSettingChange` (`114-136`) persiste con `writeSetting`, reparsea gradientes/overrides/temas y ajusta la pestaña activa cuando cambian `rememberTab` o `startupTab`.

### 2.2 Fondo y tema inline

`backgroundStyle` (`138-161`) tiene cuatro ramas:

1. `solid` → `backgroundColor: settings.customBackgroundColor || "#121212"`.
2. `gradient` → `linear-gradient(${gradient.angle}deg, ${gradient.from}, ${gradient.to})`.
3. `image` con archivo → `convertFileSrc(storedBackground)` si no empieza con `data:`.
4. Sin imagen → gradiente oscuro sobre `app-base.png`.

El estilo del contenedor raíz (`164`) inyecta:

```jsx
{
  "--accent": settings.accentColor,
  ...settings.colorOverrides,
  "--c-accent-claro": lightenHex(settings.accentColor)
}
```

El orden importa: los overrides del usuario pueden sobrescribir `--accent`, pero después se fuerza `--c-accent-claro` derivado del acento. Es el contrato documentado en `src/utils/colors.js:15-18` y verificado en `tests/colors.test.mjs:83-85`.

El saneado previo a esa inyección es desigual. `parseColorOverrides()` solo comprueba que el JSON sea un objeto (`src/utils/colors.js:444-452`), por lo que cualquier clave y cualquier valor llegan al `style` inline de `App.jsx:164`. `parseGradient()` valida el tipo de `from`/`to`, pero no el formato `#RRGGBB` (`colors.js:456-464`), y sus valores se interpolan sin escape en `backgroundImage` (`App.jsx:148`). La ruta de fondo sigue el mismo patrón: `url("${storedBackground}")` se construye por concatenación (`App.jsx:153`). `writeSetting()` escribe en `localStorage` sin emitir un evento ni notificar a otras ventanas (`src/utils/settings.js:45-48`), así que una ventana secundaria no observa cambios de tema hechos en `main`.

### 2.3 Sidebar y navegación

`src/App.jsx:165-219` define:

- `.user-box` con foto (`profilePicture || pfpTest`), nombre y el texto literal `User Role` (`166-172`). El rol real **no** se muestra en la sidebar; solo se usa para gates.
- `.nav` con botones para `home`, `store`, `library`, `downloads`, `configuration` y `creator` (`174-218`).
- Badge de descargas con `unseenCount` del contexto (`190-192`).
- Botón `Dashboard` condicionado por `canOpenDashboard(activeRole)` (`194-198`).
- `.sidebar-footer` con el acceso a "Prisma Creator Network" (`206-218`).

Las clases activas se construyen por concatenación directa (`activeTab === "x" ? "nav-btn active" : "nav-btn"`). No hay `aria-current="page"` en ningún botón de navegación.

`src/App.css:126-286` fija la geometría: `.container` `100vw × 100vh` con `overflow: hidden`, `.sidebar` 240 px, `.main-content` `flex: 1`, `overflow-x: hidden`, `overflow-y: auto`. `.nav-btn` mide 35 px de alto con 16 px de margen inferior (`195-205`). `.creator-btn` usa transición de 0.15 s (`236-264`). `.download-badge` es un círculo rojo de 20 px (`286-298`).

### 2.4 Tokens globales

`src/App.css:7-86` declara 11 grupos de tokens:

| Grupo | Rango | Uso principal |
|---|---|---|
| Gris | `--c-gris-1..11` | sidebar, tarjetas, paneles, bordes |
| Negro | `--c-negro-1` | fondos de botones y modales |
| Acento | `--accent`, `--c-accent-claro` | tabs, bordes, hover |
| Dorado | `--c-gold-1..3` | badges y rating |
| Verde | `--c-green-1..6` | JUGAR y estados positivos |
| Rojo | `--c-red-1..5` | descargas, peligro, error |
| Recuadros | `--c-recuadro-1..3` | inventario de colores |
| Textos | `--c-gris-12..17`, `--c-negro-2`, `--c-gold-3`, `--c-red-2`, `--c-green-4` | jerarquía tipográfica |
| Botones | `--c-boton-1..8` | fondo, borde, texto, hover, cancelar/confirmar |
| Iconos | `--c-icono-boton-1..3` | iconos dentro de botones |
| Cajas de texto | `--c-caja-texto-1..7` | inputs, placeholder, foco, caret |

El reset global (`88-94`) aplica `Bahnschrift` a todo y `box-sizing: border-box`. Las reglas base de inputs (`96-124`) usan `:focus`, no `:focus-visible`, y no quitan `outline` globalmente; algunos módulos sí lo hacen.

---

## 3. UI principal: catálogo, escritorio, detalle y biblioteca

### 3.1 `Home` — Escritorio

**Archivos:** `src/components/Home.jsx` (569 líneas), `src/components/Home.module.css` (310).

**Responsabilidad.** Muestra los mods instalados como unbalanced grid de accesos, con preview al hover, música de fondo y ejecución directa.

**Estado y refs.** `installedMods`, `catalog`, `runningId`, `notice`, `error`, `preview`, `previewBounds`, `previewImage`, `closing`; refs `dwellTimer`, `leaveTimer`, `closeTimer`, `audioFadeRef`, `audioRef`, `musicSourceRef`, `musicFallbackRef`, `gridRef`.

**Efectos.**

1. `invoke("get_installed_mods")` con dependencia `[library.length]` y flag `cancelled` (`Home.jsx:52`). Reacciona solo a cambios de longitud, no a reemplazos con la misma cantidad.
2. `fetch("http://localhost:3000/api/mods")` construye `byId[String(mod.ID)]` con `name`, `description`, `cover`, `accentcolor`, `hoverImage`, `hoverMusic` y `shadowColor` (`75`).
3. Limpieza de timers, `cancelAnimationFrame` y `audio.pause()` al desmontar.
4. `useEffect([preview])` recalcula `measurePreviewBounds()`.
5. `useEffect([preview])` registra `resize`.
6. `useEffect([preview])` precarga `hoverImage || strandedHoverImage` con `new Image()` y fallback.
7. `useEffect([preview])` registra `pointerdown` para reanudar audio bloqueado por autoplay.

**Derivado.** `desktopItems = useMemo([library, installedMods, catalog])` (`Home.jsx`): un `Map` por `String(item.id)` donde `installedMods` sobrescribe a `library` y el catálogo solo rellena campos vacíos.

**Interacción.** `DWELL_MS = 1000`, `LEAVE_GRACE_MS = 150`, `EXIT_MS = 480`. `handleHoverStart` mide el tile, decide el lado del texto con `centerX > gridRect.width * 0.66 ? "left" : "right"` y agenda la preview. `handleHoverEnd` cancela el dwell. Salir del grid llama a `scheduleStop()` → `beginClose()` → fundido de audio con `requestAnimationFrame` de 0.5 a 0 → desmontaje. `handleRun` (`443`) invoca `launch_executable { path }` si hay `executablePath`, si no `openUrl(mod.link)`, y si no muestra error.

**CSS.** `.grid` usa `repeat(auto-fill, minmax(104px, 1fr))`, `gap: 22px 16px`, `max-width: 900px`; `.home` tiene padding `48px 56px`. El overlay `.preview` es `position: fixed`, `pointer-events: none`, `z-index: 0`; `.header` y `.grid` están en `z-index: 2`. Animaciones: `preview-fade`, `preview-fade-out` (0.48 s) y `preview-info-in` (0.4 s).

**Riesgos.** La preview está `aria-hidden="true"`, por lo que su título y descripción son invisibles para lectores de pantalla. Los eventos son `onMouseEnter/onMouseLeave`, no `onPointerEnter/onFocus`: el teclado nunca activa la preview. Los `.tile.dimmed` siguen siendo focusables y clickables durante la preview. El listener de `pointerdown` se registra en cada cambio de `preview` y no comprueba si ya se está haciendo el fundido de salida. `handleHoverStart` reinicia el `dwellTimer` incluso cuando la preview anterior está en `beginClose()` (`Home.jsx:293-314`, `395-423`): un rehover durante los 480 ms de fundido programa una segunda preview y el cierre anterior puede dejar la imagen desincronizada. `previewBounds` solo se recalcula al cambiar `preview` y en `resize` (`Home.jsx:150-168`), pero `.main-content` es el contenedor con scroll (`App.css:269-277`): desplazarse con la preview abierta deja el overlay medido sobre coordenadas obsoletas.

### 3.2 `Store` — Catálogo y filtros

**Archivos:** `src/components/Store.jsx` (721 líneas), `src/components/Store.module.css` (415), más `Card`, `StudioCard`, `Highlight`, `ModView`.

**Estado.** `mods`, `status` (`loading|ready|error`), `searchTerm`, `storePrefs`, `searchMode`, `groupSort`, `isSearchMenuOpen`, `selectedMod`, `viewingEntity`, `filters`, `recentSearches`, `suggestionsOpen`, `suggestionIndex`; ref `inputRef`.

**Persistencia.** `STORE_PREFS_KEY = "prisma-store-prefs"` guarda `{ filters, groupSort, searchMode }` en cada cambio (`Store.jsx:98` y efecto posterior). `RECENT_KEY = "prisma-recent-searches"` guarda hasta 8 términos deduplicados con `normalizeText`. `loadStorePrefs()` valida tipos y pertenencia a `SORT_OPTIONS`/`SEARCH_OPTIONS`.

**Flujo.** Montaje → `fetchMods()` → `status`. El input `#mname` actualiza `searchTerm`, limpia `viewingEntity`, reinicia índice y abre sugerencias. `commitSearch` guarda el término; `handleInputKeyDown` implementa Escape, ArrowDown/Up con módulo y Enter. El panel de filtros ofrece radio de `SEARCH_OPTIONS` (name/developer), radio de `SORT_OPTIONS` (alpha/downloads/recent), `minDownloads`, `minRating`, `dateFrom`, chips de tags con `aria-pressed`, checkbox `onlyInstalled` y "Limpiar todo".

**Modo developer.** Sin entidad seleccionada, `Store` divide el resultado en `visibleStudios` y `visibleProducers` y renderiza `StudioCard`. Con `viewingEntity`, filtra los mods de esa entidad y usa `Card`. En modo `name`, muestra directamente `Card`. `selectedMod` corta el render y devuelve `<ModView mod onBack>` (`Store.jsx:387-389`).

**Cálculos.** `tokenize`, `availableTags`, `passesFilters`, `matchesSearch`, `sortMods`, `filteredMods`, `eligibleProfileIds`, `studiosById`, `producersById`, `entityMods`, `suggestionSource` y `suggestions` se recalculan en cada render: no hay `useMemo` ni debounce.

**Accesibilidad.** Es la pantalla con mejor cobertura: `aria-label` en limpieza y filtros, `aria-haspopup="dialog"` y `aria-expanded` en el botón de filtros, `aria-pressed` en chips, `id/name="mname"`, radios con `name`, inputs de filtro etiquetados. Faltan `role="dialog"` en `.filter-panel`, `role="listbox"/"option"` en sugerencias y `aria-activedescendant`. El panel se cierra con Escape pero no con click fuera.

**Rendimiento.** Un catálogo grande multiplica el coste de tokens, filtros, dos `reduce` completos y sugerencias por pulsación. El `onBlur` agenda `setTimeout(120)` sin guardarlo ni limpiarlo. `.upload-btn` y `.screen-text` quedan como selectores huérfanos en `Store.module.css`. Los filtros numéricos aceptan cualquier string (`Store.jsx:45-46`) y comparan con `Number(...)` (`138-142`): un valor no numérico produce `NaN` y la condición nunca se cumple, así que el filtro se ignora sin aviso. Las sugerencias de developer se construyen con `Set` de nombres (`292-294`) y se renderizan con `key={name}` (`447`): un mismo nombre de estudio/productor repetido produce claves React duplicadas.

### 3.3 `Card`, `Highlight`, `RatingStars`, `StudioCard`

`Card.jsx` (96 líneas) renderiza una tarjeta de 220×320 con `.f-layer` (imagen), `.s-layer` (gradiente), badges, `.t-layer` y `Highlight` en título, publisher y producer. Mantiene `countdown` con `setInterval(30000)` y `badgeGlow` con `requestAnimationFrame` + `setTimeout(760)`. `formatCountdown` produce `` `${days}d ${hh}h ${mm}m` `` desde `releasedate`. `.release-badge` se rota 45° con `right: -70px`, `width: 420px` y `.release-badge-time { transform: translate(74px, 1.7px) }`: compensación artesanal frágil ante cambios de tipografía.

`Card.module.css:46-69` define `.s-layer` dos veces; la segunda reemplaza el gradiente negro por `color-mix(in srgb, var(--accent, ...) 65%, black)`, que depende del soporte del WebView.

`Highlight.jsx` (30 líneas) es puro: usa `highlightRanges(text, tokens)` de `src/utils/search.js:22-79` y devuelve fragmentos con `<mark>`. `src/App.css:306-312` da al `<mark>` un fondo `rgba(219, 205, 0, 0.35)` fijo, que no sigue al acento del tema.

`RatingStars.jsx` (24 líneas) pinta 5 `<span>` con `filled`/`empty` y `clickable` si es interactivo. El relleno usa `Math.round(rating)` (`RatingStars.jsx:9`), de modo que 3.5 se muestra como 4 estrellas; no hay media estrella ni criterio de redondeo documentado. `onRate` se dispara sin comprobar que exista cuando `interactive === true` (`:14`), lo que lanza `TypeError` si el llamador omite el callback. No hay `role="button"`, `tabIndex`, `aria-label` ni `onKeyDown`. El rating es local: no se persiste ni se envía.

`StudioCard.jsx:11` usa `onClick` en un `<div>` sin `role`, `tabIndex` ni manejo de Enter/Espacio. Aplica `--accent` inline desde `accentcolor` y usa `Highlight` en el nombre (`24`). Es la única tarjeta que resalta coincidencias además de `Card`; `LibraryCard` recibe `tokens` pero no los usa.

### 3.4 `ModView` — Detalle del mod

**Archivos:** `src/components/ModView.jsx` (226), `src/components/ModView.module.css` (516).

**Estructura.** `.modview` con `.left-column` (banner 42% / mínimo 260 px, `.title-band`, `.info-area` con pestañas) y `aside.right-column` de 260 px que entra con `translateX(100%)`. `TABS = ["Info", "Videos", "Updates", "Reviews"]`.

**Estado.** `activeTab` (default `Info`), `versions`, `sidebarOpen`, `userRating`. El efecto con `[mod.ID]` hace `fetch(/api/mods/${mod.ID}/versions)` (`ModView.jsx:81`) y acepta `data.items` o `[]`; usa flag `cancelled`, pero no verifica `res.ok` ni aborta la petición.

**Derivados.** `download = getDownload(mod.ID)`, `inLibrary = isInLibrary(mod.ID)`, `installedItem = library.find(...)`, `updateLabel = getUpdateLabel(getAvailableUpdate(mod.m_update, installedItem?.version))`.

**Flujo de descarga.** `DownloadBtn` tiene tres estados: verde "Descargar", deshabilitado "En tu biblioteca", o controles con progreso y cancelación. `startDownload(mod)` crea la entrada en `DownloadsContext`; al completar el temporizador, `addToLibrary` llama a `invoke("save_installed_mod")`.

**Contenido.** "Videos" y "Reviews" son paneles estáticos (`No videos yet.`, `No reviews yet.`). "Updates" lista `version.name`, badge `.version-new` y changelog. La pestaña "Info" usa `<dl>/<dt>/<dd>` y `RatingStars` interactivo.

**Deuda.** Las pestañas son `<button>` sin `role="tab"`, `aria-selected` ni `aria-controls`; `.tab-content` no es `role="tabpanel"`. Los botones de volver, sidebar y descarga no declaran `type`. El banner usa `m_cover` con fallback a `testCrop`.

### 3.5 `ModPlayView` — Vista de juego

**Archivos:** `src/components/ModPlayView.jsx` (256), `src/components/ModPlayView.module.css` (313).

**Estructura.** `.play-view` con fondo fijo `SC1.png`, logo `stelLogo` (`STEL3.png`) con fallback a texto, `.actions-wrap` abajo con gear/update/play, `.footer`, rail vertical de tres botones (casa, gráfico, trofeo), panel lateral de stats y panel de configuración.

**Estado.** `error`, `notice`, `launching`, `panel` (`null|stats|achievements|config`), `logoFailed`.

**Derivados.** `creator = mod.publisher || mod.producer || "Desconocido"`, `year` desde `installedAt`, `hasUpdate = Boolean(update?.download_url)`, `updateName = getUpdateName(update)`.

**Flujo.** `handlePlay` (`82`) invoca `launch_executable { path }` si hay `executablePath`; si no, `openUrl(mod.link)`; si no, error. `launching` bloquea el botón solo durante la llamada IPC, no durante la vida del proceso. `handleUpdate()` llama a `openDownload(update.download_url, ...)`, es decir, abre la URL en lugar de usar el temporizador del launcher. `handleOpenFolder()` usa `openPath(mod.folder)`.

**Deuda.** Logo y fondo son hardcodeados e ignoren `m_cover`/`m_hoverimage`: el logo se importa desde `../../Mock/Main Screens/STEL3.png` (`ModPlayView.jsx:4`) y el fondo desde `../../Mock/Main Screens/SC1.png` (`ModPlayView.module.css:10`). En una compilación que excluya `Mock/`, la vista pierde ambos assets. El `alt` del logo es `mod.name` aunque la imagen sea siempre la misma. El año del footer se deriva de `installedAt` (`ModPlayView.jsx:70`, `190-192`), así que un mod instalado hoy muestra 2026 aunque el juego sea antiguo. No hay `aria-live` para `.error`/`.notice`. El panel de logros dice literalmente "Próximamente."

### 3.6 `Library` — Biblioteca

**Archivos:** `src/components/Library.jsx` (172), `Library.module.css` (84), `LibraryCard.jsx` (30), `LibraryCard.module.css` (136).

**Estado.** `showAddForm`, `showRedeem`, `serverUpdates`, `installedMods`, `selectedId`. `session = getSession()` se recalcula en cada render y no reacciona a `storage`.

**Efectos.** `fetch(/api/mods)` inmediato y `setInterval(..., 60000)` para construir `Object.fromEntries(data.filter(mod => mod.m_update).map(mod => [mod.ID, mod.m_update]))`. Segundo efecto con `[library.length]` invoca `get_installed_mods` (`Library.jsx:58`).

**Merge.** `mergedLibrary = useMemo([library, installedMods])` aplica el mismo patrón que `Home`: un `Map` por id donde el manifest local gana. No hay normalización de tipos entre `ID` numérico del servidor y `id` string de mods locales.

**Búsqueda.** `useModSearch(mergedLibrary, {...accessors})` con `getDate: item => item.installedAt`. Los accessors se declaran inline, por lo que el `useMemo` interno de `availableTags` se invalida en cada render. Las sugerencias usan `normalizeText(name).includes(normalizeText(trimmedSearch))`, distinto del `matchesTokens` de `Store`. `onClearSearch` es un no-op porque el hook ya escucha `setSearchTerm`.

**Acciones.** Botón "Activar Proyecto" solo si `getSession()?.role === "tester"` → `RedeemProject`. Botón "+ Agregar mod" → `AddLocalMod`. Click en tarjeta → `ModPlayView`. `selectedUpdate = getAvailableUpdate(serverUpdates[selectedMod.id], selectedMod.version)`.

**Deuda.** `LibraryCard` recibe `tokens = []` y no los usa: las coincidencias no se resaltan en biblioteca. Las preferencias del hook (`searchMode`, `groupSort`, filtros) no sobreviven recarga, a diferencia de `Store`.

### 3.7 `Downloads` y `LibraryItem`

**Archivos:** `src/components/Downloads.jsx` (57), `Downloads.module.css` (59), `LibraryItem.jsx` (70), `LibraryItem.module.css` (167).

`Downloads` no tiene estado local. Al montar, `useEffect([markDownloadsSeen])` pone `unseenCount` en 0 y el badge desaparece. Divide `downloads` en `active` y `completed` por `item.status`. El botón "Limpiar completadas" filtra el array sin tocar `library`.

`LibraryItem` muestra `.cover-frame`, `.identity` con logo del creador, `.controls` con cancelar, `.progress-track > .progress-fill` (con `.fill-paused` y `.fill-completed`) y `.progress-meta` con porcentaje y ETA. La barra usa transición `width 0.45s linear`. `percent = Math.round(item.progress)` (`LibraryItem.jsx:16`) se interpola directamente en `style.width` (`:53-56`) sin acotar a `[0, 100]`; un progreso negativo o superior al 100 % produce una barra fuera del track y un porcentaje imposible. Tampoco hay `role="progressbar"` ni `aria-valuenow`.

### 3.8 `ModSearchBar`

**Archivos:** `src/components/ModSearchBar.jsx` (267), `ModSearchBar.module.css` (351).

Reutiliza el objeto devuelto por `useModSearch` y desestructura 15 campos/métodos. Gestiona `isSearchMenuOpen`, `suggestionsOpen`, `suggestionIndex`, `recentSearches` y `inputRef`. Escucha el evento `storage` para sincronizar `prisma-recent-searches` (`ModSearchBar.jsx`), algo que `Store` no hace.

Su CSS es casi idéntico al de `Store.module.css` (~351 vs ~415 líneas): input de 370 px, sugerencias de 370 px, panel de filtros de 240 px mínimo. A diferencia de `Store`, sus inputs de número y fecha no tienen `aria-label`, y varios botones no declaran `type`.

### 3.9 Patrones transversales de CSS Modules

Los 11 módulos auditados usan variables con fallback (`var(--c-gris-4, #1e1e1e)`), tipografía `Bahnschrift, "Segoe UI", sans-serif` y transiciones cortas de 0.1–0.25 s. No hay ni una regla `@media` ni `prefers-reduced-motion`. Las animaciones existentes son:

- `preview-fade`, `preview-fade-out`, `preview-info-in` en `Home.module.css`.
- `release-badge-glow` en `Card.module.css`.
- Transiciones de `.our-card`, `.f-layer img`, `.progress-fill`, `.right-column`, `.sidebar-toggle` y botones.

Los z-index recurrentes: Home `.preview: 0`, `.header/.grid: 2`, `.error/.notice: 3`; Store `.search-bar: 50`, `.suggestions: 30`, `.filter-panel: 10`; ModView `.back-btn: 20`, `.right-column: 15`, `.sidebar-toggle: 16`; ModPlayView `.play-view: 1`, `.config-panel: 5`.

---

## 4. Estado global, persistencia y contratos de datos

### 4.1 `DownloadsContext`

`src/context/DownloadsContext.jsx` (237 líneas) expone `downloads`, `library`, `unseenCount`, `formatEta`, `startDownload`, `pauseDownload`, `resumeDownload`, `cancelDownload`, `clearCompleted`, `getDownload`, `isInLibrary`, `markDownloadsSeen`, `addToLibrary`, `removeFromLibrary`.

- Al montar, precarga manifests con `invoke("get_installed_mods")`.
- `addToLibrary(item)` persiste con `invoke("save_installed_mod", { installedMod })`.
- `startDownload` inserta `status: "downloading"`, `progress: 0`, `etaSeconds: 12`, `durationSeconds: 12` e incrementa `unseenCount`.
- Arranca el timer con `setTimeout(() => startTimer(id), 0)`, no rastreado para limpieza.
- Cada timer es un `setInterval` de 500 ms que suma `100 / durationSeconds / 2`.
- Al 100 %: `stopTimer`, `addToLibrary`, `status: "completed"`.

`isInLibrary(id)` usa igualdad estricta `item.id === id`, mientras que `Home` y `Store` comparan con `String(id)`. Es una inconsistencia latente entre IDs numéricos del servidor y locales.

`downloads` y `unseenCount` viven solo en memoria: al recargar se pierden las descargas en curso y el badge.

### 4.2 Claves de `localStorage`

| Clave | Definición / uso | Persistencia |
|---|---|---|
| `prisma-background-type` | `settings.js:4` | `image|solid|gradient` |
| `prisma-accent-color` | `settings.js:5` | acento elegido |
| `prisma-theme-color` | `settings.js:6` | color base del tema |
| `prisma-custom-background-color` | `settings.js:7` | color sólido |
| `prisma-custom-background-image` | `settings.js:8` | data URL o ruta |
| `prisma-custom-gradient` | `settings.js:9` | JSON `{from,to,angle}` |
| `prisma-color-overrides` | `settings.js:10` | mapa `--c-*` → hex |
| `prisma-saved-themes` | `settings.js:11` | hasta 24 temas |
| `prisma-mods-path` | `settings.js:12` | ruta elegida en Configuration |
| `prisma-remember-tab` | `settings.js:13` | `"true"`/`"false"` |
| `prisma-startup-tab` | `settings.js:14` | pestaña inicial |
| `prisma-active-role` | `settings.js:15` | rol elegido en el combo |
| `prisma-last-tab` | `settings.js:16` | última pestaña |
| `prisma-session` | `session.js:1` | `{id,username,displayName,role,activated}` |
| `prisma-profile-picture` | `Configuration.jsx:48` | foto data URL/ruta |
| `prisma-recent-searches` | Store y ModSearchBar | máximo 8 términos |
| `prisma-store-prefs` | Store | `{filters,groupSort,searchMode}` |

`readSetting`/`writeSetting` (`settings.js:36-52`) atrapan excepciones y devuelven el default; no hay capa de migración ni versionado del esquema.

### 4.3 Sesión y roles

`src/utils/session.js:3-14` valida que `prisma-session` sea objeto con `username` string. `saveSession` (`16-31`) fija `role` por defecto `"member"`. `clearSession` (`33-40`) solo elimina la clave.

`src/utils/roles.js` define `FEATURE_ROLE_COMBO_ENABLED = true` (`7`), cinco roles (`9-15`), `DASHBOARD_ROLES = ["Founder", "developer"]` (`17`), `normalizedRole` (`19-24`) y `canOpenDashboard` (`32-35`). `resolveEffectiveRole` (`37-43`) prioriza el rol autenticado por encima del elegido cuando el flag está activo.

El gate de dashboard en `App.jsx` usa `canOpenDashboard`, mientras que el botón "Activar Proyecto" en `Library` usa estrictamente `getSession()?.role === "tester"`. Son dos criterios distintos para features distintas, pero ambos dependen de un valor de `localStorage` no reactivo.

### 4.4 Utilidades de búsqueda y actualización

`src/utils/search.js`:

- `normalizeText` (`1-7`): NFD, strip diacríticos, lowercase, trim.
- `tokenize` (`9-11`): split por whitespace.
- `matchesTokens` (`13-20`): `tokens.every(token => haystack.includes(token))`.
- `highlightRanges` (`22-79`): mapea code points a texto plegado, busca cada token, fusiona rangos solapados.

`src/hooks/useModSearch.js` (114 líneas) aplica filtros, búsqueda por campos configurables y orden (`alpha`, `downloads`, `recent`) sobre `filteredItems`. Es la capa usada por `Library` pero no por `Store`.

`src/utils/update.js`:

- `getUpdateName` (`1-15`) prefiere `version` salvo `display === "name"`.
- `getUpdateLabel` (`17-21`) produce `Update (${name})`.
- `compareVersions` (`23-48`) separa por `.` o `-`, parsea enteros y compara.
- `getAvailableUpdate` (`50-62`) devuelve la actualización solo si `compareVersions(updateVersion, installedVersion) > 0`.

### 4.5 Manifiestos locales

`get_installed_mods` (`src-tauri/src/lib.rs:643`) lee `<.prisma>/assets/*/mod.json`, inyecta `folder` si falta y ordena por `installedAt` descendente. `save_installed_mod` crea una carpeta sanitizada y escribe el manifiesto. El objeto guardado incluye `id`, `name`, `description`, `category`, `cover`, `publisher`, `producer`, `executablePath`, `link`, `version`, `tags`, `installedAt`, `folder`, `hoverImage`, `hoverMusic` y `shadowColor` según el origen.

La ruta `prisma-mods-path` se elige en `Configuration` mediante `CustomFileDialog` con `selectFolders`, pero no parece usarse como destino por `save_installed_mod`, que escribe siempre bajo `.prisma/assets`: hay una desconexión entre la preferencia visible y la persistencia real.

---

## 5. Sistema de temas y color

### 5.1 Inventario y contrato

`src/utils/colors.js` declara:

- `DEFAULT_THEME_COLOR = "#d9cd00"` (`7`).
- Escala: `THEME_LIGHTNESS_SPREAD = 42`, `FLOOR = 4`, `CEILING = 96` (`11-13`).
- `LEGACY_THEME_OVERRIDES` con 34 tokens (`19-54`).
- `DEFAULT_THEME_PRESET` = amarillo original (`56-61`).
- 10 presets (`63-74`): amarillo, rojo, naranja, rosa, violeta, azul, turquesa, verde, lima, marfil.
- 11 grupos (`76-216`) con 57 entradas: gris (11), negro (1), amarillo/acento (2), dorado (2), verde (5), rojo (4), recuadros (3), textos (11), botones (8), iconos (3), cajas de texto (7).

`COLOR_DEFAULTS` se construye desde las entradas (`218-223`). `lightenHex` (`227-239`) mezcla con blanco 25 % por defecto.

### 5.2 Generación de paleta

`hexToRgb`/`rgbToHex`/`hexToHsl`/`hslToHex` (`251-329`) implementan la conversión. `normalizeThemeColor` (`331-336`) acepta hex de 6 dígitos y cae al default.

`scaleAnchor` (`359-365`) elige la entrada cuya luminosidad está más cerca de 50. `scaledColor` (`367-376`) calcula:

```text
offset = ((source.l - 50) / 50) * 42
lightness = clamp(selected.l + offset, 4, 96)
resultado = hslToHex(selected.h, selected.s, lightness)
```

`buildGroupScale` (`383-410`) respeta grupos manuales: solo entran `followTheme` (color exacto) y `followThemeScale` (escala). `buildThemePalette` (`412-422`) recorre los 11 grupos y devuelve `{ accent, overrides, accentClaro }`.

`manualOverridesFrom` (`424-442`) filtra los tokens manuales independientes. `parseColorOverrides` (`444-452`) y `parseGradient` (`456-464`) solo filtran la forma del JSON y el tipo de los campos; la validación de color y de clave CSS queda en `themeLibrary.js:10-22`, que no se aplica al leer `settings.colorOverrides` en `App.jsx:164`.

### 5.3 Biblioteca de temas

`src/utils/themeLibrary.js`:

- `MAX_SAVED_THEMES = 24` (`7`).
- `normalizeOverrideMap` (`10-22`) solo acepta claves `--*` y hex válido.
- `stableStringify` (`24-31`) ordena claves para comparar snapshots.
- `parseSavedThemes`/`serializeSavedThemes` (`38-92`) deduplican por id, limitan nombre a 40 caracteres y validan `variant` contra `THEME_VARIANTS`.
- `createSavedTheme`, `updateSavedTheme`, `duplicateSavedTheme`, `removeSavedTheme`, `findSavedTheme` (`94-148`).
- `themeSnapshotMatches` (`150-161`) compara color, acento y overrides.

### 5.4 Panel de apariencia

`src/components/Configuration.jsx` (gran archivo) concentra:

- `HexColorInput` (`57-87`) valida `#rrggbb` y revierte el draft en `blur`.
- `TAB_LABELS` (`89-96`) y `readStoredPicture` (`98-105`).
- Estado de apariencia (`107-143`): `aparienciaTab`, `variantBase`, `activeVariantId`, `expandedGroups`, `editingToken`, `selectedThemeId`, `pendingThemeChanges`.
- `paletteFor` (`148-153`) usa preset si existe, si no paleta generada.
- `scaleFor` (`155-168`) respeta los overrides del preset.
- `activePalette`, `presetCards`, `harmony` y `contrastChecks` en `useMemo` (`170-240`).
- `contrastChecks` evalúa cinco pares WCAG: texto principal y secundario sobre panel (4.5), encabezado sobre panel (3), texto de botón (4.5), texto en campos (4.5).

`ThemePreview` y `ThemeManager` son los componentes de apariencia; según el informe previo, son de las pocas hojas con responsive y `prefers-reduced-motion`. `docs/REDISENO_TEMAS.md` y `docs/INVESTIGACION_COLORES.md` documentan el contrato A/B/C y la evolución de escalas.

### 5.5 Riesgos del subsistema

1. El preset amarillo replica 34 valores fijos de `:root`, mientras que los otros 9 presets son escalas generadas. El comportamiento no es uniforme y los tests lo固件an explícitamente (`tests/colors.test.mjs:69-85`).
2. Los overrides se aplican en `.container`, pero hay literales de color fuera del sistema de tokens, por ejemplo `<mark>` en `App.css:308`, el fondo `rgba(179,45,45,0.85)` de `.dashboard-error` (`App.css:282`) y el acento fijo en `CreatorPreview.jsx:18`.
3. `color-mix(in srgb, ...)` en `Card.module.css` depende delmotor WebView; no hay fallback explícito.
4. El usuario puede guardar combinaciones que no pasan WCAG; el panel solo informa, no bloquea.
5. No hay migración de esquema para `prisma-color-overrides` ni para `prisma-saved-themes`.
6. `themeSnapshotMatches()` compara color, acento y overrides, pero ignora `variant` (`themeLibrary.js:150-161`): dos configuraciones visualmente distintas se consideran el mismo tema guardado.
7. `duplicateSavedTheme()` recorta con `.slice(0, MAX_SAVED_THEMES)` (`themeLibrary.js:7`, `124-137`); con la biblioteca llena devuelve el array sin la copia y sin avisar al usuario.
8. `createSavedTheme()` usa el literal `#d9cd00` como fallback (`themeLibrary.js:96`) en lugar de `DEFAULT_THEME_COLOR`, duplicando la constante del motor.
9. La nota de `docs/INVESTIGACION_COLORES.md:222` describe un aviso desactualizado: el panel actual dice que el Sub-color 1 de Textos sigue el tema y los otros diez reconstruyen su escala (`Configuration.jsx:351`).

---

## 6. Creator, formularios y diálogos auxiliares

### 6.1 `Creator`

`src/components/Creator.jsx` (muy extenso) implementa "Prisma Creator Network":

- `API = "http://localhost:3000/api"` (`17`), repetido también en `RedeemProject.jsx:33`.
- `PACKAGE_FILTERS` derivado de `ARCHIVE_EXTENSIONS` (`19-25`), `VISIBILITY_OPTIONS` (`27-31`), `ROLE_LABELS` (`33-38`), `API_ERRORS` (`42-60`).
- `EMPTY_FORM` con 22 campos (`62-84`), `EMPTY_ASSETS` con banner, icono, logo, libraryImage, hoverImage, hoverMusic, shadowColor y trailer (`86-95`).
- `ASSET_FIELDS` (`97-104`) documenta instrumentación visual: banner 1920×480, icono 512×512, logo ≥1920 px escalable a 3528×1197, library/hover 440×640 y hover music `.ogg` ≤60 s.
- `makeSessionId` usa `crypto.randomUUID` con fallback (`106-112`).
- `renderMarkdown` sanitiza `marked` con DOMPurify (`114-120`).
- `fetchJson` (`142-149`) lanza `data.error` o `Error HTTP ${status}`; `mapError` (`134-140`) traduce fallos de red y códigos del backend.
- Al montar, cinco peticiones en paralelo (`227-233`): projects, users, languages, groups y requests. `reloadKey` (`166`, `254-256`) vuelve a pedir todas.
- `testState` y `testLogs` (`199-207`) gestionan testeo; los eventos `prisma-test-log` y `prisma-test-exit` se filtran por `sessionId` (`testSessionRef`, `208`).

El componente declara decenas de estados locales (40 en el inventario previo) ySeveral vistas: lista, edición, grupos, invitaciones, códigos, cuentas y testeo. Es el punto de mayor concentración de estado del frontend y el candidato natural a subdivisión.

### 6.2 `CreatorPreview`

`src/components/CreatorPreview.jsx` reutiliza estilos de `ModView.module.css` (`8`) y.componentes `LibraryCard`/`RatingStars`. Define `PREVIEW_TABS = ["Store", "Escritorio", "Biblioteca"]` (`12`), `DWELL_MS = 1000`, `EXIT_MS = 480`, `ACCENT = "#d9cd00"` (`16-18`) y constantes de esquina para la preview de escritorio (`19-29`). `rectsOverlap`, `cornerRect` y `availableInfoCorners` (`31-65`) evitan que el bloque de información tape la barra de accesos. `renderMarkdown` vuelve a sanitizar con DOMPurify (`67-74`).

### 6.3 `AddLocalMod`

`src/components/AddLocalMod.jsx`:

- `CATEGORIES` (`7-9`) se exporta y reutiliza en `Creator`.
- Estado `form` con 7 campos (`17-25`) y portada como data URL.
- `handleSelectCover` (`38-49`) invoca `read_file_as_data_url { path }`.
- `handleSubmit` (`57-79`) exige `executablePath`, construye id `local-${Date.now()}`, tags por coma y `source: "local"`.
- Dos instancias de `CustomFileDialog`: ejecutable y portada (`184-202`).

No valida longitud de nombre, URL de portada ni existencia del ejecutable antes de guardar; `launch_executable` validará en Rust en el momento del lanzamiento.

### 6.4 `CustomFileDialog`

`src/components/CustomFileDialog.jsx` (más de 260 líneas) sustituye al diálogo nativo:

- Filtros por extensión (`6-16`).
- Helpers `getParentPath`, `getBasename` (`18-31`), iconos SVG (`33-69`).
- 16 estados y 4 refs (`71-89`), incluyendo historial con `historyIndex`.
- Carga inicial con `Promise.all([invoke("get_special_folders"), invoke("get_drives")])` (`133-141`).
- `navigateTo` (`154-179`) invoca `list_directory { path }`, actualiza entradas e historial.
- Arrastre de la ventana del diálogo con `mousemove`/`mouseup` globales (`97-127`).
- Acepta `selectFolders` (usado por `Configuration`) y `validateSelection` (usado por `Creator`).

No hay cierre con Escape, focus trap ni navegación por teclado en la lista de entradas. El arrastre modifica `document.body.style.cursor` y `userSelect` y depende de que `mouseup` ocurra dentro de la ventana.

### 6.5 `RedeemProject`

`src/components/RedeemProject.jsx`:

- `ERROR_MESSAGES` (`5-12`) mapea `invalid`, `inactive`, `expired`, `limit`, `missing_code`, `missing_fields`.
- `handleSearch` (`22-48`) hace `POST http://localhost:3000/api/codes/redeem` con `{ code }`, lee `data.error` si `!response.ok`.
- `handleActivate` (`50-75`) construye el objeto con `source: "code"` y llama a `onRedeemed`.
- Muestra `result.remainingUses` en la vista previa (`119`).

Es un formulario corto y coherente; su deuda principal es la URL hardcodeada y la ausencia de `aria-live` en errores.

---

## 7. Bridge nativo, secretos y superficie de permisos

### 7.1 Comandos registrados

`src-tauri/src/lib.rs:1409-1442` registra 32 comandos, recuento verificado entrada por entrada en `generate_handler!`:

`greet`, `install_mod`, `list_directory`, `get_drives`, `get_special_folders`, `path_exists`, `read_file_as_data_url`, `save_installed_mod`, `get_installed_mods`, `launch_executable`, `validate_test_project`, `run_test_session`, `stop_test_process`, `create_mod_shortcut`, `uninstall_mod`, `initialize_launcher`, `save_user_name`, `save_background_image`, `get_window_label`, `start_window_drag`, `complete_setup`, `exit_app`, `save_secret`, `load_secret`, `delete_secret`, `read_file_chunk`, `get_file_size`, `start_provision_agent`, `stop_provision_agent`, `provision_agent_status`, `save_provision_proxies`, `provision_proxy_count`.

Categorías:

| Categoría | Comandos | Consumidor principal |
|---|---|---|
| Arranque/ventana | `initialize_launcher`, `get_window_label`, `start_window_drag`, `complete_setup`, `exit_app` | `App`, `FirstRunSetup` |
| Usuario | `save_user_name`, `save_background_image` | `FirstRunSetup`, `Configuration` |
| Sistema de archivos | `list_directory`, `get_drives`, `get_special_folders`, `path_exists`, `read_file_as_data_url`, `read_file_chunk`, `get_file_size` | `CustomFileDialog`, provisioning |
| Mods | `install_mod`, `save_installed_mod`, `get_installed_mods`, `uninstall_mod`, `create_mod_shortcut` | `DownloadsContext`, `Library`, `Home` |
| Ejecución | `launch_executable` | `Home`, `ModPlayView` |
| Testeo | `validate_test_project`, `run_test_session`, `stop_test_process` | `Creator` |
| Secretos | `save_secret`, `load_secret`, `delete_secret` | File server / storage |
| Provisioning | `start_provision_agent`, `stop_provision_agent`, `provision_agent_status`, `save_provision_proxies`, `provision_proxy_count` | `PrismaDashboardManager` |

`launch_executable` (`lib.rs:693`) verifica existencia, usa el directorio padre como `current_dir` y hace `Command::new(path).spawn()`. No devuelve el handle del proceso, por lo que el frontend no puede saber cuándo termina.

### 7.2 Stronghold y secretos

`src-tauri/src/lib.rs:327-332` documenta que los secretos viven en `vault.stronghold`, con maestro en el Credential Manager de Windows y `secrets.json` solo para migración.

- Paths: `secrets.json` (`343-345`), `stronghold.salt` (`347-349`), `vault.stronghold` (`351-353`).
- `master_password` (`355-372`) obtiene o genera 32 bytes aleatorios y los guarda con keyring servicio `PrismaLauncher`, usuario `stronghold-master`.
- `open_vault` (`374-379`) usa `KeyDerivation::argon2`.
- `vault()` (`381-387`) memoiza el resultado en `OnceLock`.
- `vault_client` (`389-399`) reutiliza, carga o crea el cliente `prisma-fileserver`.
- `is_valid_secret_key` (`401-407`) admite minúsculas, dígitos, `.`, `_` y `-`, máximo 64 caracteres.
- `save_secret`/`load_secret` (`459-506`) insertan y migran desde AES-256-GCM legacy.

Es la pieza criptográfica más sólida del sistema. Contrasta con el cifrado del nombre de usuario, cuya clave depende de variables de entorno predecibles.

### 7.3 Superficie expuesta

- `csp: null` (`tauri.conf.json:23`): cualquier script cargado puede hacer fetch a `http://localhost:3000` y usar los plugins permitidos.
- `assetProtocol` restringido a `$HOME/AppData/Roaming/.prisma/**` (`24-29`), coherente con donde `convertFileSrc` sirve portadas e imágenes.
- La capability `default.json` no incluye `fs:default`, `http:default` ni `shell:default`; el acceso a disco y ejecución pasa por comandos propios, lo cual reduce superficie pero concentra toda la validación en Rust.
- No hay validación de esquema en los payloads que cruzan el bridge: `installedMod` se acepta como valor opaco y se escribe a disco.

---

## 8. Dashboard y almacenamiento

### 8.1 Montaje y gate de acceso

`src/App.jsx:250-257` monta `PrismaDashboardManager` solo si `activeTab === "dashboard"` y `dashboardUser` existe. Recibe `role={activeRole}`, `fsUser={dashboardUser}`, `session={getSession()}` y un `onClose` que vuelve a `home`. `getSession()` se ejecuta dentro del render de `App`, así que la sesión no es reactiva: un cambio de rol en otra pestaña no actualiza este props.

El componente vuelve a resolver el rol en `PrismaDashboardManager.jsx:62-63` con `resolveEffectiveRole(role, fsUser?.role)` y `canOpenDashboard`, y devuelve `null` si no está permitido (`158`). El mismo gate se comprueba tres veces: `App.jsx:58` para la pestaña recordada, `App.jsx:194-198` para el botón de la sidebar y `PrismaDashboardManager.jsx:62-63` para el render. `src/utils/roles.js:37-43` prioriza el rol autenticado por el Worker sobre el elegido en el combo mientras `FEATURE_ROLE_COMBO_ENABLED` sea `true` (`roles.js:7`): el token del Worker gana en el frontend, pero el propio frontend no valida ese token; la verificación queda en el Worker (`roles.js:1-2`, `tigrisClient.js:1-3`).

`App.jsx:250-256` pasa `role`, `fsUser`, `session` y `onClose`, pero omite `onNotice`. El default noop de `PrismaDashboardManager.jsx:37` descarta los avisos que el panel Worker emite en `PrismaStorageManager.jsx:196`, `:240` y `:269`, aunque el panel los muestra localmente. El efecto de Escape se registra antes del early return (`PrismaDashboardManager.jsx:150-158`): si el componente queda montado con un rol sin permiso, sigue cerrando la pestaña activa aunque no renderice nada.

### 8.2 Shell del dashboard y patrón de pestañas

`PrismaDashboardManager.jsx:165-188` renderiza un `<div role="region" aria-label="Prisma Dashboard">` con `PageHeader`, `SecondaryNav` con una sola sección (`SECTIONS`, `22`) y un `TabPanel` con tres pestañas (`TABS`, `24-28`): Stats, Worker y Buckets.

Este subsistema es la excepción accesible del launcher:

- `TabPanel.jsx:5-32` usa `role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, `role="tabpanel"` e `aria-labelledby` con ids derivados del `tab.id`.
- `SecondaryNav.jsx:5-18` declara `aria-current="page"` y `type="button"`.
- `dashboardShell.module.css:79-82` y `:122-125` definen `:focus-visible` real para el botón secundario y para las pestañas.
- Todos los botones del dashboard declaran `type`: `StatsTab.jsx:58-65`, `PrismaStorageManager.jsx:456-472`, `:489-494`, `:565-572`, `:576-592`, `PrismaBucketsManager.jsx:240-247`, `:278-285`, `:292-308`.

Faltan, pese a lo anterior, `role="dialog"` en el menú contextual (`PrismaStorageManager.jsx:559-574`), `aria-live` en `error`/`notice` (`PrismaDashboardManager.jsx:171`, `PrismaStorageManager.jsx:392-393`) y navegación por teclado en el historial: el reintento solo se abre con `onContextMenu` (`PrismaStorageManager.jsx:514-525`); el menú cierra con Escape (`169-181`), pero no hay forma de abrirlo sin puntero. `TabPanel.jsx:6-29` declara `role="tablist"` sin roving `tabindex`, flechas ni `Home`/`End`, y `aria-controls` apunta a `dashboard-panel-${tab.id}` para pestañas inactivas cuyo panel no existe (`:16` frente a `:28`). `SecondaryNav.jsx:14` solo llama a `onSelect`, pero `PrismaDashboardManager.jsx:169` no pasa ese prop: el botón "Storage" queda decorativo.

La geometría viene de `dashboardShell.module.css:8-94` (cabecera 84 px, franja 12 px, nav secundaria 210 px, panel con `overflow: hidden`) y `PrismaDashboard.module.css:7-468` (grillas de 4 y 5 columnas, formgrids de 2, `accountScroller` con `max-height: 320px`). Aquí sí hay media queries: `dashboardShell.module.css:168-177` reduce nav y título a 900 px, y `PrismaDashboard.module.css:452-468` colapsa las grillas a 2 y 1 columnas. La ventana del launcher es 1289×630 (`tauri.conf.json:13-21`), por lo que el breakpoint de 900 px no se alcanza en la configuración por defecto.

### 8.3 Pestaña Stats

`PrismaDashboardManager.jsx:44-60` inicializa 15 métricas. `load` (`65-96`) lanza siete peticiones en paralelo:

| Fuente | Uso | Fallo |
|---|---|---|
| `/creator/projects?creator=` | `projects` | `.catch(() => [])` (`68`) |
| `/creator/requests?creator=` | `requests` | `.catch(() => [])` (`69`) |
| `/creator/groups?creator=` | `groups` | `.catch(() => [])` (`70`) |
| `/users` | `users` | `.catch(() => [])` (`71`) |
| `checkStorageUsage()` | bytes, reservados, objetos | sin catch local (`72`) |
| `provisionStatus()` | contadores de jobs e ítems | sin catch local (`73`) |
| `storageAccounts()` | cuentas y capacidad agregada | sin catch local (`74`) |

El usuario se codifica con `encodeURIComponent` antes de interpolario (`66`). `runLoad` (`98-112`) deduplica cargas con `loadRef`; `refresh` y `pollStats` son dos caminos distintos: el primero muestra `busy` y errores, el segundo los calla (`114-115`). El efecto inicial depende de `[allowed, runLoad]` (`130-135`); el formulario del Worker se conserva al cambiar de pestaña mediante `workerConfigTouched` (`43`, `118-128`) porque el panel se desmonta.

`localJson()` convierte un fallo de `response.json()` en `[]` (`PrismaDashboardManager.jsx:30-35`), de modo que una respuesta HTML de error del servidor local se transforma en cero proyectos, cero peticiones, cero grupos y cero usuarios (`78-81`) sin mostrar `error`. En el servidor, `GET /api/users` (`server/Routes/creatorRoutes.js:328-330`) y `GET /api/creator/projects` (`:389-403`) no comprueban sesión, a diferencia de otras rutas de creator; el dashboard las consume sin cabecera `Authorization`. `pollStats` llama a `load()` directamente y no pasa por `loadRef` (`PrismaDashboardManager.jsx:115-116`), por lo que el sondeo de 2 s puede solaparse con un `refresh` manual. `workerConfigTouched.current` se pone en `true` en la primera edición (`120-123`) y nunca se pone en `false`: tras guardar la configuración, una hidratación posterior del Worker ya no puede actualizar el formulario, aunque el servidor cambie `nextRunAt` u otros valores.

`StatsTab.jsx:16-70` calcula `usedRatio` con bytes usados **más** reservados sobre el límite (`18-21`) y `freeBytes` con el mismo criterio. La barra (`41-43`) usa `--accent`, y el botón "Actualizar métricas" (`57-65`) dispara `refresh`. El texto de error se inyecta en un `<p>` sin `aria-live` (`PrismaDashboardManager.jsx:171`).

### 8.4 Pestaña Worker: configuración, salidas e historial

`WorkerTab.jsx:1-18` es un wrapper delgado de `PrismaStorageManager`. Los parámetros por defecto viven en `PrismaStorageManager.jsx:28-36` (`enabled`, `intervalHours: 24`, `batchSize: 20`, `maxPerDay: 100`, `bucketPrefix: "prisma-mods-"`) y se acotan en `normalizeConfig` (`38-51`) a 1-168 horas, 1-100 cuentas por corrida y 1-1000 por día. El límite de día no coincide con el Worker: `worker/config.js:37` fija `PROVISION_MAX_MAX_PER_DAY = 500` y `worker/src/validation.js:189-193` lo aplica al guardar, así que cualquier valor de 501 a 1000 que acepte la UI será rechazado aguas abajo. Tampoco coinciden los afijos: la UI solo aplica `String(...).trim()` (`PrismaStorageManager.jsx:48-49`) y el Worker exige 1-40 caracteres para el prefijo, 0-40 para el sufijo y solo minúsculas, números y guiones (`worker/src/validation.js:201-219`, `worker/config.js:44`). `EMPTY_CONFIG` declara `nextRunAt: null` (`PrismaStorageManager.jsx:35`), pero `normalizeConfig` no lo devuelve (`43-50`): el panel muestra "Próxima corrida" leyendo `config.nextRunAt` (`501-503`) mientras el guardado nunca envía ese campo.

Flujos principales:

1. **Carga.** `load` (`85-95`) pide `provisionStatus`, hidrata la config, reconstruye el historial con `buildHistory`, acota la página y sincroniza el estado `running`. El efecto con flag `cancelled` está en `97-108`; el conteo de salidas se pide aparte en `110-116`.
2. **Sondeo.** `useStorageWatch(pollHistory, { intervalMs: 2000, immediate: false })` (`118-122`).
3. **Recuperación del agente.** Efecto con `REVIVE_TICK_MS = 10000` y `REVIVE_COOLDOWN_MS = 30000` (`25-26`, `124-167`): si no hay agente vivo y existen ítems activos sin cuenta, llama a `reviveProvisionAgent()` y a `startProvisionAgent({ maxItems, workerUrl })` (`145-151`).
4. **Formulario.** Cinco campos numéricos/texto y un checkbox (`395-454`), guardado con `patchProvisionConfig(normalizeConfig(config))` (`187-202`).
5. **Salidas de red.** `textarea` con placeholder `http://host:port` y `http://user:pass@host:port` (`476-499`). Al guardar, `saveProvisionProxies` escribe el texto en disco, se reinicia el agente, se reviven claims y se reencola un ítems si hace falta (`204-250`). Las credenciales de proxy viajan en texto plano del textarea al archivo local.
6. **Corrida.** `handleRunNow` (`252-279`) guarda la config, llama a `runProvision({ count })` y arranca el agente local. `handleCancel` (`281-297`) detiene el agente y luego la corrida del Worker. `handleClearHistory` (`299-323`) exige dos clics con estado `confirmClear`.
7. **Historial.** `buildHistory` (`storageEntries.js:167-230`) convierte cada ítem en `success`, `running`, `retry`, `cancelled` o `failed`, con pasos y razones legibles; `retryable` se calcula con `!ok && !item.accountId` y estados permitidos (`217-218`). Se pagina de tres en tres (`storageEntries.js:4`, `PrismaStorageManager.jsx:380-382`, `575-593`).

Deuda concreta: los `item.error` del Worker se muestran tal cual (`storageEntries.js:198`, `:202`, `:208`; `PrismaStorageManager.jsx:542-544`); el menú contextual depende de clic derecho (`325-339`, `514-525`, `559-574`); y la recuperación automática del agente puede iniciar un proceso Node sin que el usuario pulse nada (`148-151`). `handleRunNow` y `handleCancel` fuerzan `setRunning(true)`/`setRunning(false)` (`266`, `289`) sin tocar `runningRef`, que solo se actualiza en `syncRunning` (`77-83`): hasta la siguiente respuesta del Worker, el botón y el watchdog ven estados distintos. El watchdog comprueba `cancelled` y `reviveLockRef` (`124-130`), pero no `busy`, `actionBusy` ni `confirmClear`, por lo que puede revivir el agente mientras se guarda una configuración, se reencolan salidas o se espera la confirmación de limpieza de historial. `buildHistory()` descarta cualquier ítem sin `bucket` (`storageEntries.js:167-170`), de modo que un claim huérfano del agente desaparece del historial en lugar de mostrarse como fallo.

### 8.5 Pestaña Buckets

`PrismaBucketsManager.jsx:45-56` mantiene ocho estados locales de filtro, paginación y secreto. `load` (`58-67`) combina `provisionStatus()` y `storageAccounts()` con `mergeEntries`; el sondeo es de 2 s (`82-86`).

`mergeEntries` (`storageEntries.js:80-111`) construye un `Map` por `accountId` donde el último ítem gana (`82-84`) y renombrá cada cuenta a `Bucket #N` según su posición ordenada (`106-110`), no según el sufijo real del bucket. El número se resuelve desde `^Prisma Pool Bucket (\d+)$` (`34-37`) o desde el sufijo de `prisma-mods-{X}`, con caso especial para `prisma-mods` (`48-54`). Consecuencia: al añadir o quitar cuentas, las etiquetas visibles se desplazan aunque el bucket físico no cambie.

Los filtros y orden son puramente cliente (`storageEntries.js:113-159`; `PrismaBucketsManager.jsx:132-139`, `151-197`): nueve modos de orden, nueve filtros, búsqueda por nombre/bucket/email/estado y botón de inversión. La paginación vuelve a ser de 3 (`137-139`, `291-309`). El objeto `revealed` se indexa por `entry.key` (`PrismaBucketsManager.jsx:51`, `108-116`) y nunca se invalida al rotar credenciales ni al cambiar de bucket: si el Worker rota una key y la entrada conserva la misma clave, la vista sigue mostrando el valor revelado anterior como si fuera el vigente. Si la entrada desaparece del merge, el objeto queda con claves huérfanas hasta desmontar. En caso de fallo de `handleReveal`, la contraseña de confirmación escrita en `confirm[entry.key]` no se limpia (`101`, `118-120`).

La revelación de secretos (`PrismaBucketsManager.jsx:100-123`) exige la contraseña del storage y llama a `revealProvisionSecrets` si hay ítem vinculado o a `revealStorageCredentials` si no lo hay. Los cuatro valores —email, password, accessKeyId y secretAccessKey— se guardan en el estado React `revealed` (`108-116`) y se pintan en inputs `readOnly` con botón Mostrar/Ocultar (`20-43`, `250-276`). No hay temporizador que los borre: permanecen en memoria mientras la vista siga montada. El contrato del cliente es explícito en `tigrisClient.js:226-227` («ningún wrapper las escribe en almacenamiento local»), pero la pantalla no impide copiarlas ni las limpia al cambiar de pestaña.

### 8.6 Cliente del Worker y contrato HTTP

`tigrisClient.js:7-25` resuelve la base del Worker desde `setStorageWorkerUrl()` o desde `VITE_STORAGE_WORKER_URL`, sin validar el valor más allá de recortar barras finales (`14-21`). `MAX_PRESIGN_SECONDS = 3600` y `SIGN_BATCH_SIZE = 4` (`10-11`) fijan la ventana de las URLs firmadas y el tamaño del lote de firmado.

El token de storage vive en `localStorage` bajo `prisma-storage-token` (`8`, `27-37`). `selectStorageRole` (`109-118`) reemplaza el token por uno emitido para el rol elegido; `storageLogin` (`98-107`) hace lo propio con credenciales. No hay expiración local ni renovación: si el token caduca, cada petición devuelve el error del Worker y la UI lo muestra como texto. `clearStorageToken()` existe (`35-37`), pero ningún flujo de UI lo invoca: `Creator.jsx:453-462` llama solo a `clearSession()`, de modo que el JWT de storage sobrevive al cierre de sesión y cualquier `storageRequest` posterior sigue autenticado hasta que el Worker lo rechace. `permanentDownloadUrl()` interpola `publicId` sin codificar (`tigrisClient.js:39-43`), a diferencia de otros endpoints que sí usan `encodeURIComponent` (`:142`, `:150`, `:158`, `:182`, `:195`).

`storageRequest` (`58-96`) añade `Authorization: Bearer` cuando hay token, serializa el cuerpo, tolera respuestas no JSON (`82-90`), lanza con `data.message` o `HTTP ${status}` (`91-93`) y emite `prisma-storage-change` en cualquier método distinto de GET/HEAD (`94`). Superficie expuesta:

| Grupo | Funciones | Líneas |
|---|---|---|
| Sesión | `storageLogin`, `selectStorageRole`, `storageSession`, `storageHealth` | `98-127` |
| Capacidad y verificación | `storageCapacity`, `permanentDownloadUrl`, `verifyModDownload` | `39-43`, `129-131`, `168-171` |
| Upload | `initiateUpload`, `signUploadParts`, `completeUpload`, `abortUpload`, `uploadStatus` | `133-166` |
| Administración | `storageAccounts`, CRUD de cuentas, reveal/rotate/revoke, inventory refresh, audit | `173-224` |
| Provisioning | config, run, status, revive, next, cancel, stop, clear history, complete/fail/retry/reveal de ítems | `229-313` |

`uploadStatus` existe (`164-166`) pero `uploadPackage` no lo invoca: no hay reanudación de una subida interrumpida.

### 8.7 Subida multipart y lectura por bloques

`storageManager.js:89-92` fija 5 GB por archivo, 5 GB totales y partes de 64 MiB, con tres intentos por parte (`MAX_UPLOAD_ATTEMPTS`). `checkUploadSize` (`108-125`) valida antes de leer; `checkStorageUsage` (`141-152`) normaliza el snapshot del Worker a bytes usados, reservados y objetos.

`uploadPackage` (`256-414`) sigue ocho etapas: medir el archivo (`283`), consultar capacidad (`286-289`), calcular SHA-256 del archivo completo (`291-296`), pedir la reserva (`298-305`), reutilizar enlace si el archivo es duplicado (`307-319`), calcular el SHA-256 de cada parte (`329-336`), firmar en lotes de cuatro y subir cada parte con `PUT` y cabecera `x-amz-checksum-sha256` (`341-381`), y cerrar con `completeUpload` (`383-398`). Cualquier fallo antes del cierre intenta `abortUpload` (`399-404`).

La lectura local pasa por `s3.js`: `LOCAL_CHUNK_BYTES = 4 MiB` (`7`), `Sha256` implementado en JavaScript (`25-137`), `hashLocalFile` incremental (`163-179`) y `readLocalPart` (`181-204`). Esta última acumula la parte completa en memoria antes de enviarla: con el `partSize` por defecto son 64 MiB por parte, más el buffer base64 del bridge. En Rust, `read_file_chunk` (`lib.rs:539-558`) limita cada invocación a 8 MiB (`543`) y devuelve base64; `get_file_size` (`561-568`) valida que la ruta sea un archivo. No hay límite de reintentos global ni persistencia del progreso: al recargar, la subida se pierde.

`verifyDownloadUrl` (`storageManager.js:417-420`) delega la comprobación al Worker con `/api/mods/{publicId}/verify` (`tigrisClient.js:169-171`), evitando CORS y firmas en el launcher.

### 8.8 Eventos y sondeo compartido

`storageEvents.js:5-22` define `prisma-storage-change` y helpers de suscripción sobre `window`. El cliente lo dispara tras mutaciones (`tigrisClient.js:94`). `useStorageWatch.js:8-54` sondea cada 2 s por defecto, se detiene con la pestaña oculta (`24-27`), evita solapar cargas con `runningRef` (`15`, `27-33`), escucha `visibilitychange` y `focus` (`38-43`) y limpia todo al desmontar (`46-52`).

El dashboard lo instancia tres veces:

- `PrismaDashboardManager.jsx:116`: solo en la pestaña Stats.
- `PrismaStorageManager.jsx:122`: mientras la pestaña Worker esté montada.
- `PrismaBucketsManager.jsx:86`: mientras la pestaña Buckets esté montada.

`PrismaDashboardManager.jsx:137-148` añade sus propios listeners de `visibilitychange` y `focus` además de los del hook, por lo que en Stats una misma señal puede provocar dos refrescos. `PrismaStorageManager.jsx:235` y `:363` emiten el evento de cambio de forma manual tras guardar salidas o reencolar un ítem.

### 8.9 Agente de aprovisionamiento nativo

`provisionAgent.js:5-40` detecta Tauri por `__TAURI_INTERNALS__` (`7-13`) y envuelve cinco comandos (`15-39`). Sin Tauri, el Worker sigue encolando pero nadie reclama los ítems (`1-3`).

En Rust, `provision_proxy_file()` (`lib.rs:1214-1222`) usa `PROVISION_PROXY_LIST_PATH` si existe y, si no, una ruta absoluta hardcodeada en `F:\Games\Zelda Remake\Triforce\Temp\opencode\provision-proxies.txt`. `normalize_proxy_entries` (`1224-1236`) descarta líneas vacías y comentarios y deduplica; `save_provision_proxies` (`1238-1253`) y `provision_proxy_count` (`1256-1264`) leen y escriben ese archivo sin cifrado.

`start_provision_agent` (`1290-1341`) localiza `tools/tigris/provision-agent.cjs` (`1266-1287`), reutiliza el PID si el proceso sigue vivo (`1296-1301`), limita `max_items` a 1-100 (`1304`) y lanza `node` con `--loop --max-items=N` (`1305-1319`), inyectando `STORAGE_WORKER_URL` como variable de entorno (`1321-1323`), `CREATE_NO_WINDOW` en Windows (`1325-1330`) y un hilo que espera al hijo (`1336-1338`). `stop_provision_agent` (`1344-1354`) termina el PID guardado y `provision_agent_status` (`1357-1364`) comprueba que siga vivo con `tasklist`/`kill -0` (`1188-1212`). `agent_alive()` solo contrasta el PID (`lib.rs:1189-1212`): no verifica el nombre del proceso ni el executable, por lo que un PID reutilizado por otro programa se interpreta como agente vivo y bloquea el arranque (`1296-1299`). `stdin`, `stdout` y `stderr` se envían a `Stdio::null()` (`1317-1319`), de modo que los logs del agente no llegan a la UI ni al launcher; la única pista operativa es el archivo propio de `provision-agent.cjs`. `normalize_proxy_entries()` solo descarta líneas vacías y comentarios y deduplica (`lib.rs:1224-1236`): acepta una URL malformada, que se escribe tal cual y hace que el agente entre en espera infinita si `PROVISION_REQUIRE_PROXY=1` y no queda ninguna salida usable (`tools/tigris/provision-agent.cjs:1793-1796`).

### 8.10 Riesgos del subsistema

1. **Dos backend distintos sin capa común.** `http://localhost:3000/api` para catálogo/creator (`PrismaDashboardManager.jsx:20`, `localJson` `30-35`) y `VITE_STORAGE_WORKER_URL` para storage (`tigrisClient.js:18-25`). Ambos usan `fetch` directo y formatos de error distintos.
2. **Token y credenciales fuera de Stronghold.** El token del Worker va en `localStorage` (`tigrisClient.js:8`, `27-37`) y las contraseñas de las salidas se escriben en texto plano (`lib.rs:1239-1252`). Los secretos de Tigris sí se revelan solo bajo confirmación (`PrismaBucketsManager.jsx:100-123`), pero quedan en memoria de React (`108-116`).
3. **Ruta de agente y de salidas ligada a una máquina.** `lib.rs:1221` y `:1267-1287` asumen un disco `F:` y un directorio de trabajo con `tools/tigris`; en una instalación empaquetada el agente no arranca y la UI lo reporta como "agente local no disponible" (`PrismaStorageManager.jsx:241-243`, `:270-272`).
4. **Reintentos sin teclado.** El historial solo ofrece reintento por clic derecho (`PrismaStorageManager.jsx:514-525`); el menú no tiene contraparte de teclado ni `role="menu"`.
5. **Errores del Worker sin saneado en pantalla.** `error` se imprime desde `data.message` (`tigrisClient.js:92`) y desde `item.error` (`storageEntries.js:198`, `:202`), sin normalización ni `aria-live`.
6. **Etiquetas inestables.** `mergeEntries` renombra por posición (`storageEntries.js:106-110`), de modo que `Bucket #N` no identifica de forma estable un bucket entre recargas.
7. **Carga duplicada en Stats.** El hook de sondeo y los listeners propios de `PrismaDashboardManager.jsx:137-148` pueden refrescar dos veces ante el mismo evento de visibilidad.
8. **Sin reanudación de upload.** `uploadStatus` no se usa en `uploadPackage` (`tigrisClient.js:164-166` frente a `storageManager.js:256-414`); un fallo de red obliga a empezar de cero.
9. **Logout incompleto.** `Creator.jsx:453-462` no invoca `clearStorageToken()` (`tigrisClient.js:35-37`); el JWT de storage sigue en `localStorage` tras cerrar sesión.
10. **Configuración rechazada aguas abajo.** `maxPerDay` y los afijos se validan con reglas distintas en UI y Worker (`PrismaStorageManager.jsx:47-49` frente a `worker/config.js:37`, `:44` y `worker/src/validation.js:189-219`). `nextRunAt` se muestra pero no se guarda (`PrismaStorageManager.jsx:35`, `:43-50`, `:501-503`).
11. **Watchdog sin contexto de ui.** Puede revivir el agente durante guardados, reintentos o confirmaciones pendientes (`PrismaStorageManager.jsx:124-167`).
12. **Agente opaco.** `agent_alive` se fía de un PID (`lib.rs:1189-1212`) y `Stdio::null()` suprime los logs del proceso (`1317-1319`).
13. **Historial incompleto.** `buildHistory()` filtra los ítems sin `bucket` (`storageEntries.js:167-170`), ocultando claims huérfanos.
14. **Errores convertidos en datos.** `localJson()` devuelve `[]` ante JSON inválido (`PrismaDashboardManager.jsx:30-35`), lo que se interpreta como cero entidades, y las rutas `/users` y `/creator/projects` están abiertas (`server/Routes/creatorRoutes.js:328`, `389-403`).
15. **Secretos y avisos con vida larga.** `revealed` no se invalida tras rotación (`PrismaBucketsManager.jsx:51`, `100-123`) y `confirm` conserva la contraseña si el revelado falla (`:101`, `:118-120`).

---

## 9. Accesibilidad

### 9.1 Cobertura existente

- `FirstRunSetup` usa `role="dialog"` y `aria-modal="true"` (`FirstRunSetup.jsx:62`).
- `Store` usa `aria-label`, `aria-haspopup="dialog"`, `aria-expanded`, `aria-pressed`, `id/name="mname"` y radios agrupados.
- `Highlight` produce `<mark>` semántico.
- `ModView` usa `<dl>/<dt>/<dd>` en el panel de información.
- Algunos botones declaran `type="button"`; `CreatorPreview` es constante en ese sentido.
- `Home` marca iconos decorativos con `aria-hidden="true"`.

### 9.2 Brechas transversales

1. **Sin `:focus-visible`.** Ninguno de los 11 CSS Modules de la UI principal ni `App.css` lo define. Algunos inputs de `Store`/`ModSearchBar` hacen `outline: none` en `:focus`.
2. **Controles no nativos.** `Card`, `LibraryCard`, `StudioCard` y varios contenedores usan `onClick` en `<div>`. `RatingStars` usa `<span onClick>`.
3. **Tabs sin patrón ARIA.** `ModView` y `CreatorPreview` usan botones sin `role="tab"`, `aria-selected` ni `aria-controls`.
4. **Listas y paneles sin roles.** Sugerencias sin `listbox`/`option`/`aria-activedescendant`; `.filter-panel` sin `role="dialog"` pese a `aria-haspopup`.
5. **Preview invisible.** `Home` marca `.preview` con `aria-hidden="true"`, ocultando título y descripción a lectores de pantalla.
6. **Sin anuncios dinámicos.** No hay `aria-live` en `.error`, `.notice`, progreso de descarga ni resultados de búsqueda.
7. **Navegación sin estado.** Los botones de `.nav` no usan `aria-current="page"`.
8. **Diálogos sin focus trap.** `FirstRunSetup`, `CustomFileDialog`, overlays de Creator yulos paneles no atrapan el foco ni responden a Escape de forma consistente.
9. **Imágenes engañosas.** `.logo-img` de `ModPlayView` usa `alt={mod.name}` aunque siempre carga `STEL3.png`.
10. **Contraste variable.** Los tokens son editables y `Configuration` solo informa, no impide guardar combinaciones que fallan WCAG.
11. **Patrón de tabs incompleto en el dashboard.** `TabPanel.jsx:6-29` tiene roles ARIA, pero sin roving `tabindex`, flechas ni paneles para pestañas inactivas; `aria-controls` referencia ids inexistentes (`:16` frente a `:28`).
12. **Navegación decorativa.** `SecondaryNav.jsx:14` depende de `onSelect`, que `PrismaDashboardManager.jsx:169` no pasa.
13. **Reintentos y secretos sin teclado.** El menú contextual del historial solo se abre con clic derecho (`PrismaStorageManager.jsx:514-525`, `559-574`) y `SecretField` usa un `<span>` como etiqueta (`PrismaBucketsManager.jsx:20-42`).

---

## 10. Rendimiento

### 10.1 Hot spots

| Subsistema | Coste | Referencia |
|---|---|---|
| `Store` | Recalcula tokens, filtros, dos `reduce`, sugerencias y `getVisibleUpdate` por tecla, sin `useMemo` ni debounce | `Store.jsx` |
| `Card` | Un `setInterval(30000)` y un rAF/timeout de glow por tarjeta | `Card.jsx` |
| `Home` | `new Image()` por preview, listeners `resize`/`pointerdown` por cambio de `preview`, rAF de fundido de audio | `Home.jsx` |
| `Library` | Polling a `/api/mods` cada 60 s, accessors inline que invalidan `useMemo` | `Library.jsx` |
| `DownloadsContext` | Un intervalo de 500 ms por descarga activa y re-render del árbol en cada tick | `DownloadsContext.jsx` |
| `Creator` | Cinco peticiones paralelas por `reloadKey` y 40 estados locales | `Creator.jsx:227-252` |
| `ModPlayView` | Fondo grande `SC1.png` + logo `STEL3.png` por vista | `ModPlayView.jsx:4`, `ModPlayView.module.css:10` |
| Dashboard Stats | Siete operaciones por ciclo de 2 s; `pollStats` esquiva `loadRef` | `PrismaDashboardManager.jsx:65-116` |
| Dashboard Worker | Sondeo de 2 s, watchdog de 10 s y reconstrucción completa del historial | `PrismaStorageManager.jsx:85-167` |
| Agente local | `tasklist` cada 10 s mientras la pestaña Worker está abierta | `PrismaStorageManager.jsx:162`, `lib.rs:1189-1201` |

### 10.2 Limpieza

Están bien gestionados: el flag `cancelled` en la mayoría de `fetch`, el `unlisten` de `prisma-setup-complete` (`App.jsx:293-310`), la limpieza de timers y rAF de `Home`, el flag `cancelled` de `CustomFileDialog`.

No están gestionados: `setTimeout(120)` del `onBlur` de `Store`/`ModSearchBar`, `setTimeout(() => startTimer(id), 0)` de `startDownload`, los intervalos de 30 s de `Card` y el polling de `Library`. Ninguna petición usa `AbortController`.

### 10.3 Carga de assets

`Home` mantiene un `<audio preload="auto" loop>` montado de forma permanente. `ModPlayView` carga imágenes grandes sin lazy loading. `convertFileSrc` se usa para portadas locales; el scope del asset protocol limita el origen, pero cada imagen es una petición separada.

---

## 11. Pruebas automatizadas

`package.json:9` ejecuta cinco suites Node:

1. `tests/sigv4.test.mjs` — firma S3.
2. `tests/worker.test.mjs` — worker/provisioning.
3. `tests/hoverMusic.test.mjs` — validación de `.ogg` ≤ 60 s.
4. `tests/desktopShadow.test.mjs` — color de sombra y anclas de CSS.
5. `tests/colors.test.mjs` — paleta, presets, escalas y biblioteca.

`tests/colors.test.mjs` es el más completo:

- Verifica default `#d9cd00`, normalize y presets (`61-64`).
- Comprueba que `LEGACY_THEME_OVERRIDES` tenga 34 tokens y que `DEFAULT_THEME_PRESET.overrides` sea la misma referencia (`69-79`).
- Lee `settings.js` y `App.jsx` como texto para confirmar el contrato de inyección (`81-85`).
- Valida recentrado HSL, matiz, saturación, punto medio, escala gris ascendente y exclusión de tokens manuales (`87-200+`).

`tests/hoverMusic.test.mjs` usa un `FakeAudio` global (`22-41`) y cubre extensión, 60 s exactos, 60.01 s, mp3, archivo inválido y sin datos (`45-70`).

`tests/desktopShadow.test.mjs` comprueba el default amarillo, la normalización hexadecimal, el degradado `rgba` del pie y la sombra negra fija del texto; también que `launcherRoutes.js` exponga `m_shadowcolor`, que `creatorRoutes.js` persista `shadowColor` con regex hex, que `Home.jsx` y `CreatorPreview.jsx` apliquen `desktopShadowGradient()` con `DESKTOP_TEXT_SHADOW`, que `Creator.jsx` incluya el control y que `ModView.module.css` mantenga `height: 42%; min-height: 260px`. Es una prueba de texto, no de comportamiento.

No hay tests de componentes React, de navegación, de DownloadsContext ni de integración Tauri. La cobertura es fuerte en utilidades puras y débil en flujos de UI.

---

## 12. Deuda técnica priorizada

### P0 — Correcciones funcionales

1. **Encapsular la API.** Una sola constante de base URL y un módulo `apiClient` con `res.ok`, errores tipados y `AbortController`. Hoy hay cinco copies de `http://localhost:3000`.
2. **Descarga real.** Sustituir el simulador de 12 s por streaming con `read_file_chunk`/`get_file_size` y verificación, o eliminar la etiqueta "Descargando" si el contrato es solo apertura de enlace.
3. **Cerrar la divergencia de búsqueda.** Unificar `Store` sobre `useModSearch` o extraer el motor común y conservar solo la capa de presentación propia.
4. **Normalizar IDs.** Un único tipo para `id`/`ID` antes de comparar, indexar `serverUpdates` y consultar `isInLibrary`.
5. **Corregir el flujo de `m_link`.** El catálogo entrega la URL del ZIP; "JUGAR" y "ACTUALIZAR" deben usar `executablePath` o el `launch_config.relativePath` de `/versions`.
6. **Cerrar sesión de storage.** Invocar `clearStorageToken()` (`tigrisClient.js:35-37`) desde `Creator.jsx:453-462` y decidir si el JWT debe vivir fuera de `localStorage`.
7. **Alinear la configuración del Worker con el servidor.** Unificar `maxPerDay` en 500 y reutilizar las regex de `worker/src/validation.js:201-219` en el frontend; preservar `nextRunAt` en `normalizeConfig` (`PrismaStorageManager.jsx:38-51`).
8. **Confinar los comandos de archivo.** Canonicalizar y restringir `list_directory`, `read_file_as_data_url`, `read_file_chunk`, `get_file_size` y `save_background_image` a `.prisma`, carpetas de mods o rutas elegidas por diálogo (`lib.rs:210-254`, `:295-325`, `:538-568`, `:592-614`).

### P1 — Accesibilidad y robustez

9. Añadir `:focus-visible` global y sustituir `<div onClick>`/`<span onClick>` por botones.
10. Implementar patrones ARIA de tabs, listbox, dialog y `aria-live` en estados y errores; completar roving `tabindex` en `TabPanel.jsx:6-29` y dar contraparte de teclado al menú de reintento (`PrismaStorageManager.jsx:559-574`).
11. Focus trap y cierre con Escape en `FirstRunSetup`, `CustomFileDialog` y overlays.
12. Registrar y limpiar todos los temporizadores; usar `AbortController` en peticiones. Unificar el guard de concurrencia de `runLoad` con `pollStats` (`PrismaDashboardManager.jsx:98-116`) y hacer que el watchdog respete `busy`, `actionBusy` y `confirmClear` (`PrismaStorageManager.jsx:124-167`).
13. Hacer reactiva la sesión/rol: escuchar `storage` o mover el rol a contexto compartido; pasar `onNotice` al dashboard (`App.jsx:250-256`) y limpiar `revealed`/`confirm` al rotar secretos o al fallar el revelado (`PrismaBucketsManager.jsx:100-123`).

### P2 — Estructura y presentación

14. Romper `Creator.jsx` en módulos por dominio (proyectos/grupos/códigos/testeo/cuentas).
15. Extraer estilos compartidos de `Store.module.css` y `ModSearchBar.module.css`.
16. Eliminar duplicados de `.s-layer` y huérfanos `.upload-btn`/`.screen-text`.
17. Sustituir números mágicos de badges y logo hardcodeado por variables de diseño; sacar los assets de `Mock/Main Screens` de `ModPlayView.jsx:4` y `ModPlayView.module.css:10`.
18. Añadir `@media` y `prefers-reduced-motion`, al menos para colapsar la sidebar y desactivar animaciones.
19. Versionar el esquema de `localStorage`, validar los payloads del bridge en Rust y validar `colorOverrides`/gradientes antes de inyectarlos en `App.jsx:148-164` (`colors.js:444-464`, `settings.js:45-48`).
20. Externalizar API, rutas del agente y constantes de entorno; acotar el progreso de descarga en `LibraryItem.jsx:16`, `:53-56` y las claves de sugerencias en `Store.jsx:292-294`, `:447`.

---

## 13. Mapa rápido de archivos

| Área | Archivos clave |
|---|---|
| Entrada | `src/main.jsx`, `src/App.jsx`, `src/App.css`, `vite.config.js`, `index.html` |
| Configuración nativa | `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/src/lib.rs` |
| Escritorio/catálogo | `Home`, `Store`, `Card`, `Highlight`, `RatingStars`, `StudioCard` y sus CSS Modules |
| Detalle/juego | `ModView`, `ModPlayView`, `Library`, `LibraryCard`, `Downloads`, `LibraryItem`, `ModSearchBar` |
| Estado | `src/context/DownloadsContext.jsx`, `src/hooks/useModSearch.js` |
| Utilidades | `settings.js`, `session.js`, `roles.js`, `name.js`, `colors.js`, `colorHarmony.js`, `themeLibrary.js`, `search.js`, `update.js`, `hoverMusic.js`, `shadowColor.js`, `archiveFiles.js` |
| Temas | `Configuration.jsx`, `ThemeManager.jsx`, `ThemePreview.jsx`, `docs/REDISENO_TEMAS.md`, `docs/INVESTIGACION_COLORES.md` |
| Creator | `Creator.jsx`, `CreatorPreview.jsx`, `AddLocalMod.jsx`, `CustomFileDialog.jsx`, `RedeemProject.jsx` |
| Storage | `PrismaDashboardManager.jsx`, `utils/fileserver/storageManager.js`, `utils/fileserver/tigrisClient.js`, `utils/fileserver/s3.js` |
| Pruebas | `tests/colors.test.mjs`, `tests/hoverMusic.test.mjs`, `tests/desktopShadow.test.mjs`, `tests/worker.test.mjs`, `tests/sigv4.test.mjs` |

---

## 14. Estado del working tree

Se ejecutó `git status --short` al inicio y al cierre de la auditoría: el repositorio ya tenía numerosas entradas `M` y `??` anteriores a este trabajo, incluidos todos los archivos de código citados. La auditoría no introdujo cambios en código fuente ni ejecutó `npm test` ni builds; el único archivo nuevo de este trabajo es `docs/AUDITORIA_INTERFAZ_LAUNCHER.md`.
