import express from "express";
import { createHash, randomBytes } from "crypto";
import pool from "../config/db.js";
import { requireAuth } from "../middleware/auth.js";
import {
  validateBoardId,
  validateBoardWrite,
  validateShareId,
} from "../lib/boardValidation.js";
import { validateShareCreation } from "../lib/shareValidation.js";
import { syncRoomSnapshot } from "../realtime/collabServer.js";

const router = express.Router();

// All board routes require authentication
router.use(requireAuth);

function isValidVersionId(id) {
  return typeof id === "string" && /^\d{1,20}$/.test(id);
}

function parseCanvasJson(value) {
  let canvas;
  try {
    canvas = JSON.parse(value);
  } catch {
    throw new Error("Stored board version contains invalid canvas JSON.");
  }
  if (!canvas || typeof canvas !== "object" || Array.isArray(canvas)) {
    throw new Error("Stored board version contains an invalid canvas.");
  }
  return canvas;
}

async function getOwnedBoard(executor, boardId, userId, lock = false) {
  const [rows] = await executor.query(
    `SELECT id, user_id, title, canvas_json, created_at, updated_at
     FROM boards
     WHERE id = ? AND user_id = ?${lock ? " FOR UPDATE" : ""}`,
    [boardId, userId],
  );
  return rows[0] || null;
}

function sendValidationError(res, error) {
  return res.status(400).json({ error: error.message });
}

