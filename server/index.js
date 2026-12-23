import "dotenv/config";
import express from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import createMysqlAuthRouter from "./Routes/mysqlAuthRoutes.js";
import createMysqlPlatformRouter from "./Routes/mysqlPlatformRoutes.js";
import createMysqlProjectsRouter from "./Routes/mysqlProjectsRoutes.js";
import createMysqlMediaDlcsRouter from "./Routes/mysqlMediaDlcsRoutes.js";
import createMysqlMessagesRouter from "./Routes/mysqlMessagesRoutes.js";
import createMysqlTestingRouter from "./Routes/mysqlTestingRoutes.js";
import createMysqlCatalogRouter from "./Routes/mysqlCatalogRoutes.js";
import createMysqlModerationRouter from "./Routes/mysqlModerationRoutes.js";
import createMysqlSocialRouter from "./Routes/mysqlSocialRoutes.js";
import { getInstanceInfo } from "./services/instanceInfo.js";
import { getOrCreateTenantServer, query } from "./db/mysql/pool.js";
import { runMigrations } from "./db/mysql/runMigrations.js";
import { describeError } from "./utils/errorCatalog.js";

// Backend de datos: MySQL es el único motor desde el paso 2 del
// secuestro (§223; el mock quedó en server/mock/ como snapshots).
// Sin variable: MySQL si el tenant de la instancia ya está sembrado;
// si no, el arranque falla con el remedio en el mensaje (nunca se
// auto-crea un tenant vacío en modo auto). =mysql fuerza y auto-crea;
// =mock ya no existe (error explícito al arrancar).
const BACKEND_MODE = process.env.PRISMA_DATA_BACKEND === 'mock'
    ? 'mock'
    : process.env.PRISMA_DATA_BACKEND === 'mysql' ? 'mysql' : 'auto';
