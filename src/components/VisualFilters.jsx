import { useEffect, useMemo, useState } from "react";
import { SETTINGS_KEYS } from "../utils/settings.js";
import {
    FILTER_PARAM_LIMITS,
    FILTER_PRESETS,
    FILTER_TARGETS,
    createFilter,
    filterCssValue,
    parseFilterList,
    serializeFilters
} from "../utils/visualFilters.js";
import styles from "./VisualFilters.module.css";

const SLIDERS = [
    { key: "blur", label: "Desenfoque", step: 0.5, unit: "px" },
    { key: "brightness", label: "Brillo", step: 0.05, unit: "" },
    { key: "contrast", label: "Contraste", step: 0.05, unit: "" },
    { key: "saturate", label: "Saturación", step: 0.05, unit: "" },
    { key: "grayscale", label: "Escala de grises", step: 0.05, unit: "" },
    { key: "sepia", label: "Sepia", step: 0.05, unit: "" },
    { key: "hueRotate", label: "Rotación de tono", step: 1, unit: "°" }
];

function VisualFilters({ settings, onSettingChange })
{
    const filters = useMemo(() => parseFilterList(settings.customFilters), [settings.customFilters]);
    const activeId = settings.activeFilterId || "";
    const [selectedId, setSelectedId] = useState(activeId || filters[0]?.id || "");
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [importText, setImportText] = useState("");
    const [showImport, setShowImport] = useState(false);

    useEffect(() => {
        if (selectedId && filters.some((filter) => filter.id === selectedId)) {
            return;
        }
        setSelectedId(filters[0]?.id || "");
    }, [filters, selectedId]);

    const selected = filters.find((filter) => filter.id === selectedId) || null;

    function persist(nextList, nextActive = activeId, nextSelected = selectedId)
    {
        onSettingChange(SETTINGS_KEYS.customFilters, serializeFilters(nextList));
        onSettingChange(SETTINGS_KEYS.activeFilterId, nextActive);
        if (nextSelected !== selectedId) {
            setSelectedId(nextSelected);
        }
    }

    function handleAddPreset(preset)
    {
        const filter = createFilter({ ...preset, id: `${preset.id}-${Date.now()}` });
        const next = [...filters, filter];
        persist(next, filter.id, filter.id);
        setNotice(`Filtro «${filter.name}» añadido.`);
    }

    function handleCreateBlank()
    {
        const filter = createFilter({
            id: `custom-${Date.now()}`,
            name: "Filtro nuevo",
            params: {},
            overlay: "none",
            targets: ["mainscreen"]
        });
        const next = [...filters, filter];
        persist(next, filter.id, filter.id);
        setNotice("Filtro creado. Ajusta sus parámetros.");
    }

    function handleDuplicate()
    {
        if (!selected) {
            return;
        }
        const copy = createFilter({ ...selected, id: `${selected.id}-copy-${Date.now()}`, name: `${selected.name} copia` });
        const next = [...filters, copy];
        persist(next, copy.id, copy.id);
    }

    function handleDelete(id)
    {
        const next = filters.filter((filter) => filter.id !== id);
        const nextActive = activeId === id ? "" : activeId;
        persist(next, nextActive, next[0]?.id || "");
    }

    function handleApply(id)
    {
        onSettingChange(SETTINGS_KEYS.activeFilterId, activeId === id ? "" : id);
        setNotice(activeId === id ? "Filtro desactivado." : "Filtro aplicado.");
    }

    function updateSelected(patch)
    {
        if (!selected) {
            return;
        }
        const next = filters.map((filter) => (
            filter.id === selected.id ? createFilter({ ...filter, ...patch, id: filter.id }, filter.id) : filter
        ));
        persist(next);
    }

    function updateParam(key, value)
    {
        if (!selected) {
            return;
        }
        updateSelected({ params: { ...selected.params, [key]: Number(value) } });
    }

    function toggleTarget(key)
    {
        if (!selected) {
            return;
        }
        const has = selected.targets.includes(key);
        const targets = has ? selected.targets.filter((entry) => entry !== key) : [...selected.targets, key];
        if (targets.length === 0) {
            return;
        }
        updateSelected({ targets });
    }

    function handleImport()
    {
        setError("");
        setNotice("");
        let parsed;
        try {
            parsed = JSON.parse(importText);
        } catch {
            setError("El texto no es JSON válido.");
            return;
        }
        if (!parsed || typeof parsed !== "object") {
            setError("El filtro importado no tiene el formato esperado.");
            return;
        }
        const filter = createFilter(parsed, `imported-${Date.now()}`);
        const next = [...filters, filter];
        persist(next, filter.id, filter.id);
        setImportText("");
        setShowImport(false);
        setNotice(`Filtro «${filter.name}» importado.`);
    }

    return (
        <div className={styles["filters"]}>
            <div className={styles["toolbar"]}>
                <button className={styles["btn"]} type="button" onClick={handleCreateBlank}>Crear filtro</button>
                <button className={styles["btn"]} type="button" onClick={() => setShowImport((value) => !value)}>Importar JSON</button>
                {activeId && (
                    <button className={styles["btn-ghost"]} type="button" onClick={() => onSettingChange(SETTINGS_KEYS.activeFilterId, "")}>
                        Desactivar filtros
                    </button>
                )}
            </div>

            {showImport && (
                <div className={styles["import"]}>
                    <textarea
                        className={styles["textarea"]}
                        value={importText}
                        onChange={(event) => setImportText(event.target.value)}
                        placeholder='{"name":"Mi filtro","params":{"contrast":1.2},"overlay":"vignette","targets":["mainscreen"]}'
                    />
                    <p className={styles["hint"]}>
                        Sólo se aceptan parámetros numéricos y destinos conocidos. No se ejecuta código.
                    </p>
                    <button className={styles["btn"]} type="button" onClick={handleImport}>Importar</button>
                </div>
            )}

            <div className={styles["presets"]}>
                <span className={styles["label"]}>Presets</span>
                <div className={styles["preset-row"]}>
                    {FILTER_PRESETS.map((preset) => (
                        <button key={preset.id} className={styles["preset"]} type="button" onClick={() => handleAddPreset(preset)}>
                            + {preset.name}
                        </button>
                    ))}
                </div>
            </div>

            <div className={styles["layout"]}>
                <ul className={styles["list"]}>
                    {filters.length === 0 ? (
                        <li className={styles["empty"]}>No hay filtros guardados.</li>
                    ) : filters.map((filter) => {
                        const isActive = filter.id === activeId;
                        return (
                            <li key={filter.id}>
                                <button
                                    type="button"
                                    className={`${styles["row"]} ${filter.id === selectedId ? styles["row-selected"] : ""} ${isActive ? styles["row-active"] : ""}`}
                                    onClick={() => setSelectedId(filter.id)}
                                >
                                    <span className={styles["row-name"]}>{filter.name}</span>
                                    {isActive && <span className={styles["badge"]}>Activo</span>}
                                </button>
                                <div className={styles["row-actions"]}>
                                    <button className={styles["mini"]} type="button" onClick={() => handleApply(filter.id)}>
                                        {isActive ? "Quitar" : "Usar"}
                                    </button>
                                    <button className={styles["mini-danger"]} type="button" onClick={() => handleDelete(filter.id)}>
                                        Eliminar
                                    </button>
                                </div>
                            </li>
                        );
                    })}
                </ul>

                <div className={styles["editor"]}>
                    {!selected ? (
                        <p className={styles["hint"]}>Selecciona o crea un filtro para editarlo.</p>
                    ) : (
                        <>
                            <label className={styles["field"]}>
                                <span className={styles["label"]}>Nombre</span>
                                <input
                                    className={styles["input"]}
                                    type="text"
                                    value={selected.name}
                                    maxLength={40}
                                    onChange={(event) => updateSelected({ name: event.target.value })}
                                />
                            </label>

                            <div className={styles["sliders"]}>
                                {SLIDERS.map((slider) => {
                                    const [min, max] = FILTER_PARAM_LIMITS[slider.key];
                                    const value = selected.params[slider.key];
                                    return (
                                        <label key={slider.key} className={styles["slider"]}>
                                            <span className={styles["slider-head"]}>
                                                <span>{slider.label}</span>
                                                <strong>{value}{slider.unit}</strong>
                                            </span>
                                            <input
                                                type="range"
                                                min={min}
                                                max={max}
                                                step={slider.step}
                                                value={value}
                                                onChange={(event) => updateParam(slider.key, event.target.value)}
                                            />
                                        </label>
                                    );
                                })}
                            </div>

                            <label className={styles["field"]}>
                                <span className={styles["label"]}>Overlay</span>
                                <select
                                    className={styles["input"]}
                                    value={selected.overlay}
                                    onChange={(event) => updateSelected({ overlay: event.target.value })}
                                >
                                    <option value="none">Ninguno</option>
                                    <option value="vignette">Vignette</option>
                                    <option value="scanlines">Scanlines</option>
                                </select>
                            </label>

                            <div className={styles["field"]}>
                                <span className={styles["label"]}>Afecta a</span>
                                <div className={styles["targets"]}>
                                    {FILTER_TARGETS.map((target) => (
                                        <label key={target.key} className={styles["target"]}>
                                            <input
                                                type="checkbox"
                                                checked={selected.targets.includes(target.key)}
                                                onChange={() => toggleTarget(target.key)}
                                            />
                                            {target.label}
                                        </label>
                                    ))}
                                </div>
                            </div>

                            <div className={styles["preview"]} style={{ filter: filterCssValue(selected.params) || undefined }}>
                                <span>Vista previa del filtro</span>
                            </div>

                            <div className={styles["editor-actions"]}>
                                <button className={styles["btn"]} type="button" onClick={() => handleApply(selected.id)}>
                                    {activeId === selected.id ? "Quitar filtro" : "Aplicar filtro"}
                                </button>
                                <button className={styles["btn-ghost"]} type="button" onClick={handleDuplicate}>Duplicar</button>
                            </div>
                        </>
                    )}
                </div>
            </div>

            {error && <p className={styles["error"]} role="alert">{error}</p>}
            {notice && <p className={styles["notice"]} role="status">{notice}</p>}
        </div>
    );
}

export default VisualFilters;
