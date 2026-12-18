import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { detailFor, reviewsSummary } from "../server/mock/catalog.mock-source.js";
import {
    REVIEW_LIMITS,
    createModReviewService,
    validateReviewInput
} from "../server/mock/modReviews.snapshot.js";
import {
    normalizeModReviews,
    normalizeReview,
    REVIEW_ERRORS,
    submitModReview
} from "../src/utils/catalogApi.js";
import { formatPlaytime, formatPlaytimeStat } from "../src/utils/playtime.js";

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

const tempRoot = mkdtempSync(path.join(os.tmpdir(), "prisma-reviews-"));
const storeFile = path.join(tempRoot, "mod-reviews.json");

// --- Servicio sembrado -----------------------------------------------------

const service = createModReviewService(storeFile);

const syndicate = service.summaryFor(1);
const neon = service.summaryFor(2);
record("la siembra mantiene el promedio del catálogo en Syndicate",
    syndicate.count === 8
    && Math.abs(syndicate.average - 3.8) < 0.001
    && Math.abs(reviewsSummary({ m_ratingAverage: 7.5, m_ratingCount: 8 }).average - syndicate.average) < 0.001);

record("la siembra mantiene el promedio del catálogo en Neon Drift",
    neon.count === 4
    && Math.abs(neon.average - 3.0) < 0.001
    && Math.abs(reviewsSummary({ m_ratingAverage: 6.0, m_ratingCount: 4 }).average - neon.average) < 0.001);

record("el listado llega ordenado de la más nueva a la más vieja",
    service.listFor(1).every((review, index, list) =>
        index === 0 || String(list[index - 1].createdAt) >= String(review.createdAt)));

record("cada reseña trae autor, estrellas, texto y horas",
    service.listFor(1).every((review) =>
        review.author
        && Number.isInteger(review.rating)
        && review.rating >= 1
        && review.rating <= 5
        && review.text.length >= REVIEW_LIMITS.minText
        && Number.isInteger(review.playtimeSeconds)));

record("un mod sin reseñas devuelve resumen vacío",
    service.summaryFor(999).count === 0 && service.summaryFor(999).average === 0);

record("reviewByUser encuentra la reseña propia y no la de otro",
    service.reviewByUser(1, "seed-player-1")?.author === "Vega"
    && service.reviewByUser(1, "nadie") === null);

// --- Validación ------------------------------------------------------------

const validInput = {
    userId: "tester-1",
    author: "Tester",
    rating: 5,
    text: "Una reseña suficientemente larga para pasar la validación.",
    playtimeSeconds: 7200
};

record("la validación acepta una reseña completa",
    validateReviewInput(validInput).ok === true
    && validateReviewInput(validInput).value.playtimeSeconds === 7200);

record("la validación rechaza estrellas fuera de rango",
    validateReviewInput({ ...validInput, rating: 0 }).error === "invalid_rating"
    && validateReviewInput({ ...validInput, rating: 6 }).error === "invalid_rating"
    && validateReviewInput({ ...validInput, rating: 3.5 }).error === "invalid_rating");

record("la validación rechaza texto corto y texto gigante",
    validateReviewInput({ ...validInput, text: "corto" }).error === "invalid_review_text"
    && validateReviewInput({ ...validInput, text: "x".repeat(REVIEW_LIMITS.maxText + 1) }).error === "invalid_review_text");

record("la validación rechaza autor o usuario ausente",
    validateReviewInput({ ...validInput, author: "" }).error === "invalid_author"
    && validateReviewInput({ ...validInput, userId: "" }).error === "invalid_author");

record("la validación normaliza horas negativas a cero",
    validateReviewInput({ ...validInput, playtimeSeconds: -30 }).value.playtimeSeconds === 0);

// --- Alta y edición --------------------------------------------------------

const created = service.upsert(1, validInput);
record("el alta crea la reseña y suma al resumen",
    created.ok === true
    && created.created === true
    && service.summaryFor(1).count === 9
    && service.reviewByUser(1, "tester-1").rating === 5);

const updated = service.upsert(1, { ...validInput, rating: 4, text: "Cambié de opinión después de jugar el parche nuevo." });
record("el segundo envío del mismo usuario actualiza sin duplicar",
    updated.ok === true
    && updated.created === false
    && service.summaryFor(1).count === 9
    && service.listFor(1).filter((review) => review.userId === "tester-1").length === 1
    && service.reviewByUser(1, "tester-1").rating === 4);

const reloaded = createModReviewService(storeFile);
record("las reseñas persisten al recrear el servicio",
    reloaded.summaryFor(1).count === 9
    && reloaded.reviewByUser(1, "tester-1").text.startsWith("Cambié de opinión"));

record("un mod inexistente en el alta falla con mod_not_found",
    service.upsert(0, validInput).error === "mod_not_found");

// --- Ruta y cliente --------------------------------------------------------

const routes = source("../server/mock/launcherRoutes.snapshot.js");
record("la ruta lista reseñas con 404 para mod inexistente",
    routes.includes("/mods/:id/reviews")
    && routes.includes("modReviews.listFor(mod.m_id)")
    && routes.includes("status(404).json({ error: 'mod_not_found' })"));

record("la ruta de alta valida y responde 400 con el campo",
    routes.includes("modReviews.upsert(mod.m_id, req.body)")
    && routes.includes("status(400).json({ error: result.error, field: result.field || null })"));

record("el detalle usa el resumen de las reseñas escritas",
    routes.includes("const summary = modReviews.summaryFor(detail.item.ID)")
    && routes.includes("detail.reviews = summary"));

