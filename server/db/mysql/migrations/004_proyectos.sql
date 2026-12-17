-- 004_proyectos.sql — proyectos PCN, versiones y productores/grupos del
-- catálogo. El estado (draft/scheduled/published) se DERIVA de
-- release_at en el servicio; nunca se persiste.

CREATE TABLE IF NOT EXISTS producers (
    id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id      BIGINT UNSIGNED NOT NULL,
    name           VARCHAR(120) NOT NULL,
    avatar_url     VARCHAR(2048) NULL,
    profile_url    VARCHAR(2048) NULL,
    pcn_user_id    BIGINT UNSIGNED NULL,
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_producers_server_pcn (server_id, pcn_user_id),
    CONSTRAINT fk_producers_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_producers_user FOREIGN KEY (pcn_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS devgroups (
    id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id      BIGINT UNSIGNED NOT NULL,
    name           VARCHAR(120) NOT NULL,
    logo_url       VARCHAR(2048) NULL,
    logo_storage   ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'external',
    profile_url    VARCHAR(2048) NULL,
    group_id       BIGINT UNSIGNED NULL,
    created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_devgroups_server_group (server_id, group_id),
    CONSTRAINT fk_devgroups_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_devgroups_group FOREIGN KEY (group_id) REFERENCES creator_groups(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS projects (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id       BIGINT UNSIGNED NOT NULL,
    public_id       VARCHAR(64) NOT NULL,
    creator_id      BIGINT UNSIGNED NOT NULL,
    group_id        BIGINT UNSIGNED NULL,
    name            VARCHAR(200) NOT NULL,
    description     TEXT NULL,
    category        VARCHAR(80) NOT NULL DEFAULT 'Total Conversion',
    cover_url       VARCHAR(2048) NULL,
    cover_storage   ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'external',
    legacy_version  VARCHAR(64) NULL,
    executable_path VARCHAR(1024) NULL,
    link            VARCHAR(2048) NULL,
    visibility      ENUM('draft','hidden','published') NOT NULL DEFAULT 'draft',
    admin_hidden    TINYINT(1) NOT NULL DEFAULT 0,
    published_mod_id BIGINT UNSIGNED NULL,
    version_row     INT UNSIGNED NOT NULL DEFAULT 0,
    created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at      DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_projects_server_public (server_id, public_id),
    KEY idx_projects_creator (creator_id, updated_at),
    KEY idx_projects_group (group_id),
    KEY idx_projects_server_vis (server_id, visibility, updated_at),
    CONSTRAINT fk_projects_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_projects_creator FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE RESTRICT,
    CONSTRAINT fk_projects_group FOREIGN KEY (group_id) REFERENCES creator_groups(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS project_tags (
    project_id BIGINT UNSIGNED NOT NULL,
    tag        VARCHAR(80) NOT NULL,
    PRIMARY KEY (project_id, tag),
    KEY idx_ptag_tag (tag),
    CONSTRAINT fk_ptag_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Versiones del proyecto (única fuente del estado derivado por release_at).
CREATE TABLE IF NOT EXISTS project_versions (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    project_id    BIGINT UNSIGNED NOT NULL,
    version       VARCHAR(64) NOT NULL,
    name          VARCHAR(200) NULL,
    changelog     TEXT NULL,
    release_at    DATETIME(3) NULL,
    show_dates    TINYINT(1) NOT NULL DEFAULT 1,
    download_url  VARCHAR(2048) NULL,
    checksum      VARCHAR(128) NULL,
    file_size     BIGINT UNSIGNED NULL,
    launch_config JSON NULL,
    created_by    BIGINT UNSIGNED NOT NULL,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at    DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_pversion_project_num (project_id, version),
    KEY idx_pversion_release (project_id, release_at),
    CONSTRAINT fk_pversion_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    CONSTRAINT fk_pversion_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
