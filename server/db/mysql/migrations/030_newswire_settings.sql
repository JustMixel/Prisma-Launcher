-- 030_newswire_settings.sql — configuración del Prisma Newswire por reino:
-- qué roles pueden publicar y reaccionar/votar, y si el canal está habilitado.
-- La administra el dueño del reino (cuenta fundadora protegida de la instancia).

CREATE TABLE IF NOT EXISTS newswire_settings (
    server_id  BIGINT UNSIGNED NOT NULL,
    post_roles JSON NOT NULL,
    react_roles JSON NOT NULL,
    enabled    TINYINT(1) NOT NULL DEFAULT 1,
    updated_by BIGINT UNSIGNED NULL,
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (server_id),
    CONSTRAINT fk_nws_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
    CONSTRAINT fk_nws_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
