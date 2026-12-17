-- 002_usuarios.sql — cuentas, sesiones, follows, comentarios de perfil
-- y verificación de email (modelo §156: pendiente → verificado).

CREATE TABLE IF NOT EXISTS users (
    id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id         BIGINT UNSIGNED NOT NULL,
    public_id         VARCHAR(64)  NOT NULL,
    username          VARCHAR(64)  NOT NULL,
    email             VARCHAR(254) NULL,
    password_hash     VARCHAR(255) NOT NULL,
    display_name      VARCHAR(120) NOT NULL,
    alias             VARCHAR(120) NULL,
    avatar_url        VARCHAR(2048) NULL,
    avatar_storage    ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'external',
    banner_url        VARCHAR(2048) NULL,
    banner_storage    ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'external',
    bio               VARCHAR(2000) NULL,
    role              ENUM('Founder','administrator','developer','tester','member') NOT NULL DEFAULT 'member',
    email_verified_at DATETIME(3) NULL,
    activated_at      DATETIME(3) NULL,
    status            ENUM('active','suspended','deleted') NOT NULL DEFAULT 'active',
    suspended_until   DATETIME(3) NULL,
    last_login_at     DATETIME(3) NULL,
    created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at        DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_server_public (server_id, public_id),
    UNIQUE KEY uq_users_server_username (server_id, username),
    UNIQUE KEY uq_users_server_email (server_id, email),
    KEY idx_users_server_status (server_id, status),
    CONSTRAINT fk_users_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Sesiones opacas: se guarda el SHA-256 del token, nunca el token.
CREATE TABLE IF NOT EXISTS sessions (
    id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id      BIGINT UNSIGNED NOT NULL,
    user_id        BIGINT UNSIGNED NOT NULL,
    token_hash     CHAR(64) NOT NULL,
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    expires_at     DATETIME(3) NOT NULL,
    last_seen_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ip             VARCHAR(64) NULL,
    user_agent     VARCHAR(512) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_sessions_token (token_hash),
    KEY idx_sessions_user (user_id, expires_at),
    CONSTRAINT fk_sessions_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS email_verifications (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id  BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    token_hash CHAR(64) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    used_at    DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_emailver_token (token_hash),
    KEY idx_emailver_user (user_id, expires_at),
    CONSTRAINT fk_emailver_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_emailver_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS user_follows (
    server_id    BIGINT UNSIGNED NOT NULL,
    follower_id  BIGINT UNSIGNED NOT NULL,
    followee_id  BIGINT UNSIGNED NOT NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (follower_id, followee_id),
    KEY idx_follows_followee (followee_id),
    CONSTRAINT fk_follows_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_follows_follower FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_follows_followee FOREIGN KEY (followee_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT chk_follows_no_self CHECK (follower_id <> followee_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS user_profile_comments (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id       BIGINT UNSIGNED NOT NULL,
    profile_user_id BIGINT UNSIGNED NOT NULL,
    author_id       BIGINT UNSIGNED NOT NULL,
    body            VARCHAR(2000) NOT NULL,
    created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at      DATETIME(3) NULL,
    PRIMARY KEY (id),
    KEY idx_pc_profile_time (profile_user_id, created_at),
    CONSTRAINT fk_pc_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_pc_profile FOREIGN KEY (profile_user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_pc_author FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
