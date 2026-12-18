-- 026_mod_deletion_reports.sql — reporte previo al borrado de un mod:
-- conserva en JSON la data del mod (fila, proyecto, versiones, assets,
-- DLCs, media y resumen de reseñas) a la fecha del borrado, más quién lo
-- borró. Sin FK al mod: el reporte sobrevive a cualquier limpieza posterior.
CREATE TABLE IF NOT EXISTS mod_deletion_reports (
    id                  BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    server_id           BIGINT UNSIGNED NOT NULL,
    mod_id              BIGINT UNSIGNED NOT NULL,
    mod_public_id       VARCHAR(64) NOT NULL,
    mod_name            VARCHAR(255) NULL,
    payload             JSON NOT NULL,
    deleted_by_id       BIGINT UNSIGNED NULL,
    deleted_by_username VARCHAR(64) NULL,
    created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_mod_deletion_reports_mod (server_id, mod_public_id),
    CONSTRAINT fk_mod_deletion_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
