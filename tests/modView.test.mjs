import { readFileSync } from "node:fs";
import {
    detailFor,
    findMod,
    listMods,
    mediaFor,
    reviewsSummary,
    versionsFor
} from "../server/mock/catalog.mock-source.js";
import {
    CATALOG_API,
    fetchModDetail,
    normalizeModDetail
} from "../src/utils/catalogApi.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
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

// --- Catálogo compartido --------------------------------------------------

record("lista solo los mods publicados", listMods().every((mod) => mod.m_status === "published") && listMods().length === 2);

record("findMod resuelve por id numérico y devuelve null si no existe",
    findMod(1)?.m_name === "Syndicate: The Empire" && findMod("2")?.m_name === "Neon Drift" && findMod(999) === null);

record("versionsFor agrupa las versiones del mod",
    versionsFor(1).length === 2 && versionsFor(2).length === 2 && versionsFor(999).length === 0);

record("mediaFor devuelve galería y videos con forma estable",
    mediaFor(1).screenshots.length === 3
    && mediaFor(1).videos.length === 1
    && Array.isArray(mediaFor(2).screenshots)
    && mediaFor(2).videos.length === 0
    && mediaFor(999).screenshots.length === 0
    && mediaFor(999).videos.length === 0);

record("reviewsSummary pasa el promedio histórico a estrellas",
    Math.abs(reviewsSummary({ m_ratingAverage: 7.5, m_ratingCount: 8 }).average - 3.8) < 0.001
    && reviewsSummary({ m_ratingAverage: 7.5, m_ratingCount: 8 }).count === 8);

record("reviewsSummary sin votos devuelve 0/0",
    reviewsSummary({ m_ratingAverage: 7.5, m_ratingCount: 0 }).average === 0
    && reviewsSummary({}).count === 0);

const detail = detailFor(1);
record("detailFor entrega item legacy + includes + versiones + media + reseñas",
    detail !== null
    && detail.item.ID === 1
    && detail.item.m_cover === "http://localhost:3000/static/placeholders/cover-mod-1.svg"
    && typeof detail.includes.assets === "object"
    && detail.versions.length === 2
    && detail.media.screenshots.length === 3
    && detail.media.videos.length === 1
    && detail.reviews.count === 8);

record("detailFor inexistente devuelve null", detailFor(999) === null);

// --- Ruta del detalle -----------------------------------------------------

const routes = source("../server/mock/launcherRoutes.snapshot.js");
record("launcherRoutes delega el detalle en el catálogo",
    routes.includes("detailFor(req.params.id)")
    && routes.includes("res.json(detail)")
    && !routes.includes("const mods ="));
record("detalle inexistente responde 404 con error json",
    /status\(404\)\.json\(\{ error: 'mod_not_found' \}\)/.test(routes));
record("las versiones conservan su ruta propia con 404 json",
    routes.includes("/mods/:id/versions") && routes.includes("versionsFor(mod.m_id)"));

// --- Cliente --------------------------------------------------------------

record("catalogApi reutiliza la base del backend", CATALOG_API === "http://localhost:3000/api");

record("normalizeModDetail completa la forma del detalle",
    normalizeModDetail({ item: { ID: 3 } }).versions.length === 0
    && normalizeModDetail({ item: { ID: 3 } }).media.videos.length === 0
    && normalizeModDetail({ item: { ID: 3 } }).reviews.average === 0);

record("normalizeModDetail rechaza payloads sin item",
    (() => {
        try {
            normalizeModDetail({}, 1);
            return false;
        } catch (error) {
            return error.message === "mod_not_found";
        }
    })());

record("normalizeModDetail rechaza un id que no coincide",
    (() => {
        try {
            normalizeModDetail({ item: { ID: 1 } }, 2);
            return false;
        } catch (error) {
            return error.message === "mod_not_found";
        }
    })());

const originalFetch = globalThis.fetch;
const requested = [];

