import { useState } from "react";
import styles from "./ThemePreview.module.css";

function ThemePreview()
{
    const [detailed, setDetailed] = useState(true);

    return (
        <section className={styles["preview"]} aria-labelledby="theme-preview-title">
            <header className={styles["head"]}>
                <div>
                    <span className={styles["eyebrow"]}>Vista previa</span>
                    <h3 id="theme-preview-title">Así se verá el launcher</h3>
                </div>
                <button
                    className={styles["toggle"]}
                    type="button"
                    onClick={() => setDetailed((current) => !current)}
                    aria-pressed={detailed}
                >
                    {detailed ? "Vista resumida" : "Vista detallada"}
                </button>
            </header>

            <div className={`${styles["surface"]} ${detailed ? styles["detailed"] : styles["compact"]}`}>
                <div className={styles["window-bar"]}>
                    <span className={styles["window-dot"]}></span>
                    <span className={styles["window-dot"]}></span>
                    <span className={styles["window-dot"]}></span>
                    <span className={styles["window-title"]}>Prisma Launcher</span>
                </div>

                <div className={styles["body"]}>
                    <aside className={styles["rail"]} aria-label="Iconos del launcher">
                        <button className={styles["rail-btn"]} type="button" aria-label="Escritorio">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                <path d="M4 11 12 4l8 7v9H4z" />
                            </svg>
                        </button>
                        <button className={`${styles["rail-btn"]} ${styles["rail-active"]}`} type="button" aria-label="Tienda">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                <path d="M4 8h16l-1 12H5zM9 8V5a3 3 0 0 1 6 0v3" />
                            </svg>
                        </button>
                        <button className={styles["rail-btn"]} type="button" aria-label="Ajustes">
                            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                                <circle cx="12" cy="12" r="3" />
                                <path d="M12 3v3m0 12v3M3 12h3m12 0h3M6 6l2 2m8 8 2 2M18 6l-2 2M8 16l-2 2" />
                            </svg>
                        </button>
                    </aside>

                    <div className={styles["content"]}>
                        <article className={styles["card"]}>
                            <div className={styles["card-head"]}>
                                <h4>Mod destacado</h4>
                                <span className={styles["badge"]}>Instalado</span>
                            </div>
                            <p className={styles["text"]}>
                                Texto principal sobre una tarjeta real del launcher.
                            </p>
                            <p className={styles["muted"]}>
                                Texto secundario para descripciones y detalles.
                            </p>
                            <div className={styles["divider"]}></div>
                            <div className={styles["meta"]}>
                                <span className={styles["meta-accent"]}>v2.4</span>
                                <span>Actualizado hoy</span>
                            </div>
                        </article>

                        <div className={styles["panel"]}>
                            <span className={styles["panel-label"]}>Configuración rápida</span>
                            <label className={styles["field-label"]} htmlFor="preview-field">Nombre visible</label>
                            <input
                                id="preview-field"
                                className={styles["field"]}
                                type="text"
                                value="Prisma Studios"
                                readOnly
                            />
                            <div className={styles["actions"]}>
                                <button className={`${styles["btn"]} ${styles["cancel"]}`} type="button">Cancelar</button>
                                <button className={`${styles["btn"]} ${styles["confirm"]}`} type="button">Guardar</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <p className={styles["note"]}>
                La vista usa los tokens reales del launcher, incluidos manuales, tema y estados semánticos.
            </p>
        </section>
    );
}

export default ThemePreview;
