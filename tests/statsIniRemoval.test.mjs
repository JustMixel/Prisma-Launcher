import { readFileSync } from "node:fs";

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

const creator = source("../src/components/Creator.jsx");
const creatorCss = source("../src/components/Creator.module.css");
const routes = source("../server/mock/creatorRoutes.snapshot.js");
const rust = source("../src-tauri/src/lib.rs");
const packageJson = JSON.parse(source("../package.json"));

record("el formulario ya no tiene el campo .ini de estadísticas",
    !creator.includes('name="statsIni"')
    && !creator.includes("Archivo .ini de estadísticas")
    && !creator.includes("form.statsIni"));

record("el estado del formulario no guarda statsIni",
    !creator.includes("statsIni"));

record("el frontend ya no manda iniPath a Tauri",
    !creator.includes("iniPath")
    && /invoke\("validate_test_project", \{\s*executablePath: [\s\S]*?\}\)/.test(creator)
    && /invoke\("run_test_session", \{\s*executablePath: [\s\S]*?sessionId\s*\}\)/.test(creator));

const validateProjectSignature = rust.match(/fn validate_project\(([^)]*)\)/)?.[1] || "";
record("validate_project recibe solo la ruta del ejecutable",
    validateProjectSignature.replace(/\s+/g, " ").trim() === "executable_path: &str",
    validateProjectSignature);

record("el backend ya no valida archivos .ini",
    !rust.includes("ini_path")
    && !rust.includes("Archivo .ini")
    && !rust.includes("ini_trimmed")
    && !rust.includes('"ini",'));

const validateTestSignature = rust.match(/fn validate_test_project\(([^)]*)\)/)?.[1] || "";
record("validate_test_project conserva solo executablePath",
    validateTestSignature.replace(/\s+/g, " ").trim() === "executable_path: String",
    validateTestSignature);

const runSignature = rust.match(/fn run_test_session\(([\s\S]*?)\) -> Result/)?.[1] || "";
record("run_test_session conserva app, ejecutable y sesión",
    /app: tauri::AppHandle/.test(runSignature)
    && /executable_path: String/.test(runSignature)
    && /session_id: String/.test(runSignature)
    && !/ini/.test(runSignature),
    runSignature);

record("la validación sigue exigiendo ejecutable existente y extensión válida",
    rust.includes('"exe-defined"')
    && rust.includes('"exe-exists"')
    && rust.includes('"exe-extension"')
    && rust.includes('"exe-dir"')
    && rust.includes('"exe" | "bat" | "cmd" | "com"'));

record("la API de creator ya no expone ni escribe statsIni",
    !routes.includes("statsIni"));

record("el grid Versión/.ini se retiró del CSS",
    !creatorCss.includes(".form-grid"));

record("la suite queda registrada en npm test",
    packageJson.scripts.test.includes("node tests/statsIniRemoval.test.mjs"));

if (failed) {
    process.exitCode = 1;
}
