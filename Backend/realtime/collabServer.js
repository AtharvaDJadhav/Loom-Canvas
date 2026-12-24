import { WebSocketServer } from "ws";
import jwt from "jsonwebtoken";
import { createHash, randomBytes } from "crypto";
import pool from "../config/db.js";
import { validateBoardId } from "../lib/boardValidation.js";
import {
  applyCanvasOps,
  serializeCanvasForSync,
  validateCanvasOps,
} from "../../Frontend/collabOps.mjs";

const SHARE_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const CURSOR_COLORS = [
  "#3b82f6", // blue
  "#10b981", // emerald
  "#f59e0b", // amber
  "#ec4899", // pink
  "#8b5cf6", // violet
  "#06b6d4", // cyan
  "#f43f5e", // rose
  "#84cc16", // lime
  "#f97316", // orange
  "#6366f1", // indigo
];

const PERSIST_DEBOUNCE_MS = 2500;
const HEARTBEAT_INTERVAL_MS = 25000;
const MAX_PAYLOAD_BYTES = 15 * 1024 * 1024;
const CURSOR_RATE_LIMIT_PER_SEC = 50;
const OPS_RATE_LIMIT_PER_SEC = 45;

const rooms = new Map();
let activeWss = null;
let activeHeartbeat = null;

function createPerSocketLimiter(limitPerSecond) {
  let windowStart = Date.now();
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 1;
      return true;
    }
    count += 1;
    return count <= limitPerSecond;
  };
}

function pickColor(seed) {
  let hash = 0;
  const text = String(seed || "");
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  }
  return CURSOR_COLORS[hash % CURSOR_COLORS.length];
}

function sanitizeGuestName(raw, fallbackIndex) {
  if (typeof raw !== "string") return `Guest ${fallbackIndex}`;
  const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 36);
  return cleaned || `Guest ${fallbackIndex}`;
}

function safeSend(ws, payload) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore send failures on closing sockets.
  }
}

function broadcast(room, payload, excludeClientId = null) {
  const encoded = JSON.stringify(payload);
  for (const peer of room.peers.values()) {
    if (peer.clientId === excludeClientId) continue;
    if (peer.ws.readyState !== 1) continue;
    try {
      peer.ws.send(encoded);
    } catch {
      // Ignore send failures on closing sockets.
    }
  }
}

function serializePeer(peer) {
  return {
    clientId: peer.clientId,
    userId: peer.userId,
    name: peer.name,
    color: peer.color,
    role: peer.role,
    x: peer.x,
    y: peer.y,
    hasCursor: peer.hasCursor,
    tool: peer.tool,
    selectedIds: peer.selectedIds,
  };
}

function verifyJwtUser(token) {
  if (!token || typeof token !== "string") return null;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded?.id) return null;
    return { id: decoded.id, email: decoded.email };
  } catch {
    return null;
  }
}

async function loadUserRecord(userId) {
  const [rows] = await pool.query(
    "SELECT id, name, email FROM users WHERE id = ?",
    [userId],
  );
  return rows[0] || null;
}

