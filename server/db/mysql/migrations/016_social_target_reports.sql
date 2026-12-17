-- 016_social_target_reports.sql — el reporte del mock apunta a un post o
-- a un comentario (targetType/targetId); post_reports nació sólo con
-- post_id. Se agrega el objetivo polimórfico conservando post_id como
-- ancla al post del hilo (para listados por post).

ALTER TABLE post_reports
    ADD COLUMN target_type ENUM('post','comment') NOT NULL DEFAULT 'post',
    ADD COLUMN target_id   BIGINT UNSIGNED NULL,
    ADD KEY idx_preport_target (target_type, target_id),
    ADD UNIQUE KEY uq_preport_reporter_target (target_type, target_id, reporter_id);
