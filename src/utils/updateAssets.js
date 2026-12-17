// Conservación de assets personalizados al aplicar una actualización.
//
// Regla: si el usuario eligió su propia imagen para un slot, la actualización
// nunca la sobrescribe. Si nunca personalizó ese slot, se aplican los assets
// nuevos del creador. La instalación del contenido es independiente: estos
// assets son sólo la capa visual que el launcher muestra.

import { MOD_ASSET_KEYS } from "./modAssets.js";

function cleanValue(value) {
    return typeof value === "string" && value.trim() ? value.trim() : "";
}

// customAssets: mapa slot -> url elegido por el usuario para el mod.
// incomingAssets: mapa slot -> url que trae la actualización (puede traer
// claves del catálogo legacy: cover / hoverImage).
// Devuelve el mapa efectivo a mostrar y el detalle de qué se conservó/aplicó.
export function resolveUpdatedAssets(customAssets = {}, incomingAssets = {}) {
    const effective = {};
    const preserved = [];
    const applied = [];

    MOD_ASSET_KEYS.forEach((slot) => {
        const custom = cleanValue(customAssets?.[slot]);
        const incoming = cleanValue(incomingAssets?.[slot]);

        if (custom) {
            effective[slot] = custom;
            if (incoming && incoming !== custom) {
                preserved.push(slot);
            }
        } else if (incoming) {
            effective[slot] = incoming;
            applied.push(slot);
        }
    });

    return { effective, preserved, applied };
}

// true si el slot tiene personalización del usuario que debe conservarse.
export function hasCustomAsset(customAssets = {}, slot) {
    return cleanValue(customAssets?.[slot]) !== "";
}
