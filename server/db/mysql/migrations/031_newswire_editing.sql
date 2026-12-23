-- 031_newswire_editing.sql — imagen adjunta y marca de edición del Newswire.

ALTER TABLE realm_messages
    ADD COLUMN image_url VARCHAR(2048) NULL,
    ADD COLUMN edited_at DATETIME(3) NULL;
