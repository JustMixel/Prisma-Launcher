-- 018_protected_founder.sql — cuenta fundadora protegida por reino (§236).
-- La fila sembrada como fundadora (perfil prod: el fundador del entorno;
-- perfil dev: "dev" con rol Founder) nace con is_protected_founder = 1.
-- Los triggers que impiden cambiar rol/estado/username/password/borrado o
-- eliminar la fila desde SQL directo viven en 019_protected_founder_triggers.sql,
-- que se omite en TiDB (no soporta triggers): ahí la protección la ejerce la
-- aplicación (sesión propia o aserción firmada) y los privilegios mínimos.
-- OJO: TRUNCATE TABLE no dispara triggers. Verificado en vivo (§236):
-- el TRUNCATE plano sobre users falla (error 1701: la tabla está
-- referenciada por FKs), pero con FOREIGN_KEY_CHECKS=0 y privilegios de
-- root sí vacía. Contra quien controle la BD no hay inmunidad posible a
-- nivel de fila; la defensa ahí es privilegios mínimos del usuario de la
-- app (sin DROP/TRUNCATE) + backups fuera del host (§1).

ALTER TABLE users ADD COLUMN is_protected_founder TINYINT NOT NULL DEFAULT 0;

-- Backfill para tenants ya sembrados: la cuenta "dev" con rol Founder
-- es la fundadora de esos reinos (sujeto confiado del núcleo).
UPDATE users SET is_protected_founder = 1
 WHERE username = 'dev' AND role = 'Founder' AND is_protected_founder = 0;
