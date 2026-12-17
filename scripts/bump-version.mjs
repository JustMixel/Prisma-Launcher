// Bump de versión del launcher en los tres manifiestos (§12).
// Uso:
//   node scripts/bump-version.mjs --check        muestra las tres y si coinciden
//   node scripts/bump-version.mjs 1.2.3          fija 1.2.3 en los tres
// Fuentes: package.json, src-tauri/tauri.conf.json y src-tauri/Cargo.toml.
// La nota de la versión va en CHANGELOG.md (sección [x.y.z] del bump).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const PKG = join(ROOT, "package.json");
const TAURI_CONF = join(ROOT, "src-tauri", "tauri.conf.json");
const CARGO = join(ROOT, "src-tauri", "Cargo.toml");

function readVersions() {
    const pkg = JSON.parse(readFileSync(PKG, "utf8"));
    const conf = JSON.parse(readFileSync(TAURI_CONF, "utf8"));
    const cargoText = readFileSync(CARGO, "utf8");
    const cargoMatch = cargoText.match(/^version\s*=\s*"([^"]+)"/m);
    return {
        pkg: pkg.version,
        tauriConf: conf.version,
        cargo: cargoMatch ? cargoMatch[1] : null,
        cargoText
    };
}

const arg = process.argv[2];
if (arg === "--check") {
    const v = readVersions();
    console.log(`package.json:        ${v.pkg}`);
    console.log(`tauri.conf.json:     ${v.tauriConf}`);
    console.log(`src-tauri/Cargo.toml: ${v.cargo}`);
    const uniform = v.pkg === v.tauriConf && v.pkg === v.cargo;
    console.log(uniform ? "versiones alineadas" : "FALLO: versiones desalineadas");
    process.exit(uniform ? 0 : 1);
}

if (!arg || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(arg)) {
    console.error("uso: node scripts/bump-version.mjs --check | <x.y.z>");
    process.exit(1);
}

const pkg = JSON.parse(readFileSync(PKG, "utf8"));
pkg.version = arg;
writeFileSync(PKG, JSON.stringify(pkg, null, 2) + "\n", "utf8");

const conf = JSON.parse(readFileSync(TAURI_CONF, "utf8"));
conf.version = arg;
writeFileSync(TAURI_CONF, JSON.stringify(conf, null, 2) + "\n", "utf8");

const { cargoText } = readVersions();
writeFileSync(CARGO, cargoText.replace(/^version\s*=\s*"[^"]+"/m, `version = "${arg}"`), "utf8");

console.log(`versión fijada en ${arg} (package.json + tauri.conf.json + Cargo.toml).`);
console.log("No olvides la sección [" + arg + "] en CHANGELOG.md.");
