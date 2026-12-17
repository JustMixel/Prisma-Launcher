// Personalizaciones visuales por mod. El logo identificativo queda bloqueado
// a propósito: cambiarlo haría que un mod parezca otro.
export const MOD_ASSET_SLOTS = [
    {
        key: "cover",
        labelKey: "modconfig.slot.cover",
        hintKey: "modconfig.slot.cover.hint"
    },
    {
        key: "libraryCardBackground",
        labelKey: "modconfig.slot.libraryCardBackground",
        hintKey: "modconfig.slot.libraryCardBackground.hint"
    },
    {
        key: "background",
        labelKey: "modconfig.slot.background",
        hintKey: "modconfig.slot.background.hint"
    },
    {
        key: "hoverImage",
        labelKey: "modconfig.slot.hoverImage",
        hintKey: "modconfig.slot.hoverImage.hint"
    }
];

export const MOD_ASSET_KEYS = MOD_ASSET_SLOTS.map((slot) => slot.key);

export const LOCKED_MOD_ASSET = {
    key: "logo",
    labelKey: "modconfig.slot.logo",
    reasonKey: "modconfig.slot.logo.reason"
};

export function isModAssetSlot(key)
{
    return MOD_ASSET_KEYS.includes(key);
}

function isAssetValue(value)
{
    return typeof value === "string" && value.trim().length > 0;
}

// Acepta el JSON persistido y devuelve sólo slots conocidos con valores útiles.
export function parseStoredModAssets(raw)
{
    let parsed = {};
    try {
        parsed = JSON.parse(raw || "{}");
    } catch {
        parsed = {};
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
    }

    const result = {};
    Object.entries(parsed).forEach(([modId, assets]) => {
        if (!assets || typeof assets !== "object" || Array.isArray(assets)) {
            return;
        }
        const clean = {};
        MOD_ASSET_KEYS.forEach((key) => {
            if (isAssetValue(assets[key])) {
                clean[key] = assets[key];
            }
        });
        if (Object.keys(clean).length > 0) {
            result[String(modId)] = clean;
        }
    });

    return result;
}

export function serializeModAssets(map)
{
    return JSON.stringify(map || {});
}

export function getModAsset(map, modId, slot)
{
    if (!map || !isModAssetSlot(slot)) {
        return "";
    }
    return map[String(modId)]?.[slot] || "";
}

export function setModAsset(map, modId, slot, value)
{
    if (!isModAssetSlot(slot)) {
        throw new Error(`Slot de asset desconocido: ${slot}`);
    }
    if (!isAssetValue(value)) {
        throw new Error("La imagen elegida no tiene contenido.");
    }

    const next = { ...(map || {}) };
    const key = String(modId);
    next[key] = { ...(next[key] || {}), [slot]: value };
    return next;
}

export function clearModAsset(map, modId, slot)
{
    const key = String(modId);
    if (!map?.[key]) {
        return map || {};
    }

    const next = { ...map };
    const assets = { ...next[key] };
    delete assets[slot];
    if (Object.keys(assets).length === 0) {
        delete next[key];
    } else {
        next[key] = assets;
    }
    return next;
}

export function clearModAssets(map, modId)
{
    const key = String(modId);
    if (!map?.[key]) {
        return map || {};
    }
    const next = { ...map };
    delete next[key];
    return next;
}
