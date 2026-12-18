import { readFileSync } from "node:fs";
import {
    hasFullChangelog,
    versionBody,
    versionDetails,
    versionHeading,
    versionSummary
} from "../src/utils/changelog.js";
import { hasCustomAsset, resolveUpdatedAssets } from "../src/utils/updateAssets.js";
import {
    DLC_PLACEMENTS,
    dlcItemsForSurface,
    hasUnseenTabUpdates,
    isNewUnseenDlc,
    isUpdateOriginDlc,
    normalizeDlc,
    parseDlcSeen,
    resolveDlcStatus,
    serializeDlcSeen,
    sortDlcReviews,
    storeVisibleDlcs
} from "../src/utils/dlc.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "ok" : "FAIL"} ${name}`);
    if (!ok) {
        if (detail) {
            console.log(`   ${detail}`);
        }
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

const NOW = new Date("2026-12-14T12:00:00.000Z").getTime();
const inDays = (days) => new Date(NOW + days * 86400000).toISOString();

// ---------------------------------------------------------------------------
// Changelogs de Store
// ---------------------------------------------------------------------------

record("el resumen usa summary del creador o la primera línea del changelog",
    versionSummary({ summary: "Breve.", changelog: "Primera\n\nDetalle" }) === "Breve."
    && versionSummary({ changelog: "Primera línea\n\nDetalle largo" }) === "Primera línea"
    && versionSummary({}) === "");

record("hasFullChangelog sólo si hay texto más allá del resumen",
    hasFullChangelog({ summary: "Breve.", changelog: "Breve.\n\n- detalle" }) === true
    && hasFullChangelog({ summary: "Breve.", changelog: "Breve." }) === false
    && hasFullChangelog({ changelog: "" }) === false
    // El título repetido como primera línea no cuenta como cuerpo.
    && hasFullChangelog({ name: "The November Update", version: "1.4.0", changelog: "The November Update" }) === false);

record("versionBody quita el título repetido y conserva el cuerpo",
    versionBody({ name: "The November Update", version: "1.4.0", changelog: "The November Update\n- arreglos\n- más" }) === "- arreglos\n- más"
    && versionBody({ version: "1.4.0", changelog: "v1.4.0\n- arreglos" }) === "- arreglos"
    && versionBody({ changelog: "Primera línea\n- detalle" }) === "Primera línea\n- detalle");

record("versionHeading combina nombre y número sin duplicar",
    versionHeading({ name: "Neon Nights", version: "2.1.0" }) === "Neon Nights (2.1.0)"
    && versionHeading({ version: "1.4.0" }) === "v1.4.0"
    && versionDetails({ changelog: "a\nb" }) === "a\nb");

// ---------------------------------------------------------------------------
// Conservación de assets personalizados
// ---------------------------------------------------------------------------

record("la personalización del usuario se conserva frente a assets nuevos",
    (() => {
        const result = resolveUpdatedAssets(
            { cover: "custom.png" },
            { cover: "new-cover.png", hoverImage: "new-hover.png" }
        );
        return result.effective.cover === "custom.png"
            && result.effective.hoverImage === "new-hover.png"
            && result.preserved.join(",") === "cover"
            && result.applied.join(",") === "hoverImage";
    })());

record("sin personalización se aplican los assets del creador",
    (() => {
        const result = resolveUpdatedAssets({}, { cover: "new.png" });
        return result.effective.cover === "new.png"
            && result.applied.join(",") === "cover"
            && result.preserved.length === 0
            && !hasCustomAsset({}, "cover")
            && hasCustomAsset({ cover: "x.png" }, "cover");
    })());

record("slots desconocidos del custom se ignoran",
    (() => {
        const result = resolveUpdatedAssets({ logo: "evil.png", cover: "c.png" }, { cover: "n.png" });
        return result.effective.logo === undefined
            && result.effective.cover === "c.png";
    })());

// ---------------------------------------------------------------------------
// Modelo de DLCs
// ---------------------------------------------------------------------------

record("el origen distingue DLC inicial de DLC de actualización y normaliza a initial por defecto",
    normalizeDlc({ id: "d1", origin: "update" }, "d1").origin === "update"
    && normalizeDlc({ id: "d2" }, "d2").origin === "initial"
    && normalizeDlc({ id: "d3", origin: "banana" }, "d3").origin === "initial"
    && isUpdateOriginDlc({ origin: "update" }) === true
    && isUpdateOriginDlc({ origin: "initial" }) === false);

record("los indicadores de nuevo son independientes: abrir el DLC vs visitar la pestaña",
    (() => {
        const dlcs = [
            { id: "ini", origin: "initial" },
            { id: "upd", origin: "update" }
        ];
        const afterOpen = { seen: ["upd"], tabSeen: {} };
        const afterTab = { seen: ["upd"], tabSeen: { "1": ["upd"] } };
        return isNewUnseenDlc(dlcs[0], []) === false
            && isNewUnseenDlc(dlcs[1], []) === true
            && isNewUnseenDlc(dlcs[1], afterOpen.seen) === false
            && hasUnseenTabUpdates(dlcs, []) === true
            && hasUnseenTabUpdates(dlcs, afterOpen.tabSeen["1"] || []) === true
            && hasUnseenTabUpdates(dlcs, afterTab.tabSeen["1"]) === false
            && hasUnseenTabUpdates([{ id: "ini", origin: "initial" }], []) === false;
    })());

record("parseDlcSeen sanea basura y serialize es idempotente",
    (() => {
        const parsed = parseDlcSeen(JSON.stringify({
            seen: ["a", "a", 42, ""],
            tabSeen: { "1": ["x", "x"], "2": "nope", "3": [] }
        }));
        return parseDlcSeen("no-json").seen.length === 0
            && parsed.seen.join(",") === "a,42"
            && parsed.tabSeen["1"].join(",") === "x"
            && parsed.tabSeen["2"] === undefined
            && serializeDlcSeen(parsed) === serializeDlcSeen(parseDlcSeen(serializeDlcSeen(parsed)));
    })());

record("normalizeDlc sanea placement, items y fechas",
    (() => {
        const dlc = normalizeDlc({
            id: "dlc-1",
            modId: "1",
            title: "Korva",
            placement: "banana",
            releaseAt: "no-date",
            items: [{ url: "" }, { url: "a.png", kind: "audio" }, { url: "v", kind: "video" }]
        }, "fallback");
        return dlc.placement === "own"
            && dlc.releaseAt === ""
            && dlc.items.length === 2
            && dlc.items[0].kind === "image"
            && dlc.items[1].kind === "video"
            && dlc.showDates === true;
    })());

record("el estado del DLC se deriva de releaseAt",
    resolveDlcStatus({ id: "d1", releaseAt: inDays(2) }, NOW) === "scheduled"
    && resolveDlcStatus({ id: "d1", releaseAt: inDays(-1) }, NOW) === "published"
    && resolveDlcStatus({ id: "d1" }, NOW) === "published");

record("storeVisibleDlcs muestra publicados primero y programados después",
    (() => {
        const visible = storeVisibleDlcs([
            { id: "a", title: "A", releaseAt: inDays(-2) },
            { id: "b", title: "B", releaseAt: inDays(3) },
            { id: "c", title: "C", releaseAt: inDays(-5) }
        ], NOW);
        return visible.length === 3 && visible[0].id === "a" && visible[1].id === "c" && visible[2].id === "b";
    })());

record("la ubicación multimedia decide la superficie sin duplicar referencias",
    (() => {
        const items = [{ id: "i1", url: "a.png", kind: "image" }];
        const own = normalizeDlc({ id: "d", placement: "own", items }, "d");
        const mod = normalizeDlc({ id: "d", placement: "mod", items }, "d");
        const both = normalizeDlc({ id: "d", placement: "both", items }, "d");
        return dlcItemsForSurface(own, "own").length === 1
            && dlcItemsForSurface(own, "mod").length === 0
            && dlcItemsForSurface(mod, "own").length === 0
            && dlcItemsForSurface(mod, "mod").length === 1
            && dlcItemsForSurface(both, "own").length === 1
            && dlcItemsForSurface(both, "mod").length === 1
            && DLC_PLACEMENTS.join(",") === "own,mod,both";
    })());

record("sortDlcReviews ordena por recientes, más altas y más bajas",
    (() => {
        const reviews = [
            { id: "1", rating: 2, createdAt: "2026-01-01T00:00:00.000Z" },
            { id: "2", rating: 5, createdAt: "2026-03-01T00:00:00.000Z" },
            { id: "3", rating: 4, createdAt: "2026-02-01T00:00:00.000Z" }
        ];
        return sortDlcReviews(reviews, "recent")[0].id === "2"
            && sortDlcReviews(reviews, "highest")[0].id === "2"
            && sortDlcReviews(reviews, "lowest")[0].id === "1"
            && reviews[0].id === "1";
    })());

// ---------------------------------------------------------------------------
// Cableado real
// ---------------------------------------------------------------------------

const modView = source("../src/components/ModView.jsx");
const modViewCss = source("../src/components/ModView.module.css");
const dlcView = source("../src/components/DlcView.jsx");
const catalog = source("../server/mock/catalog.mock-source.js");
const launcherRoutes = source("../server/mock/launcherRoutes.snapshot.js");
const creatorRoutes = source("../server/mock/creatorRoutes.snapshot.js");
const modDlcs = source("../server/mock/modDlcs.snapshot.js");
const dlcPure = source("../src/utils/dlc.js");
const modReviews = source("../server/mock/modReviews.snapshot.js");
const dlcPublishing = source("../src/components/UpdateMod/DlcPublishing.jsx");
const updateMod = source("../src/components/UpdateMod/UpdateMod.jsx");
const creator = source("../src/components/Creator.jsx");
const catalogApi = source("../src/utils/catalogApi.js");

record("las versiones del catálogo traen resumen y changelog completo",
    catalog.includes("summary: 'Nueva campaña")
    && catalog.includes("Cinco misiones principales"));

record("ModView contrae los changelogs y permite desplegarlos",
    modView.includes("versionSummary(version)")
    && modView.includes("Ver changelog completo")
    && modView.includes("versionBody(version)")
    && !modView.includes("<p>{version.changelog}</p>"));

record("ModView conserva la portada personalizada al aplicar assets nuevos",
    modView.includes("resolveUpdatedAssets(customAssets")
    && modViewCss.includes(".version-changelog"));

record("la pestaña DLCs sólo aparece con contenido descargable",
    modView.includes("dlcs.length > 0")
    && modView.includes("\"DLCs\"")
    && modView.includes("DlcView"));

record("las tarjetas de DLC usan portada 16:9 y título más claro que la descripción",
    modViewCss.includes(".dlc-cover")
    && modViewCss.includes("aspect-ratio: 16 / 9")
    && modViewCss.includes(".dlc-card-title"));

record("el DLC programado lleva badge de release horizontal en la card y en la portada",
    modView.includes("DlcCardItem")
    && modView.includes("dlc-release-badge")
    && modViewCss.includes(".dlc-release-badge")
    && dlcView.includes("modStyles[\"release-badge\"]")
    && dlcView.includes('t("dlc.releaseIn", { when: countdown })'));

record("la edición de DLC carga la fecha existente y no usa setters ajenos",
    !dlcPublishing.includes("setShotEditIndex")
    && dlcPublishing.includes("Date.parse(normalized.releaseAt")
    && dlcPublishing.includes('setReleaseMode("scheduled")')
    && dlcPublishing.includes('setReleaseMode("today")'));

record("DlcView usa reseñas propias del DLC, separadas del mod",
    dlcView.includes("fetchDlcReviews")
    && dlcView.includes("submitDlcReview")
    && dlcView.includes("sortDlcReviews")
    && !dlcView.includes("submitModReview"));

record("el backend expone detalle y reseñas de DLC independientes",
    launcherRoutes.includes("/dlcs/:id")
    && launcherRoutes.includes("/dlcs/:id/reviews")
    && launcherRoutes.includes("detail.dlcs = dlcs")
    && launcherRoutes.includes("modMediaItemsFromDlcs")
    && modDlcs.includes("storeDlcsFor")
    && modReviews.includes("upsertKey")
    && modReviews.includes("summaryForKey"));

record("PCN administra DLCs sin tocar la versión del proyecto",
    creatorRoutes.includes("/creator/projects/:id/dlcs")
    && creatorRoutes.includes("/creator/projects/:id/dlcs/:dlcId")
    && creatorRoutes.includes("normalizeProjectDlcs")
    && !creatorRoutes.includes("project.version = dlc"));

record("el creador puede elegir dónde aparece la multimedia del DLC",
    dlcPublishing.includes('t(`dlcPublish.placement')
    && dlcPublishing.includes("placement")
    && dlcPublishing.includes('t("dlcPublish.createdNotice")')
    && updateMod.includes("DlcPublishing")
    && creator.includes("handleSaveFormDlc")
    && creator.includes("handleSaveDlc"));

record("ModView abre la vista completa del DLC y marca vistos con dos estados independientes",
    modView.includes("if (selectedDlc)")
    && modView.includes("markDlcSeen(dlc.id)")
    && modView.includes("markDlcTabSeen(mod.ID")
    && modView.includes("dlc-card-new")
    && modView.includes("tab-badge")
    && modView.includes("hasUnseenTabUpdates")
    && !modView.includes("selectedDlc ? ("));

record("el backend marca origen: initial en alta de proyecto y update en Actualizar Mod",
    creatorRoutes.includes("origin: 'initial'")
    && creatorRoutes.includes("origin: 'update'")
    && modDlcs.includes("origin: input.origin === 'update' ? 'update' : 'initial'"));

record("el formulario de DLCs no pide el mod: viene del contexto y se abre centrado",
    !dlcPublishing.includes("Mod publicado")
    && !dlcPublishing.includes("modOptions")
    && dlcPublishing.includes("formOpen")
    && dlcPublishing.includes("overlay")
    && dlcPublishing.includes("editingModId || modId")
    && creator.includes("dlcModId")
    && updateMod.includes("dlcModId"));

record("la vista del DLC reutiliza la estructura de Store: portada principal y tabs",
    dlcView.includes("ModView.module.css")
    && dlcView.includes("dlcCoverBlock")
    && dlcView.includes("dlc.tabInfo")
    && dlcView.includes("dlc.tabReviews")
    && dlcView.includes("modStyles[\"tabs\"]")
    && dlcView.includes("modStyles[\"info-area\"]"));

record("el formulario copia la estructura de Nuevo Mod y previsualiza sin guardar",
    dlcPublishing.includes('t("dlcPublish.information")')
    && dlcPublishing.includes('t("dlcPublish.releaseGroup")')
    && dlcPublishing.includes('t("dlcPublish.videosImages")')
    && dlcPublishing.includes("mediaGroupTitle")
    && dlcPublishing.includes("shots-grid")
    && dlcPublishing.includes("beginTileDrag")
    && dlcPublishing.includes('t("dlcPublish.newImageTile")')
    && dlcPublishing.includes('t("dlcPublish.newVideoTile")')
    && dlcPublishing.includes('t("dlcPublish.downloads")')
    && dlcPublishing.includes("downloadFile")
    && dlcPublishing.includes('t("dlcPublish.preview")')
    && dlcPublishing.includes("buildPreviewDlc")
    && dlcView.includes("preview")
    && dlcView.includes('t("dlc.infoTitle")')
    && !dlcView.includes("INFORMACIÓN DEL DLC"));

record("las URLs de imágenes pesadas no se truncan en cliente ni server",
    !dlcPure.includes("cleanText(input.url, 4096)")
    && !dlcPure.includes("cleanText(input.cover, 4096)")
    && !modDlcs.includes("cleanText(item?.url, 4096)")
    && !modDlcs.includes("cleanText(input.cover, 4096)")
    && dlcView.includes("media-gallery"));

record("el cliente normaliza dlcs del detalle y tiene helpers de reseñas de DLC",
    catalogApi.includes("normalizeDlc(entry")
    && catalogApi.includes("fetchDlcDetail")
    && catalogApi.includes("submitDlcReview"));

if (failed) {
    console.log("\nfallaron checks de store/dlc");
    process.exit(1);
}
console.log("store dlc ok");
