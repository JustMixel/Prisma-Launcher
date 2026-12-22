CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS storage_accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    email TEXT NOT NULL,
    bucket TEXT NOT NULL,
    bucket_id TEXT NOT NULL,
    capacity_bytes INTEGER NOT NULL,
    committed_bytes INTEGER NOT NULL DEFAULT 0,
    reserved_bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    notes TEXT NOT NULL DEFAULT '',
    inventory_bytes INTEGER NOT NULL DEFAULT 0,
    inventory_objects INTEGER NOT NULL DEFAULT 0,
    inventory_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS storage_credentials (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL UNIQUE REFERENCES storage_accounts(id) ON DELETE CASCADE,
    access_key_id TEXT NOT NULL,
    secret_ciphertext TEXT NOT NULL,
    secret_iv TEXT NOT NULL,
    created_at TEXT NOT NULL,
    rotated_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
);

-- Visuales públicos (avatares, banners, covers): el objeto vive en el pool y
-- la URL permanente /assets/<public_id> la sirve el Worker.
CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    public_id TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_account_id TEXT NOT NULL REFERENCES storage_accounts(id),
    object_key TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS assets_owner_idx ON assets(owner_id);

CREATE TABLE IF NOT EXISTS mods (
    id TEXT PRIMARY KEY,
    public_id TEXT NOT NULL UNIQUE,
    creator_id TEXT NOT NULL,
    title TEXT NOT NULL,
    storage_account_id TEXT NOT NULL REFERENCES storage_accounts(id),
    provider TEXT NOT NULL,
    bucket TEXT NOT NULL,
    object_key TEXT NOT NULL,
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    failure_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS mods_public_id_idx ON mods(public_id);
CREATE INDEX IF NOT EXISTS mods_sha256_idx ON mods(sha256);
CREATE INDEX IF NOT EXISTS mods_account_idx ON mods(storage_account_id);

CREATE TABLE IF NOT EXISTS distributed_objects (
    id TEXT PRIMARY KEY,
    public_id TEXT NOT NULL UNIQUE,
    creator_id TEXT NOT NULL,
    title TEXT NOT NULL,
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    shard_count INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    failure_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS distributed_public_id_idx ON distributed_objects(public_id);
CREATE INDEX IF NOT EXISTS distributed_sha256_idx ON distributed_objects(sha256);

CREATE TABLE IF NOT EXISTS quota_reservations (
    id TEXT PRIMARY KEY,
    storage_account_id TEXT NOT NULL REFERENCES storage_accounts(id),
    bytes INTEGER NOT NULL,
    upload_session_id TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS quota_account_idx ON quota_reservations(storage_account_id);

CREATE TABLE IF NOT EXISTS upload_sessions (
    id TEXT PRIMARY KEY,
    public_id TEXT NOT NULL,
    creator_id TEXT NOT NULL,
    storage_account_id TEXT NOT NULL REFERENCES storage_accounts(id),
    object_key TEXT NOT NULL,
    provider_upload_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    part_size INTEGER NOT NULL,
    total_parts INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    reserved_bytes INTEGER NOT NULL,
    distributed_object_id TEXT,
    shard_index INTEGER,
    failure_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS upload_creator_idx ON upload_sessions(creator_id);
CREATE INDEX IF NOT EXISTS upload_distributed_idx ON upload_sessions(distributed_object_id, shard_index);

CREATE TABLE IF NOT EXISTS upload_parts (
    upload_session_id TEXT NOT NULL REFERENCES upload_sessions(id) ON DELETE CASCADE,
    part_number INTEGER NOT NULL,
    etag TEXT NOT NULL,
    checksum_sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (upload_session_id, part_number)
);

CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY,
    actor_id TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS audit_created_idx ON audit_events(created_at DESC);

CREATE TABLE IF NOT EXISTS provision_config (
    id TEXT PRIMARY KEY CHECK (id = 'default'),
    enabled INTEGER NOT NULL DEFAULT 1,
    interval_hours INTEGER NOT NULL DEFAULT 24,
    batch_size INTEGER NOT NULL DEFAULT 20,
    max_per_day INTEGER NOT NULL DEFAULT 100,
    bucket_prefix TEXT NOT NULL DEFAULT 'prisma-mods-',
    bucket_suffix TEXT NOT NULL DEFAULT '',
    next_pool_index INTEGER NOT NULL DEFAULT 1,
    next_run_at TEXT,
    updated_at TEXT NOT NULL,
    updated_by TEXT
);

CREATE TABLE IF NOT EXISTS provision_jobs (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    requested_count INTEGER NOT NULL,
    created_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    next_run_at TEXT,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS provision_jobs_status_idx ON provision_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS provision_jobs_next_run_idx ON provision_jobs(next_run_at);

CREATE TABLE IF NOT EXISTS provision_items (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES provision_jobs(id) ON DELETE CASCADE,
    pool_index INTEGER NOT NULL UNIQUE,
    bucket TEXT NOT NULL UNIQUE,
    email TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    account_id TEXT UNIQUE,
    error TEXT,
    next_run_at TEXT,
    claimed_at TEXT,
    completed_at TEXT,
    agent_id TEXT,
    lease_token TEXT,
    heartbeat_at TEXT,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS provision_items_job_idx ON provision_items(job_id);
CREATE INDEX IF NOT EXISTS provision_items_status_idx ON provision_items(status, next_run_at);
CREATE INDEX IF NOT EXISTS provision_items_lease_idx ON provision_items(status, lease_expires_at);

CREATE TABLE IF NOT EXISTS provision_secrets (
    item_id TEXT PRIMARY KEY REFERENCES provision_items(id) ON DELETE CASCADE,
    password_ciphertext TEXT NOT NULL,
    password_iv TEXT NOT NULL,
    access_key_id TEXT NOT NULL,
    secret_ciphertext TEXT NOT NULL,
    secret_iv TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
