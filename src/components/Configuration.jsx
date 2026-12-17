import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import WorkshopFolders from "./WorkshopFolders.jsx";
import NotificationSettings from "./NotificationSettings.jsx";
import LanguageSettings from "./LanguageSettings.jsx";
import ConnectionSettings from "./ConnectionSettings.jsx";
import { CONFIG_TAB_STORAGE_KEY } from "../utils/serverConnection.js";
import { useLanguage } from "../hooks/useLanguage.js";
import UpdaterSettings from "./UpdaterSettings.jsx";
import FontSettings from "./FontSettings.jsx";
import VisualFilters from "./VisualFilters.jsx";
import DesktopSettings from "./DesktopSettings.jsx";
import { SETTINGS_KEYS, TABS } from "../utils/settings.js";
import { getSession } from "../utils/session.js";
import { selectStorageRole } from "../utils/fileserver/storageManager.js";
import { canOpenDashboard, FEATURE_ROLE_COMBO_ENABLED, LAUNCHER_ROLES, hasFounderPrivileges, normalizedRole, roleLabel } from "../utils/roles.js";
import ThemePreview from "./ThemePreview.jsx";
import ThemeManager from "./ThemeManager.jsx";
import {
    COLOR_DEFAULTS,
    COLOR_GROUPS,
    DEFAULT_THEME_COLOR,
    DEFAULT_THEME_PRESET,
    THEME_PRESETS,
    buildGroupScale,
    buildThemePalette,
    findThemePreset,
    hexToHsl,
    hslToHex,
    isManualEntry,
    isThemeDrivenEntry,
    lightenHex,
    manualOverridesFrom,
    normalizeThemeColor
} from "../utils/colors.js";
import {
    assessThemeHarmony,
    buildHarmonyPalette,
    createThemeVariant,
    evaluateContrast,
    getThemeVariants
} from "../utils/colorHarmony.js";
import {
    MAX_SAVED_THEMES,
    createSavedTheme,
    duplicateSavedTheme,
    findSavedTheme,
    removeSavedTheme,
    serializeSavedThemes,
    themeSnapshotMatches,
    updateSavedTheme
} from "../utils/themeLibrary.js";
import styles from "./Configuration.module.css";

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function clamp(value, min, max)
{
    return Math.min(max, Math.max(min, value));
}

function HexColorInput({ value, onChange, compact = false })
{
    const [draft, setDraft] = useState(value);

    useEffect(() => {
        setDraft(value);
    }, [value]);

    function handleChange(event)
    {
        const raw = event.target.value;
        setDraft(raw);
        const normalized = raw.startsWith("#") ? raw : `#${raw}`;
        if (HEX_RE.test(normalized)) {
            onChange(normalized.toLowerCase());
        }
    }

    return (
        <input
            className={`${styles["hex-input"]} ${compact ? styles["hex-input-compact"] : ""}`}
            type="text"
            value={draft}
            onChange={handleChange}
            onBlur={() => setDraft(value)}
            spellCheck={false}
            maxLength={7}
            aria-label="Color en hexadecimal"
        />
    );
}

