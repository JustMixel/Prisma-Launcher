-- 033_newswire_members.sql — personas con acceso al Newswire al margen de su rol:
-- el dueño del reino puede agregar usuarios y darles/quitarles cada permiso.

CREATE TABLE IF NOT EXISTS newswire_members (
    server_id  BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    can_post   TINYINT(1) NOT NULL DEFAULT 1,
    can_react  TINYINT(1) NOT NULL DEFAULT 1,
    added_by   BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (server_id, user_id),
    CONSTRAINT fk_nwm_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
    CONSTRAINT fk_nwm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_nwm_added FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
