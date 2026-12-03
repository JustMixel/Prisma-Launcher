export const STAGES = Object.freeze([
  "preflight",
  "mailbox",
  "signup",
  "verify-email",
  "console-org",
  "bucket",
  "access-key",
  "complete",
]);

export const TERMINAL_STAGES = Object.freeze(["complete", "failed", "blocked"]);

export const ERROR_CODES = Object.freeze({
  MAILBOX_IP_BLOCK: "MAILBOX_IP_BLOCK",
  MAILBOX_EXPIRED: "MAILBOX_EXPIRED",
  MAILBOX_RATE_LIMIT: "MAILBOX_RATE_LIMIT",
  MAILBOX_TIMEOUT: "MAILBOX_TIMEOUT",
  MAILBOX_PROVIDER_FAILED: "MAILBOX_PROVIDER_FAILED",
  SIGNUP_FORM_MISSING: "SIGNUP_FORM_MISSING",
  SIGNUP_PASSWORD_REJECTED: "SIGNUP_PASSWORD_REJECTED",
  SIGNUP_RATE_LIMIT: "SIGNUP_RATE_LIMIT",
  SIGNUP_TURNSTILE_TIMEOUT: "SIGNUP_TURNSTILE_TIMEOUT",
  SIGNUP_NAVIGATION: "SIGNUP_NAVIGATION",
  VERIFY_LINK_MISSING: "VERIFY_LINK_MISSING",
  VERIFY_TIMEOUT: "VERIFY_TIMEOUT",
  CONSOLE_BROKEN: "CONSOLE_BROKEN",
  CONSOLE_ORG_MISSING: "CONSOLE_ORG_MISSING",
  CONSOLE_AUTH_LOOP: "CONSOLE_AUTH_LOOP",
  BUCKET_NAME_TAKEN: "BUCKET_NAME_TAKEN",
  BUCKET_UNCONFIRMED: "BUCKET_UNCONFIRMED",
  KEY_ROLE_NOT_APPLIED: "KEY_ROLE_NOT_APPLIED",
  WORKER_TRANSIENT: "WORKER_TRANSIENT",
  LEASE_EXPIRED: "LEASE_EXPIRED",
  ITEM_TIMEOUT: "ITEM_TIMEOUT",
  UNKNOWN: "UNKNOWN",
});

export class StageError extends Error {
  constructor({
    stage,
    code = ERROR_CODES.UNKNOWN,
    message,
    retryable = true,
    blocked = false,
    diagnostics = null,
    cause = null,
  }) {
    super(message || code);
    this.name = "StageError";
    this.stage = stage;
    this.code = code;
    this.retryable = Boolean(retryable);
    this.blocked = Boolean(blocked);
    this.diagnostics = diagnostics && typeof diagnostics === "object" ? diagnostics : null;
    if (cause) this.cause = cause;
  }
}

export function makeInitialState({ item, agentId = null, leaseToken = null }) {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    itemId: String(item.id),
    jobId: String(item.jobId || item.job_id || ""),
    poolIndex: Number(item.poolIndex ?? item.pool_index ?? 0),
    bucket: String(item.bucket || ""),
    stage: "preflight",
    attempt: Number(item.attempts || 0),
    agentId,
    leaseToken,
    mailbox: null,
    signup: { status: "pending", lastErrorCode: null },
    console: { orgSlug: null, lastRoute: null },
    bucketState: { created: false, private: false },
    accessKey: { created: false, roleGranted: false, keyName: null },
    diagnostics: { lastSafe: null },
    timestamps: { createdAt: now, updatedAt: now, stageStartedAt: now },
  };
}

export function isTerminalStage(stage) {
  return TERMINAL_STAGES.includes(stage);
}
