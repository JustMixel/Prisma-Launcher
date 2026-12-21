// Gate de sesión del Worker para los módulos de storage.
// Sin sesión válida muestra el login y NO monta los hijos: sus efectos no
// corren, así que no aparecen errores 401 de /api/storage/capacity ni de
// /api/admin/provision/status. Al vencer la sesión (evento del cliente HTTP)
// vuelve al login sola.
import { useEffect, useState } from "react";
import {
    getStorageToken,
    loginStorage,
    storageSession
} from "../utils/fileserver/storageManager.js";
import { useLanguage } from "../hooks/useLanguage.js";
import styles from "./PrismaDashboard.module.css";

export default function StorageSessionGate({ children }) {
    const { t } = useLanguage();
    const [user, setUser] = useState(null);
    const [checking, setChecking] = useState(() => Boolean(getStorageToken()));
    const [form, setForm] = useState({ username: "founder", password: "" });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    // Un 401 en cualquier llamada descarta el token y avisa: se vuelve al login.
    useEffect(() => {
        const onExpired = () => setUser(null);
        window.addEventListener("prisma-storage-session-expired", onExpired);
        return () => window.removeEventListener("prisma-storage-session-expired", onExpired);
    }, []);

    // Con token guardado se valida contra el Worker antes de montar los hijos.
    useEffect(() => {
        if (!getStorageToken()) {
            setChecking(false);
            return undefined;
        }
        let cancelled = false;
        storageSession()
            .then((data) => { if (!cancelled) setUser(data?.user || data || null); })
            .catch(() => { if (!cancelled) setUser(null); })
            .finally(() => { if (!cancelled) setChecking(false); });
        return () => { cancelled = true; };
    }, []);

    async function submit(event) {
        event.preventDefault();
        if (busy || !form.password || !form.username.trim()) return;
        setBusy(true);
        setError("");
        try {
            const logged = await loginStorage({ username: form.username.trim(), password: form.password });
            setUser(logged || { username: form.username.trim() });
            setForm((previous) => ({ ...previous, password: "" }));
        } catch (loginError) {
            setError(loginError.message);
        } finally {
            setBusy(false);
        }
    }

    // Mientras se valida el token guardado no se muestra ni login ni módulo.
    if (checking) return null;
    if (user && getStorageToken()) return children;

    return (
        <div className={styles["section"]}>
            <h3 className={styles["sectionTitle"]}>{t("storage.title")}</h3>
            <p className={styles["hint"]}>{t("storage.hint")}</p>
            <form onSubmit={submit}>
                <div className={styles["buttonRow"]}>
                    <label className={styles["field"]}>
                        {t("account.username")}
                        <input
                            className={styles["input"]}
                            value={form.username}
                            onChange={(event) => setForm((previous) => ({ ...previous, username: event.target.value }))}
                            autoComplete="username"
                        />
                    </label>
                    <label className={styles["field"]}>
                        {t("account.password")}
                        <input
                            className={styles["input"]}
                            type="password"
                            value={form.password}
                            onChange={(event) => setForm((previous) => ({ ...previous, password: event.target.value }))}
                            autoComplete="current-password"
                        />
                    </label>
                    <button type="submit" className={styles["btn"]} disabled={busy || !form.password}>
                        {busy ? t("account.connecting") : t("account.signIn")}
                    </button>
                </div>
            </form>
            {error && <p className={styles["error"]}>{error}</p>}
        </div>
    );
}
