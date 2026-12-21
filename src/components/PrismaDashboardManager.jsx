import { useCallback, useEffect, useRef, useState } from "react";
import {
    checkStorageUsage,
    getStorageToken,
    provisionStatus,
    storageAccounts
} from "../utils/fileserver/storageManager.js";
import { canOpenDashboard, resolveEffectiveRole } from "../utils/roles.js";
import { useStorageWatch } from "../utils/fileserver/useStorageWatch.js";
import PageHeader from "./dashboard/PageHeader.jsx";
import SecondaryNav from "./dashboard/SecondaryNav.jsx";
import TabPanel from "./dashboard/TabPanel.jsx";
import StatsTab from "./dashboard/StatsTab.jsx";
import WorkerTab from "./dashboard/WorkerTab.jsx";
import BucketsTab from "./dashboard/BucketsTab.jsx";
import { EMPTY_CONFIG } from "./PrismaStorageManager.jsx";
import { CREATOR_API as API } from "../utils/creatorApi.js";
import shell from "./dashboard/dashboardShell.module.css";
import styles from "./PrismaDashboard.module.css";

const SECTIONS = [{ id: "storage", label: "Storage" }];

const TABS = [
    { id: "stats", label: "Stats" },
    { id: "worker", label: "Worker" },
    { id: "buckets", label: "Buckets" }
];

async function localJson(path) {
    const response = await fetch(`${API}${path}`);
    const data = await response.json().catch(() => []);
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
}

export default function PrismaDashboardManager({ fsUser, session, role = "", onClose, onNotice = () => {} }) {
    const [tab, setTab] = useState("stats");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const loadRef = useRef(null);
    const [workerConfig, setWorkerConfig] = useState(null);
    const workerConfigTouched = useRef(false);
    const [stats, setStats] = useState({
        projects: 0,
        requests: 0,
        groups: 0,
        users: 0,
        accounts: 0,
        capacityBytes: 0,
        usedBytes: 0,
        reservedBytes: 0,
        objects: 0,
        jobsRunning: 0,
        jobsTotal: 0,
        itemsCompleted: 0,
        itemsFailed: 0,
        itemsCancelled: 0
    });

    const effectiveRole = resolveEffectiveRole(role, fsUser?.role);
    const allowed = canOpenDashboard(effectiveRole);

    const load = useCallback(async () => {
        const username = encodeURIComponent(String(session?.username || ""));
        // Cada llamada lleva su nombre en el error: el banner muestra cuál falló
        // y con qué mensaje, en vez de un texto suelto sin origen.
        const tagged = (name, promise) => promise.catch((error) => {
            throw new Error(`${name}: ${error?.message || error}`);
        });
        const [projects, requests, groups, users, usage, status, accountData] = await Promise.all([
            localJson(`/creator/projects?creator=${username}`).catch(() => []),
            localJson(`/creator/requests?creator=${username}`).catch(() => []),
            localJson(`/creator/groups?creator=${username}`).catch(() => []),
            localJson("/users").catch(() => []),
            tagged("usage", checkStorageUsage()),
            tagged("provision", provisionStatus()),
            tagged("accounts", storageAccounts())
        ]);
        const totals = status.totals || {};
        const accountList = Array.isArray(accountData.accounts) ? accountData.accounts : [];
        const capacityBytes = accountList
            .filter((account) => account.status === "active")
            .reduce((sum, account) => sum + Number(account.capacityBytes || 0), 0);
        setStats({
            projects: Array.isArray(projects) ? projects.length : 0,
            requests: Array.isArray(requests) ? requests.length : 0,
            groups: Array.isArray(groups) ? groups.length : 0,
            users: Array.isArray(users) ? users.length : 0,
            accounts: accountList.length,
            capacityBytes,
            usedBytes: Number(usage.bytes || 0),
            reservedBytes: Number(usage.reservedBytes || 0),
            objects: Number(usage.objects || 0),
            jobsRunning: Number(totals.running || 0),
            jobsTotal: Number(totals.jobs || 0),
            itemsCompleted: Number(totals.completed || 0),
            itemsFailed: Number(totals.failed || 0),
            itemsCancelled: Number(totals.cancelled || 0)
        });
    }, [session?.username]);

    const runLoad = useCallback(async (isStale = () => false) => {
        if (loadRef.current) return loadRef.current;
        setBusy(true);
        setError("");
        const pending = load()
            .catch((loadError) => {
                if (!isStale()) setError(loadError.message);
            })
            .finally(() => {
                loadRef.current = null;
                if (!isStale()) setBusy(false);
            });
        loadRef.current = pending;
        return pending;
    }, [load]);

    const refresh = useCallback(() => runLoad(), [runLoad]);
    const pollStats = useCallback(() => load().catch(() => {}), [load]);
    // Sin token de storage no hay nada que sondear: el 401 sólo repetiría el
    // banner cada 4 s. Al vencer la sesión el token se limpia y esto se apaga.
    useStorageWatch(pollStats, { enabled: tab === "stats" && Boolean(getStorageToken()), intervalMs: 4000, immediate: false });

    // El formulario del Worker vive en el dashboard: cambiar de tab desmonta
    // el panel, pero no debe descartar lo que el usuario está editando.
    const handleWorkerConfigChange = useCallback((next) => {
        workerConfigTouched.current = true;
        setWorkerConfig(next);
    }, []);

    const handleWorkerConfigHydrated = useCallback((saved) => {
        if (workerConfigTouched.current) return;
        setWorkerConfig((previous) => previous || { ...EMPTY_CONFIG, ...(saved || {}) });
    }, []);

    useEffect(() => {
        if (!allowed) return undefined;
        let cancelled = false;
        runLoad(() => cancelled);
        return () => { cancelled = true; };
    }, [allowed, runLoad]);

    useEffect(() => {
        if (!allowed) return undefined;
        function onVisible() {
            if (tab === "stats" && document.visibilityState !== "hidden") refresh();
        }
        document.addEventListener("visibilitychange", onVisible);
        window.addEventListener("focus", onVisible);
        return () => {
            document.removeEventListener("visibilitychange", onVisible);
            window.removeEventListener("focus", onVisible);
        };
    }, [allowed, tab, refresh]);

    useEffect(() => {
        function onKeyDown(event) {
            if (event.key === "Escape" && onClose) onClose();
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    if (!allowed) return null;

    function handleTabChange(next) {
        setTab(next);
        if (next === "stats") refresh();
    }

    return (
        <div className={shell["dashboard"]} role="region" aria-label="Prisma Dashboard">
            <PageHeader title="Dashboard" />
            <div className={shell["body"]}>
                <SecondaryNav items={SECTIONS} active="storage" />
                <TabPanel tabs={TABS} active={tab} onChange={handleTabChange}>
                    {error && <p className={styles["error"]}>{error}</p>}
                    {tab === "stats" && (
                        <StatsTab stats={stats} busy={busy} onRefresh={refresh} />
                    )}
                    {tab === "worker" && (
                        <WorkerTab
                            onNotice={onNotice}
                            onDataChanged={refresh}
                            config={workerConfig}
                            onConfigChange={handleWorkerConfigChange}
                            onConfigHydrated={handleWorkerConfigHydrated}
                        />
                    )}
                    {tab === "buckets" && <BucketsTab onDataChanged={refresh} />}
                </TabPanel>
            </div>
        </div>
    );
}
