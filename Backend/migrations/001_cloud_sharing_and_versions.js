export async function migrateCloudBoardFeatures(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS board_versions (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      board_id VARCHAR(64) NOT NULL,
      user_id INT NOT NULL,
      title VARCHAR(200) NOT NULL,
      canvas_json LONGTEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_board_versions_board_created (board_id, created_at),
      INDEX idx_board_versions_user (user_id),
      CONSTRAINT fk_board_versions_board FOREIGN KEY (board_id)
        REFERENCES boards(id) ON DELETE CASCADE,
      CONSTRAINT fk_board_versions_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS board_shares (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      board_id VARCHAR(64) NOT NULL,
      user_id INT NOT NULL,
      token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      revoked_at TIMESTAMP NULL DEFAULT NULL,
      INDEX idx_board_shares_board (board_id, revoked_at),
      INDEX idx_board_shares_user (user_id),
      CONSTRAINT fk_board_shares_board FOREIGN KEY (board_id)
        REFERENCES boards(id) ON DELETE CASCADE,
      CONSTRAINT fk_board_shares_user FOREIGN KEY (user_id)
        REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);

  await connection.query(`
    INSERT INTO board_versions (board_id, user_id, title, canvas_json, created_at)
    SELECT b.id, b.user_id, b.title, b.canvas_json, b.updated_at
    FROM boards AS b
    WHERE NOT EXISTS (
      SELECT 1 FROM board_versions AS v WHERE v.board_id = b.id
    )
  `);
}