record("normalizeModReviews descarta reseñas inválidas y conserva el resumen",
    (() => {
        const normalized = normalizeModReviews({
            summary: { average: 4.2, count: 3 },
            items: [
                { id: "a", userId: "u", author: "A", rating: 4, text: "ok", playtimeSeconds: 3600 },
                { id: "b", userId: "u", author: "B", rating: 9, text: "mal" },
                null
            ]
        });
        return normalized.summary.average === 4.2
            && normalized.summary.count === 3
            && normalized.items.length === 1
            && normalized.items[0].rating === 4;
    })());

record("submitModReview envía identidad, estrellas, texto y horas",
    (() => {
        const client = source("../src/utils/catalogApi.js");
        return client.includes("jsonOptions(\"POST\", body)")
            && client.includes("userId: String(input?.userId || \"\")")
            && client.includes("playtimeSeconds: Math.max(0, Math.floor(Number(input?.playtimeSeconds) || 0))")
            && client.includes("REVIEW_ERRORS");
    })());

record("los errores del backend se traducen a español",
    REVIEW_ERRORS.invalid_rating.includes("1 a 5")
    && REVIEW_ERRORS.invalid_review_text.includes("10 y 2000"));

// --- Horas jugadas ---------------------------------------------------------

record("formatPlaytime muestra minutos y horas con coma decimal",
    formatPlaytime(0) === "0 min"
    && formatPlaytime(90) === "2 min"
    && formatPlaytime(3600) === "1 h"
    && formatPlaytime(45000) === "12,5 h"
    && formatPlaytimeStat(0) === "Sin registro");

// --- Contrato de la UI -----------------------------------------------------

const modView = source("../src/components/ModView.jsx");
record("ModView pide y publica reseñas por catalogApi",
    modView.includes("fetchModReviews")
    && modView.includes("submitModReview")
    && modView.includes("reviewStatus")
    && modView.includes("role=\"alert\"")
    && modView.includes("Reintentar"));

record("ModView exige estrellas y texto antes de publicar",
    modView.includes("REVIEW_LIMITS.minRating")
    && modView.includes("REVIEW_LIMITS.minText")
    && modView.includes("<textarea")
    && modView.includes("maxLength={REVIEW_LIMITS.maxText}"));

record("ModView muestra autor, estrellas, horas y texto de cada reseña",
    modView.includes("review.author")
    && modView.includes("formatPlaytime(review.playtimeSeconds)")
    && modView.includes("review.text")
    && modView.includes("Tu reseña"));

record("ModView muestra la calidad del mod según el rating", (() => {
    const expected = {
        1: "Poor",
        2: "Weak",
        3: "Mediocre",
        4: "Fair",
        5: "Decent",
        6: "Above average",
        7: "Good enough",
        8: "A Fun Time",
        9: "Very entertaining",
        10: "Great Experience"
    };
    return modView.includes("REVIEW_QUALITY_LABELS")
        && modView.includes("function getReviewQuality")
        && modView.includes('|| "Not there yet"')
        && modView.includes("review-gauge-quality")
        && Object.keys(expected).every((rating) => modView.includes(`${rating}: "${expected[rating]}"`));
})());

record("ModView reemplazó la calificación local por el formulario real",
    !modView.includes("userRating")
    && !modView.includes("setUserRating"));

const library = source("../src/components/Library.jsx");
const libraryCard = source("../src/components/LibraryCard.jsx");
record("Library permite ocultar las horas jugadas y lo recuerda",
    library.includes("prisma-library-playtime")
    && library.includes("showPlaytime")
    && library.includes("aria-pressed={!showPlaytime}")
    && library.includes("showPlaytime={showPlaytime}"));

record("LibraryCard pinta las horas solo si están visibles",
    libraryCard.includes("showPlaytime && Number(item.playSeconds) > 0")
    && libraryCard.includes("formatPlaytime(item.playSeconds)"));

const home = source("../src/components/Home.jsx");
const playView = source("../src/components/ModPlayView.jsx");
record("Home y ModPlayView lanzan con seguimiento de horas",
    home.includes("invoke(\"launch_mod\"")
    && playView.includes("invoke(\"launch_mod\"")
    && !home.includes("launch_executable")
    && !playView.includes("launch_executable"));

const rust = source("../src-tauri/src/lib.rs");
record("Rust acumula la sesión y emite el evento al terminar",
    rust.includes("fn launch_mod(")
    && rust.includes("fn add_mod_play_seconds(")
    && rust.includes("fn reconcile_play_session(")
    && rust.includes("\"prisma-mod-exited\"")
    && rust.includes("playSeconds")
    && rust.includes("launch_mod,"));

const downloads = source("../src/context/DownloadsContext.jsx");
record("DownloadsContext refresca la biblioteca al cerrarse el mod",
    downloads.includes("listen(\"prisma-mod-exited\"")
    && downloads.includes("refreshLibrary")
    && downloads.includes("get_installed_mods"));

const packageJson = JSON.parse(source("../package.json"));
record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/modReviews.test.mjs"));

rmSync(tempRoot, { recursive: true, force: true });

record("el backend bloquea reseñas antes del lanzamiento y en las 24 h siguientes",
    source("../server/Routes/mysqlCatalogRoutes.js").includes("REVIEW_COOLDOWN_MS")
    && source("../server/Routes/mysqlCatalogRoutes.js").includes("error: 'not_released'")
    && source("../server/Routes/mysqlCatalogRoutes.js").includes("error: 'review_cooldown'")
    && source("../server/Routes/mysqlCatalogRoutes.js").includes("modReleaseAt = Date.parse(toIsoDateTime(mod.release_date) || \"\")"));

if (failed) {
    process.exitCode = 1;
}
