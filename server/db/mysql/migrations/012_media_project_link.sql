-- 012_media_project_link.sql — la publicación multimedia cuelga del
-- proyecto (como en el mock) además del mod destino; metadatos de item
-- que el contrato actual serializa (miniatura/título/proveedor/dims).
-- Los ALTER van separados: TiDB no resuelve en el mismo ALTER un índice o
-- FK sobre una columna que ese ALTER recién agrega.

ALTER TABLE media_publications
    ADD COLUMN project_id BIGINT UNSIGNED NULL AFTER mod_id;

ALTER TABLE media_publications
    ADD KEY idx_media_project (project_id, created_at);

ALTER TABLE media_publications
    ADD CONSTRAINT fk_media_project
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE;

ALTER TABLE media_items
    ADD COLUMN thumb_url VARCHAR(2048) NULL,
    ADD COLUMN title     VARCHAR(200) NULL,
    ADD COLUMN provider  VARCHAR(32) NULL,
    ADD COLUMN entry_id  VARCHAR(48) NULL,
    ADD COLUMN width     INT UNSIGNED NULL,
    ADD COLUMN height    INT UNSIGNED NULL;

ALTER TABLE dlc_items
    ADD COLUMN thumb_url VARCHAR(2048) NULL,
    ADD COLUMN title     VARCHAR(200) NULL,
    ADD COLUMN provider  VARCHAR(32) NULL;
