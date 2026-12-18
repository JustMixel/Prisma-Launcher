import { useNotifications } from "../context/NotificationsContext.jsx";
import { useState } from "react";
import {
    NOTIFICATION_CATEGORIES,
    NOTIFICATION_EVENTS,
    NOTIFICATION_POSITION_KEYS,
    NOTIFICATION_POSITIONS,
    previewToasts
} from "../utils/notifications.js";
import { useLanguage } from "../hooks/useLanguage.js";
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
    const { t } = useLanguage();
    const { settings, updateSettings, notify, updateNotification } = useNotifications();
    const [testingProgress, setTestingProgress] = useState(false);

    // Aviso de prueba con progreso real: usa el mismo camino que las subidas
    // y descargas (notify + updateNotification), respetando la configuración.
    async function runProgressTest() {
        if (testingProgress) {
            return;
        }
        setTestingProgress(true);
        const id = notify({
            type: "progress",
            title: t("notifications.previewDownloading"),
            description: "0%",
            progress: 0
        });
        if (!id) {
            setTestingProgress(false);
            return;
        }
        for (let percent = 0; percent <= 100; percent += 4) {
            await new Promise((resolve) => setTimeout(resolve, 120));
            updateNotification(id, { progress: percent, description: `${percent}%` });
        }
        updateNotification(id, { type: "success", progress: null, description: t("notifications.previewSuccessDesc") });
        setTestingProgress(false);
    }

    const eventsByCategory = NOTIFICATION_CATEGORIES.map((category) => ({
        ...category,
        events: NOTIFICATION_EVENTS.filter((event) => event.category === category.id)
    })).filter((group) => group.events.length > 0);

    return (
        <div className={styles["notifications"]}>
            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>{t("notifications.general")}</h3>

                <SwitchRow
                    label={t("notifications.enable")}
                    hint={t("notifications.enableHint")}
                    checked={settings.enabled}
                    onChange={(value) => updateSettings({ enabled: value })}
                />

                <div className={styles["row"]}>
                    <label className={styles["field"]}>
                        <span className={styles["label"]}>{t("notifications.position")}</span>
                        <select
                            className={styles["select"]}
                            value={settings.position}
                            onChange={(event) => updateSettings({ position: event.target.value })}
                        >
                            {NOTIFICATION_POSITIONS.map((position) => (
                                <option key={position} value={position}>
                                    {t(NOTIFICATION_POSITION_KEYS[position])}
                                </option>
                            ))}
                        </select>
                    </label>

                    <label className={styles["field"]}>
                        <span className={styles["label"]}>{t("notifications.duration", { seconds: settings.durationSeconds })}</span>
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
                        <span className={styles["label"]}>{t("notifications.maxVisible", { count: settings.maxVisible })}</span>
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
                    label={t("notifications.animations")}
                    checked={settings.animations}
                    onChange={(value) => updateSettings({ animations: value })}
                />
                <SwitchRow
                    label={t("notifications.stickyCompleted")}
                    hint={t("notifications.stickyCompletedHint")}
                    checked={settings.stickyCompleted}
                    onChange={(value) => updateSettings({ stickyCompleted: value })}
                />
            </section>

            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>{t("notifications.categories")}</h3>
                {NOTIFICATION_CATEGORIES.map((category) => (
                    <SwitchRow
                        key={category.id}
                        label={t(category.labelKey)}
                        checked={settings.categories[category.id] !== false}
                        onChange={(value) => updateSettings({ categories: { [category.id]: value } })}
                    />
                ))}
            </section>

            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>{t("notifications.events")}</h3>
                <p className={styles["hint"]}>
                    {t("notifications.eventsHint")}
                </p>
                {eventsByCategory.map((group) => (
                    <div key={group.id} className={styles["eventGroup"]}>
                        <h4 className={styles["eventGroupTitle"]}>{t(group.labelKey)}</h4>
                        {group.events.map((event) => (
                            <SwitchRow
                                key={event.id}
                                label={t(event.labelKey)}
                                checked={settings.events[event.id] !== false}
                                onChange={(value) => updateSettings({ events: { [event.id]: value } })}
                            />
                        ))}
                    </div>
                ))}
            </section>

            <section className={styles["block"]}>
                <h3 className={styles["blockTitle"]}>{t("notifications.preview")}</h3>
                <p className={styles["hint"]}>
                    {t("notifications.previewHint")}
                </p>
                <div className={styles["preview"]}>
                    {previewToasts().map((toast) => (
                        <ToastCard
                            key={toast.id}
                            toast={{
                                ...toast,
                                title: toast.titleKey ? t(toast.titleKey) : toast.title,
                                description: toast.descriptionKey ? t(toast.descriptionKey) : toast.description
                            }}
                            interactive={false}
                        />
                    ))}
                </div>
                <button
                    type="button"
                    className={styles["test-button"]}
                    onClick={runProgressTest}
                    disabled={testingProgress}
                >
                    {testingProgress ? t("notifications.testRunning") : t("notifications.testProgress")}
                </button>
            </section>
        </div>
    );
}

export default NotificationSettings;
