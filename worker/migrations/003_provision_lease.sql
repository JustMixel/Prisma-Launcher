-- Lease server-side para aprovisionamiento: evita colisiones entre agentes.
-- Aplicar en D1 desplegada antes de publicar el Worker con lease enforcement.
-- schema.sql ya incluye estas columnas para bases nuevas.

ALTER TABLE provision_items ADD COLUMN agent_id TEXT;
ALTER TABLE provision_items ADD COLUMN lease_token TEXT;
ALTER TABLE provision_items ADD COLUMN heartbeat_at TEXT;
ALTER TABLE provision_items ADD COLUMN lease_expires_at TEXT;

CREATE INDEX IF NOT EXISTS provision_items_lease_idx ON provision_items(status, lease_expires_at);
