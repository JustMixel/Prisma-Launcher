-- 025_project_release_timezone.sql — la programación de lanzamientos guarda
-- el instante normalizado en release_date (UTC) y la zona IANA de referencia
-- del creador (§11 de small_notes) para poder mostrarla correctamente después.
-- El panel mundial y el formulario comparten un único instante; la zona no
-- reemplaza al instante, lo acompaña.
ALTER TABLE projects
    ADD COLUMN release_timezone VARCHAR(64) NULL;
