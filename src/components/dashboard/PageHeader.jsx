import styles from "./dashboardShell.module.css";

export default function PageHeader({ title = "Dashboard" }) {
    return (
        <>
            <div className={styles["pageHeader"]}>
                <h1 className={styles["pageTitle"]}>{title}</h1>
            </div>
            <div className={styles["headerStrip"]} aria-hidden="true" />
        </>
    );
}
