-- 003_grupos.sql — grupos de desarrollo, miembros e invitaciones.

CREATE TABLE IF NOT EXISTS creator_groups (
    id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id        BIGINT UNSIGNED NOT NULL,
    public_id        VARCHAR(64) NOT NULL,
    name             VARCHAR(120) NOT NULL,
    handle           VARCHAR(64) NOT NULL,
    description      VARCHAR(2000) NULL,
    logo_url         VARCHAR(2048) NULL,
    logo_storage     ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'external',
    banner_url       VARCHAR(2048) NULL,
    banner_storage   ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'external',
    owner_id         BIGINT UNSIGNED NOT NULL,
    invite_code      VARCHAR(64) NOT NULL,
    suspension_until DATETIME(3) NULL,
    suspension_by    BIGINT UNSIGNED NULL,
    created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at       DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_groups_server_public (server_id, public_id),
    UNIQUE KEY uq_groups_server_handle (server_id, handle),
    UNIQUE KEY uq_groups_server_invite (server_id, invite_code),
    KEY idx_groups_owner (owner_id),
    CONSTRAINT fk_groups_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_groups_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS group_members (
    group_id   BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    joined_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (group_id, user_id),
    KEY idx_gm_user (user_id),
    CONSTRAINT fk_gm_group FOREIGN KEY (group_id) REFERENCES creator_groups(id) ON DELETE CASCADE,
    CONSTRAINT fk_gm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Reemplaza el arreglo `requests` del mock (invitaciones a grupos).
CREATE TABLE IF NOT EXISTS group_invitations (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id     BIGINT UNSIGNED NOT NULL,
    public_id     VARCHAR(64) NOT NULL,
    group_id      BIGINT UNSIGNED NOT NULL,
    user_id       BIGINT UNSIGNED NOT NULL,
    invited_by_id BIGINT UNSIGNED NOT NULL,
    status        ENUM('pending','accepted','declined','cancelled') NOT NULL DEFAULT 'pending',
    responded_at  DATETIME(3) NULL,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_ginv_server_public (server_id, public_id),
    KEY idx_ginv_user_status (user_id, status, created_at),
    KEY idx_ginv_group (group_id, status),
    CONSTRAINT fk_ginv_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_ginv_group FOREIGN KEY (group_id) REFERENCES creator_groups(id) ON DELETE CASCADE,
    CONSTRAINT fk_ginv_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_ginv_by FOREIGN KEY (invited_by_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
