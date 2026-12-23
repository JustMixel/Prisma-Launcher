-- 034_newswire_member_vote.sql — permiso individual de voto en encuestas:
-- cada función del Newswire se togglea por persona (publicar, reaccionar, votar).

ALTER TABLE newswire_members
    ADD COLUMN can_vote TINYINT(1) NOT NULL DEFAULT 1;
