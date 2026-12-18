-- 024_profile_image_columns.sql — las imágenes de perfil del launcher se
-- guardan como data URL (el editor las recorta y valida hasta 9 MB), así que
-- no caben en VARCHAR(2048): era el `internal_error` al guardar el perfil.
-- MEDIUMTEXT (16 MB) cubre el máximo validado por la ruta.
ALTER TABLE users
    MODIFY avatar_url MEDIUMTEXT NULL,
    MODIFY banner_url MEDIUMTEXT NULL;
