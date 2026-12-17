import { useNotifications } from "../context/NotificationsContext.jsx";
import styles from "./Toasts.module.css";

const TYPE_ICONS = {
    info: (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5" />
            <circle cx="12" cy="8" r="0.5" fill="currentColor" />
        </svg>
    ),
    success: (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 12.5 9.5 18 20 6.5" />
        </svg>
    ),
    warning: (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3 2.5 20h19L12 3Z" />
            <path d="M12 9.5V14" />
            <circle cx="12" cy="17" r="0.5" fill="currentColor" />
        </svg>
    ),
    error: (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
            <path d="M5 5l14 14M19 5 5 19" />
        </svg>
    ),
    progress: (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" />
        </svg>
    )
};

function ToastCard({ toast, leaving = false, interactive = true, onDismiss, onAction }) {
    const percent = toast.progress === null ? null : Math.round(toast.progress);
    return (
        <div
            className={`${styles["toast"]} ${styles[`toast-${toast.type}`]} ${leaving ? styles["toast-leaving"] : ""}`}
            role={toast.type === "error" ? "alert" : "status"}
        >
            <span className={styles["toast-icon"]}>{TYPE_ICONS[toast.type] || TYPE_ICONS.info}</span>
            <div className={styles["toast-body"]}>
                <p className={styles["toast-title"]}>{toast.title}</p>
                {toast.description && <p className={styles["toast-desc"]}>{toast.description}</p>}
                {percent !== null && (
                    <div className={styles["toast-progress"]}>
                        <div
                            className={styles["toast-progress-bar"]}
                            style={{ width: `${percent}%` }}
                            role="progressbar"
                            aria-valuenow={percent}
                            aria-valuemin={0}
                            aria-valuemax={100}
                        />
                        <span className={styles["toast-progress-label"]}>{percent}%</span>
                    </div>
                )}
                {interactive && toast.actionLabel && (
                    <button type="button" className={styles["toast-action"]} onClick={() => onAction?.(toast.id)}>
                        {toast.actionLabel}
                    </button>
                )}
            </div>
            {interactive && (
                <button
                    type="button"
                    className={styles["toast-close"]}
                    onClick={() => onDismiss?.(toast.id)}
                    aria-label="Descartar notificación"
                >
                    ✕
                </button>
            )}
        </div>
    );
}

function Toasts({ items = null, interactive = true }) {
    const { settings, toasts, leavingIds, dismiss, runAction } = useNotifications();
    const visible = items || toasts;
    if (visible.length === 0) {
        return null;
    }

    const position = items ? "top-right" : settings.position;
    const animated = items ? true : settings.animations;

    return (
        <div
            className={`${styles["stack"]} ${styles[`stack-${position}`]} ${animated ? "" : styles["stack-static"]}`}
            aria-live="polite"
        >
            {visible.map((toast) => (
                <ToastCard
                    key={toast.id}
                    toast={toast}
                    leaving={animated && leavingIds.has(toast.id)}
                    interactive={interactive}
                    onDismiss={dismiss}
                    onAction={runAction}
                />
            ))}
        </div>
    );
}

export { ToastCard };
export default Toasts;
