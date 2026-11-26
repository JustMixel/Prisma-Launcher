// Configuration values shared by the Worker modules. Units are decimal bytes:
// 5 GB = 5_000_000_000. Capacity is per account/bucket; no percentage margin.
// The authoritative per-upload limit is min(MAX_FILE_BYTES, account available bytes).

export const DEFAULT_ACCOUNT_CAPACITY_BYTES = 5_000_000_000;
export const MAX_ACCOUNT_CAPACITY_BYTES = 5_000_000_000;
export const MAX_FILE_BYTES = 5_000_000_000;
export const PRESIGN_SECONDS = 3600;
export const PART_SIZE_BYTES = 64 * 1024 * 1024;
export const MAX_PARTS = 1000;
export const SIGN_BATCH_MAX = 32;
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const UPLOAD_TTL_SECONDS = 24 * 60 * 60;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX = 180;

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
export const PROVISION_MAX_BUCKET_AFFIX_LENGTH = 40;
export const PROVISION_MIN_BUCKET_LENGTH = 3;
export const PROVISION_MAX_BUCKET_LENGTH = 63;
export const PROVISION_MAX_ATTEMPTS = 5;
export const PROVISION_BACKOFF_BASE_MINUTES = 15;
export const PROVISION_BACKOFF_MAX_MINUTES = 240;
export const PROVISION_MAX_LIST_ITEMS = 500;
export const PROVISION_MAX_LIST_JOBS = 100;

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
