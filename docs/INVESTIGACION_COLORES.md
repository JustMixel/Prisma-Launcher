# Investigación del sistema de colores del Launcher

Documento de trabajo exportado desde la auditoría de `Configuración · Colores` y la migración posterior de botones, iconos y cajas de texto. Cubre el carrusel de temas, el inventario de tokens, el algoritmo de escalas, los contratos por sección, el consumo en CSS y la verificación final.

---

## 1. Alcance y decisiones cerradas

- El carrusel de temas empieza con `PERSONALIZADO`. El color picker y el campo hexadecimal viven dentro de esa primera tarjeta; se eliminó la fila `theme-picker-row` que estaba debajo del slider.
- Controles compactos: tarjetas de preset de 64×64 px, botones laterales de 30×64 px y tarjeta custom de 154×64 px. La navegación es horizontal con flechas laterales y `scrollBy`.
- Los presets usan nombres reales de color: `Amarillo original`, `Rojo`, `Naranja`, `Rosa`, `Violeta`, `Azul`, `Turquesa`, `Verde`, `Lima`, `Marfil`. Se retiraron las etiquetas inventadas `Prisma`, `Sangre`, `Fuego` y `Cielo`.
- `Amarillo original` es el preset default y replica el tema publicado en `origin/dev`. El reseteo general usa sus overrides exactos cuando está activo; con cualquier otro color reconstruye desde el color de tema vigente.
- Botones, iconos de botones y cajas de texto son manuales por defecto, igual que Recuadros. El tema no los modifica.
- Cancelar usa `--c-boton-7` (rojo). Enviar o guardar usa `--c-boton-8` (verde). Los colores de descarga conservan sus familias originales `--c-green-*` y `--c-red-*`.
- Los iconos dentro de botones son blancos por defecto. Solo se declaran excepciones en los selectores concretos: fondo claro y cancelación.
- En PCN, `Rechazar` lleva texto y borde rojos, y `Salir` lleva icono rojo con el mismo borde.
- Fuera del carrusel: el color de sombra de assets es un token independiente (`assets.shadowColor`), no una entrada del inventario.

---

## 2. Modelo de datos y almacenamiento

### Claves en `localStorage`

Definidas en `src/utils/settings.js`:

| Clave | Uso |
| --- | --- |
| `prisma-accent-color` | Acento derivado del tema. Tiene default `#d9cd00`. |
| `prisma-theme-color` | Color elegido por el usuario. No tiene entrada en `DEFAULTS`. |
| `prisma-color-overrides` | JSON `{ "--c-x": "#rrggbb" }` con overrides manuales y escalas calculadas. El default es `JSON.stringify(DEFAULT_THEME_PRESET.overrides)`. |
| `prisma-custom-gradient` | Gradiente de fondo, parseado aparte con `parseGradient()`. |

Como `themeColor` no está en `DEFAULTS`, la lectura efectiva es:

```js
const activeThemeColor = normalizeThemeColor(
    settings.themeColor || settings.accentColor || DEFAULT_THEME_COLOR
);
```

`DEFAULT_THEME_COLOR` es `#d9cd00`. `accentColor` sigue siendo el fallback cuando aún no existe `themeColor`, por eso no se añadió una entrada por defecto para la clave nueva.

### Inventario

`src/utils/colors.js` exporta `COLOR_GROUPS`, una lista de once secciones. Cada entrada declara `id`, `cssVar`, `label` (`Sub-color N`), `value` y `where` (descripción funcional mostrada en la UI).

Marcas relevantes:

- `accent: true`: la entrada es el acento general (`--accent`). Se edita cambiando el tema, no directamente.
- `deriveFrom: "acento"`: se calcula con `lightenHex()` y no es editable en la UI.
- `followTheme: true`: dentro de un grupo manual, toma exactamente el color elegido.
- `followThemeScale: true`: dentro de un grupo manual, reconstruye su escala con el matiz y la saturación del tema.
- `manual: true`: el grupo queda fuera del tema salvo las entradas marcadas con `followTheme` o `followThemeScale`.

`COLOR_DEFAULTS` se construye desde `COLOR_GROUPS`, no se mantiene a mano.

---

## 3. Algoritmo de escalas

### Normalización

```js
normalizeThemeColor(value) -> #rrggbb en minúsculas
```

