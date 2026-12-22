// Configuration values shared by the Worker modules. Units are decimal bytes:
// 5 GB = 5_000_000_000. Capacity is per account/bucket; no percentage margin.
// The authoritative per-upload limit is min(MAX_FILE_BYTES, account available bytes).

export const DEFAULT_ACCOUNT_CAPACITY_BYTES = 5_000_000_000;
export const MAX_ACCOUNT_CAPACITY_BYTES = 5_000_000_000;
export const MAX_FILE_BYTES = 5_000_000_000;
// Un objeto distribuido agrega until MAX_DISTRIBUTED_SHARDS shards de hasta
// MAX_ACCOUNT_CAPACITY_BYTES cada uno. El tope sigue siendo por cuenta/bucket.
export const MAX_DISTRIBUTED_FILE_BYTES = 100_000_000_000;
export const MAX_DISTRIBUTED_SHARDS = 64;
export const MAX_SHARD_BYTES = MAX_ACCOUNT_CAPACITY_BYTES;
export const PRESIGN_SECONDS = 3600;
export const PART_SIZE_BYTES = 64 * 1024 * 1024;
export const MAX_PARTS = 1000;
// Imágenes de perfil y otros visuales públicos que sirve el Worker.
export const MAX_ASSET_BYTES = 9_000_000;
export const SIGN_BATCH_MAX = 32;
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const UPLOAD_TTL_SECONDS = 24 * 60 * 60;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX = 180;
// El panel de administración y el aprovisionamiento exigen sesión de fundador:
// el sondeo legítimo de la UI no debe chocar con el límite de tráfico anónimo.
export const AUTHENTICATED_RATE_LIMIT_MAX = 900;

// CLEANUP: FEATURE_ROLE_COMBO_ENABLED=false desactiva /api/auth/select-role.
// Para borrar la feature, eliminar el endpoint y AUTH_ROLES queda sin uso.
export const FEATURE_ROLE_COMBO_ENABLED = true;

// Roles the Worker can sign into a session token. Role selection is local:
// the combobox asks the Worker to mint a signed token with the chosen role.
export const AUTH_ROLES = ["member", "activated", "tester", "developer", "Founder"];

// Automatic Tigris pool provisioning. The Worker coordinates jobs; a local
// agent performs the browser signup and reports credentials back on complete.
export const PROVISION_ROLES = ["Founder", "developer"];
export const PROVISION_DEFAULT_ENABLED = true;
export const PROVISION_DEFAULT_INTERVAL_HOURS = 24;
export const PROVISION_MIN_INTERVAL_HOURS = 1;
export const PROVISION_MAX_INTERVAL_HOURS = 168;
export const PROVISION_DEFAULT_BATCH_SIZE = 20;
export const PROVISION_MIN_BATCH_SIZE = 1;
export const PROVISION_MAX_BATCH_SIZE = 100;
export const PROVISION_DEFAULT_MAX_PER_DAY = 100;
export const PROVISION_MIN_MAX_PER_DAY = 1;
export const PROVISION_MAX_MAX_PER_DAY = 500;
export const PROVISION_DEFAULT_BUCKET_PREFIX = "prisma-mods-";
export const PROVISION_DEFAULT_BUCKET_SUFFIX = "";
// Piso persistente de numeración: un nombre rechazado no se recicla al limpiar historial.
export const PROVISION_DEFAULT_NEXT_POOL_INDEX = 1;
export const PROVISION_MIN_NEXT_POOL_INDEX = 1;
export const PROVISION_MAX_NEXT_POOL_INDEX = 100000;
export const PROVISION_MAX_BUCKET_AFFIX_LENGTH = 40;
export const PROVISION_MIN_BUCKET_LENGTH = 3;
export const PROVISION_MAX_BUCKET_LENGTH = 63;
export const PROVISION_MAX_ATTEMPTS = 3;
export const PROVISION_BACKOFF_BASE_SECONDS = 15;
export const PROVISION_BACKOFF_MAX_SECONDS = 120;
// Umbral legacy para filas sin lease: un claim sin fecha de expiración se
// devuelve a la cola tras este plazo. Los leases modernos caducan por
// lease_expires_at, sin esperar 30 minutos desde claimed_at.
export const PROVISION_STALE_CLAIM_MINUTES = 30;
// Un agente que reinicia por timeout de verificación vuelve a reclamar pronto.
export const PROVISION_VERIFY_TIMEOUT_RETRY_MS = 2000;
// El cliente confirma la muerte del agente antes de liberar un claim reciente.
export const PROVISION_REVIVE_CLAIM_GRACE_SECONDS = 5;
// Lease server-side: el agente renueva mientras procesa; un lease expirado puede reencolarse.
export const PROVISION_LEASE_SECONDS = 300;
export const PROVISION_LEASE_HEARTBEAT_SECONDS = 60;
export const PROVISION_LEASE_GRACE_SECONDS = 30;
export const PROVISION_AGENT_LOST_ERROR = "Agente desconectado; bucket pendiente de resolución.";
// D1 conserva este texto en items cerrados antes del cambio de contrato.
export const PROVISION_LEGACY_AGENT_LOST_ERROR = "Agente desconectado; bucket cancelado.";
export const PROVISION_RESOLUTION_EXHAUSTED_ERROR =
    "Agente desconectado; bucket cancelado tras agotar los reintentos.";
// Tras tres muertes del agente el bucket conserva su índice y recibe buzón nuevo.
export const PROVISION_AGENT_LOST_DISCARD_ERROR =
    "Agente desconectado tras 3 intentos; mismo bucket con buzón nuevo";
export const PROVISION_REPLACED_ERROR =
    "Reemplazo cancelado; el bucket original sigue en resolución.";
// Un nombre ocupado en el namespace global no se reintenta con el mismo bucket.
export const PROVISION_BUCKET_NAME_UNAVAILABLE_ERROR =
    "nombre de bucket globalmente ocupado";
export const PROVISION_BUCKET_UNCONFIRMED_ERROR =
    "bucket no confirmado en la consola";
// Un reintento que ya creó el bucket no puede emitir un alta nueva: el nombre
// es global y quedaría quemado sin credenciales. Se bloquea el índice igual
// que un nombre ocupado por un tercero.
export const PROVISION_BUCKET_ORPHANED_ERROR =
    "bucket creado sin credenciales";
// Tras tres intentos sin código de verificación se descarta la cuenta, no el bucket.
export const PROVISION_VERIFY_DISCARD_ERROR =
    "verify: cuenta descartada tras 3 intentos; mismo bucket con cuenta nueva";
export const PROVISION_MAX_LIST_ITEMS = 500;
export const PROVISION_MAX_LIST_JOBS = 100;

// Mismo backoff para /fail y para la reconciliación de agentes caídos.
export function provisionBackoffMs(attempts) {
    return Math.min(
        PROVISION_BACKOFF_MAX_SECONDS,
        PROVISION_BACKOFF_BASE_SECONDS * (2 ** Math.max(0, Number(attempts || 1) - 1))
    ) * 1000;
}

export const DEFAULT_TIGRIS_ENDPOINT = "https://t3.storage.dev";
export const DEFAULT_TIGRIS_REGION = "auto";

export function allowedOrigins(env) {
    const configured = String(env?.ALLOWED_ORIGINS || "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
    if (configured.length > 0) return configured;
    return ["tauri://localhost", "http://localhost:1420", "http://localhost:5173"];
}
