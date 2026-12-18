import { readFileSync } from "node:fs";
import { COUNTDOWN_REFRESH_MS, countdownLabel, formatCountdown } from "../src/utils/countdown.js";

let failed = false;

function record(name, ok, detail = null) {
    console.log(`${ok ? "✅" : "❌"} ${name}`);
    if (!ok) {
        if (detail) console.log(`   ${detail}`);
        failed = true;
    }
}

function source(relativePath) {
    return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function cssBlock(css, selector) {
    const match = css.match(new RegExp(`\\.${selector}\\s*\\{([\\s\\S]*?)\\}`));
    return match ? match[1] : "";
}

const future = new Date(Date.now() + 2 * 86400000 + 3 * 3600000 + 4 * 60000 + 10000).toISOString();

record("refresh del conteo = 30 s", COUNTDOWN_REFRESH_MS === 30000);
record("formatCountdown devuelve días, horas y minutos", formatCountdown(future) === "2d 03h 04m", String(formatCountdown(future)));
record("fecha pasada no genera conteo", formatCountdown(new Date(Date.now() - 1000).toISOString()) === null);
record("fecha inválida no genera conteo", formatCountdown("not-a-date") === null);
record("fecha vacía no genera conteo", formatCountdown("") === null);
record("Conteo silencioso oculta el badge", countdownLabel(future, false) === null);
record("Conteo visible muestra el badge", /^\d+d \d{2}h \d{2}m$/.test(countdownLabel(future, true) || ""));
record("mods legacy sin flag mantienen el badge", /^\d+d \d{2}h \d{2}m$/.test(countdownLabel(future) || ""));

const card = source("../src/components/Card.jsx");
const store = source("../src/components/Store.jsx");
const modView = source("../src/components/ModView.jsx");
const modViewCss = source("../src/components/ModView.module.css");
const catalog = source("../server/mock/catalog.mock-source.js");
const preview = source("../src/components/CreatorPreview.jsx");
const previewCss = source("../src/components/CreatorPreview.module.css");
const updateMod = source("../src/components/UpdateMod/UpdateMod.jsx");
const packageJson = JSON.parse(source("../package.json"));

record("Card usa el hook compartido y acepta countdownBadge",
    card.includes('import { useCountdown } from "../utils/countdown.js";')
    && card.includes("const countdown = useCountdown(releasedate, countdownBadge);")
    && /function Card\(\{[^}]*\bcountdownBadge\b/.test(card)
    && !card.includes("function formatCountdown"));

record("Store propaga m_countdownbadge en las dos listas de tarjetas",
    (store.match(/countdownBadge=\{mod\.m_countdownbadge\}/g) || []).length === 2);

record("ModView calcula y renderiza el badge de lanzamiento",
    modView.includes('import { useCountdown } from "../utils/countdown.js";')
    && modView.includes("const countdown = useCountdown(mod.m_releasedate, mod.m_countdownbadge);")
    && modView.includes('{countdown && <span className={styles["release-badge"]}>Lanzamiento en {countdown}</span>}'));

const bannerBlock = modView.match(/className=\{styles\["banner"\]\}[\s\S]*?<\/div>/)?.[0] || "";
const titleRowBlock = modView.match(/className=\{styles\["title-row"\]\}[\s\S]*?<\/div>/)?.[0] || "";
record("ModView coloca el badge dentro del banner, no en el título",
    bannerBlock.includes('styles["release-badge"]')
    && !titleRowBlock.includes('styles["release-badge"]'));

const releaseCss = cssBlock(modViewCss, "release-badge");
record("release-badge reutiliza tokens rojos y de texto",
    releaseCss.includes("var(--c-red-1")
    && releaseCss.includes("var(--c-red-2")
    && releaseCss.includes("var(--c-gris-17"));
record("release-badge no añade gradiente, sombra ni borde redondeado",
    !/linear-gradient|radial-gradient|box-shadow|border-radius/.test(releaseCss));
record("release-badge se ancla arriba a la derecha y se amplía",
    /position:\s*absolute/.test(releaseCss)
    && /top:\s*16px/.test(releaseCss)
    && /right:\s*16px/.test(releaseCss)
    && /font-size:\s*18px/.test(releaseCss)
    && /padding:\s*10px 16px/.test(releaseCss));

record("el catálogo mock expone m_countdownbadge en el payload",
    catalog.includes("m_countdownbadge: true")
    && catalog.includes("m_countdownbadge: false")
    && catalog.includes("m_countdownbadge: mod.m_countdownbadge !== false"));

record("la semilla de Syndicate usa una fecha fija de countdown (no el 3h34m eterno al arrancar)",
    catalog.includes("const COUNTDOWN_SEED_TARGET = '2026-12-18T19:00:00.000Z';")
    && /m_releasedate: COUNTDOWN_SEED_TARGET,[\s\S]*?m_countdownbadge: true/.test(catalog)
    && !catalog.includes("Date.now() + (3 * 60 + 34)"));

record("CreatorPreview calcula el conteo una sola vez",
    preview.includes('import { useCountdown } from "../utils/countdown.js";')
    && preview.includes("const previewReleaseIso = (() => {")
    && preview.includes("zonedTimeToInstant(form.releaseDate, form.releaseTimezone)")
    && preview.includes("const countdown = useCountdown(previewReleaseIso, countdownVisible);")
    && (preview.match(/useCountdown\(/g) || []).length === 1
    && /form\.releaseMode !== "scheduled"[\s\S]*\? false[\s\S]*: form\.countdownBadge/.test(preview)
    && (preview.match(/countdown=\{countdown\}/g) || []).length >= 3);

record("las tres vistas de CreatorPreview renderizan el badge",
    preview.includes("Lanzamiento en {countdown}")
    && (preview.match(/<CountdownBadge\s/g) || []).length === 3);

const storeBannerStart = preview.indexOf('title="Cambiar banner de la Store"');
const storeBannerBlock = preview.slice(storeBannerStart, preview.indexOf("</button>", storeBannerStart));
record("StorePreview coloca el badge en su banner, no en el título",
    storeBannerBlock.includes('modViewStyles["release-badge"]')
    && !/title-row[\s\S]*?release-badge/.test(preview));

const previewBadgeCss = cssBlock(previewCss, "countdown-badge");
record("countdown-badge de preview usa tokens y sin decoración añadida",
    previewBadgeCss.includes("var(--c-red-1")
    && previewBadgeCss.includes("var(--c-red-2")
    && previewBadgeCss.includes("var(--c-gris-17")
    && !/linear-gradient|radial-gradient|box-shadow|border-radius/.test(previewBadgeCss));
record("Biblioteca superpone el badge sobre la card",
    /\.card-wrap\s*\{[^}]*position:\s*relative/.test(previewCss)
    && /\.library-countdown\s*\{[^}]*position:\s*absolute/.test(previewCss));

record("UpdateMod envía la visibilidad correcta a CreatorPreview",
    updateMod.includes('countdownBadge: form.releaseMode === "scheduled" && form.countdownMode === "visible"'));

record("npm test ejecuta el contrato del badge",
    packageJson.scripts.test.includes("node tests/countdownBadge.test.mjs"));

if (failed) {
    process.exitCode = 1;
}
