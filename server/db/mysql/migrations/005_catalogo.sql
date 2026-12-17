-- 005_catalogo.sql — mods del catálogo y sus assets.
-- `server_id` + `legacy_id` resuelven la procedencia de Library
-- (modOrigin §185): mismo id visible en dos reinos nunca colisiona.
-- Los assets viven PRIMERO en el fileserver (Worker/Tigris §194):
-- la DB guarda el link permanente de descarga y su metadata.

CREATE TABLE IF NOT EXISTS mods (
    id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id         BIGINT UNSIGNED NOT NULL,
    legacy_id         BIGINT UNSIGNED NULL,
    project_id        BIGINT UNSIGNED NULL,
    producer_id       BIGINT UNSIGNED NULL,
    devgroup_id       BIGINT UNSIGNED NULL,
    name              VARCHAR(200) NOT NULL,
    description       TEXT NULL,
    current_version_id BIGINT UNSIGNED NULL,
    countdown_badge   TINYINT(1) NOT NULL DEFAULT 1,
    moderation_state  ENUM('visible','hidden','deleted') NOT NULL DEFAULT 'visible',
    downloads_count   BIGINT UNSIGNED NOT NULL DEFAULT 0,
    accent_color      VARCHAR(16) NULL,
    shadow_color      VARCHAR(16) NULL,
    created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at        DATETIME(3) NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_mods_server_legacy (server_id, legacy_id),
    KEY idx_mods_project (project_id),
    KEY idx_mods_server_state (server_id, moderation_state, created_at),
    CONSTRAINT fk_mods_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE RESTRICT,
    CONSTRAINT fk_mods_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
    CONSTRAINT fk_mods_producer FOREIGN KEY (producer_id) REFERENCES producers(id) ON DELETE SET NULL,
    CONSTRAINT fk_mods_devgroup FOREIGN KEY (devgroup_id) REFERENCES devgroups(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS mod_tags (
    mod_id BIGINT UNSIGNED NOT NULL,
    tag    VARCHAR(80) NOT NULL,
    PRIMARY KEY (mod_id, tag),
    KEY idx_mtag_tag (tag),
    CONSTRAINT fk_mtag_mod FOREIGN KEY (mod_id) REFERENCES mods(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS mod_assets (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    mod_id        BIGINT UNSIGNED NOT NULL,
    type          ENUM('cover','icon','logo','hover_background','hover_music') NOT NULL,
    url           VARCHAR(2048) NOT NULL,
    storage       ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'fileserver',
    mime_type     VARCHAR(80) NULL,
    size_bytes    BIGINT UNSIGNED NULL,
    checksum      VARCHAR(128) NULL,
    width         INT UNSIGNED NULL,
    height        INT UNSIGNED NULL,
    cache_key     VARCHAR(128) NULL,
    sort_order    INT NOT NULL DEFAULT 0,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_asset_mod_type_cache (mod_id, type, cache_key),
    KEY idx_asset_mod_type (mod_id, type, sort_order),
    CONSTRAINT fk_asset_mod FOREIGN KEY (mod_id) REFERENCES mods(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- La versión vigente referencia a project_versions (FK diferida al
-- crearla el servicio; se agrega aquí porque mods ya existe).
ALTER TABLE mods
    ADD CONSTRAINT fk_mods_current_version
    FOREIGN KEY (current_version_id) REFERENCES project_versions(id) ON DELETE SET NULL;

ALTER TABLE projects
    ADD CONSTRAINT fk_projects_published_mod
    FOREIGN KEY (published_mod_id) REFERENCES mods(id) ON DELETE SET NULL;
