-- 008_social.sql — reseñas de mods/DLCs, posts, comentarios,
-- reacciones, reportes, bloqueos, insignias, actividad y notificaciones.
-- Reemplaza social-store.json y el servicio de reseñas en memoria.

CREATE TABLE IF NOT EXISTS reviews (
    id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id    BIGINT UNSIGNED NOT NULL,
    product_type ENUM('mod','dlc') NOT NULL,
    product_id   BIGINT UNSIGNED NOT NULL,
    author_id    BIGINT UNSIGNED NOT NULL,
    rating       TINYINT UNSIGNED NOT NULL,
    body         VARCHAR(2000) NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at   DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_review_author_product (author_id, product_type, product_id),
    KEY idx_review_product (product_type, product_id, created_at),
    CONSTRAINT fk_review_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_review_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT chk_review_rating CHECK (rating BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS posts (
    id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id      BIGINT UNSIGNED NOT NULL,
    public_id      VARCHAR(64) NOT NULL,
    author_id      BIGINT UNSIGNED NOT NULL,
    format         VARCHAR(32) NOT NULL DEFAULT 'markdown',
    source         VARCHAR(64) NULL,
    html           MEDIUMTEXT NULL,
    visibility     ENUM('public','followers','private') NOT NULL DEFAULT 'public',
    attachments    JSON NULL,
    tags           JSON NULL,
    moderation     JSON NULL,
    deleted_at     DATETIME(3) NULL,
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    edited_at      DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_posts_server_public (server_id, public_id),
    KEY idx_posts_author_time (author_id, created_at),
    KEY idx_posts_server_time (server_id, created_at),
    CONSTRAINT fk_posts_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_posts_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS post_comments (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    post_id    BIGINT UNSIGNED NOT NULL,
    parent_id  BIGINT UNSIGNED NULL,
    author_id  BIGINT UNSIGNED NOT NULL,
    body       TEXT NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    edited_at  DATETIME(3) NULL,
    deleted_at DATETIME(3) NULL,
    PRIMARY KEY (id),
    KEY idx_pcomment_post_time (post_id, created_at),
    KEY idx_pcomment_parent (parent_id, created_at),
    CONSTRAINT fk_pcomment_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    CONSTRAINT fk_pcomment_parent FOREIGN KEY (parent_id) REFERENCES post_comments(id) ON DELETE CASCADE,
    CONSTRAINT fk_pcomment_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS post_reactions (
    post_id    BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    kind       VARCHAR(32) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (post_id, user_id, kind),
    CONSTRAINT fk_reaction_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    CONSTRAINT fk_reaction_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS post_reports (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    post_id       BIGINT UNSIGNED NOT NULL,
    reporter_id   BIGINT UNSIGNED NOT NULL,
    reason        VARCHAR(500) NULL,
    status        ENUM('pending','reviewed','dismissed','actioned') NOT NULL DEFAULT 'pending',
    handled_by_id BIGINT UNSIGNED NULL,
    handled_at    DATETIME(3) NULL,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_preport_status_time (status, created_at),
    CONSTRAINT fk_preport_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    CONSTRAINT fk_preport_reporter FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_preport_handler FOREIGN KEY (handled_by_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id BIGINT UNSIGNED NOT NULL,
    blocked_id BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (blocker_id, blocked_id),
    CONSTRAINT fk_block_blocker FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_block_blocked FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT chk_block_no_self CHECK (blocker_id <> blocked_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS badges (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id   BIGINT UNSIGNED NOT NULL,
    `key`       VARCHAR(64) NOT NULL,
    name        VARCHAR(120) NOT NULL,
    category    VARCHAR(64) NULL,
    description VARCHAR(500) NULL,
    metric      VARCHAR(64) NULL,
    threshold   BIGINT NULL,
    created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_badge_server_key (server_id, `key`),
    CONSTRAINT fk_badge_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS user_badges (
    badge_id   BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    awarded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (badge_id, user_id),
    KEY idx_ubadge_user (user_id, awarded_at),
    CONSTRAINT fk_ubadge_badge FOREIGN KEY (badge_id) REFERENCES badges(id) ON DELETE CASCADE,
    CONSTRAINT fk_ubadge_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS notifications (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id  BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    `key`       VARCHAR(128) NOT NULL,
    type       VARCHAR(64) NOT NULL,
    actor_id   BIGINT UNSIGNED NULL,
    target_id  VARCHAR(64) NULL,
    message    VARCHAR(500) NULL,
    href       VARCHAR(512) NULL,
    read_at    DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_notif_user_key (user_id, `key`),
    KEY idx_notif_user_unread (user_id, read_at, created_at),
    CONSTRAINT fk_notif_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_notif_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS activity (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id  BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    type       VARCHAR(64) NOT NULL,
    target_id  VARCHAR(64) NULL,
    label      VARCHAR(500) NULL,
    href       VARCHAR(512) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_activity_user_time (user_id, created_at),
    CONSTRAINT fk_activity_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_activity_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Anti-spam del mock (rateEvents del JSON): eventos genéricos con TTL.
CREATE TABLE IF NOT EXISTS rate_events (
    event_key  VARCHAR(191) NOT NULL,
    at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (event_key, at),
    KEY idx_rate_at (at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
