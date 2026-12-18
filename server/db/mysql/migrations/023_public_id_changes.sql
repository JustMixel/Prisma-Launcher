-- 023_public_id_changes.sql — Public ID/Tag de la cuenta PCN (§2.4):
-- se cambia como máximo una vez por mes. La fecha del último cambio se
-- guarda acá y el backend la valida (no sólo el frontend). La unicidad ya
-- la garantiza uq_users_server_public.
ALTER TABLE users
    ADD COLUMN public_id_changed_at DATETIME(3) NULL;
