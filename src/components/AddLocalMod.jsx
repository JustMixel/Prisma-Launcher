import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { generateModPlaceholderDataUrl } from "../utils/modPlaceholder.js";
import CustomFileDialog, { IMAGE_FILTERS } from "./CustomFileDialog.jsx";
import { boundedImageDataUrl } from "../utils/imageResize.js";
import styles from "./AddLocalMod.module.css";

const CATEGORIES = ["Total Conversion", "Vehículos", "Mapas", "Armas", "Scripts", "Texturas", "Sonidos", "Otro"];

export { CATEGORIES };

const IMAGE_SLOTS = [
    { key: "cover", label: "Portada (URL o archivo local)" },
    { key: "hoverImage", label: "Imagen de hover (URL o archivo local, opcional)" },
    { key: "background", label: "Fondo de la vista de juego (URL o archivo local, opcional)" }
];

function AddLocalMod({ onBack, onSave })
{
    const [dialogOpen, setDialogOpen] = useState(false);
    const [imageSlot, setImageSlot] = useState(null);
    const [images, setImages] = useState({ cover: "", hoverImage: "", background: "" });
    const [imagePaths, setImagePaths] = useState({ cover: "", hoverImage: "", background: "" });
    const [form, setForm] = useState({
        name: "",
        description: "",
        category: "Total Conversion",
        cover: "",
        creator: "",
        executablePath: "",
        version: "",
        accentcolor: "#d9cd00",
        hoverImage: "",
        background: "",
        tags: ""
    });

    function handleChange(event)
    {
        const { name, value } = event.target;
        setForm((previous) => ({ ...previous, [name]: value }));
    }

    function handleSelectExecutable()
    {
        setDialogOpen(true);
    }

    async function handleSelectImage(path)
    {
        const slot = imageSlot;
        try {
            const dataUrl = await invoke("read_file_as_data_url", { path });
            const bounded = await boundedImageDataUrl(dataUrl);
            if (slot) {
                setImages((previous) => ({ ...previous, [slot]: bounded }));
                setImagePaths((previous) => ({ ...previous, [slot]: path }));
            }
        } catch (error) {
            console.error("No se pudo cargar la imagen:", error);
        } finally {
            setImageSlot(null);
        }
    }

    function handleClearImage(slot)
    {
        setImages((previous) => ({ ...previous, [slot]: "" }));
        setImagePaths((previous) => ({ ...previous, [slot]: "" }));
        setForm((previous) => ({ ...previous, [slot]: "" }));
    }

    function handleSubmit(event)
    {
        event.preventDefault();
        if (!form.executablePath) {
            return;
        }
        // Sin assets del usuario: placeholder generado por código (nombre del mod
        // y su color de acento), para que ModPlayView se vea completa.
        const fallbackArt = generateModPlaceholderDataUrl({ name: form.name, accent: form.accentcolor || "#d9cd00" });
        onSave({
            id: `local-${Date.now()}`,
            name: form.name,
            description: form.description,
            category: form.category,
            cover: images.cover || form.cover.trim() || fallbackArt,
            hoverImage: images.hoverImage || form.hoverImage.trim() || fallbackArt,
            background: images.background || form.background.trim() || fallbackArt,
            publisher: form.creator.trim() || null,
            producer: form.creator.trim() || null,
            executablePath: form.executablePath.trim() || null,
            version: form.version.trim() || "1.0.0",
            accentcolor: form.accentcolor || "#d9cd00",
            shadowColor: form.accentcolor || "#d9cd00",
            downloads: 0,
            rating: 0,
            tags: form.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
            source: "local",
            installedAt: new Date().toISOString()
        });
    }

    return (
        <div className={styles["add-local"]}>
            <button className={styles["back-btn"]} onClick={onBack} aria-label="Volver">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M19 12H5" />
                    <path d="M12 19l-7-7 7-7" />
                </svg>
            </button>

            <div className={styles["form-panel"]}>
                <h1 className={styles["title"]}>AGREGAR MOD LOCAL</h1>
                <p className={styles["subtitle"]}>Registra un mod que ya tienes en tu computadora.</p>

                <form onSubmit={handleSubmit} className={styles["form"]}>
                    <div className={styles["preview-row"]}>
                        <div className={styles["preview-frame"]}>
                            <img src={images.cover || form.cover.trim() || generateModPlaceholderDataUrl({ name: form.name, accent: form.accentcolor || "#d9cd00" })} alt="Vista previa" onError={(event) => { event.currentTarget.src = generateModPlaceholderDataUrl({ name: "Sin nombre" }); }} />
                        </div>
                        <div className={styles["preview-info"]}>
                            <p className={styles["preview-name"]}>{form.name || "Nombre del mod"}</p>
                            <p className={styles["preview-creator"]}>{form.creator || "Desarrollador"}</p>
                        </div>
                    </div>

                    <label className={styles["label"]}>
                        Nombre del mod
                        <input className={styles["input"]} type="text" name="name" value={form.name} onChange={handleChange} required />
                    </label>

                    <label className={styles["label"]}>
                        Descripción
                        <textarea className={styles["textarea"]} name="description" value={form.description} onChange={handleChange} required />
                    </label>

                    <label className={styles["label"]}>
                        Categoría
                        <select className={styles["input"]} name="category" value={form.category} onChange={handleChange}>
                            {CATEGORIES.map((category) => (
                                <option key={category} value={category}>{category}</option>
                            ))}
                        </select>
                    </label>

                    {IMAGE_SLOTS.map((slot) => (
                        <div className={styles["label"]} key={slot.key}>
                            {slot.label}
                            <div className={styles["cover-row"]}>
                                <input
                                    className={styles["input"]}
                                    type="url"
                                    name={slot.key}
                                    value={slot.key === "cover" ? form.cover : form[slot.key]}
                                    onChange={handleChange}
                                    placeholder="https://..."
                                />
                                <button type="button" className={styles["cover-btn"]} onClick={() => setImageSlot(slot.key)}>
                                    Examinar
                                </button>
                                {imagePaths[slot.key] && (
                                    <button type="button" className={styles["cover-clear"]} onClick={() => handleClearImage(slot.key)} title="Quitar imagen local">
                                        ✕
                                    </button>
                                )}
                            </div>
                            {imagePaths[slot.key] && <p className={styles["cover-path"]}>{imagePaths[slot.key]}</p>}
                        </div>
                    ))}

                    <label className={styles["label"]}>
                        Grupo de desarrollo o Productor
                        <input className={styles["input"]} type="text" name="creator" value={form.creator} onChange={handleChange} />
                    </label>

                    <div className={styles["form-row"]}>
                        <label className={styles["label"]}>
                            Versión
                            <input className={styles["input"]} type="text" name="version" value={form.version} onChange={handleChange} placeholder="1.0.0" />
                        </label>

                        <label className={styles["label"]}>
                            Color de acento
                            <input className={styles["input"]} type="color" name="accentcolor" value={form.accentcolor} onChange={handleChange} />
                        </label>
                    </div>

                    <div className={styles["label"]}>
                        Ruta del ejecutable del mod
                        <div className={styles["file-row"]}>
                            <input
                                className={styles["input"]}
                                type="text"
                                value={form.executablePath}
                                placeholder="Selecciona el archivo..."
                                readOnly
                            />
                            <button
                                type="button"
                                className={styles["browse-btn"]}
                                onClick={handleSelectExecutable}
                            >
                                Explorar
                            </button>
                        </div>
                    </div>

                    <label className={styles["label"]}>
                        Tags (separados por coma)
                        <input className={styles["input"]} type="text" name="tags" value={form.tags} onChange={handleChange} placeholder="GTA SA, Total Conversion" />
                    </label>

                    <div className={styles["actions"]}>
                        <button type="button" className={styles["cancel-btn"]} onClick={onBack}>Cancelar</button>
                        <button type="submit" className={styles["submit-btn"]}>Agregar a la biblioteca</button>
                    </div>
                </form>
            </div>

            {dialogOpen && (
                <CustomFileDialog
                    title="Selecciona el ejecutable del mod"
                    onSelect={(path) => {
                        setForm((previous) => ({ ...previous, executablePath: path }));
                        setDialogOpen(false);
                    }}
                    onCancel={() => setDialogOpen(false)}
                />
            )}

            {imageSlot && (
                <CustomFileDialog
                    title="Selecciona la imagen"
                    filters={IMAGE_FILTERS}
                    onSelect={handleSelectImage}
                    onCancel={() => setImageSlot(null)}
                />
            )}
        </div>
    );
}

export default AddLocalMod
