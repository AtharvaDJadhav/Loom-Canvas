export async function migrateCollaborativeEditing(connection) {
  const [roleColumns] = await connection.query(
    "SHOW COLUMNS FROM board_shares LIKE 'role'",
  );
  if (roleColumns.length === 0) {
    await connection.query(
      "ALTER TABLE board_shares ADD COLUMN role ENUM('viewer', 'editor') NOT NULL DEFAULT 'viewer'",
    );
  }
}
