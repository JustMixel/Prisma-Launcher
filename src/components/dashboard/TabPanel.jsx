import styles from "./dashboardShell.module.css";

export default function TabPanel({ tabs = [], active = "", onChange = () => {}, children }) {
    return (
        <section className={styles["panel"]} aria-label="Panel de contenido">
            <div className={styles["tabs"]} role="tablist">
                {tabs.map((tab) => {
                    const selected = tab.id === active;
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            id={`dashboard-tab-${tab.id}`}
                            aria-selected={selected}
                            aria-controls={`dashboard-panel-${tab.id}`}
                            className={`${styles["tab"]} ${selected ? styles["tabActive"] : ""}`}
                            onClick={() => onChange(tab.id)}
                        >
                            {tab.label}
                        </button>
                    );
                })}
            </div>
            <div
                className={styles["tabContent"]}
                role="tabpanel"
                id={`dashboard-panel-${active}`}
                aria-labelledby={`dashboard-tab-${active}`}
            >
                {children}
            </div>
        </section>
    );
}
