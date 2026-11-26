import styles from "../PrismaDashboard.module.css";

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
    const limitBytes = Number(stats.limitBytes || 0);
    const usedRatio = limitBytes > 0
        ? Math.min(100, ((stats.usedBytes + stats.reservedBytes) / limitBytes) * 100)
        : 0;
    const freeBytes = Math.max(0, limitBytes - stats.usedBytes - stats.reservedBytes);

    return (
        <div className={styles["statsTab"]}>
            <div className={styles["statGrid"]}>
                <Stat label="Proyectos del launcher" value={stats.projects} />
                <Stat label="Solicitudes de acceso" value={stats.requests} />
                <Stat label="Grupos de desarrollo" value={stats.groups} />
                <Stat label="Usuarios del launcher" value={stats.users} />
            </div>

            <div className={styles["section"]}>
                <h3 className={styles["sectionTitle"]}>Flujo del File Server</h3>
                <div className={`${styles["statGrid"]} ${styles["statGridFive"]}`}>
                    <Stat label="Cuentas del pool" value={stats.accounts} />
                    <Stat label="Capacidad libre" value={`${gb(freeBytes)} GB`} />
                    <Stat label="Capacidad total entre todas las cuentas" value={`${gb(stats.capacityBytes)} GB`} />
                    <Stat label="Corridas activas" value={`${stats.jobsRunning}/${stats.jobsTotal}`} />
                    <Stat label="Objetos verificados" value={stats.objects} />
                </div>
                <div className={styles["bar"]}>
                    <div className={styles["barFill"]} style={{ width: `${usedRatio}%` }} />
                </div>
                <p className={styles["hint"]}>
                    {gb(stats.usedBytes)} GB usados · {gb(stats.reservedBytes)} GB reservados
                </p>
            </div>

            <div className={styles["section"]}>
                <h3 className={styles["sectionTitle"]}>Aprovisionamiento automático</h3>
                <div className={styles["statGrid"]}>
                    <Stat label="Cuentas creadas" value={stats.itemsCompleted} />
                    <Stat label="Tareas fallidas" value={stats.itemsFailed} />
                    <Stat label="Tareas canceladas" value={stats.itemsCancelled} />
                    <Stat label="Estado" value={busy ? "Actualizando…" : "Al día"} />
                </div>
                <div className={styles["buttonRow"]}>
                    <button
                        type="button"
                        className={`${styles["btn"]} ${styles["ghost"]}`}
                        onClick={onRefresh}
                        disabled={busy}
                    >
                        Actualizar métricas
                    </button>
                </div>
            </div>
        </div>
    );
}
