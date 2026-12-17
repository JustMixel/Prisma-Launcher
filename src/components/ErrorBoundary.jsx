import { Component } from "react";
import { normalizeLanguage, translate } from "../utils/i18n.js";
import { readSetting, SETTINGS_KEYS } from "../utils/settings.js";
import styles from "./ErrorBoundary.module.css";

function strings() {
    const language = normalizeLanguage(readSetting(SETTINGS_KEYS.language));
    return {
        title: translate(language, "error.title"),
        text: translate(language, "error.text"),
        backHome: translate(language, "error.backHome")
    };
}

// Frontera de errores global: un throw en cualquier vista ya no desmonta
// toda la app en pantalla blanca; muestra recuperación y permite volver.
export default class ErrorBoundary extends Component {
    state = { error: null };

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error, info) {
        console.error("Error de vista:", error, info?.componentStack || "");
        // Estrategia de errores (§12): el crash queda en el equipo
        // (localStorage, últimas 20) para poder diagnosticarlo y
        // adjuntarlo a un reporte; sin telemetría externa por ahora.
        try {
            const key = "prisma-crash-log";
            const previous = JSON.parse(localStorage.getItem(key) || "[]");
            const entries = Array.isArray(previous) ? previous : [];
            entries.unshift({
                at: new Date().toISOString(),
                message: String(error?.message || error).slice(0, 300),
                stack: String(info?.componentStack || "").slice(0, 800)
            });
            localStorage.setItem(key, JSON.stringify(entries.slice(0, 20)));
        } catch {
            // almacenamiento no disponible
        }
    }

    handleReset = () => {
        this.setState({ error: null });
        this.props.onReset?.();
    };

    render() {
        if (!this.state.error) {
            return this.props.children;
        }
        const ui = strings();
        return (
            <div className={styles.fallback} role="alert">
                <h2 className={styles.title}>{ui.title}</h2>
                <p className={styles.text}>
                    {ui.text}
                </p>
                <button type="button" className={styles.button} onClick={this.handleReset}>
                    {ui.backHome}
                </button>
            </div>
        );
    }
}
