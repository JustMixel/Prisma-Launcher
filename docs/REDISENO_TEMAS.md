# Rediseño de Configuración · Colores

Este documento cubre la ampliación de la pantalla `Configuración → Colores` con galería rápida, editor avanzado, vista previa real, validación de contraste y armonía, y biblioteca de temas. La auditoría base y el contrato histórico siguen en `docs/INVESTIGACION_COLORES.md`.

## 1. Alcance

El rediseño conserva el modelo de colores existente. No cambia `buildThemePalette()`, `buildGroupScale()`, los nombres de los tokens CSS ni las claves antiguas de `localStorage`. El preset default actual se replica con overrides exactos sin alterar esas dos funciones.

- Nivel A: carrusel compacto con `PERSONALIZADO` primero, presets reales, miniaturas de escala y cuatro variantes calculadas.
- Nivel B: inventario de los once grupos con acordeones, tarjetas por token, estado semántico y editor contextual.
- Nivel C: vista previa con tokens reales, cinco comprobaciones WCAG 2.2 y análisis de armonía con correcciones de un clic.
- Biblioteca: hasta 24 temas guardados en una clave aditiva, con aplicar, actualizar, renombrar, duplicar, eliminar y restaurar.

## 2. Archivos nuevos y modificados

### Nuevos

- `src/utils/colorHarmony.js`: conversión y evaluación de color. Expone `relativeLuminance()`, `contrastRatio()`, `contrastLevel()`, `evaluateContrast()`, `suggestReadableColor()`, `createThemeVariant()`, `getThemeVariants()`, `buildHarmonyPalette()`, `assessThemeHarmony()`, `isValidHexColor()` y `normalizeHexColor()`.
- `src/utils/themeLibrary.js`: normalización, serialización y operaciones de la biblioteca. Expone `MAX_SAVED_THEMES`, `parseSavedThemes()`, `serializeSavedThemes()`, `createSavedTheme()`, `updateSavedTheme()`, `duplicateSavedTheme()`, `removeSavedTheme()`, `findSavedTheme()`, `themeSnapshotMatches()` y `normalizeOverrideMap()`.
- `src/components/ThemePreview.jsx` y `src/components/ThemePreview.module.css`: vista previa resumida o detallada del launcher.
- `src/components/ThemeManager.jsx` y `src/components/ThemeManager.module.css`: biblioteca de temas guardados.

### Modificados

- `src/components/Configuration.jsx`: galería, variantes, vista previa, panel de contraste, acordeones, editor de tokens y biblioteca.
- `src/components/Configuration.module.css`: layout responsive, estados de validación, tarjetas de token y acordeones. Conserva las reglas contractuales del carrusel.
- `src/utils/settings.js`: clave `prisma-saved-themes` con default `"[]"`; defaults de acento y overrides tomados de `DEFAULT_THEME_PRESET`.
- `src/App.jsx`: carga inicial de `savedThemes` mediante `parseSavedThemes()`; mantiene la derivación inline de `--c-accent-claro`.
- `src/utils/colors.js`: amplía exports con `hexToRgb`, `rgbToHex`, `hslToHex`, `LEGACY_THEME_OVERRIDES`, `DEFAULT_THEME_PRESET` y `findThemePreset`. La generación de paletas sigue intacta.
- `tests/colors.test.mjs`: contratos del rediseño, WCAG, variantes, armonía, biblioteca y preset publicado.

## 3. Galería rápida

`themeStops` conserva `{ id: "custom", label: "PERSONALIZADO", value: activeThemeColor }` como primera tarjeta. `themeIndex` sigue siendo `presetIndex >= 0 ? presetIndex + 1 : 0`. El carrusel mantiene `theme-carousel`, `theme-viewport`, `scrollTheme`, `Ver temas anteriores` y `Ver temas siguientes`, además de `.theme-nav { height: 64px }` y `.theme-card { height: 64px }`.

Cada preset muestra tres muestras tomadas de su propia paleta (`--c-gris-7`, `--c-gris-11` y `--c-gris-16`). La tarjeta personalizada mantiene selector hexadecimal y color en 64 px de altura.

### Preset default publicado