Acepta hex de 6 dígitos con o sin `#`. Cualquier otro valor cae a `#d9cd00`.

### Conversión

- `hexToRgb()` valida `/^[0-9a-f]{6}$/i` y devuelve `{ r, g, b }`.
- `hexToHsl()` devuelve `{ h, s, l }` con `l` en porcentaje.
- `hslToHex()` reconstruye el hex con `normalizeHue()` y `clamp()`.
- `lightenHex(hex, amount = 0.25)` mezcla con blanco; se usa para `--c-accent-claro`.

### Posición de cada sub-color

Constantes:

```js
THEME_LIGHTNESS_SPREAD = 42
THEME_LIGHTNESS_FLOOR  = 4
THEME_LIGHTNESS_CEILING = 96
```

`scaleAnchor(entries)` elige la entrada cuya luminosidad original está más cerca de `50`. Esa entrada recibe exactamente el color elegido.

`scaledColor(entry, selected, anchor, accent)`:

```js
if (entry.id === anchor.entry.id) return accent;

const source = hexToHsl(entry.value);
const offset = ((source.l - 50) / 50) * THEME_LIGHTNESS_SPREAD;
const lightness = clamp(selected.l + offset, FLOOR, CEILING);
return hslToHex(selected.h, selected.s, lightness);
```

Resultado: el matiz y la saturación vienen del color elegido; la luminosidad original de cada token decide su posición relativa; el sub-color más cercano al punto medio queda exactamente en el color elegido.

### Construcción de paleta

`buildGroupScale(group, value)`:

- Grupo manual: solo entran entradas `followTheme` o `followThemeScale` que no sean `accent` ni `deriveFrom`. `followTheme` devuelve el acento exacto; `followThemeScale` usa `scaledColor()` con ancla calculada sobre esas entradas.
- Grupo no manual: entran todas las entradas editables. El ancla se calcula entre las que no son `followTheme`.

`buildThemePalette(value)` recorre todos los grupos y devuelve:

```js
{ accent, overrides, accentClaro }
```

`accentClaro` se calcula pero no se guarda como override; `resolveEntryValue()` lo deriva con `lightenHex()`.

`manualOverridesFrom(overrides)` filtra el objeto de overrides y conserva solo entradas manuales no temáticas. Es la pieza que evita que Recuadros, Botones, Iconos y Cajas de texto se reescriban al cambiar de tema.

---

## 4. Inventario completo de familias

| Sección | Subtítulo | Tokens | Modo |
| --- | --- | --- | --- |
| Color 1 | Gris | `--c-gris-1` … `--c-gris-11` (11) | Tema |
| Color 2 | Negro | `--c-negro-1` (1) | Tema |
| Color 3 | Amarillo | `--accent`, `--c-accent-claro` (2) | Tema / derivado |
| Color 4 | Dorado | `--c-gold-1`, `--c-gold-2` (2) | Tema |
| Color 5 | Verde | `--c-green-1`, `-2`, `-3`, `-5`, `-6` (5) | Tema |
| Color 6 | Rojo | `--c-red-1`, `-3`, `-4`, `-5` (4) | Tema |
| Color 7 | Recuadros | `--c-recuadro-1` … `-3` (3) | Manual |
| Color 8 | Textos | `--c-encabezado-1`, `--c-gris-12` … `-17`, `--c-negro-2`, `--c-gold-3`, `--c-red-2`, `--c-green-4` (11) | Temática |
| Color 9 | Botones | `--c-boton-1` … `-8` (8) | Manual |
| Color 10 | Iconos de botones | `--c-icono-boton-1` … `-3` (3) | Manual |
| Color 11 | Cajas de texto | `--c-caja-texto-1` … `-7` (7) | Manual |

La sección antigua `Encabezados` se disolvió: `--c-encabezado-1` pasó a Color 8 como Sub-color 1. Todas las secciones numeran sus sub-colores sin saltos.

---

## 5. Contrato de las secciones finales

### Color 7 · Recuadros (manual)

| Token | Default | Uso |
| --- | --- | --- |
| `--c-recuadro-1` | `#3a3a3a` | Borde de tarjetas y secciones del inventario |
| `--c-recuadro-2` | `#121211` | Fondo de paneles del inventario |
| `--c-recuadro-3` | `#2a2a2a` | Divisores internos |