// GET /api/boards — List all boards for the logged-in user (metadata only)
router.get("/", async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, title, created_at, updated_at
       FROM boards
       WHERE user_id = ?
       ORDER BY updated_at DESC`,
      [req.user.id],
    );
    res.json({ boards: rows });
  } catch (err) {
    console.error("List boards error:", err);
    res.status(500).json({ error: "Failed to load boards" });
  }
});

// GET /api/boards/:id — Load a single board including full canvas state
router.get("/:id", async (req, res) => {
  let boardId;
  try {
    boardId = validateBoardId(req.params.id);
  } catch (error) {
    return sendValidationError(res, error);
  }

  try {
    const [rows] = await pool.query(
      `SELECT id, title, canvas_json, created_at, updated_at
       FROM boards
       WHERE id = ? AND user_id = ?`,
      [boardId, req.user.id],
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: "Board not found" });
    }

    let canvasData = null;
    try {
      canvasData = JSON.parse(rows[0].canvas_json);
    } catch {
      canvasData = null;
    }

    res.json({
      board: {
        id: rows[0].id,
        title: rows[0].title,
        canvas: canvasData,
        created_at: rows[0].created_at,
        updated_at: rows[0].updated_at,
      },
    });
  } catch (err) {
    console.error("Get board error:", err);
    res.status(500).json({ error: "Failed to load board" });
  }
});

// POST /api/boards — Create a new board
router.post("/", async (req, res) => {
  let boardInput;
  try {
    boardInput = validateBoardWrite(req.body);
  } catch (error) {
    return sendValidationError(res, error);
  }

  const boardId =
    boardInput.id || `board_${randomBytes(16).toString("hex")}`;
  const boardTitle = boardInput.title || "Untitled Board";
  const serializedCanvas =
    boardInput.canvasJson || JSON.stringify({ nodes: [], edges: [] });
  let conn;
  let transactionOpen = false;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    transactionOpen = true;
    await conn.query(
      `INSERT INTO boards (id, user_id, title, canvas_json)
       VALUES (?, ?, ?, ?)`,
      [boardId, req.user.id, boardTitle, serializedCanvas],
    );
    await conn.query(
      `INSERT INTO board_versions (board_id, user_id, title, canvas_json)
       VALUES (?, ?, ?, ?)`,
      [boardId, req.user.id, boardTitle, serializedCanvas],
    );
    await conn.commit();
    transactionOpen = false;

    const board = await getOwnedBoard(pool, boardId, req.user.id);
    res.status(201).json({
      board: {
        id: board.id,
        title: board.title,
        created_at: board.created_at,
        updated_at: board.updated_at,
      },
    });
  } catch (err) {
    if (conn && transactionOpen) {
      try {
        await conn.rollback();
      } catch (rollbackError) {
        console.error("Create board rollback failed:", rollbackError);
      }
    }
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "A board with this ID already exists" });
    }
    console.error("Create board error:", err);
    res.status(500).json({ error: "Failed to create board" });
  } finally {
    conn?.release();
  }
});

// PUT /api/boards/:id — Save / update board title and canvas JSON (auto-save target)
router.put("/:id", async (req, res) => {
  let boardId;
  let boardInput;
  try {
    boardId = validateBoardId(req.params.id);
    boardInput = validateBoardWrite(req.body);
  } catch (error) {
    return sendValidationError(res, error);
  }

  let conn;
  let transactionOpen = false;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    transactionOpen = true;
    const existing = await getOwnedBoard(conn, boardId, req.user.id, true);
    if (!existing) {
      await conn.rollback();
      transactionOpen = false;
      return res.status(404).json({ error: "Board not found" });
    }

    const nextTitle = boardInput.title ?? existing.title;
    const nextCanvasJson = boardInput.canvasJson ?? existing.canvas_json;
    if (
      nextTitle !== existing.title ||
      nextCanvasJson !== existing.canvas_json
    ) {
      await conn.query(
        `UPDATE boards
         SET title = ?, canvas_json = ?
         WHERE id = ? AND user_id = ?`,
        [nextTitle, nextCanvasJson, boardId, req.user.id],
      );
      await conn.query(
        `INSERT INTO board_versions (board_id, user_id, title, canvas_json)
         VALUES (?, ?, ?, ?)`,
        [boardId, req.user.id, nextTitle, nextCanvasJson],
      );
    }
    await conn.commit();
    transactionOpen = false;

    const updated = await getOwnedBoard(pool, boardId, req.user.id);
    res.json({
      board: {
        id: updated.id,
        title: updated.title,
        created_at: updated.created_at,
        updated_at: updated.updated_at,
      },
    });
  } catch (err) {
    if (conn && transactionOpen) {
      try {
        await conn.rollback();
      } catch (rollbackError) {
        console.error("Save board rollback failed:", rollbackError);
      }
    }
    console.error("Save board error:", err);
    res.status(500).json({ error: "Failed to save board" });
  } finally {
    conn?.release();
  }
});

// GET /api/boards/:id/shares — List share-link metadata for an owned board
router.get("/:id/shares", async (req, res) => {
  let boardId;
  try {
    boardId = validateBoardId(req.params.id);
  } catch (error) {
    return sendValidationError(res, error);
  }

  try {
    const board = await getOwnedBoard(pool, boardId, req.user.id);
    if (!board) return res.status(404).json({ error: "Board not found" });
    const [shares] = await pool.query(
      `SELECT id, access_type, role, created_at, revoked_at
       FROM board_shares
       WHERE board_id = ? AND user_id = ?
       ORDER BY id DESC`,
      [boardId, req.user.id],
    );
    const shareIds = shares.map((share) => share.id);
    const inviteEmails = shareIds.length
      ? (await pool.query(
          `SELECT share_id, email
           FROM board_share_invites
           WHERE share_id IN (?)`,
          [shareIds],
        ))[0]
      : [];
    const emailsByShareId = new Map();
    inviteEmails.forEach((invite) => {
      const key = String(invite.share_id);
      if (!emailsByShareId.has(key)) emailsByShareId.set(key, []);
      emailsByShareId.get(key).push(invite.email);
    });
    res.json({
      shares: shares.map((share) => ({
        id: String(share.id),
        access_type: share.access_type,
        role: share.role || "viewer",
        emails: emailsByShareId.get(String(share.id)) || [],
        created_at: share.created_at,
        revoked_at: share.revoked_at,
      })),
    });
  } catch (err) {
    console.error("List board shares error:", err);
    res.status(500).json({ error: "Failed to load board shares" });
  }
});

// POST /api/boards/:id/shares — Create a public or invite-only read-only link
router.post("/:id/shares", async (req, res) => {
  let boardId;
  let shareSettings;
  try {
    boardId = validateBoardId(req.params.id);
    shareSettings = validateShareCreation(req.body);
  } catch (error) {
    return sendValidationError(res, error);
  }

  let conn;
  let transactionOpen = false;
  try {
    const board = await getOwnedBoard(pool, boardId, req.user.id);
    if (!board) return res.status(404).json({ error: "Board not found" });

    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    conn = await pool.getConnection();
    await conn.beginTransaction();
    transactionOpen = true;
    const [result] = await conn.query(
      `INSERT INTO board_shares (board_id, user_id, token_hash, access_type, role)
       VALUES (?, ?, ?, ?, ?)`,
      [boardId, req.user.id, tokenHash, shareSettings.accessType, shareSettings.role],
    );
    if (shareSettings.emails.length) {
      await conn.query(
        `INSERT INTO board_share_invites (share_id, email)
         VALUES ?`,
        [shareSettings.emails.map((email) => [result.insertId, email])],
      );
    }
    await conn.commit();
    transactionOpen = false;
    res.status(201).json({
      share: {
        id: String(result.insertId),
        access_type: shareSettings.accessType,
        role: shareSettings.role,
        emails: shareSettings.emails,
      },
      token,
    });
  } catch (err) {
    if (conn && transactionOpen) {
      try {
        await conn.rollback();
      } catch (rollbackError) {
        console.error("Create board share rollback failed:", rollbackError);
      }
    }
    console.error("Create board share error:", err);
    res.status(500).json({ error: "Failed to create a board share link" });
  } finally {
    conn?.release();
  }
});

// DELETE /api/boards/:id/shares/:shareId — Revoke a read-only share link
router.delete("/:id/shares/:shareId", async (req, res) => {
  let boardId;
  let shareId;
  try {
    boardId = validateBoardId(req.params.id);
    shareId = validateShareId(req.params.shareId);
  } catch (error) {
    return sendValidationError(res, error);
  }

  try {
    const [result] = await pool.query(
      `UPDATE board_shares
       SET revoked_at = CURRENT_TIMESTAMP
       WHERE id = ? AND board_id = ? AND user_id = ? AND revoked_at IS NULL`,
      [shareId, boardId, req.user.id],
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: "Active share link not found" });
    }
    res.json({ success: true, id: shareId });
  } catch (err) {
    console.error("Revoke board share error:", err);
    res.status(500).json({ error: "Failed to revoke board share link" });
  }
});

// GET /api/boards/:id/versions — List saved versions of an owned board
router.get("/:id/versions", async (req, res) => {
  let boardId;
  try {
    boardId = validateBoardId(req.params.id);
  } catch (error) {
    return sendValidationError(res, error);
  }

  const limitValue = req.query.limit === undefined ? "50" : String(req.query.limit);
  const limit = Number(limitValue);
  const before = req.query.before === undefined ? null : String(req.query.before);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return res.status(400).json({ error: "Version page size must be from 1 to 100." });
  }
  if (before !== null && !isValidVersionId(before)) {
    return res.status(400).json({ error: "Version cursor is invalid." });
  }

  try {
    const board = await getOwnedBoard(pool, boardId, req.user.id);
    if (!board) return res.status(404).json({ error: "Board not found" });
    const cursorClause = before ? "AND id < ?" : "";
    const params = before
      ? [boardId, req.user.id, before, limit + 1]
      : [boardId, req.user.id, limit + 1];
    const [rows] = await pool.query(
      `SELECT id, title, created_at
       FROM board_versions
       WHERE board_id = ? AND user_id = ? ${cursorClause}
       ORDER BY id DESC
       LIMIT ?`,
      params,
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    res.json({
      versions: page.map((version) => ({
        id: String(version.id),
        title: version.title,
        created_at: version.created_at,
      })),
      hasMore,
      nextCursor: hasMore && page.length ? String(page[page.length - 1].id) : null,
    });
  } catch (err) {
    console.error("List board versions error:", err);
    res.status(500).json({ error: "Failed to load board versions" });
  }
});

// GET /api/boards/:id/versions/:versionId — Preview one saved version
router.get("/:id/versions/:versionId", async (req, res) => {
  let boardId;
  try {
    boardId = validateBoardId(req.params.id);
  } catch (error) {
    return sendValidationError(res, error);
  }
  if (!isValidVersionId(req.params.versionId)) {
    return res.status(400).json({ error: "Version id is invalid." });
  }

  try {
    const [rows] = await pool.query(
      `SELECT v.id, v.title, v.canvas_json, v.created_at
       FROM board_versions AS v
       INNER JOIN boards AS b ON b.id = v.board_id
       WHERE v.id = ? AND v.board_id = ? AND v.user_id = ? AND b.user_id = ?`,
      [req.params.versionId, boardId, req.user.id, req.user.id],
    );
    if (!rows.length) return res.status(404).json({ error: "Board version not found" });
    res.json({
      version: {
        id: String(rows[0].id),
        title: rows[0].title,
        canvas: parseCanvasJson(rows[0].canvas_json),
        created_at: rows[0].created_at,
      },
    });
  } catch (err) {
    console.error("Preview board version error:", err);
    res.status(500).json({ error: "Failed to preview board version" });
  }
});

// POST /api/boards/:id/versions/:versionId/restore — Restore an owned saved version
router.post("/:id/versions/:versionId/restore", async (req, res) => {
  let boardId;
  try {
    boardId = validateBoardId(req.params.id);
  } catch (error) {
    return sendValidationError(res, error);
  }
  if (!isValidVersionId(req.params.versionId)) {
    return res.status(400).json({ error: "Version id is invalid." });
  }

  let conn;
  let transactionOpen = false;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    transactionOpen = true;
    const board = await getOwnedBoard(conn, boardId, req.user.id, true);
    if (!board) {
      await conn.rollback();
      transactionOpen = false;
      return res.status(404).json({ error: "Board not found" });
    }
    const [versions] = await conn.query(
      `SELECT id, title, canvas_json
       FROM board_versions
       WHERE id = ? AND board_id = ? AND user_id = ?
       FOR UPDATE`,
      [req.params.versionId, boardId, req.user.id],
    );
    if (!versions.length) {
      await conn.rollback();
      transactionOpen = false;
      return res.status(404).json({ error: "Board version not found" });
    }

    const version = versions[0];
    const restoredCanvas = parseCanvasJson(version.canvas_json);
    if (
      version.title !== board.title ||
      version.canvas_json !== board.canvas_json
    ) {
      await conn.query(
        `INSERT INTO board_versions (board_id, user_id, title, canvas_json)
         VALUES (?, ?, ?, ?)`,
        [boardId, req.user.id, board.title, board.canvas_json],
      );
      await conn.query(
        `UPDATE boards
         SET title = ?, canvas_json = ?
         WHERE id = ? AND user_id = ?`,
        [version.title, version.canvas_json, boardId, req.user.id],
      );
    }
    await conn.commit();
    transactionOpen = false;

    syncRoomSnapshot(boardId, version.title, restoredCanvas);

    res.json({
      board: {
        id: boardId,
        title: version.title,
        canvas: restoredCanvas,
      },
    });
  } catch (err) {
    if (conn && transactionOpen) {
      try {
        await conn.rollback();
      } catch (rollbackError) {
        console.error("Restore board rollback failed:", rollbackError);
      }
    }
    console.error("Restore board version error:", err);
    res.status(500).json({ error: "Failed to restore board version" });
  } finally {
    conn?.release();
  }
});

// DELETE /api/boards/:id — Delete a board owned by the user
router.delete("/:id", async (req, res) => {
  let boardId;
  try {
    boardId = validateBoardId(req.params.id);
  } catch (error) {
    return sendValidationError(res, error);
  }

  try {
    const [result] = await pool.query(
      "DELETE FROM boards WHERE id = ? AND user_id = ?",
      [boardId, req.user.id],
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: "Board not found" });
    }

    res.json({ success: true, id: boardId });
  } catch (err) {
    console.error("Delete board error:", err);
    res.status(500).json({ error: "Failed to delete board" });
  }
});

export default router;
