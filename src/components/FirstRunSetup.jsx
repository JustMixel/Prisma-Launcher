import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import styles from "./FirstRunSetup.module.css";
import TermsOfService from "./TermsOfService.jsx";
import { isValidName } from "../utils/name.js";
import { SETTINGS_KEYS, readSetting } from "../utils/settings.js";
import { TERMS_VERSION, resolveTermsLanguage } from "../utils/terms.js";
import { useLanguage } from "../hooks/useLanguage.js";

function FirstRunSetup({ onComplete })
{
    const { t } = useLanguage();
    const [name, setName] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [phase, setPhase] = useState("name");
    const [termsBusy, setTermsBusy] = useState(false);
    const [termsError, setTermsError] = useState("");

    const valid = isValidName(name);

    async function handleSubmit(event)
    {
        event.preventDefault();
        if (!valid || saving) {
            return;
        }

        setSaving(true);
        setError("");
        try {
            await invoke("save_user_name", { name: name.trim() });
            // La ventana de setup nace chica para el nombre; los términos
            // necesitan alto para el documento y el pie de acciones.
            await invoke("resize_setup_window", { width: 780, height: 620 }).catch(() => {});
            setPhase("terms");
            setSaving(false);
        } catch (saveError) {
            setError(String(saveError));
            setSaving(false);
        }
    }

    async function handleAcceptTerms()
    {
        if (termsBusy) {
            return;
        }
        setTermsBusy(true);
        setTermsError("");
        try {
            await invoke("accept_terms", { version: TERMS_VERSION });
            await invoke("complete_setup");
            if (onComplete) {
                onComplete();
            }
        } catch (acceptError) {
            setTermsError(String(acceptError));
            setTermsBusy(false);
        }
    }

    async function handleRejectTerms()
    {
        try {
            await invoke("exit_app");
        } catch {
            window.close();
        }
    }

    function handleDragStart()
    {
        invoke("start_window_drag");
    }

    async function handleClose()
    {
        try {
            await invoke("exit_app");
        } catch {
            window.close();
        }
    }

    if (phase === "terms") {
        return (
            <TermsOfService
                language={resolveTermsLanguage(readSetting(SETTINGS_KEYS.termsLanguage))}
                onAccept={handleAcceptTerms}
                onReject={handleRejectTerms}
                busy={termsBusy}
                error={termsError}
            />
        );
    }

    return (
        <div className={styles["overlay"]}>
            <div className={styles["panel"]} role="dialog" aria-modal="true">
                <div className={styles["drag-bar"]} onMouseDown={handleDragStart}></div>
                <button className={styles["close-btn"]} onClick={handleClose} aria-label={t("firstrun.close")}>✕</button>

                <form className={styles["form"]} onSubmit={handleSubmit}>
                    <div className={styles["brand"]}>
                        <h1>Prisma Launcher</h1>
                    </div>

                    <input
                        className={styles["input"]}
                        type="text"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        placeholder={t("firstrun.placeholder")}
                        maxLength={40}
                        autoFocus
                    />

                    {error && <p className={styles["error"]}>{error}</p>}

                    <button className={styles["ok-btn"]} type="submit" disabled={!valid || saving}>
                        Ok
                    </button>
                </form>
            </div>
        </div>
    );
}

export default FirstRunSetup;
