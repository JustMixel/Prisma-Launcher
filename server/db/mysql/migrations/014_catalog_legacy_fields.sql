-- 014_catalog_legacy_fields.sql — equivalencias con el catálogo mock:
-- ids legacy por servidor (includes/procedencia), rating histórico del
-- catálogo (el detalle lo usa hasta que existan reseñas reales),
-- m_update como JSON, y los campos de autor que el servicio de reseñas
-- guarda hoy como texto (autores semilla que aún no son usuarios).
-- Las claves únicas van en ALTER aparte: TiDB no resuelve en el mismo
-- ALTER un índice sobre una columna que ese ALTER recién agrega.

ALTER TABLE producers
    ADD COLUMN legacy_id BIGINT UNSIGNED NULL;
ALTER TABLE producers
    ADD UNIQUE KEY uq_producers_server_legacy (server_id, legacy_id);

ALTER TABLE devgroups
    ADD COLUMN legacy_id BIGINT UNSIGNED NULL;
ALTER TABLE devgroups
    ADD UNIQUE KEY uq_devgroups_server_legacy (server_id, legacy_id);

ALTER TABLE project_versions
    ADD COLUMN legacy_id   BIGINT UNSIGNED NULL,
    ADD COLUMN summary     VARCHAR(500) NULL,
    ADD COLUMN dependencies JSON NULL;

ALTER TABLE mod_assets
    ADD COLUMN legacy_id BIGINT UNSIGNED NULL;
ALTER TABLE mod_assets
    ADD UNIQUE KEY uq_asset_server_legacy (mod_id, legacy_id);

ALTER TABLE mods
    ADD COLUMN release_date        DATETIME(3) NULL,
    ADD COLUMN legacy_rating_avg   DECIMAL(4,2) NULL,
    ADD COLUMN legacy_rating_count INT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN update_json         JSON NULL;

ALTER TABLE reviews
    MODIFY author_id BIGINT UNSIGNED NULL,
    ADD COLUMN author_label      VARCHAR(120) NULL,
    ADD COLUMN avatar_url        TEXT NULL,
    ADD COLUMN playtime_seconds  INT UNSIGNED NOT NULL DEFAULT 0;

-- El mock usa placement own/mod/both (006 nació con own/store).
ALTER TABLE dlcs
    MODIFY placement ENUM('own','mod','both') NOT NULL DEFAULT 'own';
