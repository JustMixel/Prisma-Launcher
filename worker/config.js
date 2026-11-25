// Configuration values shared by the Worker modules. Units are decimal bytes:
// 9.5 GB = 9_500_000_000, 10 GB = 10_000_000_000.

export const MAX_FILE_BYTES = 9_500_000_000;
export const DEFAULT_ACCOUNT_CAPACITY_BYTES = 10_000_000_000;
export const PRESIGN_SECONDS = 3600;
export const PART_SIZE_BYTES = 64 * 1024 * 1024;
export const MAX_PARTS = 1000;
export const SIGN_BATCH_MAX = 32;
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const UPLOAD_TTL_SECONDS = 24 * 60 * 60;
export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_MAX = 180;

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
