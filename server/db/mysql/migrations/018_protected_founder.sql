-- 018_protected_founder.sql — cuenta fundadora protegida por reino (§236).
-- La fila sembrada como fundadora (perfil prod: el fundador del entorno;
-- perfil dev: "dev" con rol Founder) nace con is_protected_founder = 1 y
-- los triggers impiden cambiar rol/estado/username/password/borrado o
-- eliminar la fila desde SQL directo. La aplicación levanta el bloqueo
-- por conexión (SET @prisma_allow_protected_founder_change = 1) sólo tras
-- verificar sesión propia o tu aserción firmada (globalFounder.js).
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

DROP TRIGGER IF EXISTS trg_users_protected_update;
CREATE TRIGGER trg_users_protected_update BEFORE UPDATE ON users
FOR EACH ROW
BEGIN
    IF OLD.is_protected_founder = 1
       AND COALESCE(@prisma_allow_protected_founder_change, 0) <> 1
       AND (
            NEW.role <> OLD.role
            OR NEW.status <> OLD.status
            OR NOT (NEW.deleted_at <=> OLD.deleted_at)
            OR NEW.username <> OLD.username
            OR NEW.password_hash <> OLD.password_hash
            OR NEW.is_protected_founder <> OLD.is_protected_founder
       ) THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'protected_founder: la cuenta fundadora protegida no puede modificarse';
    END IF;
END;

DROP TRIGGER IF EXISTS trg_users_protected_delete;
CREATE TRIGGER trg_users_protected_delete BEFORE DELETE ON users
FOR EACH ROW
BEGIN
    IF OLD.is_protected_founder = 1
       AND COALESCE(@prisma_allow_protected_founder_change, 0) <> 1 THEN
        SIGNAL SQLSTATE '45000'
            SET MESSAGE_TEXT = 'protected_founder: la cuenta fundadora protegida no puede eliminarse';
    END IF;
END;