function Configuration({ settings, onSettingChange, onOpenDashboard = () => {} })
{
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [backgroundDialogOpen, setBackgroundDialogOpen] = useState(false);
    const founder = hasFounderPrivileges(getSession());
    const [configTab, setConfigTab] = useState(() => {
        try {
            const saved = localStorage.getItem(CONFIG_TAB_STORAGE_KEY);
            const valid = ["apariencia", "launcher", "workshop", "notificaciones", "actualizaciones", "conexion", "idiomas", "acerca"];
            if (saved === "dev") {
                return founder ? "dev" : "apariencia";
            }
            return valid.includes(saved) ? saved : "apariencia";
        } catch {
            return "apariencia";
        }
    });
    const [aparienciaTab, setAparienciaTab] = useState("colores");

    // La pestaña activa sobrevive recargas (p. ej. al conectar a otro reino)
    // y App restaura su scroll propio al cambiar de sub-tab.
    useEffect(() => {
        try {
            localStorage.setItem(CONFIG_TAB_STORAGE_KEY, configTab);
        } catch {
            // sin almacenamiento: la pestaña vuelve a Apariencia al recargar
        }
        window.dispatchEvent(new CustomEvent("prisma-config-tab-changed", { detail: configTab }));
    }, [configTab]);
    const { t } = useLanguage();
    const colorOverrides = settings.colorOverrides || {};
    const activeRole = normalizedRole(settings.activeRole || getSession()?.role || "member");
    const activeThemeColor = normalizeThemeColor(settings.themeColor || settings.accentColor || DEFAULT_THEME_COLOR);
    const presetIndex = THEME_PRESETS.findIndex((preset) => preset.value === activeThemeColor
        && (!preset.overrides || Object.entries(preset.overrides).every(([cssVar, value]) => colorOverrides[cssVar] === value)));
    const themeStops = [
        { id: "custom", label: "PERSONALIZADO", value: activeThemeColor },
        ...THEME_PRESETS
    ];
    const themeIndex = presetIndex >= 0 ? presetIndex + 1 : 0;
    const themeViewportRef = useRef(null);
    const [themeScroll, setThemeScroll] = useState({ atStart: true, atEnd: false });
    const [variantBase, setVariantBase] = useState(activeThemeColor);
    const [activeVariantId, setActiveVariantId] = useState("original");
    const [expandedGroups, setExpandedGroups] = useState({});
    const [editingToken, setEditingToken] = useState(null);
    const [selectedThemeId, setSelectedThemeId] = useState(null);

    const savedThemes = settings.savedThemes || [];
    const selectedSavedTheme = findSavedTheme(savedThemes, selectedThemeId);
    const pendingThemeChanges = Boolean(selectedSavedTheme)
        && !themeSnapshotMatches(selectedSavedTheme, {
            themeColor: activeThemeColor,
            accentColor: settings.accentColor || activeThemeColor,
            colorOverrides
        });

    const variantOptions = useMemo(() => getThemeVariants(variantBase), [variantBase]);
    const variantLabel = variantOptions.find((option) => option.id === activeVariantId)?.label || "Original";

    function paletteFor(color)
    {
        const preset = findThemePreset(color);
        const generated = buildThemePalette(color);
        return preset ? { ...generated, overrides: { ...preset.overrides } } : generated;
    }

    function scaleFor(group)
    {
        const preset = findThemePreset(activeThemeColor);
        if (!preset) {
            return buildGroupScale(group, activeThemeColor);
        }
        const scale = {};
        for (const entry of group.entries) {
            if (preset.overrides[entry.cssVar]) {
                scale[entry.cssVar] = preset.overrides[entry.cssVar];
            }
        }
        return scale;
    }

    const activePalette = useMemo(() => paletteFor(activeThemeColor), [activeThemeColor]);
    const presetCards = useMemo(() => THEME_PRESETS.map((preset) => {
        const palette = paletteFor(preset.value);
        return {
            ...preset,
            colors: [
                palette.overrides["--c-gris-7"] || preset.value,
                palette.overrides["--c-gris-11"] || preset.value,
                palette.overrides["--c-gris-16"] || preset.value
            ]
        };
    }), []);
    const activeCardColors = [
        activePalette.overrides["--c-gris-7"] || activeThemeColor,
        activePalette.overrides["--c-gris-11"] || activeThemeColor,
        activePalette.overrides["--c-gris-16"] || activeThemeColor
    ];
    const harmony = useMemo(() => assessThemeHarmony(activeThemeColor), [activeThemeColor]);
    const contrastChecks = useMemo(() => {
        const valueOf = (cssVar) => {
            const entry = COLOR_GROUPS.flatMap((group) => group.entries)
                .find((candidate) => candidate.cssVar === cssVar);
            return entry ? resolveEntryValue(entry) : COLOR_DEFAULTS[cssVar];
        };
        const panel = valueOf("--c-gris-4");
        const button = valueOf("--c-boton-1");
        const field = valueOf("--c-caja-texto-1");

        return [
            evaluateContrast({
                label: "Texto principal sobre panel",
                foreground: valueOf("--c-gris-15"),
                background: panel,
                required: 4.5,
                token: "--c-gris-15",
                surfaceToken: "--c-gris-4"
            }),
            evaluateContrast({
                label: "Texto secundario sobre panel",
                foreground: valueOf("--c-gris-13"),
                background: panel,
                required: 4.5,
                token: "--c-gris-13",
                surfaceToken: "--c-gris-4"
            }),
            evaluateContrast({
                label: "Encabezado sobre panel",
                foreground: valueOf("--c-encabezado-1"),
                background: panel,
                required: 3,
                token: "--c-encabezado-1",
                surfaceToken: "--c-gris-4"
            }),
            evaluateContrast({
                label: "Texto de botón",
                foreground: valueOf("--c-boton-3"),
                background: button,
                required: 4.5,
                token: "--c-boton-3",
                surfaceToken: "--c-boton-1"
            }),
            evaluateContrast({
                label: "Texto dentro de campos",
                foreground: valueOf("--c-caja-texto-3"),
                background: field,
                required: 4.5,
                token: "--c-caja-texto-3",
                surfaceToken: "--c-caja-texto-1"
            })
        ];
    }, [activeThemeColor, colorOverrides, settings.accentColor]);

    useEffect(() => {
        const viewport = themeViewportRef.current;
        if (!viewport) {
            return undefined;
        }

        function updateScrollState() {
            setThemeScroll({
                atStart: viewport.scrollLeft <= 1,
                atEnd: viewport.scrollLeft + viewport.clientWidth >= viewport.scrollWidth - 1
            });
        }

        updateScrollState();
        viewport.addEventListener("scroll", updateScrollState, { passive: true });
        return () => viewport.removeEventListener("scroll", updateScrollState);
    }, [themeStops.length]);


    async function handleSelectBackground(path)
    {
        setError("");
        setNotice("");
        try {
            const savedPath = await invoke("save_background_image", { path });
            onSettingChange(SETTINGS_KEYS.customBackgroundImage, savedPath);
            setNotice("Fondo actualizado.");
        } catch (backgroundError) {
            setError(String(backgroundError));
        } finally {
            setBackgroundDialogOpen(false);
        }
    }


    function scrollTheme(direction)
    {
        const viewport = themeViewportRef.current;
        if (!viewport) {
            return;
        }
        viewport.scrollBy({
            left: direction * Math.max(160, viewport.clientWidth * 0.6),
            behavior: "smooth"
        });
    }

    function handleThemeColorChange(value, options = {})
    {
        const color = normalizeThemeColor(value);
        const palette = paletteFor(color);
        const manual = manualOverridesFrom(colorOverrides);
        onSettingChange(SETTINGS_KEYS.themeColor, color);
        onSettingChange(SETTINGS_KEYS.accentColor, palette.accent);
        onSettingChange(
            SETTINGS_KEYS.colorOverrides,
            JSON.stringify({ ...palette.overrides, ...manual })
        );
        if (!options.keepVariantBase) {
            setVariantBase(color);
            setActiveVariantId("original");
        }
        setError("");
        setNotice(`Tema ${color.toUpperCase()} aplicado. El Sub-color 1 de Textos sigue el tema y los otros diez reconstruyen su escala; botones, iconos y cajas de texto no cambian.`);
    }

    function applyVariantTheme(hex, variantId, message)
    {
        const base = variantBase;
        handleThemeColorChange(hex, { keepVariantBase: true });
        setVariantBase(base);
        setActiveVariantId(variantId);
        setNotice(message);
    }

    function handleVariantSelect(option)
    {
        applyVariantTheme(
            option.value,
            option.id,
            `Variante ${option.label} aplicada sobre ${variantBase.toUpperCase()}.`
        );
    }

    function handleShiftLightness(delta)
    {
        const source = hexToHsl(variantBase);
        const shifted = hslToHex(
            source.h,
            source.s,
            clamp(source.l + delta, 8, 92)
        );
        applyVariantTheme(
            shifted,
            "original",
            `Acento ${delta > 0 ? "aclarado" : "oscurecido"} sin tocar los grupos manuales.`
        );
    }

    function handleRecoverHarmony()
    {
        const analogous = buildHarmonyPalette(variantBase).find((scheme) => scheme.id === "analogo");
        applyVariantTheme(
            analogous?.colors[0] || variantBase,
            "original",
            "Armonía análoga recuperada desde el color base."
        );
    }

    function handleContrastSuggestion(check)
    {
        if (!check?.suggestion || !check.token) {
            return;
        }
        onSettingChange(
            SETTINGS_KEYS.colorOverrides,
            JSON.stringify({ ...colorOverrides, [check.token]: check.suggestion })
        );
        setNotice(`Contraste corregido en ${check.token}: ${check.suggestion.toUpperCase()}.`);
    }

    function persistSavedThemes(next)
    {
        onSettingChange(SETTINGS_KEYS.savedThemes, serializeSavedThemes(next));
    }

    function handleSaveTheme(name)
    {
        if (savedThemes.length >= MAX_SAVED_THEMES) {
            setNotice(`La biblioteca admite hasta ${MAX_SAVED_THEMES} temas.`);
            return false;
        }
        const theme = createSavedTheme({
            name: name || `Tema ${savedThemes.length + 1}`,
            themeColor: activeThemeColor,
            accentColor: settings.accentColor || activeThemeColor,
            colorOverrides,
            variant: activeVariantId
        });
        persistSavedThemes([theme, ...savedThemes]);
        setSelectedThemeId(theme.id);
        setNotice(`Tema ${theme.name} guardado en la biblioteca.`);
        return true;
    }

    function handleUpdateSelectedTheme(id)
    {
        const current = findSavedTheme(savedThemes, id);
        if (!current) {
            return;
        }
        persistSavedThemes(updateSavedTheme(savedThemes, id, {
            themeColor: activeThemeColor,
            accentColor: settings.accentColor || activeThemeColor,
            colorOverrides,
            variant: activeVariantId
        }));
        setNotice(`Tema ${current.name} actualizado con la configuración vigente.`);
    }

    function handleApplySavedTheme(theme)
    {
        onSettingChange(SETTINGS_KEYS.themeColor, theme.themeColor);
        onSettingChange(SETTINGS_KEYS.accentColor, theme.accentColor);
        onSettingChange(SETTINGS_KEYS.colorOverrides, JSON.stringify(theme.colorOverrides));
        setSelectedThemeId(theme.id);
        setVariantBase(theme.themeColor);
        setActiveVariantId(theme.variant);
        setError("");
        setNotice(`Tema ${theme.name} aplicado.`);
    }

    function handleRenameSavedTheme(id, name)
    {
        persistSavedThemes(updateSavedTheme(savedThemes, id, { name }));
        setNotice(`Tema renombrado a ${name}.`);
    }

    function handleDuplicateSavedTheme(id)
    {
        const next = duplicateSavedTheme(savedThemes, id);
        if (next.length === savedThemes.length) {
            return;
        }
        persistSavedThemes(next);
        setNotice("Tema duplicado.");
    }

    function handleDeleteSavedTheme(id)
    {
        persistSavedThemes(removeSavedTheme(savedThemes, id));
        if (selectedThemeId === id) {
            setSelectedThemeId(null);
        }
        setNotice("Tema eliminado de la biblioteca.");
    }

    function handleRestoreOriginal()
    {
        handleThemeColorChange(DEFAULT_THEME_PRESET.value);
        setSelectedThemeId(null);
        setNotice(`Tema ${DEFAULT_THEME_PRESET.label} restaurado.`);
    }

    function handleColorChange(entry, value)
    {
        if (entry.accent || entry.followTheme) {
            handleThemeColorChange(value);
            return;
        }
        if (entry.deriveFrom) {
            return; // los colores derivados no se editan a mano
        }
        onSettingChange(
            SETTINGS_KEYS.colorOverrides,
            JSON.stringify({ ...colorOverrides, [entry.cssVar]: value })
        );
    }

    function resolveEntryValue(entry)
    {
        if (entry.accent) {
            return settings.accentColor;
        }
        if (entry.deriveFrom) {
            const source = COLOR_GROUPS
                .flatMap((group) => group.entries)
                .find((item) => item.id === entry.deriveFrom);
            if (source) {
                return lightenHex(resolveEntryValue(source));
            }
        }
        return colorOverrides[entry.cssVar] || entry.value;
    }

    function handleResetEntry(group, entry)
    {
        const next = { ...colorOverrides };

        if (entry.accent || entry.followTheme) {
            handleThemeColorChange(activeThemeColor);
            return;
        }
        if (entry.deriveFrom) {
            return;
        }

        const scale = scaleFor(group);
        if (scale[entry.cssVar]) {
            next[entry.cssVar] = scale[entry.cssVar];
        } else {
            delete next[entry.cssVar];
        }
        onSettingChange(SETTINGS_KEYS.colorOverrides, JSON.stringify(next));
        setNotice(`${entry.label} restablecido.`);
    }

    function handleToggleGroup(groupId)
    {
        setExpandedGroups((current) => ({ ...current, [groupId]: !current[groupId] }));
    }

    function tokenStatus(group, entry)
    {
        if (entry.accent) {
            return { label: "Vinculado", level: "linked", note: "Cambia el color principal del tema." };
        }
        if (entry.deriveFrom) {
            return { label: "Derivado", level: "derived", note: "Se calcula desde el Sub-color 1 de Amarillo." };
        }
        if (entry.followTheme) {
            return { label: "Vinculado", level: "linked", note: "Toma el color elegido de forma exacta." };
        }
        if (entry.followThemeScale || !isManualEntry(group, entry)) {
            return { label: "Automático", level: "automatic", note: "Se reconstruye con el tema; conserva su posición de luminosidad." };
        }
        return { label: "Manual", level: "manual", note: "Independiente del color principal." };
    }

    function handleGradientChange(part, value)
    {
        const current = settings.customGradient || {};
        const next = {
            from: current.from || "#080807",
            to: current.to || "#2b2b3a",
            angle: current.angle ?? 135,
            [part]: part === "angle" ? Number(value) : value
        };
        onSettingChange(SETTINGS_KEYS.customGradient, JSON.stringify(next));
    }

    function handleResetGroup(group)
    {
        const next = { ...colorOverrides };
        const scale = scaleFor(group);

        for (const entry of group.entries) {
            if (entry.accent) {
                onSettingChange(SETTINGS_KEYS.accentColor, activeThemeColor);
                onSettingChange(SETTINGS_KEYS.themeColor, activeThemeColor);
                continue;
            }
            if (entry.deriveFrom || isManualEntry(group, entry)) {
                delete next[entry.cssVar];
                continue;
            }
            next[entry.cssVar] = scale[entry.cssVar];
        }

        onSettingChange(SETTINGS_KEYS.colorOverrides, JSON.stringify(next));
        setNotice(`${group.label} restablecido.`);
    }

    function handleResetAllColors()
    {
        const generated = buildThemePalette(activeThemeColor);
        const preset = findThemePreset(activeThemeColor);
        const palette = preset ? { ...generated, overrides: { ...preset.overrides } } : generated;
        onSettingChange(SETTINGS_KEYS.colorOverrides, JSON.stringify(palette.overrides));
        onSettingChange(SETTINGS_KEYS.accentColor, palette.accent);
        onSettingChange(SETTINGS_KEYS.themeColor, palette.accent);
        setNotice("Todas las secciones se restablecieron al tema actual.");
    }


    async function handleRoleChange(event)
    {
        const role = event.target.value;
        onSettingChange(SETTINGS_KEYS.activeRole, role);
        setError("");
        setNotice("");
        try {
            await selectStorageRole(role);
            setNotice(`Rol ${roleLabel(role)} autorizado en el Worker.`);
        } catch (roleError) {
            setError(roleError.message);
        }
    }

    return (
        <div className={styles["config"]}>
            <header className={styles["header"]}>
                <h1>{t("config.title").toUpperCase()}</h1>
                <p>{t("config.subtitle")}</p>
            </header>

            {error && <p className={styles["error"]}>{error}</p>}
            {notice && <p className={styles["notice"]}>{notice}</p>}

            <nav className={styles["config-tabs"]} role="tablist" aria-label={t("config.sections")}>
                {[
                    { key: "apariencia", label: t("config.apariencia") },
                    { key: "launcher", label: t("config.launcher") },
                    { key: "workshop", label: t("config.workshop") },
                    { key: "notificaciones", label: t("config.notificaciones") },
                    { key: "actualizaciones", label: t("config.actualizaciones") },
                    { key: "conexion", label: t("config.conexion") },
                    { key: "idiomas", label: t("config.idiomas") },
                    { key: "acerca", label: t("config.acerca") },
                    ...(founder ? [{ key: "dev", label: t("config.dev") }] : [])
                ].map((tab) => (
                    <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={configTab === tab.key}
                        className={`${styles["config-tab"]} ${configTab === tab.key ? styles["config-tab-active"] : ""}`}
                        onClick={() => setConfigTab(tab.key)}
                    >
                        {tab.label}
                    </button>
                ))}
            </nav>

            {configTab === "apariencia" && (
            <section className={styles["card"]}>
                <h2>{t("config.apariencia")}</h2>

                <div className={styles["tabs"]}>
                    <button
                        className={`${styles["tab"]} ${aparienciaTab === "colores" ? styles["active"] : ""}`}
                        type="button"
                        onClick={() => setAparienciaTab("colores")}
                    >
                        Colores
                    </button>
                    <button
                        className={`${styles["tab"]} ${aparienciaTab === "fondo" ? styles["active"] : ""}`}
                        type="button"
                        onClick={() => setAparienciaTab("fondo")}
                    >
                        Imagen de fondo
                    </button>
                    <button
                        className={`${styles["tab"]} ${aparienciaTab === "fuentes" ? styles["active"] : ""}`}
                        type="button"
                        onClick={() => setAparienciaTab("fuentes")}
                    >
                        Fuentes
                    </button>
                    <button
                        className={`${styles["tab"]} ${aparienciaTab === "filtros" ? styles["active"] : ""}`}
                        type="button"
                        onClick={() => setAparienciaTab("filtros")}
                    >
                        Filtros
                    </button>
                    <button
                        className={`${styles["tab"]} ${aparienciaTab === "escritorio" ? styles["active"] : ""}`}
                        type="button"
                        onClick={() => setAparienciaTab("escritorio")}
                    >
                        Escritorio
                    </button>
                </div>

                {aparienciaTab === "fuentes" ? (
                    <div className={styles["tab-panel"]}>
                        <FontSettings settings={settings} onSettingChange={onSettingChange} />
                    </div>
                ) : aparienciaTab === "filtros" ? (
                    <div className={styles["tab-panel"]}>
                        <VisualFilters settings={settings} onSettingChange={onSettingChange} />
                    </div>
                ) : aparienciaTab === "escritorio" ? (
                    <div className={styles["tab-panel"]}>
                        <DesktopSettings settings={settings} onSettingChange={onSettingChange} />
                    </div>
                ) : aparienciaTab === "fondo" ? (
                    <div className={styles["tab-panel"]}>
                        <div className={styles["setting-block"]}>
                            <span className={styles["label"]}>Tipo de fondo</span>
                            <div className={styles["segmented"]}>
                                {[
                                    { value: "solid", label: "Color sólido" },
                                    { value: "gradient", label: "Gradiente" },
                                    { value: "image", label: "Imagen" }
                                ].map((option) => (
                                    <button
                                        key={option.value}
                                        className={`${styles["segment"]} ${settings.backgroundType === option.value ? styles["active"] : ""}`}
                                        type="button"
                                        onClick={() => onSettingChange(SETTINGS_KEYS.backgroundType, option.value)}
                                    >
                                        {option.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {settings.backgroundType === "solid" && (
                            <div className={styles["setting-block"]}>
                                <span className={styles["label"]}>Color de fondo</span>
                                <div className={styles["color-row"]}>
                                    <input
                                        className={styles["color-picker"]}
                                        type="color"
                                        value={settings.customBackgroundColor || "#121212"}
                                        onChange={(event) => onSettingChange(SETTINGS_KEYS.customBackgroundColor, event.target.value)}
                                        aria-label="Elegir color de fondo"
                                    />
                                    <HexColorInput
                                        value={settings.customBackgroundColor || "#121212"}
                                        onChange={(hex) => onSettingChange(SETTINGS_KEYS.customBackgroundColor, hex)}
                                    />
                                </div>
                                <p className={styles["hint"]}>Color plano que cubre el área principal del launcher.</p>
                            </div>
                        )}

                        {settings.backgroundType === "gradient" && (
                            <div className={styles["setting-block"]}>
                                <span className={styles["label"]}>Gradiente</span>
                                <div
                                    className={styles["gradient-preview"]}
                                    style={{ backgroundImage: `linear-gradient(${settings.customGradient.angle}deg, ${settings.customGradient.from}, ${settings.customGradient.to})` }}
                                ></div>
                                <div className={styles["gradient-row"]}>
                                    <div className={styles["gradient-stop"]}>
                                        <span>Desde</span>
                                        <input
                                            className={styles["color-picker"]}
                                            type="color"
                                            value={settings.customGradient.from}
                                            onChange={(event) => handleGradientChange("from", event.target.value)}
                                            aria-label="Color inicial del gradiente"
                                        />
                                        <HexColorInput
                                            value={settings.customGradient.from}
                                            onChange={(hex) => handleGradientChange("from", hex)}
                                        />
                                    </div>
                                    <div className={styles["gradient-stop"]}>
                                        <span>Hasta</span>
                                        <input
                                            className={styles["color-picker"]}
                                            type="color"
                                            value={settings.customGradient.to}
                                            onChange={(event) => handleGradientChange("to", event.target.value)}
                                            aria-label="Color final del gradiente"
                                        />
                                        <HexColorInput
                                            value={settings.customGradient.to}
                                            onChange={(hex) => handleGradientChange("to", hex)}
                                        />
                                    </div>
                                </div>
                                <div className={styles["angle-row"]}>
                                    <label htmlFor="gradient-angle">Ángulo</label>
                                    <input
                                        id="gradient-angle"
                                        type="range"
                                        min="0"
                                        max="360"
                                        value={settings.customGradient.angle}
                                        onChange={(event) => handleGradientChange("angle", event.target.value)}
                                        style={{
                                            "--track": "linear-gradient(to right, hsl(0 100% 50%), hsl(60 100% 50%), hsl(120 100% 50%), hsl(180 100% 50%), hsl(240 100% 50%), hsl(300 100% 50%), hsl(360 100% 50%))"
                                        }}
                                    />
                                    <span className={styles["angle-value"]}>{settings.customGradient.angle}°</span>
                                </div>
                                <p className={styles["hint"]}>Mezcla dos colores en la dirección indicada por el ángulo (0° = hacia arriba).</p>
                            </div>
                        )}

                        {settings.backgroundType === "image" && (
                            <div className={styles["setting-block"]}>
                                <label className={styles["label"]} htmlFor="custom-background">Imagen de fondo</label>
                                <div className={styles["name-row"]}>
                                    <input
                                        id="custom-background"
                                        className={styles["input"]}
                                        type="text"
                                        value={settings.customBackgroundImage || ""}
                                        readOnly
                                        placeholder="Ninguna imagen seleccionada"
                                    />
                                    <button
                                        className={styles["btn"]}
                                        type="button"
                                        onClick={() => setBackgroundDialogOpen(true)}
                                    >
                                        {settings.customBackgroundImage ? "Cambiar" : "Examinar"}
                                    </button>
                                    {settings.customBackgroundImage && (
                                        <button
                                            className={styles["btn secondary"]}
                                            type="button"
                                            onClick={() => onSettingChange(SETTINGS_KEYS.customBackgroundImage, "")}
                                        >
                                            Quitar
                                        </button>
                                    )}
                                </div>
                                <p className={styles["hint"]}>
                                    Medidas recomendadas: 1920×1080 px (16:9). Formatos: PNG, JPG, JPEG, WEBP, BMP y
                                    GIF (con animación soportada). Sin imagen se usa el fondo por defecto del launcher.
                                </p>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className={styles["tab-panel"]}>
                        <div className={styles["theme-block"]}>
                            <div className={styles["section-heading"]}>
                                <div>
                                    <span className={styles["eyebrow"]}>Nivel A · Personalización rápida</span>
                                    <h3>Galería de temas</h3>
                                    <p>Elige un color base o ajusta el personalizado. Todo se aplica al instante.</p>
                                </div>
                                <span className={styles["theme-value"]}>
                                    {themeStops[themeIndex].label} · {activeThemeColor.toUpperCase()}
                                </span>
                            </div>

                            <div className={styles["theme-carousel"]}>
                                <button
                                    className={styles["theme-nav"]}
                                    type="button"
                                    disabled={themeScroll.atStart}
                                    onClick={() => scrollTheme(-1)}
                                    aria-label="Ver temas anteriores"
                                >
                                    ‹
                                </button>

                                <div className={styles["theme-viewport"]} ref={themeViewportRef}>
                                    <div className={styles["theme-track-row"]}>
                                        {themeStops.map((stop, index) => (
                                            stop.id === "custom" ? (
                                                <div
                                                    key={stop.id}
                                                    className={`${styles["theme-card"]} ${styles["theme-card-custom"]} ${themeIndex === index ? styles["active"] : ""}`}
                                                    aria-current={themeIndex === index ? "true" : undefined}
                                                >
                                                    <div className={styles["theme-custom-controls"]}>
                                                        <input
                                                            className={styles["theme-color-picker"]}
                                                            type="color"
                                                            value={activeThemeColor}
                                                            onChange={(event) => handleThemeColorChange(event.target.value)}
                                                            aria-label="Elegir color de tema personalizado"
                                                        />
                                                        <HexColorInput
                                                            value={activeThemeColor}
                                                            onChange={handleThemeColorChange}
                                                            compact
                                                        />
                                                    </div>
                                                    <div className={styles["mini-theme"]} aria-hidden="true">
                                                        {activeCardColors.map((color, colorIndex) => (
                                                            <span
                                                                key={colorIndex}
                                                                className={styles["mini-theme-chip"]}
                                                                style={{ backgroundColor: color }}
                                                            ></span>
                                                        ))}
                                                    </div>
                                                    <span className={styles["theme-card-label"]}>{stop.label}</span>
                                                </div>
                                            ) : (
                                                <button
                                                    key={stop.id}
                                                    type="button"
                                                    className={`${styles["theme-card"]} ${themeIndex === index ? styles["active"] : ""}`}
                                                    onClick={() => handleThemeColorChange(stop.value)}
                                                    aria-label={`Aplicar tema ${stop.label}`}
                                                    aria-pressed={themeIndex === index}
                                                >
                                                    <span
                                                        className={styles["theme-swatch"]}
                                                        style={{ backgroundColor: stop.value }}
                                                    />
                                                    <span className={styles["mini-theme"]} aria-hidden="true">
                                                        {presetCards.find((card) => card.id === stop.id)?.colors.map((color, colorIndex) => (
                                                            <span
                                                                key={colorIndex}
                                                                className={styles["mini-theme-chip"]}
                                                                style={{ backgroundColor: color }}
                                                            ></span>
                                                        ))}
                                                    </span>
                                                    <span className={styles["theme-card-label"]}>{stop.label}</span>
                                                    {themeIndex === index && <span className={styles["theme-check"]} aria-hidden="true">✓</span>}
                                                </button>
                                            )
                                        ))}
                                    </div>
                                </div>

                                <button
                                    className={styles["theme-nav"]}
                                    type="button"
                                    disabled={themeScroll.atEnd}
                                    onClick={() => scrollTheme(1)}
                                    aria-label="Ver temas siguientes"
                                >
                                    ›
                                </button>
                            </div>

                            <p className={styles["hint"]}>
                                Al elegir un color, las familias temáticas se reconstruyen como escalas reales
                                de ese color: la luminosidad original decide la posición y el color elegido
                                marca el punto medio. El Sub-color 1 de Textos toma el color elegido, los otros
                                diez reconstruyen su escala y los recuadros, botones, iconos y cajas de texto no cambian.
                            </p>
                        </div>

                        <div className={styles["variant-block"]}>
                            <div className={styles["variant-head"]}>
                                <span className={styles["label"]}>Variantes de apariencia</span>
                                <span className={styles["hint"]}>Base: {variantBase.toUpperCase()}</span>
                            </div>
                            <div className={styles["variant-row"]}>
                                {variantOptions.map((option) => (
                                    <button
                                        key={option.id}
                                        className={`${styles["variant-card"]} ${activeVariantId === option.id ? styles["active"] : ""}`}
                                        type="button"
                                        onClick={() => handleVariantSelect(option)}
                                        aria-pressed={activeVariantId === option.id}
                                        title={option.description}
                                    >
                                        <span
                                            className={styles["variant-swatch"]}
                                            style={{ backgroundColor: option.value }}
                                            aria-hidden="true"
                                        ></span>
                                        <span className={styles["variant-label"]}>{option.label}</span>
                                        <span className={styles["variant-hex"]}>{option.value.toUpperCase()}</span>
                                    </button>
                                ))}
                            </div>
                            <p className={styles["hint"]}>
                                Las variantes recalculan el acento sin alterar Recuadros, Botones, Iconos ni Cajas de texto.
                            </p>
                        </div>

                        <ThemePreview />

                        <section className={styles["harmony"]} aria-labelledby="theme-harmony-title">
                            <header className={styles["harmony-head"]}>
                                <div>
                                    <span className={styles["eyebrow"]}>Nivel C · Validación visual</span>
                                    <h3 id="theme-harmony-title">Contraste y armonía</h3>
                                </div>
                                <span className={`${styles["level-badge"]} ${styles[`level-${harmony.level}`]}`}>
                                    {harmony.level === "correct" ? "Correcto" : harmony.level === "recommendation" ? "Recomendación" : "Advertencia"}
                                </span>
                            </header>

                            <div className={styles["harmony-grid"]}>
                                <div className={styles["contrast-list"]}>
                                    {contrastChecks.map((check) => (
                                        <div key={check.label} className={`${styles["contrast-row"]} ${styles[`check-${check.level}`]}`}>
                                            <div className={styles["contrast-info"]}>
                                                <span className={styles["contrast-label"]}>{check.label}</span>
                                                <span className={styles["contrast-ratio"]}>
                                                    {check.ratio === null ? "—" : `${check.ratio.toFixed(2)}:1`}
                                                </span>
                                            </div>
                                            <span className={styles["contrast-message"]}>{check.message}</span>
                                            {check.suggestion && (
                                                <button
                                                    className={styles["inline-action"]}
                                                    type="button"
                                                    onClick={() => handleContrastSuggestion(check)}
                                                >
                                                    Mejorar contraste · {check.suggestion.toUpperCase()}
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>

                                <div className={styles["harmony-side"]}>
                                    <div className={styles["harmony-temperature"]}>
                                        <span>Temperatura</span>
                                        <strong>{harmony.temperature}</strong>
                                    </div>
                                    <ul className={styles["harmony-notes"]}>
                                        {harmony.notes.map((note) => <li key={note}>{note}</li>)}
                                    </ul>
                                    <div className={styles["scheme-list"]}>
                                        {harmony.suggestions.map((scheme) => (
                                            <div key={scheme.id} className={styles["scheme"]} title={scheme.description}>
                                                <span className={styles["scheme-label"]}>{scheme.label}</span>
                                                <span className={styles["scheme-colors"]} aria-hidden="true">
                                                    {scheme.colors.map((color, colorIndex) => (
                                                        <span
                                                            key={colorIndex}
                                                            className={styles["scheme-chip"]}
                                                            style={{ backgroundColor: color }}
                                                        ></span>
                                                    ))}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                    <div className={styles["correction-row"]}>
                                        <button className={styles["inline-action"]} type="button" onClick={() => handleVariantSelect(variantOptions.find((option) => option.id === "suave"))}>
                                            Suavizar saturación
                                        </button>
                                        <button className={styles["inline-action"]} type="button" onClick={() => handleShiftLightness(-8)}>
                                            Oscurecer ligeramente
                                        </button>
                                        <button className={styles["inline-action"]} type="button" onClick={() => handleShiftLightness(8)}>
                                            Aclarar ligeramente
                                        </button>
                                        <button className={styles["inline-action"]} type="button" onClick={handleRecoverHarmony}>
                                            Recuperar armonía
                                        </button>
                                        <button className={styles["inline-action"]} type="button" onClick={handleRestoreOriginal}>
                                            Restaurar combinación original
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </section>

                        <div className={styles["section-heading"]}>
                            <div>
                                <span className={styles["eyebrow"]}>Nivel B · Edición avanzada</span>
                                <h3>Inventario de colores</h3>
                                <p>
                                    Once grupos y sus escalas. Cada token indica si es automático, vinculado, manual o derivado;
                                    el editor aparece solo al seleccionarlo.
                                </p>
                            </div>
                            <button
                                className={`${styles["btn"]} ${styles["btn-ghost"]}`}
                                type="button"
                                onClick={handleResetAllColors}
                            >
                                Restablecer todos
                            </button>
                        </div>

                        {COLOR_GROUPS.map((group) => {
                            const manualCount = group.entries.filter((entry) => isManualEntry(group, entry)).length;
                            const themedCount = group.entries.filter((entry) => isThemeDrivenEntry(group, entry)).length;
                            const tag = manualCount > 0 && themedCount > 0 ? "Mixto" : manualCount > 0 ? "Manual" : "";
                            const expanded = Boolean(expandedGroups[group.id]);

                            return (
                                <div key={group.id} className={styles["color-group"]}>
                                    <button
                                        className={styles["color-group-toggle"]}
                                        type="button"
                                        aria-expanded={expanded}
                                        aria-controls={`group-${group.id}`}
                                        onClick={() => handleToggleGroup(group.id)}
                                    >
                                        <span className={styles["color-group-summary"]}>
                                            <span className={styles["color-group-title"]}>{group.label}</span>
                                            <span className={styles["color-group-sub"]}>{group.subtitle}</span>
                                            {tag && <span className={styles["color-group-tag"]}>{tag}</span>}
                                        </span>
                                        <span className={styles["group-samples"]} aria-hidden="true">
                                            {group.entries.slice(0, 5).map((entry) => (
                                                <span
                                                    key={entry.id}
                                                    className={styles["group-sample"]}
                                                    style={{ backgroundColor: resolveEntryValue(entry) }}
                                                ></span>
                                            ))}
                                            <span className={styles["group-count"]}>{group.entries.length} tokens</span>
                                            <span className={styles["chevron"]}>{expanded ? "−" : "+"}</span>
                                        </span>
                                    </button>

                                    {expanded && (
                                        <div id={`group-${group.id}`} className={styles["color-group-body"]}>
                                            <div className={styles["color-group-head"]}>
                                                <span className={styles["hint"]}>
                                                    {group.entries.length} sub-colores · {manualCount} manuales · {themedCount} vinculados al tema
                                                </span>
                                                <button
                                                    className={`${styles["btn"]} ${styles["btn-ghost"]}`}
                                                    type="button"
                                                    onClick={() => handleResetGroup(group)}
                                                    aria-label={`Restablecer ${group.label}`}
                                                    title={manualCount > 0 && themedCount > 0
                                                        ? "Recalcula los tokens de tema y restablece los manuales"
                                                        : manualCount > 0
                                                            ? "Vuelve a los valores fijos de esta sección"
                                                            : "Recalcula esta sección con el color de tema actual"}
                                                >
                                                    Restablecer {group.label}
                                                </button>
                                            </div>

                                            <div className={styles["color-entry-grid"]}>
                                                {group.entries.map((entry) => {
                                                    const value = resolveEntryValue(entry);
                                                    const status = tokenStatus(group, entry);
                                                    const isEditing = editingToken === entry.id;
                                                    const editable = !entry.deriveFrom;

                                                    return (
                                                        <div key={entry.id} className={styles["token-card"]}>
                                                            <button
                                                                className={styles["token-card-head"]}
                                                                type="button"
                                                                aria-expanded={isEditing}
                                                                onClick={() => setEditingToken(isEditing ? null : entry.id)}
                                                            >
                                                                <span
                                                                    className={styles["token-swatch"]}
                                                                    style={{ backgroundColor: value }}
                                                                    aria-hidden="true"
                                                                ></span>
                                                                <span className={styles["token-info"]}>
                                                                    <span className={styles["color-entry-label"]}>{entry.label}</span>
                                                                    <span className={styles["token-var"]}>{entry.cssVar}</span>
                                                                </span>
                                                                <span className={`${styles["status"]} ${styles[status.level]}`} title={status.note}>
                                                                    {status.label}
                                                                </span>
                                                                <span className={styles["color-entry-hex"]}>{value.toUpperCase()}</span>
                                                            </button>

                                                            {isEditing && (
                                                                <div className={styles["token-editor"]}>
                                                                    <p className={styles["status-note"]}>{status.note}</p>
                                                                    {editable ? (
                                                                        <div className={styles["editor-row"]}>
                                                                            <input
                                                                                className={styles["color-entry-preview"]}
                                                                                type="color"
                                                                                value={value}
                                                                                onChange={(event) => handleColorChange(entry, event.target.value)}
                                                                                aria-label={`Editar ${entry.label}`}
                                                                            />
                                                                            <HexColorInput
                                                                                value={value}
                                                                                onChange={(hex) => handleColorChange(entry, hex)}
                                                                                compact
                                                                            />
                                                                            <button
                                                                                className={`${styles["btn"]} ${styles["btn-ghost"]}`}
                                                                                type="button"
                                                                                onClick={() => handleResetEntry(group, entry)}
                                                                            >
                                                                                Restablecer token
                                                                            </button>
                                                                        </div>
                                                                    ) : (
                                                                        <p className={styles["status-note"]}>
                                                                            {entry.deriveFrom
                                                                                ? `Se calcula desde ${entry.deriveFrom}.`
                                                                                : "Cambia el color principal de la galería."}
                                                                        </p>
                                                                    )}
                                                                </div>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        <ThemeManager
                            themes={savedThemes}
                            selectedTheme={selectedSavedTheme}
                            pendingChanges={pendingThemeChanges}
                            variantLabel={variantLabel}
                            onSave={handleSaveTheme}
                            onUpdate={handleUpdateSelectedTheme}
                            onApply={handleApplySavedTheme}
                            onRename={handleRenameSavedTheme}
                            onDuplicate={handleDuplicateSavedTheme}
                            onDelete={handleDeleteSavedTheme}
                            onRestore={handleRestoreOriginal}
                        />

                        <p className={styles["hint"]}>Los cambios se aplican al instante.</p>
                    </div>
                )}
            </section>
            )}

            {configTab === "launcher" && (
            <section className={styles["card"]}>
                <h2>{t("config.launcher")}</h2>

                <label className={styles["switch-row"]}>
                    <span>Recordar última pestaña</span>
                    <input
                        type="checkbox"
                        checked={settings.rememberTab}
                        onChange={(event) => onSettingChange(SETTINGS_KEYS.rememberTab, event.target.checked)}
                    />
                    <span className={styles["switch"]}></span>
                </label>

                <div className={styles["setting-block"]}>
                    <label className={styles["label"]} htmlFor="startup-tab">Pestaña inicial</label>
                    <select
                        id="startup-tab"
                        className={styles["select"]}
                        value={settings.startupTab}
                        disabled={settings.rememberTab}
                        onChange={(event) => onSettingChange(SETTINGS_KEYS.startupTab, event.target.value)}
                    >
                        {TABS.map((tab) => (
                            <option key={tab} value={tab}>{t(`nav.${tab}`)}</option>
                        ))}
                    </select>
                    {settings.rememberTab && (
                        <p className={styles["hint"]}>Se usará la última pestaña visitada.</p>
                    )}
                </div>
            </section>
            )}

            {configTab === "workshop" && (
            <section className={styles["card"]}>
                <h2>{t("config.workshop")}</h2>
                <WorkshopFolders />
            </section>
            )}

            {configTab === "notificaciones" && (
            <section className={styles["card"]}>
                <h2>{t("config.notificaciones")}</h2>
                <NotificationSettings />
            </section>
            )}

            {configTab === "actualizaciones" && (
            <section className={styles["card"]}>
                <h2>{t("config.actualizaciones")}</h2>
                <UpdaterSettings />
            </section>
            )}

            {configTab === "conexion" && (
            <section className={styles["card"]}>
                <h2>{t("config.conexion")}</h2>
                <ConnectionSettings />
            </section>
            )}

            {configTab === "idiomas" && (
            <section className={styles["card"]}>
                <h2>{t("config.idiomas")}</h2>
                <LanguageSettings />
            </section>
            )}

            {configTab === "acerca" && (
            <section className={styles["card"]}>
                <h2>{t("config.acerca")}</h2>
                <div className={styles["about-grid"]}>
                    <div><span>Aplicación</span><strong>Prisma Launcher</strong></div>
                    <div><span>Versión</span><strong>0.1.0</strong></div>
                    <div><span>Stack</span><strong>Tauri v2 · React 19</strong></div>
                    <div><span>Catálogo</span><strong>Mods de GTA SA</strong></div>
                </div>
                <p className={styles["hint"]}>Hecho para Prisma Studios.</p>
            </section>
            )}

            {configTab === "dev" && founder && (
            <section className={styles["card"]}>
                <h2>{t("config.dev")}</h2>
                <p className={styles["hint"]}>
                    Opciones de cuenta y acceso reservadas a fundadores. Tu rol visible no define
                    estos privilegios.
                </p>

                {FEATURE_ROLE_COMBO_ENABLED ? (
                    <div className={styles["setting-block"]}>
                        <label className={styles["label"]} htmlFor="active-role">Rol visible</label>
                        <select
                            id="active-role"
                            className={styles["select"]}
                            value={activeRole}
                            onChange={handleRoleChange}
                        >
                            {LAUNCHER_ROLES.map((entry) => (
                                <option key={entry.value} value={entry.value}>{entry.label}</option>
                            ))}
                        </select>
                        <p className={styles["hint"]}>
                            Rol visible: {roleLabel(activeRole)} · acceso al dashboard:{" "}
                            {canOpenDashboard(activeRole) ? "autorizado" : "denegado"}.
                        </p>
                        {canOpenDashboard(activeRole) && (
                            <button
                                type="button"
                                className={styles["btn"]}
                                onClick={onOpenDashboard}
                            >
                                Abrir dashboard
                            </button>
                        )}
                    </div>
                ) : (
                    <p className={styles["hint"]}>El selector de rol está desactivado.</p>
                )}
            </section>
            )}

            {backgroundDialogOpen && (
                <CustomFileDialog
                    title="Selecciona una imagen de fondo"
                    filters={IMAGE_FILTERS}
                    onSelect={handleSelectBackground}
                    onCancel={() => setBackgroundDialogOpen(false)}
                />
            )}
        </div>
    );
}

export default Configuration;
