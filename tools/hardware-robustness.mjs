/**
 * Prisma Launcher — Script de robustez de hardware (ítem 9 del checklist)
 *
 * Efectúa un análisis estático de las hojas de estilo para detectar valores
 * fijos en píxeles que pueden provocar overflow o recortes cuando Windows
 * está al 125% o 150% de escala (DSF 1.25 / 1.5).
 *
 * No requiere CDP, ni trackpad físico, ni reinicio de sesión. Genera un
 * reporte de riesgos y una lista de verificación manual para cuando se
 * pueda probar en el SO real con esas escalas y con trackpad.
 *
 * Uso:
 *   node tools/hardware-robustness.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SRC_DIR = path.join(ROOT, 'src');
const EXTENSIONS = ['.css', '.module.css'];

// Umbrales: valores fijos en px que, al multiplicarse por 1.25 o 1.5,
// pueden romper layouts si no hay contenedor flexible o max-width.
const FIXED_VALUE_THRESHOLD = 400; // px

// Selectores conocidos que el launcher usa como contenedores principales.
const MAIN_CONTAINERS = [
    '.main-content',
    '.creator',
    '.creatorProfile',
    '.desktop-countdown',
    '.library-countdown',
    '.card-wrap',
    '.release-badge',
];

const results = {
    filesScanned: 0,
    fixedValues: [],
    containers: [],
    risks: [],
};

function scanFile(filePath) {
    const css = fs.readFileSync(filePath, 'utf8');
    results.filesScanned += 1;

    // Buscar valores fijos en px en width, height, min-width, min-height,
    // max-width, max-height, padding, margin, gap, font-size, etc.
    const declarations = css.match(/([\w-]+)\s*:\s*([^;}]+)/g) || [];

    for (const decl of declarations) {
        const [prop, val] = decl.split(':').map(s => s.trim());
        const numMatch = val.match(/^(\d+(?:\.\d+)?)px$/);
        if (!numMatch) continue;

        const px = parseFloat(numMatch[1]);
        if (px < FIXED_VALUE_THRESHOLD) continue;

        const scaled125 = px * 1.25;
        const scaled150 = px * 1.5;

        results.fixedValues.push({
            file: path.relative(ROOT, filePath),
            property: prop,
            value: val,
            px,
            at125: scaled125,
            at150: scaled150,
            risk: scaled150 > 800 ? 'high' : scaled125 > 600 ? 'medium' : 'low',
        });
    }

    // Buscar contenedores principales mencionados en el CSS
    for (const container of MAIN_CONTAINERS) {
        if (css.includes(container) && !results.containers.includes(container)) {
            results.containers.push(container);
        }
    }
}

function walkDir(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkDir(full);
        } else if (EXTENSIONS.includes(entry.name.slice(-4)) || entry.name.endsWith('.module.css')) {
            scanFile(full);
        }
    }
}

// --- Ejecutar escaneo ---
walkDir(SRC_DIR);

// --- Evaluar riesgos ---
const highRisk = results.fixedValues.filter(r => r.risk === 'high');
const mediumRisk = results.fixedValues.filter(r => r.risk === 'medium');

if (highRisk.length > 0) {
    results.risks.push({
        level: 'high',
        message: `${highRisk.length} valor(es) fijo(es) >${FIXED_VALUE_THRESHOLD}px que superan 800px al 150%. Posible overflow en contenedores fijos.`,
        items: highRisk,
    });
}

if (mediumRisk.length > 0) {
    results.risks.push({
        level: 'medium',
        message: `${mediumRisk.length} valor(es) fijo(es) que superan 600px al 125%. Revisar si el contenedor permite scroll o ajuste.`,
        items: mediumRisk,
    });
}

if (results.fixedValues.length === 0) {
    results.risks.push({
        level: 'info',
        message: 'No se detectaron valores fijos grandes en CSS. El layout parece fluido.',
    });
}

// --- Salida ---
console.log('=== PRISMA LAUNCHER — ROBUSTEZ DE HARDWARE ===');
console.log(`Archivos CSS escaneados: ${results.filesScanned}`);
console.log(`Valores fijos >${FIXED_VALUE_THRESHOLD}px encontrados: ${results.fixedValues.length}`);
console.log(`Contenedores principales detectados: ${results.containers.length}`);
console.log('');

if (results.containers.length > 0) {
    console.log('Contenedores principales:');
    for (const c of results.containers) {
        console.log(`  - ${c}`);
    }
    console.log('');
}

if (results.fixedValues.length > 0) {
    console.log('Valores fijos en px (ordenados por riesgo):');
    for (const r of results.fixedValues.sort((a, b) => b.at150 - a.at150)) {
        console.log(
            `  [${r.risk.toUpperCase()}] ${r.file} · ${r.property}: ${r.value} ` +
            `→ 125%: ${r.at125.toFixed(1)}px · 150%: ${r.at150.toFixed(1)}px`
        );
    }
    console.log('');
}

for (const risk of results.risks) {
    console.log(`[${risk.level.toUpperCase()}] ${risk.message}`);
    if (risk.items && risk.items.length > 0 && risk.level !== 'info') {
        for (const item of risk.items.slice(0, 5)) {
            console.log(`    • ${item.file} · ${item.property}: ${item.value}`);
        }
    }
    console.log('');
}

// --- Lista de verificación manual ---
console.log('=== LISTA DE VERIFICACIÓN MANUAL (125% / 150% + trackpad físico) ===');
console.log('1. Cambiar escala de Windows a 125% (Configuración → Pantalla → Escala).');
console.log('2. Cerrar sesión y volver a entrar (aplica DSF a toda la sesión).');
console.log('3. Abrir el launcher (npm run tauri dev o portable).');
console.log('4. Recorrer vistas: Store, Library, Creator, Configuration, ModView, detalle de mod.');
console.log('5. Verificar:');
console.log('   - Sin overflow horizontal (barra de scroll lateral no deseada).');
console.log('   - Texto no recortado en botones, tarjetas, encabezados.');
console.log('   - Tap targets (botones, checkboxes) no se solapan.');
console.log('   - Rueda de mouse scrollea .main-content correctamente.');
console.log('6. Repetir a 150%.');
console.log('7. Repetir con trackpad físico (gestos de dos dedos, pinch-to-zoom si aplica).');
console.log('8. Si algo falla, anotar archivo CSS y selector, luego ajustar a unidades relativas (rem, %, fr, clamp).');
console.log('');

fs.writeFileSync(
    path.join(ROOT, 'tools/hardware-robustness-report.json'),
    JSON.stringify(results, null, 2)
);
console.log('Reporte guardado en: tools/hardware-robustness-report.json');