globalThis.fetch = async (url) => {
    requested.push(String(url));
    return {
        ok: true,
        status: 200,
        json: async () => ({
            item: { ID: 4, m_name: "Detalle" },
            versions: [{ id: 9 }],
            media: { screenshots: [{ id: 1 }], videos: [] },
            reviews: { average: 4.5, count: 2 }
        })
    };
};

const fetched = await fetchModDetail(4);
record("fetchModDetail pide /api/mods/:id y normaliza la respuesta",
    requested[0] === `${CATALOG_API}/mods/4`
    && fetched.item.ID === 4
    && fetched.versions.length === 1
    && fetched.media.screenshots.length === 1
    && fetched.reviews.average === 4.5);

globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    json: async () => ({ error: "mod_not_found" })
});

record("fetchModDetail traduce el 404 del mod",
    await (async () => {
        try {
            await fetchModDetail(4);
            return false;
        } catch (error) {
            return error.message === "El mod ya no está disponible.";
        }
    })());

globalThis.fetch = originalFetch;

// --- ModView --------------------------------------------------------------

const modView = source("../src/components/ModView.jsx");
const modViewCss = source("../src/components/ModView.module.css");

record("ModView consume el detalle por catalogApi y no hardcodea el backend",
    modView.includes('from "../utils/catalogApi.js"')
    && modView.includes("fetchModDetail")
    && modView.includes("await fetchModDetail(mod.ID)")
    && !modView.includes("http://localhost:3000"));

record("ModView ya no pide las versiones por su cuenta",
    !modView.includes("/versions")
    && modView.includes("const versions = detailReady ? detail.versions : [];"));

record("ModView maneja carga, error y reintento",
    modView.includes('const [detailStatus, setDetailStatus] = useState("loading")')
    && modView.includes('setDetailStatus("error")')
    && modView.includes('setDetailStatus("ready")')
    && modView.includes('role="alert"')
    && modView.includes("Reintentar")
    && modView.includes("retryDetail"));

record("ModView usa el detalle como fuente y el mod recibido como respaldo",
    modView.includes("const detailMatches = Boolean(detail?.item)")
    && modView.includes("const view = detailMatches ? detail.item : mod;")
    && modView.includes("const detailReady = detailStatus === \"ready\" && detailMatches;"));

record("ModView pinta las pestañas en español",
    modView.includes('Info: "Información"')
    && modView.includes('Media: "Media"')
    && modView.includes('Updates: "Actualizaciones"')
    && modView.includes('Reviews: "Reseñas"'));

record("ModView consume el media del detalle para la galería y los videos",
    modView.includes("const media = detailReady ? detail.media : { screenshots: [], videos: [] };")
    && modView.includes("activeTab === \"Media\"")
    && modView.includes("detail.media")
    && modView.includes("media.screenshots.map")
    && modView.includes("media.videos.map")
    && modView.includes("setLightbox(shot)")
    && modView.includes("setLightbox(video)")
    && modView.includes("media-lightbox"));

record("ModView sin capturas ni videos publicados muestra el estado vacío",
    modView.includes("Todavía no hay capturas ni videos publicados."));

record("ModView renombró la pestaña Videos por Media y el panel de la pestaña",
    !modView.includes('Videos: "Videos"')
    && modView.includes(">MEDIA</h2>")
    && !modView.includes(">VIDEOS</h2>"));

record("ModView navega el lightbox entre los items de media",
    modView.includes("const mediaSequence = [...media.screenshots, ...media.videos];")
    && modView.includes("media-lightbox-nav")
    && modView.includes("media-lightbox-nav-btn")
    && modView.includes("prevLightboxItem")
    && modView.includes("nextLightboxItem")
    && modView.includes("setLightbox(prevLightboxItem)")
    && modView.includes("setLightbox(nextLightboxItem)"));

record("ModView ya no marca la pestaña Media ni los items con punto dorado",
    !modView.includes("tab-dot")
    && !modView.includes("media-dot")
    && !modView.includes("is_new"));

