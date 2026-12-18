-- 015_moderation_details.sql — estados y suspensiones que el contrato
-- de moderación ya usa: status 'inactive' en usuarios (además de
-- active/suspended/deleted) y suspensión con duración también para los
-- grupos del catálogo (devgroups), no sólo para creator_groups.
-- La FK va en ALTER aparte: TiDB no resuelve en el mismo ALTER una FK
-- sobre una columna que ese ALTER recién agrega.

ALTER TABLE users
    MODIFY status ENUM('active','inactive','suspended','deleted') NOT NULL DEFAULT 'active';

ALTER TABLE devgroups
    ADD COLUMN suspension_until DATETIME(3) NULL,
    ADD COLUMN suspension_by    BIGINT UNSIGNED NULL;

ALTER TABLE devgroups
    ADD KEY idx_devgroup_suspension (suspension_until);

ALTER TABLE devgroups
    ADD CONSTRAINT fk_devgroup_suspension_by
        FOREIGN KEY (suspension_by) REFERENCES users(id) ON DELETE SET NULL;
