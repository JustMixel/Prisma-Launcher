import { useEffect } from "react";
import styles from "./Moderation.module.css";

// Menú contextual compartido (Store, sidebar, listas de moderación):
// backdrop que cierra al clickear fuera o con Escape.
export default function ContextMenu({ x, y, items = [], onClose }) {
    useEffect(() => {
        const onKey = (event) => {
            if (event.key === "Escape") {
                onClose?.();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    return (
        <div className={styles.menuBackdrop} onClick={onClose} onContextMenu={(event) => { event.preventDefault(); onClose?.(); }}>
            <div
                className={styles.menu}
                role="menu"
                style={{ left: Math.max(8, x), top: Math.max(8, y) }}
                onClick={(event) => event.stopPropagation()}
                onContextMenu={(event) => event.preventDefault()}
            >
                {items.map((item) => (
                    item.separator
                        ? <div key={item.key} className={styles.menuSeparator} role="separator" />
                        : (
                            <button
                                key={item.key || item.label}
                                type="button"
                                role="menuitem"
                                className={`${styles.menuItem} ${item.danger ? styles["menuItem-danger"] : ""}`}
                                disabled={item.disabled}
                                title={item.title || ""}
                                onClick={() => { onClose?.(); item.onClick?.(); }}
                            >
                                {item.label}
                            </button>
                        )
                ))}
            </div>
        </div>
    );
}