async function authorizeJoin({ boardId, shareToken, token, guestName }) {
  const jwtUser = verifyJwtUser(token);
  const authUser = jwtUser ? await loadUserRecord(jwtUser.id) : null;

  if (shareToken) {
    if (!SHARE_TOKEN_PATTERN.test(shareToken)) {
      return { error: "Share link is invalid or revoked.", code: 404 };
    }
    const tokenHash = createHash("sha256").update(shareToken).digest("hex");
    const [rows] = await pool.query(
      `SELECT s.id, s.board_id, s.user_id AS owner_id, s.access_type, s.role, b.title, b.canvas_json
       FROM board_shares AS s
       INNER JOIN boards AS b ON b.id = s.board_id
       WHERE s.token_hash = ? AND s.revoked_at IS NULL`,
      [tokenHash],
    );
    if (!rows.length) {
      return { error: "Share link is invalid or revoked.", code: 404 };
    }

    const share = rows[0];
    if (share.access_type === "private") {
      if (!authUser) {
        return {
          error: "Sign in with an invited email address to join this private board.",
          code: 401,
        };
      }
      const isOwner = Number(authUser.id) === Number(share.owner_id);
      if (!isOwner) {
        const [invites] = await pool.query(
          `SELECT 1
           FROM board_share_invites
           WHERE share_id = ? AND email = ?
           LIMIT 1`,
          [share.id, authUser.email.trim().toLowerCase()],
        );
        if (!invites.length) {
          return {
            error: "This private link is not shared with your account.",
            code: 403,
          };
        }
      }
    }

    const isOwner = authUser && Number(authUser.id) === Number(share.owner_id);
    const effectiveRole = isOwner ? "owner" : share.role || "viewer";

    return {
      boardId: share.board_id,
      ownerId: share.owner_id,
      title: share.title,
      canvasJson: share.canvas_json,
      role: effectiveRole,
      userId: authUser ? String(authUser.id) : null,
      name: authUser?.name || sanitizeGuestName(guestName, Math.floor(Math.random() * 900) + 100),
      colorSeed: authUser ? `user:${authUser.id}` : `guest:${randomBytes(6).toString("hex")}`,
    };
  }

  let validatedBoardId;
  try {
    validatedBoardId = validateBoardId(boardId);
  } catch (error) {
    return { error: error.message, code: 400 };
  }

  if (!authUser) {
    return { error: "Authentication required to open this board.", code: 401 };
  }

  const [rows] = await pool.query(
    `SELECT id, user_id AS owner_id, title, canvas_json
     FROM boards
     WHERE id = ? AND user_id = ?`,
    [validatedBoardId, authUser.id],
  );
  if (!rows.length) {
    return { error: "Board not found or access denied.", code: 404 };
  }

  const board = rows[0];
  return {
    boardId: board.id,
    ownerId: board.owner_id,
    title: board.title,
    canvasJson: board.canvas_json,
    role: "owner",
    userId: String(authUser.id),
    name: authUser.name || authUser.email.split("@")[0],
    colorSeed: `user:${authUser.id}`,
  };
}

function parseStoredCanvas(canvasJson, fallbackTitle = "Untitled Canvas") {
  let raw = {};
  try {
    raw = JSON.parse(canvasJson || "{}");
  } catch {
    raw = {};
  }
  const camera =
    raw && typeof raw === "object" && raw.camera && typeof raw.camera === "object"
      ? raw.camera
      : { x: 0, y: 0, zoom: 1 };
  const synced = serializeCanvasForSync({ ...raw, title: fallbackTitle });
  return { camera, synced };
}

function getOrCreateRoom(auth) {
  let room = rooms.get(auth.boardId);
  if (!room) {
    const { camera, synced } = parseStoredCanvas(auth.canvasJson, auth.title);
    room = {
      boardId: auth.boardId,
      ownerId: auth.ownerId,
      camera,
      title: synced.title,
      canvas: synced,
      peers: new Map(),
      dirty: false,
      lastEditorUserId: auth.ownerId,
      persistTimer: null,
      persisting: false,
      needsRepersist: false,
    };
    rooms.set(auth.boardId, room);
  }
  return room;
}

async function persistRoom(room) {
  if (!room.dirty) return;
  if (room.persisting) {
    room.needsRepersist = true;
    return;
  }

  room.persisting = true;
  room.dirty = false;
  clearTimeout(room.persistTimer);
  room.persistTimer = null;

  const titleToSave = room.title || "Untitled Canvas";
  const payloadToSave = JSON.stringify({
    camera: room.camera,
    nodes: room.canvas.nodes,
    edges: room.canvas.edges,
    stickies: room.canvas.stickies,
    texts: room.canvas.texts,
    strokes: room.canvas.strokes,
  });
  const versionUserId = room.lastEditorUserId || room.ownerId;

  let conn;
  let transactionOpen = false;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    transactionOpen = true;
    const [result] = await conn.query(
      `UPDATE boards SET title = ?, canvas_json = ? WHERE id = ?`,
      [titleToSave, payloadToSave, room.boardId],
    );
    if (result.affectedRows > 0) {
      await conn.query(
        `INSERT INTO board_versions (board_id, user_id, title, canvas_json)
         VALUES (?, ?, ?, ?)`,
        [room.boardId, versionUserId, titleToSave, payloadToSave],
      );
    }
    await conn.commit();
    transactionOpen = false;
  } catch (err) {
    room.dirty = true;
    if (conn && transactionOpen) {
      try {
        await conn.rollback();
      } catch {
        // Ignore rollback failure.
      }
    }
    console.error(`Failed to persist collaborative board ${room.boardId}:`, err.message || err);
  } finally {
    conn?.release();
    room.persisting = false;
    if (room.needsRepersist) {
      room.needsRepersist = false;
      schedulePersist(room);
    } else if (room.peers.size === 0 && !room.dirty) {
      rooms.delete(room.boardId);
    }
  }
}

