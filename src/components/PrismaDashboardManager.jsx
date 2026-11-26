import { useCallback, useEffect, useState } from "react";
import {
    checkStorageUsage,
    MAX_TOTAL_BYTES,
    provisionStatus,
    storageAccounts
} from "../utils/fileserver/storageManager.js";
import { canOpenDashboard, resolveEffectiveRole } from "../utils/roles.js";
import PageHeader from "./dashboard/PageHeader.jsx";
import SecondaryNav from "./dashboard/SecondaryNav.jsx";
import TabPanel from "./dashboard/TabPanel.jsx";
import StatsTab from "./dashboard/StatsTab.jsx";
import WorkerTab from "./dashboard/WorkerTab.jsx";
import BucketsTab from "./dashboard/BucketsTab.jsx";
import shell from "./dashboard/dashboardShell.module.css";
import styles from "./PrismaDashboard.module.css";

const API = "http://localhost:3000/api";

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
    const [stats, setStats] = useState({
        projects: 0,
        requests: 0,
        groups: 0,
        users: 0,
        accounts: 0,
        capacityBytes: 0,
        limitBytes: MAX_TOTAL_BYTES,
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
        const [projects, requests, groups, users, usage, status, accountData] = await Promise.all([
            localJson(`/creator/projects?creator=${username}`).catch(() => []),
            localJson(`/creator/requests?creator=${username}`).catch(() => []),
            localJson(`/creator/groups?creator=${username}`).catch(() => []),
            localJson("/users").catch(() => []),
            checkStorageUsage(),
            provisionStatus(),
            storageAccounts()
        ]);
        const totals = status.totals || {};
        setStats({
            projects: Array.isArray(projects) ? projects.length : 0,
            requests: Array.isArray(requests) ? requests.length : 0,
            groups: Array.isArray(groups) ? groups.length : 0,
            users: Array.isArray(users) ? users.length : 0,
            accounts: Array.isArray(accountData.accounts) ? accountData.accounts.length : 0,
            capacityBytes: Array.isArray(accountData.accounts)
                ? accountData.accounts.reduce((sum, account) => sum + Number(account.capacityBytes || 0), 0)
                : 0,
            limitBytes: MAX_TOTAL_BYTES,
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

    useEffect(() => {
        if (!allowed) return undefined;
        let cancelled = false;
        setBusy(true);
        load()
            .catch((loadError) => {
                if (!cancelled) setError(loadError.message);
            })
            .finally(() => {
                if (!cancelled) setBusy(false);
            });
        return () => { cancelled = true; };
    }, [allowed, load]);

    useEffect(() => {
        function onKeyDown(event) {
            if (event.key === "Escape" && onClose) onClose();
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    if (!allowed) return null;

    function refresh() {
        if (busy) return;
        setBusy(true);
        setError("");
        load()
            .catch((refreshError) => setError(refreshError.message))
            .finally(() => setBusy(false));
    }

    return (
        <div className={shell["dashboard"]} role="region" aria-label="Prisma Dashboard">
            <PageHeader title="Dashboard" />
            <div className={shell["body"]}>
                <SecondaryNav items={SECTIONS} active="storage" />
                <TabPanel tabs={TABS} active={tab} onChange={setTab}>
                    {error && <p className={styles["error"]}>{error}</p>}
                    {tab === "stats" && (
                        <StatsTab stats={stats} busy={busy} onRefresh={refresh} />
                    )}
                    {tab === "worker" && <WorkerTab onNotice={onNotice} />}
                    {tab === "buckets" && <BucketsTab />}
                </TabPanel>
            </div>
        </div>
    );
}
