-- 009_moderacion.sql — registro inmutable de acciones y sanciones
-- granulares por acción (una fila por acción: vencen por separado).

CREATE TABLE IF NOT EXISTS moderation_log (
    id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id        BIGINT UNSIGNED NOT NULL,
    actor_id         BIGINT UNSIGNED NOT NULL,
    actor_username   VARCHAR(64) NOT NULL,
    action           ENUM(
        'ban_user','unban_user','sanction','unsanction',
        'hide_mod','unhide_mod','delete_mod',
        'suspend_group','unsuspend_group','role_grant','role_revoke'
    ) NOT NULL,
    target_type      ENUM('user','mod','group') NOT NULL,
    target_id        BIGINT UNSIGNED NOT NULL,
    details          JSON NULL,
    created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_modlog_actor_time (actor_id, created_at),
    KEY idx_modlog_target (target_type, target_id, created_at),
    KEY idx_modlog_server_time (server_id, created_at),
    CONSTRAINT fk_modlog_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_modlog_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS user_sanctions (
    user_id            BIGINT UNSIGNED NOT NULL,
    action             ENUM(
        'create_post','comment','reply','send_invitation',
        'create_group','publish_as_group'
    ) NOT NULL,
    until_at           DATETIME(3) NULL,
    granted_by_id      BIGINT UNSIGNED NOT NULL,
    granted_by_username VARCHAR(64) NOT NULL,
    granted_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (user_id, action),
    KEY idx_sanction_until (until_at),
    CONSTRAINT fk_sanction_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_sanction_by FOREIGN KEY (granted_by_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
