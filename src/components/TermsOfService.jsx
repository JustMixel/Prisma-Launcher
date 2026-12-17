import { useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import styles from "./TermsOfService.module.css";
import {
    DEFAULT_TERMS_LANGUAGE,
    TERMS_VERSION,
    getTermsDocument,
    getTermsUi,
    parseTermsDocument,
    resolveTermsLanguage
} from "../utils/terms.js";

function startWindowDrag()
{
    invoke("start_window_drag").catch(() => {});
}

// Pantalla bloqueante de términos. No se cierra por backdrop ni Escape: la
// única salida es Aceptar (sigue el arranque) o Rechazar (cierra el launcher).
function TermsOfService({ onAccept, onReject, language = DEFAULT_TERMS_LANGUAGE, busy = false, error = "" })
{
    const code = resolveTermsLanguage(language);
    const ui = getTermsUi(code);
    const blocks = useMemo(() => parseTermsDocument(getTermsDocument(code)), [code]);

    function handleDragStart(event)
    {
        if (event.button !== 0 || event.target.closest("button")) {
            return;
        }
        startWindowDrag();
    }

    return (
        <div className={styles["overlay"]}>
            <section
                className={styles["panel"]}
                role="dialog"
                aria-modal="true"
                aria-labelledby="terms-title"
            >
                <header className={styles["header"]} onMouseDown={handleDragStart}>
                    <div className={styles["heading"]}>
                        <h1 id="terms-title">{ui.title}</h1>
                        <p className={styles["version"]}>
                            {ui.versionLabel} {TERMS_VERSION}
                        </p>
                    </div>
                    <button
                        type="button"
                        className={styles["close-btn"]}
                        onClick={onReject}
                        aria-label={ui.reject}
                        title={ui.reject}
                    >
                        ✕
                    </button>
                </header>

                <div
                    className={styles["document"]}
                    tabIndex={0}
                    role="region"
                    aria-label={ui.documentLabel}
                >
                    {blocks.map((block, index) => {
                        const key = `${block.type}-${index}`;
                        if (block.type === "title") {
                            return <h2 key={key} className={styles["doc-title"]}>{block.text}</h2>;
                        }
                        if (block.type === "heading") {
                            return <h3 key={key} className={styles["doc-heading"]}>{block.text}</h3>;
                        }
                        if (block.type === "meta") {
                            return <p key={key} className={styles["doc-meta"]}>{block.text}</p>;
                        }
                        if (block.type === "bullet") {
                            return (
                                <p key={key} className={styles["doc-bullet"]}>
                                    <span aria-hidden="true">—</span>
                                    {block.text}
                                </p>
                            );
                        }
                        if (block.type === "contact") {
                            return <p key={key} className={styles["doc-contact"]}>{block.text}</p>;
                        }
                        return <p key={key} className={styles["doc-text"]}>{block.text}</p>;
                    })}
                </div>

                <footer className={styles["footer"]}>
                    <div className={styles["feedback"]}>
                        {error
                            ? <p className={styles["error"]} role="alert">{error}</p>
                            : <p className={styles["hint"]}>{ui.hint}</p>}
                    </div>
                    <div className={styles["actions"]}>
                        <button
                            type="button"
                            className={styles["reject-btn"]}
                            onClick={onReject}
                            disabled={busy}
                        >
                            {ui.reject}
                        </button>
                        <button
                            type="button"
                            className={styles["accept-btn"]}
                            onClick={onAccept}
                            disabled={busy}
                        >
                            {busy ? ui.busy : ui.accept}
                        </button>
                    </div>
                </footer>
            </section>
        </div>
    );
}

export default TermsOfService;
