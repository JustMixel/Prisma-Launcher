import { useState } from "react";
import { MAX_SAVED_THEMES } from "../utils/themeLibrary.js";
import styles from "./ThemeManager.module.css";

function ThemeManager({
    themes,
    selectedTheme,
    pendingChanges,
    variantLabel,
    onSave,
    onUpdate,
    onApply,
    onRename,
    onDuplicate,
    onDelete,
    onRestore
})
{
    const [saveName, setSaveName] = useState("");
    const [renamingId, setRenamingId] = useState(null);
    const [renameDraft, setRenameDraft] = useState("");
    const [deleteId, setDeleteId] = useState(null);

    function handleSave()
    {
        if (onSave(saveName.trim())) {
            setSaveName("");
        }
    }

    function handleRename(theme)
    {
        if (!renameDraft.trim()) {
            return;
        }
        onRename(theme.id, renameDraft.trim());
        setRenamingId(null);
        setRenameDraft("");
    }

    return (
        <section className={styles["manager"]} aria-labelledby="theme-manager-title">
            <header className={styles["head"]}>
                <div>
                    <span className={styles["eyebrow"]}>Biblioteca</span>
                    <h3 id="theme-manager-title">Mis temas guardados</h3>
                </div>
                <div className={styles["head-meta"]}>
                    <span>{themes.length}/{MAX_SAVED_THEMES}</span>
                    {selectedTheme && (
                        <span className={pendingChanges ? styles["pending"] : styles["synced"]}>
                            {pendingChanges ? "Cambios sin guardar" : "Sin cambios"}
                        </span>
                    )}
                </div>
            </header>

            <div className={styles["save-row"]}>
                <input
                    className={styles["name-input"]}
                    type="text"
                    value={saveName}
                    maxLength={40}
                    placeholder="Nombre del nuevo tema"
                    aria-label="Nombre del tema a guardar"
                    onChange={(event) => setSaveName(event.target.value)}
                />
                <button
                    className={styles["action"]}
                    type="button"
                    disabled={themes.length >= MAX_SAVED_THEMES}
                    onClick={handleSave}
                >
                    Guardar tema actual
                </button>
                {selectedTheme && (
                    <button
                        className={`${styles["action"]} ${styles["secondary"]}`}
                        type="button"
                        onClick={() => onUpdate(selectedTheme.id)}
                    >
                        Actualizar seleccionado
                    </button>
                )}
            </div>

            <p className={styles["hint"]}>
                Los presets integrados no se sobrescriben. Guardar siempre crea una copia nueva;
                actualizar solo afecta al tema seleccionado. Variante actual: {variantLabel}.
            </p>

            {themes.length === 0 ? (
                <p className={styles["empty"]}>
                    Aún no hay temas guardados. Ajusta el color principal y guárdalo aquí.
                </p>
            ) : (
                <ul className={styles["list"]}>
                    {themes.map((theme) => {
                        const isSelected = selectedTheme?.id === theme.id;
                        const isRenaming = renamingId === theme.id;
                        const isDeleting = deleteId === theme.id;

                        return (
                            <li
                                key={theme.id}
                                className={`${styles["item"]} ${isSelected ? styles["selected"] : ""}`}
                            >
                                <span
                                    className={styles["swatch"]}
                                    style={{ backgroundColor: theme.themeColor }}
                                    aria-hidden="true"
                                ></span>

                                <div className={styles["info"]}>
                                    {isRenaming ? (
                                        <div className={styles["rename-row"]}>
                                            <input
                                                className={styles["name-input"]}
                                                type="text"
                                                value={renameDraft}
                                                maxLength={40}
                                                aria-label={`Renombrar ${theme.name}`}
                                                onChange={(event) => setRenameDraft(event.target.value)}
                                            />
                                            <button className={styles["action"]} type="button" onClick={() => handleRename(theme)}>Guardar</button>
                                            <button
                                                className={`${styles["action"]} ${styles["secondary"]}`}
                                                type="button"
                                                onClick={() => setRenamingId(null)}
                                            >
                                                Cancelar
                                            </button>
                                        </div>
                                    ) : (
                                        <>
                                            <span className={styles["name"]}>
                                                {theme.name}
                                                {isSelected && <span className={styles["selected-tag"]}>Seleccionado</span>}
                                            </span>
                                            <span className={styles["detail"]}>
                                                {theme.themeColor.toUpperCase()} · {theme.variant === "original" ? "Original" : theme.variant}
                                            </span>
                                        </>
                                    )}

                                    {isDeleting && (
                                        <div className={styles["delete-row"]}>
                                            <span>¿Eliminar este tema?</span>
                                            <button
                                                className={`${styles["action"]} ${styles["danger"]}`}
                                                type="button"
                                                onClick={() => {
                                                    onDelete(theme.id);
                                                    setDeleteId(null);
                                                }}
                                            >
                                                Eliminar
                                            </button>
                                            <button
                                                className={`${styles["action"]} ${styles["secondary"]}`}
                                                type="button"
                                                onClick={() => setDeleteId(null)}
                                            >
                                                Cancelar
                                            </button>
                                        </div>
                                    )}
                                </div>

                                <div className={styles["buttons"]}>
                                    <button className={styles["action"]} type="button" onClick={() => onApply(theme)}>Aplicar</button>
                                    <button
                                        className={`${styles["action"]} ${styles["secondary"]}`}
                                        type="button"
                                        onClick={() => {
                                            setRenamingId(theme.id);
                                            setRenameDraft(theme.name);
                                            setDeleteId(null);
                                        }}
                                    >
                                        Renombrar
                                    </button>
                                    <button
                                        className={`${styles["action"]} ${styles["secondary"]}`}
                                        type="button"
                                        onClick={() => onDuplicate(theme.id)}
                                    >
                                        Duplicar
                                    </button>
                                    <button
                                        className={`${styles["action"]} ${styles["secondary"]}`}
                                        type="button"
                                        onClick={() => {
                                            setDeleteId(theme.id);
                                            setRenamingId(null);
                                        }}
                                    >
                                        Eliminar
                                    </button>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            <button className={`${styles["action"]} ${styles["secondary"]}`} type="button" onClick={onRestore}>
                Restaurar tema original
            </button>
        </section>
    );
}

export default ThemeManager;
