-- 013_reports_details.sql — campos del contrato de reportes de testing
-- (fuente/formato/html renderizado/nombre del tester) y metadatos de
-- adjuntos/imágenes del cuerpo en report_media.

ALTER TABLE reports
    ADD COLUMN source      MEDIUMTEXT NULL,
    ADD COLUMN format      VARCHAR(16) NOT NULL DEFAULT 'markdown',
    ADD COLUMN html        MEDIUMTEXT NULL,
    ADD COLUMN tester_name VARCHAR(120) NULL;

ALTER TABLE report_media
    ADD COLUMN item_key VARCHAR(64) NULL,
    ADD COLUMN mime     VARCHAR(80) NULL,
    ADD COLUMN alt      VARCHAR(500) NULL,
    ADD COLUMN width    INT UNSIGNED NULL,
    ADD COLUMN height   INT UNSIGNED NULL;
