-- 020_project_catalog_ownership.sql — la propiedad de los proyectos de
-- catálogo sale de la relación real productor↔usuario
-- (producers.pcn_user_id), no de asignarle todo al fundador (§6 de
-- small_notes). Sin usuario relacionado el proyecto de catálogo queda sin
-- dueño (NULL): no aparece en «Tus Mods» de nadie, pero sigue en el
-- catálogo. La siembra hace la misma corrección de forma idempotente.

ALTER TABLE projects MODIFY creator_id BIGINT UNSIGNED NULL;

UPDATE projects SET creator_id = NULL WHERE public_id LIKE 'prj-cat-%';

UPDATE projects p
  JOIN mods m ON m.project_id = p.id
  JOIN producers pr ON pr.id = m.producer_id
   SET p.creator_id = pr.pcn_user_id
 WHERE p.public_id LIKE 'prj-cat-%';
