-- Visuales públicos del launcher: el objeto se guarda en el pool y el Worker
-- sirve la URL permanente /assets/<public_id>. La BD del reino guarda la URL.
-- Aplicar en la D1 desplegada antes de publicar el Worker con /api/assets.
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