`Amarillo original` (`#d9cd00`) ocupa la primera posición de `THEME_PRESETS` y sustituye al antiguo `Amarillo`. Su objeto `overrides` contiene los 34 tokens publicados en `origin/dev:src/App.css`: once grises, `--c-negro-1`, dos dorados, cinco verdes, cuatro rojos y los once tokens de `Color 8 · Textos`. Recuadros, Botones, Iconos de botones y Cajas de texto quedan fuera porque son grupos manuales independientes.

La coincidencia del preset no depende solo del color: `presetIndex` exige que los overrides vigentes contengan los valores del preset. Un color `#d9cd00` con escala generada se muestra como `PERSONALIZADO`, sin reescribir la configuración guardada. `paletteFor()` y `scaleFor()` entregan los valores del preset al seleccionarlo, al restablecer un token, al restablecer un grupo y al restablecer todos los colores.

`--c-accent-claro` no entra en `overrides`. En la versión publicada, `App.jsx` sobrescribía el literal `#f0e033` de `:root` con `lightenHex(settings.accentColor)`; con `#d9cd00` el valor efectivo es `#e3da40`. El comportamiento se conserva.

## 4. Variantes

`variantBase` es estado local. `getThemeVariants(variantBase)` produce `original`, `suave`, `intenso` y `oscuro` con HSL: se preserva el matiz, se modifica saturación y luminosidad, y los extremos quedan limitados.

Las variantes se aplican con `handleThemeColorChange(hex, { keepVariantBase: true })`, seguido de `setVariantBase(base)` y `setActiveVariantId(variantId)`. No existe un modo persistente nuevo: solo cambian `themeColor`, `accentColor` y los overrides temáticos. Los grupos manuales siguen independientes.

Las correcciones rápidas usan la misma base local:

- `Suavizar saturación` aplica la variante `suave`.
- `Oscurecer ligeramente` y `Aclarar ligeramente` desplazan ±8 puntos de luminosidad, con clamp 8–92.
- `Recuperar armonía` toma el primer color del esquema análogo.
- `Restaurar combinación original` reconstruye la paleta desde `activeThemeColor`, respetando los overrides del preset cuando está activo.

## 5. Vista previa

`ThemePreview` renderiza barra de ventana, riel de iconos, tarjeta de mod, texto principal y secundario, divisor, campo de texto y botones `Cancelar` / `Guardar`. Todos los colores vienen de tokens CSS reales: de tema, manuales y semánticos. La vista alterna entre resumida y detallada; `prefers-reduced-motion` elimina animaciones y transiciones.

## 6. Contraste y armonía

`colorHarmony.js` calcula luminancia relativa sRGB y relación de contraste según WCAG 2.2. `contrastLevel()` produce cuatro niveles:

- `correct`: ratio ≥ objetivo.
- `recommendation`: objetivo − 0.5 ≤ ratio < objetivo.
- `warning`: ratio < objetivo − 0.5.
- `error`: color inválido.

La interfaz evalúa cinco pares resueltos desde los tokens vigentes: texto principal y secundario sobre panel, encabezado sobre panel, texto de botón y texto dentro de campos. Cada fila muestra el ratio y, cuando corresponde, un botón que aplica `suggestReadableColor()` al token concreto.

`assessThemeHarmony()` informa temperatura (`cálido`, `frío` o `neutro`), notas de luminosidad y saturación, y nivel global. `buildHarmonyPalette()` expone los esquemas monocromático, análogo, complementario y triádico como referencia visual. La validación es orientativa y no sustituye los contrastes medidos.

## 7. Inventario avanzado

Los once grupos se presentan como acordeones. El encabezado muestra nombre, subtítulo, etiqueta `Manual` o `Mixto`, cinco muestras y número de tokens. El cuerpo indica cuántos sub-colores son manuales y cuántos siguen al tema, y expone `Restablecer ${group.label}`.

Cada token tiene una tarjeta con:

- Nombre visible y variable CSS exacta.
- Muestra de color y valor hexadecimal en mayúsculas.
- Badge `Automático`, `Vinculado`, `Manual` o `Derivado`, con explicación en `title`.
- Editor contextual al pulsar la tarjeta: picker compacto, campo hexadecimal y `Restablecer token`.

Los tokens `deriveFrom` no se editan a mano; su tarjeta explica el origen. Los tokens `accent` o `followTheme` cambian el tema principal. El editor nunca abre un diálogo de pantalla completa.

Las reglas de estado se resumen así:

- `Vinculado`: `entry.accent` o `entry.followTheme`.
- `Derivado`: `entry.deriveFrom`.
- `Automático`: `entry.followThemeScale` o cualquier token no manual.
- `Manual`: familia independiente del tema.

## 8. Biblioteca de temas

La clave nueva es `prisma-saved-themes`; `settings.js` la declara con default `"[]"`. Las claves anteriores no se sobrescriben ni se renombran. `App.jsx` parsea la entrada con `parseSavedThemes()`, que descarta entradas inválidas, duplica IDs y valores fuera de `#RRGGBB`.

Cada tema guardado conserva `id`, `name`, `themeColor`, `accentColor`, `colorOverrides`, `variant` y `createdAt`. El límite es `MAX_SAVED_THEMES = 24`.

Operaciones:

- `Guardar tema actual` crea una copia nueva; no sobrescribe presets.
- `Actualizar seleccionado` reemplaza solo el tema seleccionado con el estado vigente.
- `Aplicar` restaura color de tema, acento, overrides y variante.
- `Renombrar`, `Duplicar` y `Eliminar` operan sobre la entrada elegida; borrar pide confirmación inline.
- `Restaurar tema original` aplica `DEFAULT_THEME_PRESET` y limpia la selección.
- El badge `Cambios sin guardar` aparece cuando el estado actual difiere del snapshot seleccionado.

## 9. Contratos preservados

- 11 grupos y nombres de tokens CSS sin cambios.
- `themeColor` permanece en `prisma-theme-color`; no se añadió a `DEFAULTS` para conservar el fallback `settings.themeColor || settings.accentColor || DEFAULT_THEME_COLOR`.
- `Color 8 · Textos`: `--c-encabezado-1` con `followTheme: true`; los otros diez con `followThemeScale: true`.
- Recuadros, Botones, Iconos de botones y Cajas de texto permanecen manuales.
- La sidebar conserva el look original: `.nav-btn` usa texto `--c-gris-17`, fondo `--c-gris-1`, `border: none` en reposo, `border: 2px solid` `antiquewhite` en hover y fondo activo `--c-gris-2` con borde `--accent`; `.creator-btn` mantiene `rgba(255, 255, 255, 0.2)`, hover `antiquewhite` y activo con acento. Las reglas SVG de Color 10 conservan el blanco original.
- Selectores protegidos: `.download-btn*`, `.play-btn*`, `.update-btn`, `.control-btn*`, `.clear-btn*` de descargas, `.download-badge` y `--c-boton-7` para `.download-cancel-btn`.
- Semántica de cancelación y confirmación intacta en `--c-boton-7` y `--c-boton-8`.
- `assets.shadowColor` quedó fuera del rediseño de temas. Ahora gobierna el degradado al pie de la imagen en `Home.jsx` y `CreatorPreview.jsx`; `accentcolor` ya no interviene en ese degradado. El sombreado del nombre y la descripción es negro fijo (`DESKTOP_TEXT_SHADOW`).
- Paleta existente intacta: matiz y saturación del color elegido, posiciones de luminosidad, ancla exacta y clamp `THEME_LIGHTNESS_FLOOR = 4` / `THEME_LIGHTNESS_CEILING = 96`.
- `manualOverridesFrom()` sigue preservando solo los grupos manuales.
- Sin dependencias nuevas.

## 10. Verificación

Comandos ejecutados tras el cierre:

```bash
node tests/colors.test.mjs
npm test
npm run build
git diff --check
git status --short
```

Resultados:

- `node tests/colors.test.mjs` ✅. Incluye contratos históricos, pruebas de luminancia, ratio 21:1, umbrales 4.5/3, corrección de contraste, variantes, armonía, parseo de biblioteca, operaciones de temas, serialización, normalización de overrides, presencia de carrusel, acordeones y biblioteca, además del preset publicado y sus reglas de selección y restablecimiento.
- `npm test` ✅. Todas las suites del repositorio en verde.
- `npm run build` ✅ con Vite 7.3.7, 123 módulos transformados, CSS 147.47 kB (gzip 22.48 kB) y JS 549.15 kB (gzip 165.58 kB). Único aviso: `(!) Some chunks are larger than 500 kB after minification.`
- `git diff --check` ✅, sin errores de whitespace.
- No se realizó smoke visual en navegador; la verificación fue de pruebas y build.
- Sin commit ni push. Aprovisionamiento pausado; no se reinició agente ni buckets.
