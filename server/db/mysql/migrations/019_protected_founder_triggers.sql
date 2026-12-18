-- 019_protected_founder_triggers.sql — bloqueo SQL de la cuenta fundadora (§236).
-- La aplicación levanta el bloqueo por conexión
-- (SET @prisma_allow_protected_founder_change = 1) sólo tras verificar
-- sesión propia o la aserción firmada (globalFounder.js).
-- Se omite en TiDB (runMigrations la registra como aplicada sin ejecutarla):
-- TiDB no soporta triggers y allí la protección queda en la aplicación, los
-- privilegios mínimos del usuario y los backups fuera del host.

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
