import { useEffect, useState } from "react";
import { readSetting, SETTINGS_KEYS } from "../utils/settings.js";
import { normalizeLanguage, translate } from "../utils/i18n.js";

export const LANGUAGE_CHANGED_EVENT = "prisma-language-changed";

// Idioma actual de la interfaz, reactivo a los cambios guardados desde la
// pestaña Idiomas (misma pestaña u otra ventana de la app).
export function useLanguage() {
    const [language, setLanguage] = useState(() => normalizeLanguage(readSetting(SETTINGS_KEYS.language)));

    useEffect(() => {
        const sync = () => setLanguage(normalizeLanguage(readSetting(SETTINGS_KEYS.language)));
        window.addEventListener(LANGUAGE_CHANGED_EVENT, sync);
        window.addEventListener("storage", sync);
        return () => {
            window.removeEventListener(LANGUAGE_CHANGED_EVENT, sync);
            window.removeEventListener("storage", sync);
        };
    }, []);

    return {
        language,
        t: (key, params) => translate(language, key, params)
    };
}
