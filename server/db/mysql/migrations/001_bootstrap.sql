-- 001_bootstrap.sql — Prisma Launcher · MySQL 8 (InnoDB, utf8mb4)
-- Convenciones: PK BIGINT UNSIGNED interna + public_id opaco en APIs;
-- DATETIME(3) en UTC (el backend fija time_zone='+00:00'); soft delete
-- con deleted_at donde el dominio lo exige; server_id en toda tabla de
-- dominio (aislamiento multi-servidor, una sola BD).

CREATE TABLE IF NOT EXISTS schema_migrations (
    version    VARCHAR(32)  NOT NULL PRIMARY KEY,
    applied_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS servers (
    id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    slug              VARCHAR(64)  NOT NULL,
    name              VARCHAR(120) NOT NULL,
    subtitle          VARCHAR(160) NOT NULL DEFAULT '',
    protocol_version  INT UNSIGNED NOT NULL DEFAULT 1,
    schema_version    VARCHAR(32)  NOT NULL DEFAULT '1',
    created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_servers_slug (slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Servidor oficial preregistrado (la fila que sirve /api/server/info).
INSERT IGNORE INTO servers (slug, name, subtitle, protocol_version, schema_version)
VALUES ('prisma-main', 'Servidor Principal', 'Created by Prisma', 1, '1');