Consumo principal en `Configuration.module.css`: `.card`, `.color-group`, `.theme-block` y sus divisores. `App.css` aplica `--c-recuadro-1` al borde de `.card`.

### Color 8 · Textos (temática)

| Token | Default | Comportamiento |
| --- | --- | --- |
| `--c-encabezado-1` | `#d9cd00` | `followTheme`: toma el color elegido exacto |
| `--c-gris-12` | `#9a9a9a` | `followThemeScale` |
| `--c-gris-13` | `#b8b8b8` | `followThemeScale` |
| `--c-gris-14` | `#d0d0d0` | `followThemeScale` |
| `--c-gris-15` | `#e8e8e8` | `followThemeScale` |
| `--c-gris-16` | `#f0f0f0` | `followThemeScale` |
| `--c-gris-17` | `#ffffff` | `followThemeScale` |
| `--c-negro-2` | `#111111` | `followThemeScale` |
| `--c-gold-3` | `#d8cd7a` | `followThemeScale` |
| `--c-red-2` | `#e07878` | `followThemeScale` |
| `--c-green-4` | `#a8d08a` | `followThemeScale` |

`manualOverridesFrom()` no preserva los diez tokens escalados: al cambiar el tema se reconstruyen con el nuevo matiz y saturación, conservando su luminosidad original. El encabezado sigue exactamente el acento. Editar el Sub-color 1 desde su picker equivale a cambiar el tema completo.

### Color 9 · Botones (manual)

| Token | Default | Uso |
| --- | --- | --- |
| `--c-boton-1` | `#000000` | Fondo base |
| `--c-boton-2` | `#777777` | Borde |
| `--c-boton-3` | `#f0f0f0` | Texto general |
| `--c-boton-4` | `#1e1e1e` | Fondo hover |
| `--c-boton-5` | `#2b2b3a` | Fondo secundario (riel y herramientas) |
| `--c-boton-6` | `#33333f` | Fondo secundario hover |
| `--c-boton-7` | `#ff5a5a` | Texto y borde de cancelación |
| `--c-boton-8` | `#a8d08a` | Texto de confirmación (enviar / guardar) |

El botón de ejecución del dashboard usa `--c-boton-8`; su cancelación usa `--c-boton-7`.

### Color 10 · Iconos de botones (manual)

| Token | Default | Uso |
| --- | --- | --- |
| `--c-icono-boton-1` | `#ffffff` | Regla general, icono blanco |
| `--c-icono-boton-2` | `#111111` | Instancias sobre fondo claro |
| `--c-icono-boton-3` | `#ff5a5a` | Instancias rojas explícitas |

La regla general vive en `App.css` para `.nav-btn.home-btn svg` y `.creator-btn svg`. Cada excepción se declara solo en el selector que la necesita (`Creator`, `CreatorPreview`, `AddLocalMod`, `CustomFileDialog`, `RedeemProject`, `Home`, `ModPlayView`, `ModView`).

### Color 11 · Cajas de texto (manual)

| Token | Default | Uso |
| --- | --- | --- |
| `--c-caja-texto-1` | `#111111` | Fondo base |
| `--c-caja-texto-2` | `#3a3a3a` | Borde |
| `--c-caja-texto-3` | `#f0f0f0` | Texto escrito |
| `--c-caja-texto-4` | `#777777` | Placeholder y texto deshabilitado |
| `--c-caja-texto-5` | `#1e1e1e` | Fondo enfocado |
| `--c-caja-texto-6` | `#777777` | Borde enfocado |
| `--c-caja-texto-7` | `#f0f0f0` | Caret |

`App.css` concentra la base compartida para `input`, `textarea`, `select` y `[contenteditable="true"]`, excluyendo botones, checkboxes, radios, color pickers y ranges. Los módulos que ajustan tamaño o forma consumen la misma familia: `AddLocalMod`, `Configuration`, `Creator`, `CreatorPreview`, `CustomFileDialog`, `FirstRunSetup`, `ModSearchBar`, `PrismaDashboard`, `RedeemProject` y `Store`.

---

## 6. Flujos en la UI

`src/components/Configuration.jsx`:

