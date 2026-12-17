import { readFileSync } from "node:fs";
import { parseTermsDocument } from "../src/utils/termsDocument.js";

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

const terms = source("../src/utils/terms.js");
const parser = source("../src/utils/termsDocument.js");
const component = source("../src/components/TermsOfService.jsx");
const componentCss = source("../src/components/TermsOfService.module.css");
const firstRun = source("../src/components/FirstRunSetup.jsx");
const app = source("../src/App.jsx");
const settings = source("../src/utils/settings.js");
const rust = source("../src-tauri/src/lib.rs");
const esText = source("../src/content/terms/es.txt");
const enText = source("../src/content/terms/en.txt");

const esBlocks = parseTermsDocument(esText);
const enBlocks = parseTermsDocument(enText);
const esHeadings = esBlocks.filter((block) => block.type === "heading");
const enHeadings = enBlocks.filter((block) => block.type === "heading");

record("el parser produce título, secciones, metadatos y contacto",
    esBlocks[0]?.type === "title"
    && esHeadings.length >= 8
    && esBlocks.some((block) => block.type === "meta")
    && esBlocks.some((block) => block.type === "contact")
    && parser.includes("export function parseTermsDocument"));

record("el documento existe en español e inglés con la misma estructura",
    esText.length > 1200
    && enText.length > 1200
    && esHeadings.length === enHeadings.length
    && esText.includes("Versión del documento")
    && enText.includes("Document version"));

record("terms.js versiona el documento y resuelve el idioma",
    terms.includes("export const TERMS_VERSION")
    && /TERMS_VERSION = "\d{4}-\d{2}-\d{2}"/.test(terms)
    && terms.includes("export const TERMS_LANGUAGES")
    && terms.includes("export function resolveTermsLanguage")
    && terms.includes("export function hasAcceptedCurrentTerms")
    && terms.includes("export function getTermsUi")
    && terms.includes("es: {")
    && terms.includes("en: {")
    && settings.includes("termsLanguage: \"prisma-terms-language\""));

record("hasAcceptedCurrentTerms compara contra la versión vigente",
    terms.includes("String(storedVersion || \"\").trim() === TERMS_VERSION"));

record("TermsOfService es bloqueante y ofrece Aceptar y Rechazar",
    component.includes("role=\"dialog\"")
    && component.includes("aria-modal=\"true\"")
    && component.includes("onAccept")
    && component.includes("onReject")
    && component.includes("accept-btn")
    && component.includes("reject-btn")
    && component.includes("start_window_drag")
    && componentCss.includes(".document")
    && componentCss.includes("overflow-y: auto"));

record("el setup pide el nombre y después los términos",
    firstRun.includes("setPhase(\"terms\")")
    && firstRun.includes("resize_setup_window")
    && firstRun.includes("await invoke(\"accept_terms\"")
    && firstRun.includes("await invoke(\"complete_setup\")")
    && firstRun.includes("handleRejectTerms")
    && firstRun.includes("exit_app")
    // complete_setup ya no se ejecuta al guardar el nombre
    && firstRun.indexOf("save_user_name") < firstRun.indexOf("accept_terms"));

record("una versión nueva del documento reabre el gate en la ventana principal",
    app.includes("TermsOfService")
    && app.includes("hasAcceptedCurrentTerms(launchState.terms_version)")
    && app.includes("invoke(\"accept_terms\"")
    && app.includes("resolveTermsLanguage(readSetting(SETTINGS_KEYS.termsLanguage))"));

record("Rust persiste la aceptación sin perder el nombre",
    rust.includes("pub terms_version: Option<String>")
    && rust.includes("#[serde(default)]\n    terms_version: Option<String>")
    && rust.includes("fn accept_terms(")
    && rust.includes("fn resize_setup_window(")
    && rust.includes("fn write_user_data(")
    && rust.includes("let terms_version = read_user_data().and_then(|data| data.terms_version);")
    && rust.includes("accept_terms,")
    && rust.includes("resize_setup_window,"));

record("la aceptación falla si no existe usuario",
    rust.includes("No hay un usuario configurado para registrar los términos."));

if (failed) {
    process.exit(1);
}

console.log("terms ok");
