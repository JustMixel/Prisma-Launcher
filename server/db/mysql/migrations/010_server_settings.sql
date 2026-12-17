-- 010_server_settings.sql — configuración propia de cada instancia
-- (clave/valor tipado; ej. registro abierto, moderación por defecto).

CREATE TABLE IF NOT EXISTS server_settings (
    server_id  BIGINT UNSIGNED NOT NULL,
    `key`      VARCHAR(128) NOT NULL,
    value_json JSON NOT NULL,
    updated_by BIGINT UNSIGNED NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (server_id, `key`),
    CONSTRAINT fk_ss_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
    CONSTRAINT fk_ss_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
