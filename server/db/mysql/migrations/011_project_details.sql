-- 011_project_details.sql — campos del contrato actual de proyectos
-- que el diseño inicial no modeló (descargas, créditos, links,
-- requirements, changelog, idiomas, assets y media del formulario),
-- más la acción de sanción create_project que usa el mock al crear
-- proyectos (faltaba en el ENUM de 009).

ALTER TABLE projects
    ADD COLUMN download_main_url   VARCHAR(2048) NULL,
    ADD COLUMN download_update_url VARCHAR(2048) NULL,
    ADD COLUMN release_date        DATETIME(3) NULL,
    ADD COLUMN countdown_badge     TINYINT(1) NOT NULL DEFAULT 0,
    ADD COLUMN credits             TEXT NULL,
    ADD COLUMN links               JSON NULL,
    ADD COLUMN requirements        TEXT NULL,
    ADD COLUMN changelog           TEXT NULL,
    ADD COLUMN languages           JSON NULL,
    ADD COLUMN assets_json         JSON NULL,
    ADD COLUMN screenshots         JSON NULL,
    ADD COLUMN videos              JSON NULL;

ALTER TABLE user_sanctions
    MODIFY action ENUM(
        'create_post','comment','reply','send_invitation',
        'create_group','publish_as_group','create_project'
    ) NOT NULL;
