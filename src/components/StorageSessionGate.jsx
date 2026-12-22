// Gate de sesión del Worker para los módulos de storage.
// Sin sesión válida muestra el login y NO monta los hijos: sus efectos no
// corren, así que no aparecen errores 401 de /api/storage/capacity ni de
// /api/admin/provision/status. Al vencer la sesión (evento del cliente HTTP)
// vuelve al login sola.
import { useEffect, useState } from "react";
import {
    getStorageToken,
    storageSession
} from "../utils/fileserver/storageManager.js";
import StorageLoginForm from "./StorageLoginForm.jsx";

export default function StorageSessionGate({ children, accountName = "" }) {
    const [user, setUser] = useState(null);
    const [checking, setChecking] = useState(() => Boolean(getStorageToken()));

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

    // Mientras se valida el token guardado no se muestra ni login ni módulo.
    if (checking) return null;
    if (user && getStorageToken()) return children;
    return <StorageLoginForm onLoggedIn={setUser} accountName={accountName} />;
}
