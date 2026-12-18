-- 021_ignored_mod_updates.sql — «Ignorar actualización» de Library (§4.2
-- de small_notes): preferencia por usuario, mod y versión ignorada.
-- mod_key identifica el mod con su reino de origen (baseUrl#modId) para no
-- confundir mods homónimos de reinos distintos; si el mod es del reino
-- conectado, la clave usa la base actual. La versión ignorada se guarda
-- aparte: cuando se publica otra versión, el badge vuelve.
CREATE TABLE IF NOT EXISTS ignored_mod_updates (
    id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    server_id   BIGINT UNSIGNED NOT NULL,
    user_id     BIGINT UNSIGNED NOT NULL,
    mod_key     VARCHAR(255) NOT NULL,
    mod_version VARCHAR(80)  NOT NULL,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_ignored_mod_update (server_id, user_id, mod_key, mod_version),
    CONSTRAINT fk_ignored_mod_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
    CONSTRAINT fk_ignored_mod_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
