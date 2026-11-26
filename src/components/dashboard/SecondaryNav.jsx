import styles from "./dashboardShell.module.css";

export default function SecondaryNav({ items = [], active = "", onSelect = () => {} }) {
    return (
        <nav className={styles["secondaryNav"]} aria-label="Secciones del dashboard">
            {items.map((item) => {
                const selected = item.id === active;
                return (
                    <button
                        key={item.id}
                        type="button"
                        className={styles["secondaryItem"]}
                        aria-current={selected ? "page" : undefined}
                        onClick={() => onSelect(item.id)}
                    >
                        {item.label}
                    </button>
                );
            })}
        </nav>
    );
}
