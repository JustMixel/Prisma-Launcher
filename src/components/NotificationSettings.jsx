import { useNotifications } from "../context/NotificationsContext.jsx";
import {
    NOTIFICATION_CATEGORIES,
    NOTIFICATION_EVENTS,
    NOTIFICATION_POSITIONS,
    previewToasts
} from "../utils/notifications.js";
import { ToastCard } from "./Toasts.jsx";
import styles from "./NotificationSettings.module.css";

function SwitchRow({ label, hint, checked, onChange }) {
    return (
        <label className={styles["switch-row"]}>
            <span>
                {label}
                {hint && <span className={styles["switch-hint"]}>{hint}</span>}
            </span>
            <input
                type="checkbox"
                checked={checked}
                onChange={(event) => onChange(event.target.checked)}
            />
            <span className={styles["switch"]}></span>
        </label>
    );
}

function NotificationSettings() {
    const { settings, updateSettings } = useNotifications();

    const eventsByCategory = NOTIFICATION_CATEGORIES.map((category) => ({
        ...category,
        events: NOTIFICATION_EVENTS.filter((event) => event.category === category.id)
    })).filter((group) => group.events.length > 0);

    return (
        <div className={styles["notifications"]}>
            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>General</h3>

                <SwitchRow
                    label="Activar notificaciones"
                    hint="Apaga todos los avisos emergentes del launcher."
                    checked={settings.enabled}
                    onChange={(value) => updateSettings({ enabled: value })}
                />

                <div className={styles["row"]}>
                    <label className={styles["field"]}>
                        <span className={styles["label"]}>Posición en pantalla</span>
                        <select
                            className={styles["select"]}
                            value={settings.position}
                            onChange={(event) => updateSettings({ position: event.target.value })}
                        >
                            {NOTIFICATION_POSITIONS.map((position) => (
                                <option key={position} value={position}>
                                    {position === "top-right" ? "Arriba a la derecha"
                                        : position === "top-left" ? "Arriba a la izquierda"
                                        : position === "bottom-right" ? "Abajo a la derecha"
                                        : "Abajo a la izquierda"}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className={styles["field"]}>
                        <span className={styles["label"]}>Duración visible: {settings.durationSeconds} s</span>
                        <input
                            className={styles["range"]}
                            type="range"
                            min={2}
                            max={30}
                            step={1}
                            value={settings.durationSeconds}
                            onChange={(event) => updateSettings({ durationSeconds: Number(event.target.value) })}
                        />
                    </label>

                    <label className={styles["field"]}>
                        <span className={styles["label"]}>Máximo simultáneas: {settings.maxVisible}</span>
                        <input
                            className={styles["range"]}
                            type="range"
                            min={1}
                            max={8}
                            step={1}
                            value={settings.maxVisible}
                            onChange={(event) => updateSettings({ maxVisible: Number(event.target.value) })}
                        />
                    </label>
                </div>

                <SwitchRow
                    label="Animaciones de entrada y salida"
                    checked={settings.animations}
                    onChange={(value) => updateSettings({ animations: value })}
                />
                <SwitchRow
                    label="Los procesos completados quedan hasta descartarlos"
                    hint="Las descargas terminadas no se cierran solas."
                    checked={settings.stickyCompleted}
                    onChange={(value) => updateSettings({ stickyCompleted: value })}
                />
            </section>

            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>Categorías</h3>
                {NOTIFICATION_CATEGORIES.map((category) => (
                    <SwitchRow
                        key={category.id}
                        label={category.label}
                        checked={settings.categories[category.id] !== false}
                        onChange={(value) => updateSettings({ categories: { [category.id]: value } })}
                    />
                ))}
            </section>

            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>Eventos individuales</h3>
                <p className={styles["hint"]}>
                    Control fino por evento. Por ejemplo, podés avisar cuando una descarga
                    termina sin avisar cuando empieza.
                </p>
                {eventsByCategory.map((group) => (
                    <div key={group.id} className={styles["eventGroup"]}>
                        <h4 className={styles["eventGroupTitle"]}>{group.label}</h4>
                        {group.events.map((event) => (
                            <SwitchRow
                                key={event.id}
                                label={event.label}
                                checked={settings.events[event.id] !== false}
                                onChange={(value) => updateSettings({ events: { [event.id]: value } })}
                            />
                        ))}
                    </div>
                ))}
            </section>

            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>Vista previa</h3>
                <p className={styles["hint"]}>
                    Así se ven los avisos con tu configuración actual.
                </p>
                <div className={styles["preview"]}>
                    {previewToasts().map((toast) => (
                        <ToastCard key={toast.id} toast={toast} interactive={false} />
                    ))}
                </div>
            </section>
        </div>
    );
}

export default NotificationSettings;
