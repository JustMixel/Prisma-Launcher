-- 006_media_dlcs.sql — multimedia por mod y DLCs (la publicación de
-- multimedia crea filas aquí; la de DLCs referencia mod y proyecto).

CREATE TABLE IF NOT EXISTS media_publications (
    id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    mod_id       BIGINT UNSIGNED NOT NULL,
    title        VARCHAR(200) NOT NULL,
    release_at   DATETIME(3) NULL,
    show_dates   TINYINT(1) NOT NULL DEFAULT 1,
    created_by   BIGINT UNSIGNED NOT NULL,
    created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at   DATETIME(3) NULL,
    PRIMARY KEY (id),
    KEY idx_media_mod_release (mod_id, release_at),
    CONSTRAINT fk_media_mod FOREIGN KEY (mod_id) REFERENCES mods(id) ON DELETE CASCADE,
    CONSTRAINT fk_media_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS media_items (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    publication_id BIGINT UNSIGNED NOT NULL,
    kind          ENUM('image','video') NOT NULL,
    url           VARCHAR(2048) NOT NULL,
    storage       ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'fileserver',
    caption       VARCHAR(500) NULL,
    duration_s    INT UNSIGNED NULL,
    sort_order    INT NOT NULL DEFAULT 0,
    created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_mitem_pub_order (publication_id, sort_order),
    CONSTRAINT fk_mitem_pub FOREIGN KEY (publication_id) REFERENCES media_publications(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS dlcs (
    id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    mod_id          BIGINT UNSIGNED NOT NULL,
    project_id      BIGINT UNSIGNED NULL,
    title           VARCHAR(200) NOT NULL,
    description     VARCHAR(2000) NULL,
    cover_url       VARCHAR(2048) NULL,
    cover_storage   ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'fileserver',
    placement       ENUM('own','store') NOT NULL DEFAULT 'own',
    origin          ENUM('initial','update') NOT NULL DEFAULT 'initial',
    download_file_name VARCHAR(255) NULL,
    download_url    VARCHAR(2048) NULL,
    release_at      DATETIME(3) NULL,
    show_dates      TINYINT(1) NOT NULL DEFAULT 1,
    created_by      BIGINT UNSIGNED NOT NULL,
    created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    deleted_at      DATETIME(3) NULL,
    PRIMARY KEY (id),
    KEY idx_dlc_mod_release (mod_id, release_at),
    KEY idx_dlc_project (project_id),
    CONSTRAINT fk_dlc_mod FOREIGN KEY (mod_id) REFERENCES mods(id) ON DELETE CASCADE,
    CONSTRAINT fk_dlc_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
    CONSTRAINT fk_dlc_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS dlc_items (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    dlc_id     BIGINT UNSIGNED NOT NULL,
    kind       ENUM('image','video') NOT NULL,
    url        VARCHAR(2048) NOT NULL,
    storage    ENUM('fileserver','external','dataurl-legacy') NOT NULL DEFAULT 'fileserver',
    caption    VARCHAR(500) NULL,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    KEY idx_ditem_dlc_order (dlc_id, sort_order),
    CONSTRAINT fk_ditem_dlc FOREIGN KEY (dlc_id) REFERENCES dlcs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
