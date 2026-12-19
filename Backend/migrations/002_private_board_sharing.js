export async function migratePrivateBoardSharing(connection) {
  const [accessTypeColumns] = await connection.query(
    "SHOW COLUMNS FROM board_shares LIKE 'access_type'",
  );
  if (accessTypeColumns.length === 0) {
    await connection.query(
      "ALTER TABLE board_shares ADD COLUMN access_type ENUM('public', 'private') NOT NULL DEFAULT 'public'",
    );
  }

  await connection.query(`
    CREATE TABLE IF NOT EXISTS board_share_invites (
      share_id BIGINT UNSIGNED NOT NULL,
      email VARCHAR(190) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (share_id, email),
      INDEX idx_board_share_invites_email (email),
      CONSTRAINT fk_board_share_invites_share FOREIGN KEY (share_id)
        REFERENCES board_shares(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `);
}