- `handleThemeColorChange(value)` normaliza el color, construye la paleta, conserva manuales con `manualOverridesFrom()` y escribe tres claves: `themeColor`, `accentColor` y `colorOverrides`.
- `handleColorChange(entry, value)` redirige entradas `accent` o `followTheme` al cambio de tema, ignora `deriveFrom` y guarda el resto como override manual.
- `resolveEntryValue(entry)` devuelve `settings.accentColor` para `accent`, calcula `deriveFrom` con `lightenHex(resolveEntryValue(source))` y en los demás casos lee `colorOverrides[cssVar] || entry.value`.
- `handleResetGroup(group)` recalcula tokens temáticos con `buildGroupScale(group, activeThemeColor)`, borra overrides de entradas manuales y derivadas, y deja los manuales en sus valores por defecto.
- `handleResetAllColors()` usa `buildThemePalette(activeThemeColor)` y escribe `colorOverrides`, `accentColor` y `themeColor` desde esa paleta.

Nota de auditoría: el aviso mostrado tras `handleThemeColorChange()` todavía dice que «el resto de Textos y los recuadros se mantienen». El contrato real implementado y cubierto por tests es que los diez tokens `followThemeScale` de Textos sí se reconstruyen; los que se mantienen son Recuadros, Botones, Iconos y Cajas de texto.

---

## 7. Consumo en CSS y excepciones

### Reglas generales

- `src/App.css`: declara los tokens en `:root`, la base de cajas de texto, los botones generales y las reglas SVG de iconos de botón.
- `src/components/Configuration.module.css`: carrusel, tarjetas, pestañas, segmentados, pickers y selects.
- `src/components/Creator.module.css`: `Rechazar` y `Salir` de PCN, además de inputs y textareas.
- `src/components/CreatorPreview.module.css`: botones de la barra, editor de descripción y campo multimedia.
- `src/components/CustomFileDialog.module.css`: barra de dirección, campo inferior, botones e iconos.
- `src/components/AddLocalMod.module.css`, `RedeemProject.module.css`, `PrismaDashboard.module.css`: formularios y botones de envío/cancelación.
- `src/components/dashboard/dashboardShell.module.css`: navegación secundaria del dashboard.

Se corrigió una declaración malformada en `Creator.module.css`:

```css
/* antes */
border-color: 1px solid var(--c-boton-8, #a8d08a);

/* después */
border-color: var(--c-boton-8, #a8d08a);
```

### Selectores protegidos

Estos conservan sus colores originales y no consumen Color 9:

- `.download-btn*` en `ModView.module.css`
- `.play-btn*` y `.update-btn` en `ModPlayView.module.css`
- `.control-btn*` en `LibraryItem.module.css`
- `.clear-btn*` en `Downloads.module.css`
- `.download-badge` en `App.css`

Excepción confirmada: `.download-cancel-btn` en `ModView.module.css` es un control de cancelación y usa `--c-boton-7` en texto y borde, con `--c-boton-4` en hover.

---

## 8. Color de sombra de assets

Token separado del inventario, implementado en `src/utils/shadowColor.js`. Controla el degradado al pie de la imagen del hover; no interviene en los temas:

- Default: amarillo original `#d9cd00`, el del pie de la imagen publicado.
- Normalización: hexadecimal válido a `#rrggbb`; inválido cae al amarillo.
- `desktopShadowGradient()` devuelve `linear-gradient(to top, rgba(r, g, b, 1), rgba(r, g, b, 0))` con el color elegido.
- `DESKTOP_TEXT_SHADOW` fija en negro el sombreado del nombre y la descripción en ambas vistas; ya no depende del color editable.
- API mock: campo `m_shadowcolor`, con amarillo en los mods de ejemplo y en el fallback de `buildLegacyMod()`.
- `normalizeAssets()` persiste `shadowColor` con el mismo default.
- El formulario de assets de `Creator.jsx` y la barra del escritorio en `CreatorPreview.jsx` exponen el selector.
- `Home.jsx` aplica el mismo degradado en la preview original; antes dependía de `accentcolor`.
- `ModView.module.css` mantiene el banner con 42% de altura y mínimo de 260 px; no consume `shadowColor`.

---

## 9. Tema publicado como preset default

