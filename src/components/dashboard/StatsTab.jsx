import styles from "../PrismaDashboard.module.css";
import { useLanguage } from "../../hooks/useLanguage.js";
import { formatBytes } from "../../utils/fileserver/storageEntries.js";

function gb(bytes) {
    return (Number(bytes || 0) / 1_000_000_000).toFixed(2);
}

function Stat({ label, value }) {
    return (
        <div className={styles["stat"]}>
            <span className={styles["statLabel"]}>{label}</span>
            <strong className={styles["statValue"]}>{value}</strong>
        </div>
    );
}

export default function StatsTab({ stats, busy, onRefresh }) {

    const { t, language } = useLanguage();    const capacityBytes = Number(stats.capacityBytes || 0);
    const usedRatio = capacityBytes > 0
        ? Math.min(100, ((stats.usedBytes + stats.reservedBytes) / capacityBytes) * 100)
        : 0;
    const freeBytes = Math.max(0, capacityBytes - stats.usedBytes - stats.reservedBytes);

    return (
        <div className={styles["statsTab"]}>
            <div className={styles["statGrid"]}>
                <Stat label={t("dashboard.projects")} value={stats.projects} />
                <Stat label={t("dashboard.requests")} value={stats.requests} />
                <Stat label={t("dashboard.groups")} value={stats.groups} />
                <Stat label={t("dashboard.users")} value={stats.users} />
            </div>

            <div className={styles["section"]}>
                <h3 className={styles["sectionTitle"]}>{t("dashboard.storageFlow")}</h3>
                <div className={`${styles["statGrid"]} ${styles["statGridFive"]}`}>
                    <Stat label={t("dashboard.poolAccounts")} value={stats.accounts} />
                    <Stat label={t("dashboard.freeCapacity")} value={formatBytes(freeBytes)} />
                    <Stat label={t("dashboard.totalCapacity")} value={formatBytes(stats.capacityBytes)} />
                    <Stat label={t("dashboard.activeRuns")} value={`${stats.jobsRunning}/${stats.jobsTotal}`} />
                    <Stat label={t("dashboard.verifiedObjects")} value={stats.objects} />
                </div>
                <div className={styles["bar"]}>
                    <div className={styles["barFill"]} style={{ width: `${usedRatio}%` }} />
                </div>
                <p className={styles["hint"]}>
                    {t("dashboard.capacityUsage", { used: gb(stats.usedBytes), reserved: gb(stats.reservedBytes), total: gb(capacityBytes) })}
                </p>
            </div>

            <div className={styles["section"]}>
                <h3 className={styles["sectionTitle"]}>{t("dashboard.provisioning")}</h3>
                <div className={styles["statGrid"]}>
                    <Stat label={t("dashboard.accountsCreated")} value={stats.itemsCompleted} />
                    <Stat label={t("dashboard.failedTasks")} value={stats.itemsFailed} />
                    <Stat label={t("dashboard.cancelledTasks")} value={stats.itemsCancelled} />
                    <Stat label={t("modconfig.status")} value={busy ? t("dashboard.updating") : t("modconfig.stateCurrent")} />
                </div>
                <div className={styles["buttonRow"]}>
                    <button
                        type="button"
                        className={`${styles["btn"]} ${styles["ghost"]}`}
                        onClick={onRefresh}
                        disabled={busy}
                    >
                        {t("dashboard.refreshMetrics")}
                    </button>
                </div>
            </div>
        </div>
    );
}