function schedulePersist(room) {
  room.dirty = true;
  if (room.persistTimer) return;
  room.persistTimer = setTimeout(() => {
    room.persistTimer = null;
    void persistRoom(room);
  }, PERSIST_DEBOUNCE_MS);
}

export function syncRoomSnapshot(boardId, title, canvas) {
  const room = rooms.get(boardId);
  if (!room) return;
  const synced = serializeCanvasForSync({ ...(canvas || {}), title });
  room.title = synced.title;
  room.canvas = synced;
  room.dirty = false;
  clearTimeout(room.persistTimer);
  room.persistTimer = null;
  broadcast(room, {
    type: "replace",
    title: room.title,
    canvas: {
      nodes: room.canvas.nodes,
      edges: room.canvas.edges,
      stickies: room.canvas.stickies,
      texts: room.canvas.texts,
      strokes: room.canvas.strokes,
    },
  });
}

function sanitizeCursorMessage(msg) {
  const x = Number(msg.x);
  const y = Number(msg.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const clampedX = Math.max(-100000, Math.min(100000, x));
  const clampedY = Math.max(-100000, Math.min(100000, y));
  const tool = typeof msg.tool === "string" ? msg.tool.slice(0, 24) : "select";
  const selectedIds = Array.isArray(msg.selectedIds)
    ? msg.selectedIds
        .filter((id) => typeof id === "string" || typeof id === "number")
        .slice(0, 20)
        .map((id) => String(id).slice(0, 128))
    : [];
  return { x: clampedX, y: clampedY, tool, selectedIds };
}

export function attachCollabServer(server, { allowedOrigins = new Set() } = {}) {
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: MAX_PAYLOAD_BYTES,
    verifyClient: ({ origin }, done) => {
      if (!origin || !allowedOrigins || allowedOrigins.size === 0) {
        return done(true);
      }
      if (allowedOrigins.has(origin)) {
        return done(true);
      }
      return done(false, 403, "Forbidden origin");
    },
  });
  activeWss = wss;

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();
  activeHeartbeat = heartbeat;

  wss.on("close", () => clearInterval(heartbeat));

  wss.on("connection", (ws) => {
    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
    });

    const allowCursor = createPerSocketLimiter(CURSOR_RATE_LIMIT_PER_SEC);
    const allowOps = createPerSocketLimiter(OPS_RATE_LIMIT_PER_SEC);
    let activeRoom = null;
    let activePeer = null;
    let joining = false;

    const cleanupPeer = () => {
      if (!activeRoom || !activePeer) return;
      const room = activeRoom;
      const peer = activePeer;
      activeRoom = null;
      activePeer = null;
      room.peers.delete(peer.clientId);
      broadcast(room, { type: "peer:leave", clientId: peer.clientId });
      if (room.peers.size === 0) {
        if (room.dirty) {
          void persistRoom(room);
        } else if (!room.persisting) {
          rooms.delete(room.boardId);
        }
      }
    };

    ws.on("message", async (rawData) => {
      let msg;
      try {
        msg = JSON.parse(rawData.toString("utf8"));
      } catch {
        safeSend(ws, { type: "error", message: "Invalid JSON message." });
        return;
      }

      if (!msg || typeof msg !== "object") return;

      if (msg.type === "ping") {
        safeSend(ws, { type: "pong" });
        return;
      }

      if (msg.type === "join") {
        if (activePeer || joining) return;
        joining = true;
        try {
          const auth = await authorizeJoin({
            boardId: msg.boardId,
            shareToken: msg.shareToken,
            token: msg.token,
            guestName: msg.guestName,
          });
          if (auth.error) {
            safeSend(ws, {
              type: "error",
              code: auth.code || 400,
              message: auth.error,
            });
            ws.close(1008, auth.error.slice(0, 120));
            return;
          }

          if (ws.readyState !== 1) return;

          const room = getOrCreateRoom(auth);
          const clientId = `c_${randomBytes(8).toString("hex")}`;
          const peer = {
            clientId,
            ws,
            userId: auth.userId,
            numericUserId: auth.userId ? Number(auth.userId) : null,
            name: auth.name,
            color: pickColor(auth.colorSeed),
            role: auth.role,
            x: 0,
            y: 0,
            hasCursor: false,
            tool: "select",
            selectedIds: [],
          };

          activeRoom = room;
          activePeer = peer;
          const existingPeers = [...room.peers.values()].map(serializePeer);
          room.peers.set(clientId, peer);

          safeSend(ws, {
            type: "welcome",
            boardId: room.boardId,
            title: room.title,
            canvas: {
              camera: room.camera,
              nodes: room.canvas.nodes,
              edges: room.canvas.edges,
              stickies: room.canvas.stickies,
              texts: room.canvas.texts,
              strokes: room.canvas.strokes,
            },
            self: serializePeer(peer),
            peers: existingPeers,
          });

          broadcast(
            room,
            {
              type: "peer:join",
              peer: serializePeer(peer),
            },
            clientId,
          );
        } catch (err) {
          console.error("Collab join error:", err);
          safeSend(ws, {
            type: "error",
            code: 500,
            message: "Unable to join collaborative session.",
          });
          ws.close(1011, "Join failed");
        } finally {
          joining = false;
        }
        return;
      }

      if (!activeRoom || !activePeer) {
        safeSend(ws, { type: "error", message: "Join a board before sending updates." });
        return;
      }

      if (msg.type === "cursor") {
        if (!allowCursor()) return;
        const cursor = sanitizeCursorMessage(msg);
        if (!cursor) return;
        activePeer.x = cursor.x;
        activePeer.y = cursor.y;
        activePeer.hasCursor = true;
        activePeer.tool = cursor.tool;
        activePeer.selectedIds = cursor.selectedIds;
        broadcast(
          activeRoom,
          {
            type: "cursor",
            clientId: activePeer.clientId,
            name: activePeer.name,
            color: activePeer.color,
            role: activePeer.role,
            x: cursor.x,
            y: cursor.y,
            tool: cursor.tool,
            selectedIds: cursor.selectedIds,
          },
          activePeer.clientId,
        );
        return;
      }

      if (msg.type === "ops") {
        if (!allowOps()) {
          safeSend(ws, {
            type: "error",
            code: 429,
            message: "Too many rapid edits. Slow down slightly.",
          });
          return;
        }
        if (activePeer.role !== "owner" && activePeer.role !== "editor") {
          safeSend(ws, {
            type: "error",
            code: 403,
            message: "You have view-only access to this board.",
          });
          return;
        }

        try {
          const validOps = validateCanvasOps(msg.ops);
          const nextCanvas = applyCanvasOps(activeRoom.canvas, validOps);
          activeRoom.canvas = nextCanvas;
          activeRoom.title = nextCanvas.title;
          if (activePeer.numericUserId) {
            activeRoom.lastEditorUserId = activePeer.numericUserId;
          }
          broadcast(
            activeRoom,
            {
              type: "ops",
              clientId: activePeer.clientId,
              name: activePeer.name,
              ops: validOps,
            },
            activePeer.clientId,
          );
          schedulePersist(activeRoom);
        } catch (err) {
          safeSend(ws, {
            type: "error",
            code: 400,
            message: err.message || "Invalid board update.",
          });
        }
      }
    });

    ws.on("close", cleanupPeer);
    ws.on("error", cleanupPeer);
  });

  return wss;
}

export async function flushAllRooms() {
  const pending = [];
  for (const room of rooms.values()) {
    if (room.dirty || room.persisting) {
      pending.push(persistRoom(room));
    }
  }
  await Promise.allSettled(pending);
}

export async function closeCollabServer() {
  if (activeHeartbeat) {
    clearInterval(activeHeartbeat);
    activeHeartbeat = null;
  }
  await flushAllRooms();
  if (activeWss) {
    const wss = activeWss;
    activeWss = null;
    for (const ws of wss.clients) {
      try {
        ws.close(1001, "Server shutting down");
      } catch {
        // Ignore close error.
      }
    }
    await new Promise((resolve) => wss.close(resolve));
  }
}
