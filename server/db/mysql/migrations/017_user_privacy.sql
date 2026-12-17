-- 017_user_privacy.sql - preferencias de visibilidad del perfil (§223):
-- espejo de los campos privacy del mock (showBio/showFollowers/allowComments).

ALTER TABLE users
    ADD COLUMN show_bio TINYINT(1) NOT NULL DEFAULT 1,
    ADD COLUMN show_followers TINYINT(1) NOT NULL DEFAULT 1,
    ADD COLUMN allow_comments TINYINT(1) NOT NULL DEFAULT 1;
