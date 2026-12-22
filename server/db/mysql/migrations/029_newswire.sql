-- 029_newswire.sql — Prisma Newswire estilo Discord: canal de solo lectura
-- para usuarios, con publicaciones, links y encuestas de la administración,
-- y reacciones/votos de cualquier usuario.

ALTER TABLE realm_messages
    MODIFY kind ENUM('message','announcement','news','link','poll') NOT NULL DEFAULT 'news',
    ADD COLUMN link_url VARCHAR(2048) NULL,
    ADD COLUMN poll_json JSON NULL;

CREATE TABLE IF NOT EXISTS realm_message_reactions (
    message_id BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    emoji      VARCHAR(16) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (message_id, user_id, emoji),
    CONSTRAINT fk_rmreact_message FOREIGN KEY (message_id) REFERENCES realm_messages(id) ON DELETE CASCADE,
    CONSTRAINT fk_rmreact_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS realm_message_poll_votes (
    message_id   BIGINT UNSIGNED NOT NULL,
    user_id      BIGINT UNSIGNED NOT NULL,
    option_index INT UNSIGNED NOT NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (message_id, user_id),
    CONSTRAINT fk_rmvote_message FOREIGN KEY (message_id) REFERENCES realm_messages(id) ON DELETE CASCADE,
    CONSTRAINT fk_rmvote_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
