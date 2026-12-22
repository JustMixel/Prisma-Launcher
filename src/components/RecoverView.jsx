// Vista especial de recuperación: se abre con el enlace del correo
// (prisma://recover?mode=...&token=...) y sólo permite cambiar lo que el
// usuario declaró perdido: usuario, clave o ambos.
import { useState } from "react";
import { useLanguage } from "../hooks/useLanguage.js";
import { CREATOR_API, fetchJson, jsonOptions, mapApiError } from "../utils/creatorApi.js";
import styles from "./RecoverView.module.css";

export default function RecoverView({ link, onClose }) {
    const { t } = useLanguage();
    const [form, setForm] = useState({ username: "", password: "", confirm: "" });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [done, setDone] = useState(false);
    const wantsUser = link.mode === "both" || link.mode === "user";
    const wantsPass = link.mode === "both" || link.mode === "pass";
    // En el Worker no hay usuario público ni endpoint: el campo dice «usuario»
    // y la vista explica la rotación del Founder en lugar de un submit falso.
    const worker = link.scope === "worker";

    async function submit(event) {
        event.preventDefault();
        if (busy) return;
        if (wantsUser && !form.username.trim()) {
            setError(t("recover.needUser"));
            return;
        }
        if (wantsPass && !form.password) {
            setError(t("recover.needPassword"));
            return;
        }
        if (wantsPass && form.password !== form.confirm) {
            setError(t("account.passwordMismatch"));
            return;
        }
        setBusy(true);
        setError("");
        try {
            await fetchJson(`${CREATOR_API}/auth/recover-credentials`, jsonOptions("POST", {
                token: link.token,
                ...(wantsUser ? { username: form.username.trim() } : {}),
                ...(wantsPass ? { password: form.password } : {})
            }));
            setDone(true);
        } catch (recoverError) {
            setError(mapApiError(recoverError));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className={styles["overlay"]}>
            <form className={styles["panel"]} onSubmit={submit}>
                <span className={styles["brand"]}>PRISMA CREATOR NETWORK</span>
                <h1 className={styles["title"]}>{t("recover.title")}</h1>
                {done ? (
                    <>
                        <p className={styles["success"]}>{t("recover.success")}</p>
                        <button type="button" className={styles["submit"]} onClick={onClose}>
                            {t("recover.close")}
                        </button>
                    </>
                ) : (
                    <>
                        <p className={styles["hint"]}>
                            {link.mode === "both"
                                ? t("recover.hintBoth")
                                : link.mode === "user"
                                    ? t("recover.hintUser")
                                    : t("recover.hintPass")}
                        </p>
                        {wantsUser && (
                            <label className={styles["label"]}>
                                {t("recover.newUser")}
                                <input
                                    className={styles["input"]}
                                    value={form.username}
                                    onChange={(event) => setForm((previous) => ({ ...previous, username: event.target.value }))}
                                    placeholder={worker ? t("account.username") : "@tag"}
                                    autoComplete="username"
                                />
                            </label>
                        )}
                        {wantsPass && (
                            <>
                                <label className={styles["label"]}>
                                    {t("account.newPassword")}
                                    <input
                                        className={styles["input"]}
                                        type="password"
                                        value={form.password}
                                        onChange={(event) => setForm((previous) => ({ ...previous, password: event.target.value }))}
                                        autoComplete="new-password"
                                    />
                                </label>
                                <label className={styles["label"]}>
                                    {t("account.confirmPassword")}
                                    <input
                                        className={styles["input"]}
                                        type="password"
                                        value={form.confirm}
                                        onChange={(event) => setForm((previous) => ({ ...previous, confirm: event.target.value }))}
                                        autoComplete="new-password"
                                    />
                                </label>
                            </>
                        )}
                        {error && <p className={styles["error"]}>{error}</p>}
                        {worker ? (
                            <p className={styles["hint"]}>{t("storage.recoverHint")}</p>
                        ) : (
                            <button type="submit" className={styles["submit"]} disabled={busy}>
                                {busy ? t("account.connecting") : t("recover.submit")}
                            </button>
                        )}
                        <button type="button" className={styles["cancel"]} onClick={onClose}>
                            {t("common.cancel")}
                        </button>
                    </>
                )}
            </form>
        </div>
    );
}
