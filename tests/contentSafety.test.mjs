// Chequeo de seguridad de imágenes y validación de videos del PCN.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { inspectImageDataUrl } from "../server/services/imageSafety.js";
import { normalizeVideoUrl } from "../server/utils/videoLinks.js";

const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const read = (relative) => readFileSync(path.join(root, relative), "utf8");

let failures = 0;
function record(name, fn) {
    try {
        fn();
        console.log(`  ✅ ${name}`);
    } catch (error) {
        failures += 1;
        console.log(`  ❌ ${name}: ${error.message}`);
    }
}

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const GIF_1X1 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString("base64");
const WEBP_HEAD = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 ")]).toString("base64");

record("acepta imágenes reales de los tipos permitidos", () => {
    const png = inspectImageDataUrl(`data:image/png;base64,${PNG_1X1}`);
    assert.equal(png.ok, true);
    assert.equal(png.width, 1);
    assert.equal(png.height, 1);
    assert.equal(inspectImageDataUrl(`data:image/gif;base64,${GIF_1X1}`).ok, true);
    assert.equal(inspectImageDataUrl(`data:image/jpeg;base64,${JPEG_HEAD}`).ok, true);
    assert.equal(inspectImageDataUrl(`data:image/webp;base64,${WEBP_HEAD}`).ok, true);
});

record("rechaza SVG, texto disfrazado y data URLs inválidos", () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
    assert.equal(inspectImageDataUrl(`data:image/svg+xml;base64,${svg}`).ok, false);
    const text = Buffer.from("no soy una imagen").toString("base64");
    assert.deepEqual(inspectImageDataUrl(`data:image/png;base64,${text}`), { ok: false, reason: "invalid_image" });
    assert.equal(inspectImageDataUrl("https://ejemplo.com/foto.png").ok, false);
    assert.equal(inspectImageDataUrl("").ok, false);
});

record("rechaza imágenes enormes por bytes o por dimensiones", () => {
    const huge = Buffer.alloc(9 * 1024 * 1024 + 16, 0x89).toString("base64");
    assert.equal(inspectImageDataUrl(`data:image/png;base64,${huge}`).reason, "image_too_large");
    const bytes = Buffer.from(PNG_1X1, "base64");
    bytes.writeUInt32BE(9000, 16); // ancho de la cabecera IHDR
    const giant = inspectImageDataUrl(`data:image/png;base64,${bytes.toString("base64")}`);
    assert.equal(giant.ok, false);
    assert.equal(giant.reason, "image_too_large");
});

record("los videos sólo aceptan proveedores conocidos por http(s)", () => {
    assert.ok(normalizeVideoUrl("https://www.youtube.com/watch?v=abc"));
    assert.ok(normalizeVideoUrl("https://youtu.be/abc"));
    assert.ok(normalizeVideoUrl("https://vimeo.com/123"));
    assert.equal(normalizeVideoUrl("javascript:alert(1)"), "");
    assert.equal(normalizeVideoUrl("ftp://youtube.com/x"), "");
    assert.equal(normalizeVideoUrl("https://sitio-arbitrario.com/video.mp4"), "");
    assert.equal(normalizeVideoUrl(""), "");
});

record("el server aplica ambos chequeos en el pipeline real", () => {
    const social = read("server/Routes/mysqlSocialRoutes.js");
    const projects = read("server/Routes/mysqlProjectsRoutes.js");
    assert.ok(social.includes("inspectImageDataUrl(image)"));
    assert.ok(social.includes("inspectImageDataUrl(avatar)"));
    assert.ok(social.includes("inspectImageDataUrl(banner)"));
    assert.ok(projects.includes("normalizeVideoUrl(url) !== ''"));
});

if (failures > 0) {
    console.log(`\n${failures} check(s) fallaron`);
    process.exitCode = 1;
} else {
    console.log("\ncontent safety ok");
}
