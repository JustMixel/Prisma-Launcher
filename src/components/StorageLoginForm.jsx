// Login del Worker con estética PlayStation: dos cajas centradas (usuario
// arriba, clave abajo) y el botón debajo. Compartido por el gate del dashboard
// y por el panel de storage para que ambos pidan lo mismo.
import { useState } from "react";
import { loginStorage } from "../utils/fileserver/storageManager.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./StorageLoginForm.module.css";

export default function StorageLoginForm({ onLoggedIn = () => {} }) {
    const { t } = useLanguage();
    const [form, setForm] = useState({ username: "founder", password: "" });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [recovering, setRecovering] = useState(false);
    const [lost, setLost] = useState("");

    async function submit(event) {
        event.preventDefault();
        if (busy || !form.password || !form.username.trim()) return;
        setBusy(true);
        setError("");
        try {
            const user = await loginStorage({ username: form.username.trim(), password: form.password });
            setForm((previous) => ({ ...previous, password: "" }));
            onLoggedIn(user || { username: form.username.trim() });
        } catch (loginError) {
            setError(loginError.message);
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className={styles["backdrop"]}>
            <span className={styles["brand"]}>PRISMA</span>
            <span className={styles["caption"]}>Storage</span>
            {recovering ? (
                <div className={styles["recover"]}>
                    <p className={styles["recoverTitle"]}>{t("account.recoverTitle")}</p>
                    {["both", "user", "pass"].map((option) => (
                        <button
                            key={option}
                            type="button"
                            className={lost === option ? `${styles["recoverOption"]} ${styles["recoverOptionActive"]}` : styles["recoverOption"]}
                            onClick={() => setLost(option)}
                        >
                            {t(option === "both" ? "account.recoverBoth" : option === "user" ? "account.recoverUser" : "account.recoverPass")}
                        </button>
                    ))}
                    {lost && (
                        <p className={styles["recoverHint"]}>
                            {lost === "user" ? t("storage.recoverUserHint") : t("storage.recoverHint")}
                        </p>
                    )}
                    <button type="button" className={styles["recoverBack"]} onClick={() => { setRecovering(false); setLost(""); }}>
                        {t("common.back")}
                    </button>
                </div>
            ) : (
            <>
            <form className={styles["form"]} onSubmit={submit}>
                <input
                    className={styles["box"]}
                    value={form.username}
                    onChange={(event) => setForm((previous) => ({ ...previous, username: event.target.value }))}
                    placeholder={t("account.username")}
                    aria-label={t("account.username")}
                    autoComplete="username"
                />
                <input
                    className={styles["box"]}
                    type="password"
                    value={form.password}
                    onChange={(event) => setForm((previous) => ({ ...previous, password: event.target.value }))}
                    placeholder={t("account.password")}
                    aria-label={t("account.password")}
                    autoComplete="current-password"
                />
                <button className={styles["submit"]} type="submit" disabled={busy || !form.password}>
                    {busy ? t("account.connecting") : t("account.signIn")}
                </button>
            </form>
            <button type="button" className={styles["recoverToggle"]} onClick={() => setRecovering(true)}>
                {t("account.forgotData")}
            </button>
            </>
            )}
            {error && <p className={styles["error"]}>{error}</p>}
        </div>
    );
}
