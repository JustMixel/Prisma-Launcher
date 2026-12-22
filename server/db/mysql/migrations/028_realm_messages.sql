-- 028_realm_messages.sql — mensajería unidireccional del reino:
-- la administración envía mensajes y anuncios; cada usuario los lee.
-- Sin respuestas: sólo lectura y marca de leído.

CREATE TABLE IF NOT EXISTS realm_messages (
    id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id        BIGINT UNSIGNED NOT NULL,
    public_id        VARCHAR(36)  NOT NULL,
    author_id        BIGINT UNSIGNED NOT NULL,
    kind             ENUM('message','announcement') NOT NULL DEFAULT 'message',
    title            VARCHAR(160) NOT NULL,
    body             TEXT NOT NULL,
    audience         ENUM('all','role','user') NOT NULL DEFAULT 'all',
    audience_role    VARCHAR(32)  NULL,
    audience_user_id BIGINT UNSIGNED NULL,
    created_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at       DATETIME(3)  NULL,
    deleted_at       DATETIME(3)  NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_realm_messages_public (public_id),
    KEY idx_realm_messages_server (server_id, created_at),
    CONSTRAINT fk_rm_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
    CONSTRAINT fk_rm_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_rm_target FOREIGN KEY (audience_user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS realm_message_reads (
    message_id BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    read_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (message_id, user_id),
    CONSTRAINT fk_rmr_message FOREIGN KEY (message_id) REFERENCES realm_messages(id) ON DELETE CASCADE,
    CONSTRAINT fk_rmr_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