- Fuente: `origin/dev` (`87f20d6`), la revisión más reciente subida al repositorio. `HEAD` (`cec4aab`) conserva el mismo `:root` de colores.
- `LEGACY_THEME_OVERRIDES` en `src/utils/colors.js` contiene los 34 tokens temáticos publicados. `DEFAULT_THEME_PRESET` los agrupa bajo `Amarillo original` (`#d9cd00`) y ocupa el primer lugar de `THEME_PRESETS`.
- El preset no toca los grupos manuales Recuadros, Botones, Iconos de botones ni Cajas de texto. `Color 8 · Textos` conserva los once valores publicados, con encabezado vinculado y los otros diez escalados.
- `findThemePreset()` resuelve el preset por color normalizado. `Configuration.jsx` usa `paletteFor()` y `scaleFor()` para aplicar los overrides exactos al seleccionar, al restablecer tokens, al restablecer grupos y al restablecer todos los colores. `handleRestoreOriginal()` vuelve a este preset.
- `--c-accent-claro` sigue derivado en ejecución. El literal `#f0e033` de `:root` era sobrescrito por `lightenHex(accent)` en la versión publicada; con `#d9cd00` el valor efectivo es `#e3da40`.
- `settings.js` toma el acento y los overrides por defecto desde el preset. `readSetting()` sigue usando `localStorage.getItem(key) ?? DEFAULTS[key]`, de modo que una configuración previa no se reescribe.

---

## 10. Verificación

Comandos ejecutados tras la migración final:

```bash
node tests/colors.test.mjs
npm test
npm run build
git diff --check
git status --short
```

Resultados:

- `node tests/colors.test.mjs` ✅. Cubre presets, custom en primera posición, desplazamiento del índice, geometría compacta, escalas, filtrado de overrides, reset por grupo y general, valores exactos de Color 9/10/11, base de cajas de texto, reglas SVG, selectores protegidos, botones de cancelación y la mención de cajas de texto en `Configuration.jsx`. La fase de rediseño añade contraste WCAG, corrección de tokens, variantes, armonía, biblioteca y contratos de UI; la fase del preset publicado añade los 34 tokens exactos, la exclusión de manuales, los defaults de `settings.js` y las reglas de selección y restablecimiento.
- `tests/sigv4.test.mjs` espera `var(--c-boton-8)` para el botón de ejecución y `var(--c-boton-7)` para cancelación, en lugar de los literales anteriores.
- `npm test` ✅, todas las suites en verde.
- `npm run build` ✅ con Vite 7.3.7 y 123 módulos transformados.
  - CSS: 147.47 kB, gzip 22.48 kB.
  - JS: 549.15 kB, gzip 165.58 kB.
  - Único aviso: `(!) Some chunks are larger than 500 kB after minification.`
- `git diff --check`: sin errores de whitespace.
- `git status --short`: archivos modificados y sin seguimiento. Sin commit ni push.

---

## 11. Archivos implicados

- `src/utils/colors.js`: inventario, normalización, escalas, filtrado de overrides.
- `src/utils/colorHarmony.js`: luminancia, contraste WCAG, sugerencias, variantes y armonía.
- `src/utils/themeLibrary.js`: biblioteca de temas guardados y normalización de snapshots.
- `src/utils/settings.js`: claves de `localStorage` y defaults, incluida `prisma-saved-themes`.
- `src/App.css`: tokens en `:root`, base de cajas de texto, botones e iconos raíz.
- `src/App.jsx`: estado inicial de settings y parseo de la biblioteca.
- `src/components/Configuration.jsx`: carrusel, pickers, handlers de tema, editor avanzado y biblioteca.
- `src/components/Configuration.module.css`: geometría del carrusel, acordeones, tarjetas de token y validación.
- `src/components/ThemePreview.jsx` y `src/components/ThemePreview.module.css`: vista previa con tokens reales.
- `src/components/ThemeManager.jsx` y `src/components/ThemeManager.module.css`: gestión de temas guardados.
- `tests/colors.test.mjs`: contrato completo del sistema de colores y del rediseño.
- `tests/sigv4.test.mjs`: expectativas de botones del dashboard.
- `src/utils/shadowColor.js`: color de sombra de assets.
- `src/components/`: módulos CSS migrados a Color 9/10/11 con las excepciones documentadas arriba.
- `CONTEXT.md` y `README.md`: contratos finales y estado de verificación.
- `docs/REDISENO_TEMAS.md`: contrato detallado del rediseño de niveles A/B/C.

---

## 12. Estado

Sin commit ni push. El aprovisionamiento de buckets sigue pausado; no se reinició agente ni corrida durante esta investigación. El cierre del rediseño de temas y del preset publicado como default está documentado en `docs/REDISENO_TEMAS.md`.
