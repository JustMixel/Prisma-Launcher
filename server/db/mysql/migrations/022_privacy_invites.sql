-- 022_privacy_invites.sql — privacidad de invitaciones (§7.2 de
-- small_notes): el usuario decide si acepta invitaciones a grupos y a
-- sesiones de testeo. Se comprueba en el backend al invitar, no sólo en la UI.
ALTER TABLE users
    ADD COLUMN allow_group_invites   TINYINT(1) NOT NULL DEFAULT 1,
    ADD COLUMN allow_testing_invites TINYINT(1) NOT NULL DEFAULT 1;