record("el aviso de error se estiliza con tokens y sin decoración",
    !/border-radius|linear-gradient|box-shadow/.test(
        modViewCss.match(/\.detail-error\s*\{([\s\S]*?)\}/)?.[1] || ""
    )
    && modViewCss.includes(".detail-retry:focus-visible"));

record("el lightbox de medios se estiliza con tokens y sin decoración",
    !/border-radius|linear-gradient|box-shadow/.test(
        modViewCss.match(/\.media-lightbox\s*\{([\s\S]*?)\}/)?.[1] || ""
    )
    && modViewCss.includes(".media-lightbox-frame")
    && modViewCss.includes(".media-gallery"));

record("el CSS del lightbox-nav está definido",
    modViewCss.includes(".media-lightbox-nav")
    && modViewCss.includes(".media-lightbox-nav-btn")
    && !modViewCss.includes(".media-nav")
    && !modViewCss.includes(".tab-dot")
    && !modViewCss.includes(".media-dot"));

record("el video del catálogo usa la URL de watch de YouTube y su thumbnail",
    detail.media.videos.length === 1
    && detail.media.videos[0].provider === "youtube"
    && detail.media.videos[0].url === "https://www.youtube.com/watch?v=lyghtQ84Q-8"
    && detail.media.videos[0].thumbnail === "https://img.youtube.com/vi/lyghtQ84Q-8/hqdefault.jpg");

record("videoEmbedSrc arma el embed de YouTube desde v=",
    modView.includes("https://www.youtube.com/embed/")
    && modView.includes("[?&]v="));

record("la lista de videos usa la thumbnail del video con fallback de YouTube",
    modView.includes("function videoThumbnailSrc")
    && modView.includes("src={videoThumbnailSrc(video)}"));

record("el lightbox muestra nombre y descripción centrados bajo la imagen",
    modView.includes('const lightboxItemName = lightbox ? (lightbox.name || lightbox.title || lightbox.caption || "") : "";')
    && modView.includes('const lightboxItemDescription = lightbox ? (lightbox.description || lightbox.desc || "") : "";')
    && modView.includes("media-lightbox-caption")
    && modView.includes("media-lightbox-caption-name")
    && modView.includes("media-lightbox-caption-desc"));

record("el CSS del caption del lightbox está definido y el lightbox apila en columna",
    modViewCss.includes(".media-lightbox-caption")
    && modViewCss.includes(".media-lightbox-caption-name")
    && modViewCss.includes(".media-lightbox-caption-desc")
    && (modViewCss.match(/\.media-lightbox\s*\{([\s\S]*?)\}/)?.[1] || "").includes("flex-direction: column"));

record("el medidor de reseñas no tiene ticks, la aguja es un triángulo y la barra tiene grosor 3x con gradiente",
    !modView.includes("GAUGE_TICKS")
    && !modView.includes("review-gauge-tick")
    && modView.includes("linearGradient")
    && modView.includes('id="reviewGaugeGradient"')
    && modView.includes("points={needlePoints}")
    && modView.includes('stroke="url(#reviewGaugeGradient)"')
    && (modViewCss.match(/\.review-gauge-track\s*\{([\s\S]*?)\}/)?.[1] || "").includes("stroke-width: 21")
    && !modViewCss.includes(".review-gauge-tick")
    && !modViewCss.includes(".review-gauge-needle")
    && !modViewCss.includes(".review-gauge-hub"));

record("La sección del medidor se llama Puntaje",
    modView.includes(">Puntaje</h2>"));

const packageJson = JSON.parse(source("../package.json"));
record("con lanzamiento pendiente no se descarga ni se reseña (anti bombing)",
    modView.includes("const releasePending = Number.isFinite(releaseTime) && releaseTime > Date.now();")
    && modView.includes("disabled={releasePending}")
    && modView.includes("Espera a que el mod se publique para reseñar.")
    && modView.includes("Espera 1 día desde la publicación para escribir tu reseña.")
    && modView.includes('code === "review_cooldown"')
    && modView.includes("!reviewsLocked"));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/modView.test.mjs"));

if (failed) {
    process.exitCode = 1;
}
