import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { SETTINGS_KEYS, readSetting } from "../utils/settings.js";
import {
    createToast,
    dismissToast,
    normalizeNotificationSettings,
    pushToast,
    serializeNotificationSettings,
    shouldNotify,
    updateToast
} from "../utils/notifications.js";

const NotificationsContext = createContext(null);

function loadSettings() {
    return normalizeNotificationSettings(readSetting(SETTINGS_KEYS.notifications));
}

function NotificationsProvider({ children }) {
    const [settings, setSettings] = useState(loadSettings);
    const [toasts, setToasts] = useState([]);
    const [leavingIds, setLeavingIds] = useState(() => new Set());
    const timersRef = useRef(new Map());
    const actionsRef = useRef(new Map());
    const settingsRef = useRef(settings);
    settingsRef.current = settings;

    const dismiss = useCallback((id) => {
        const timer = timersRef.current.get(id);
        if (timer) {
            clearTimeout(timer);
            timersRef.current.delete(id);
        }
        actionsRef.current.delete(id);
        if (settingsRef.current.animations) {
            setLeavingIds((previous) => new Set(previous).add(id));
            setTimeout(() => {
                setToasts((previous) => dismissToast(previous, id));
                setLeavingIds((previous) => {
                    const next = new Set(previous);
                    next.delete(id);
                    return next;
                });
            }, 220);
        } else {
            setToasts((previous) => dismissToast(previous, id));
        }
    }, []);

    // Temporizador de cierre: al crearse un aviso terminado (sin progreso) o al
    // finalizar uno en curso. Los éxitos quedan fijos si el usuario lo pidió.
    useEffect(() => {
        toasts.forEach((toast) => {
            if (toast.progress !== null || timersRef.current.has(toast.id)) {
                return;
            }
            if (settingsRef.current.stickyCompleted && toast.type === "success") {
                return;
            }
            const delay = settingsRef.current.durationSeconds * 1000;
            const timer = setTimeout(() => dismiss(toast.id), delay);
            timersRef.current.set(toast.id, timer);
        });
    }, [toasts, dismiss]);

    useEffect(() => () => {
        timersRef.current.forEach((timer) => clearTimeout(timer));
        timersRef.current.clear();
    }, []);

    const persistSettings = useCallback((next) => {
        const normalized = normalizeNotificationSettings(next);
        settingsRef.current = normalized;
        setSettings(normalized);
        try {
            localStorage.setItem(SETTINGS_KEYS.notifications, serializeNotificationSettings(normalized));
        } catch {
            // almacenamiento no disponible
        }
        return normalized;
    }, []);

    const updateSettings = useCallback((patch = {}) => {
        const current = settingsRef.current;
        return persistSettings({
            ...current,
            ...patch,
            categories: { ...current.categories, ...(patch.categories || {}) },
            events: { ...current.events, ...(patch.events || {}) }
        });
    }, [persistSettings]);

    const notify = useCallback((input = {}) => {
        if (!shouldNotify(settingsRef.current, input)) {
            return null;
        }

        const toast = createToast(input);
        if (input.action?.onClick) {
            actionsRef.current.set(toast.id, input.action.onClick);
        }
        if (toast.progress !== null) {
            const timer = timersRef.current.get(toast.id);
            if (timer) {
                clearTimeout(timer);
                timersRef.current.delete(toast.id);
            }
        }

        setToasts((previous) => pushToast(previous, toast, settingsRef.current));
        return toast.id;
    }, []);

    const updateNotification = useCallback((id, patch = {}) => {
        if (!id) {
            return;
        }
        if (patch.action?.onClick) {
            actionsRef.current.set(id, patch.action.onClick);
        }
        const timer = timersRef.current.get(id);
        if (timer && patch.progress !== null && patch.progress !== undefined) {
            clearTimeout(timer);
            timersRef.current.delete(id);
        }
        setToasts((previous) => updateToast(previous, id, {
            ...patch,
            action: undefined,
            actionLabel: patch.action?.label || patch.actionLabel
        }));
    }, []);

    const runAction = useCallback((id) => {
        const handler = actionsRef.current.get(id);
        try {
            handler?.();
        } finally {
            dismiss(id);
        }
    }, [dismiss]);

    const clearAll = useCallback(() => {
        setToasts((previous) => [...previous].reverse().forEach((toast) => dismiss(toast.id)));
    }, [dismiss]);

    const value = useMemo(() => ({
        settings,
        toasts,
        leavingIds,
        notify,
        updateNotification,
        dismiss,
        runAction,
        clearAll,
        updateSettings
    }), [settings, toasts, leavingIds, notify, updateNotification, dismiss, runAction, clearAll, updateSettings]);

    return (
        <NotificationsContext.Provider value={value}>
            {children}
        </NotificationsContext.Provider>
    );
}

function useNotifications() {
    const context = useContext(NotificationsContext);
    if (context) {
        return context;
    }
    // Fuera del provider (vistas aisladas) los avisos son no-ops.
    return {
        settings: normalizeNotificationSettings({}),
        toasts: [],
        leavingIds: new Set(),
        notify: () => null,
        updateNotification: () => {},
        dismiss: () => {},
        runAction: () => {},
        clearAll: () => {},
        updateSettings: () => {}
    };
}

export { NotificationsProvider, useNotifications };