let USE_MYSQL = BACKEND_MODE !== 'mock';
let tenantPromise = null;
function getTenant() {
    if (!tenantPromise) {
        tenantPromise = getOrCreateTenantServer(getInstanceInfo());
    }
    return tenantPromise;
}
function instanceSlug() {
    return process.env.PRISMA_SERVER_SLUG || getInstanceInfo()?.id || 'prisma-main';
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
// Catálogo de errores: toda respuesta JSON con `error` sale con código, nombre
// y razón, y queda registrada para el operador (el cuerpo original se
// conserva: campo, message y todo lo que el cliente ya consume). Va antes del
// parser de JSON para cubrir también los cuerpos malformados.
app.use((req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => {
        if (body && typeof body === "object" && typeof body.error === "string") {
            const described = describeError(body.error);
            console.warn(`[api-error] ${req.method} ${req.originalUrl} · HTTP ${res.statusCode} · ${described.code} ${described.name}: ${described.reason}`);
            return originalJson({ code: described.code, name: described.name, reason: described.reason, ...body });
        }
        return originalJson(body);
    };
    next();
});

// 32 MB cubre la portada y hasta 8 imágenes de cuerpo de un reporte
// (data URLs de hasta 3 MB) sin cortar el alta antes de validarla.
app.use(express.json({ limit: "32mb" }));

// Assets de prueba del launcher (hover de mods, portadas temporales, etc.).
app.use("/static", express.static(path.join(__dirname, "..", "src", "assets")));

// Visuales subidos (avatares, banners): viven fuera del repo, en el disco del
// host. ASSETS_DIR los relocaliza en producción; el contenido es inmutable.
app.use(
    "/assets",
    express.static(process.env.ASSETS_DIR || path.join(__dirname, "data", "assets"), {
        immutable: true,
        maxAge: "365d"
    })
);

app.use((req, res, next) => {
    console.log(req.method, req.originalUrl);
    next();
});

// ROUTERS
// Los routers MySQL se crean siempre (baratos: no tocan la BD al
// construirse) y atienden en cadena; lo no encontrado responde 404.
const mysqlRouters = [
    createMysqlPlatformRouter(getTenant),
    createMysqlCatalogRouter(getTenant),
    createMysqlAuthRouter(getTenant),
    createMysqlProjectsRouter(getTenant),
    createMysqlMediaDlcsRouter(getTenant),
    createMysqlTestingRouter(getTenant),
    createMysqlModerationRouter(getTenant),
    createMysqlMessagesRouter(getTenant),
    createMysqlSocialRouter(getTenant)
];
app.use("/api", (req, res, next) => {
    if (!USE_MYSQL) {
        return next();
    }
    let index = 0;
    const step = () => {
        if (res.headersSent) {
            return;
        }
        if (index >= mysqlRouters.length) {
            return next();
        }
        const router = mysqlRouters[index];
        index += 1;
        router(req, res, (error) => {
            if (error) {
                return next(error);
            }
            step();
        });
    };
    step();
});

app.get("/", (req, res) => {
    res.send("Hello World!");
});

// Salud para monitoreo/supervisor (§12): sin tocar la BD a propósito.
app.get("/health", (req, res) => {
    res.json({
        ok: true,
        service: "prisma-server",
        backend: USE_MYSQL ? "mysql" : "starting",
        mode: BACKEND_MODE,
        uptimeSeconds: Math.round(process.uptime())
    });
});

// API no encontrada: JSON estable en vez del HTML por defecto de Express.
app.use("/api", (req, res) => {
    res.status(404).json({ error: "not_found" });
});

// Errores no controlados: JSON estable + registro con contexto (el destino
// de estos logs es la salida del supervisor: Docker/PM2, ver deploy/README).
app.use((error, req, res, next) => {
    if (res.headersSent) {
        return next(error);
    }
    console.error(`[error] ${req.method} ${req.originalUrl}: ${error.message}`, error.stack || "");
    // Errores conocidos del parser de cuerpos antes de llegar a un router.
    const parseFailed = error?.type === "entity.parse.failed";
    const tooLarge = error?.type === "entity.too.large";
    const name = parseFailed ? "invalid_json" : tooLarge ? "payload_too_large" : "internal_error";
    const status = parseFailed ? 400 : tooLarge ? 413 : (error.status || 500);
    return res.status(status).json({ error: name });
});

process.on("uncaughtException", (error) => {
    console.error("[fatal] uncaughtException:", error);
    process.exit(1);
});
process.on("unhandledRejection", (error) => {
    console.error("[unhandledRejection]", error);
});

// Variables obligatorias al arrancar (§1/§12): fallar claro y pronto en
// vez de media hora de errores opacos de conexión.
function validateEnvironment() {
    const rawPort = process.env.PORT;
    if (rawPort !== undefined && !/^\d+$/.test(rawPort)) {
        throw new Error(`PORT inválido: "${rawPort}" (debe ser un entero 1-65535).`);
    }
    if (BACKEND_MODE !== 'mock' && !process.env.MYSQL_PASSWORD) {
        throw new Error('Falta MYSQL_PASSWORD: el backend MySQL la exige al arrancar (defínela en el entorno o en server/.env; ver server/.env.example).');
    }
}

// Arranque contra una BD que puede despertar: TiDB Cloud Starter escala a
// cero y el primer intento puede ser rechazado. Backoff acotado antes de
// rendirse con el error real.
async function withDatabaseRetry(step, attempts = 5) {
    const delays = [2000, 4000, 8000, 15000];
    for (let attempt = 1; ; attempt += 1) {
        try {
            return await step();
        } catch (error) {
            if (attempt >= attempts) {
                throw error;
            }
            const delay = delays[Math.min(attempt - 1, delays.length - 1)];
            console.warn(`[mysql] intento ${attempt}/${attempts} falló (${error.message}); reintento en ${delay} ms`);
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
    }
}

async function startServer() {
    try {
        if (BACKEND_MODE === 'mock') {
            throw new Error('El backend mock fue retirado (§223): las copias byte-exactas viven en server/mock/. Para sembrar un reino nuevo: PRISMA_SERVER_SLUG=<slug> node db/mysql/seedFromMock.mjs');
        }
        validateEnvironment();
        await withDatabaseRetry(() => runMigrations());
        if (BACKEND_MODE === 'mysql') {
            USE_MYSQL = true;
            const tenant = await withDatabaseRetry(() => getTenant());
            console.log(`[mysql] backend activo · tenant ${tenant.slug} (id ${tenant.id})`);
        } else {
            const slug = instanceSlug();
            const rows = await withDatabaseRetry(() => query('SELECT * FROM servers WHERE slug = ? LIMIT 1', [slug]));
            if (!rows.length) {
                throw new Error(`Tenant ${slug} sin sembrar en MySQL. Sembrá con seedFromMock.mjs (PRISMA_SERVER_SLUG=${slug}) o forzá una vez con PRISMA_DATA_BACKEND=mysql.`);
            }
            USE_MYSQL = true;
            const tenant = await getTenant();
            console.log(`[mysql] backend activo (auto) · tenant ${tenant.slug} (id ${tenant.id})`);
        }

        app.listen(port, () => {
            console.log(
                `Servidor corriendo en puerto ${port}`
            );
        });
    } catch (error) {
        console.error(
            "No se pudo iniciar el servidor:",
            error.message
        );

        process.exit(1);
    }
}

startServer();
