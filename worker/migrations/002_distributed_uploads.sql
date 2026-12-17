-- Aplicar en la D1 desplegada antes de publicar el Worker distribuido.
-- schema.sql ya incluye estas definiciones para bases nuevas.

ALTER TABLE upload_sessions ADD COLUMN distributed_object_id TEXT;
ALTER TABLE upload_sessions ADD COLUMN shard_index INTEGER;
CREATE INDEX IF NOT EXISTS upload_distributed_idx ON upload_sessions(distributed_object_id, shard_index);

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
