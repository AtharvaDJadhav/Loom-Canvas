import mysql from "mysql2/promise";
import dotenv from "dotenv";
import { migrateCloudBoardFeatures } from "../migrations/001_cloud_sharing_and_versions.js";
import { migratePrivateBoardSharing } from "../migrations/002_private_board_sharing.js";
import { migrateCollaborativeEditing } from "../migrations/003_collaborative_editing.js";

dotenv.config();

const useSsl = process.env.DB_SSL === "true" || process.env.DB_SSL === "1";

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 4000,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || "archflow_db",
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  ...(useSsl
    ? {
        ssl: {
          minVersion: "TLSv1.2",
          rejectUnauthorized: true,
        },
      }
    : {}),
});

export async function initDatabase() {
  const conn = await pool.getConnection();
  try {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(190) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NULL,
        provider VARCHAR(32) NOT NULL DEFAULT 'local',
        provider_id VARCHAR(191) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    const [passwordHashColumns] = await conn.query(
      "SHOW COLUMNS FROM users LIKE 'password_hash'",
    );
    if (
      passwordHashColumns.length > 0 &&
      passwordHashColumns[0].Null === "NO"
    ) {
      await conn.query(
        "ALTER TABLE users MODIFY COLUMN password_hash VARCHAR(255) NULL",
      );
    }

    const [providerColumns] = await conn.query(
      "SHOW COLUMNS FROM users LIKE 'provider'",
    );
    if (providerColumns.length === 0) {
      await conn.query(
        "ALTER TABLE users ADD COLUMN provider VARCHAR(32) NOT NULL DEFAULT 'local'",
      );
    }

    const [providerIdColumns] = await conn.query(
      "SHOW COLUMNS FROM users LIKE 'provider_id'",
    );
    if (providerIdColumns.length === 0) {
      await conn.query(
        "ALTER TABLE users ADD COLUMN provider_id VARCHAR(191) NULL",
      );
    }

    await conn.query(`
      CREATE TABLE IF NOT EXISTS boards (
        id VARCHAR(64) PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(200) NOT NULL DEFAULT 'Untitled Board',
        canvas_json LONGTEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_boards_user_id (user_id),
        CONSTRAINT fk_boards_user FOREIGN KEY (user_id)
          REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);

    await migrateCloudBoardFeatures(conn);
    await migratePrivateBoardSharing(conn);
    await migrateCollaborativeEditing(conn);

    console.log(
      "MySQL / TiDB Cloud tables verified (users, boards, board_versions, board_shares, board_share_invites)",
    );
  } finally {
    conn.release();
  }
}

export default pool;
