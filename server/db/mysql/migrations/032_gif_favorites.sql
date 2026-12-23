-- 032_gif_favorites.sql — favoritos de GIFs por usuario del reino.

CREATE TABLE IF NOT EXISTS gif_favorites (
    id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    server_id  BIGINT UNSIGNED NOT NULL,
    user_id    BIGINT UNSIGNED NOT NULL,
    gif_url    VARCHAR(2048) NOT NULL,
    title      VARCHAR(160) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (id),
    UNIQUE KEY uq_gif_favorites_user_url (user_id, gif_url(255)),
    CONSTRAINT fk_giffav_server FOREIGN KEY (server_id) REFERENCES servers(id) ON DELETE CASCADE,
    CONSTRAINT fk_giffav_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
