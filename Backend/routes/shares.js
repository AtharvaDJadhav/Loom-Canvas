import express from "express";
import { createHash } from "crypto";
import pool from "../config/db.js";
import { requireAuth } from "../middleware/auth.js";

const router = express.Router();
const SHARE_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

function projectSharedCanvas(canvasJson) {
  let canvas;
  try {
    canvas = JSON.parse(canvasJson);
  } catch {
    throw new Error("Shared board contains invalid canvas data.");
  }
  if (!canvas || typeof canvas !== "object" || Array.isArray(canvas)) {
    throw new Error("Shared board contains invalid canvas data.");
  }

  const nodes = Array.isArray(canvas.nodes) ? canvas.nodes : [];
  const edges = Array.isArray(canvas.edges) ? canvas.edges : [];
  if (nodes.length > 3000 || edges.length > 6000) {
    throw new Error("Shared board exceeds the public view limits.");
  }
  return {
    nodes: nodes
      .filter((node) => node && typeof node === "object" && !Array.isArray(node))
      .map((node) => ({
        id: String(node.id ?? "").slice(0, 64),
        title: (typeof node.title === "string" ? node.title : "Untitled").slice(0, 200),
        subtitle: (typeof node.subtitle === "string" ? node.subtitle : "").slice(0, 500),
        notes: (typeof node.notes === "string" ? node.notes : "").slice(0, 4000),
        tier: (typeof node.tier === "string" ? node.tier : "SERVICE").slice(0, 20),
        x: Number.isFinite(node.x) ? Math.max(-50000, Math.min(50000, node.x)) : 0,
        y: Number.isFinite(node.y) ? Math.max(-50000, Math.min(50000, node.y)) : 0,
        w: Number.isFinite(node.w) ? Math.max(140, Math.min(600, node.w)) : 195,
        h: Number.isFinite(node.h) ? Math.max(70, Math.min(300, node.h)) : 86,
        color: (typeof node.color === "string" ? node.color : "").slice(0, 32),
        technologies: Array.isArray(node.technologies)
          ? node.technologies
              .filter((item) => typeof item === "string")
              .slice(0, 16)
              .map((item) => item.slice(0, 80))
          : [],
        status: (typeof node.status === "string" ? node.status : "Planned").slice(0, 20),
        owner: (typeof node.owner === "string" ? node.owner : "").slice(0, 120),
        links: Array.isArray(node.links)
          ? node.links
              .filter((item) => typeof item === "string")
              .slice(0, 20)
              .map((item) => item.slice(0, 500))
          : [],
        singlePointOfFailure: node.singlePointOfFailure === true,
      })),
    edges: edges
      .filter((edge) => edge && typeof edge === "object" && !Array.isArray(edge))
      .map((edge) => ({
        id: String(edge.id ?? "").slice(0, 64),
        from: String(edge.from ?? "").slice(0, 64),
        to: String(edge.to ?? "").slice(0, 64),
        label: (typeof edge.label === "string" ? edge.label : "").slice(0, 200),
        dashed: edge.dashed === true,
      })),
  };
}

router.get("/:token", async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.set("X-Robots-Tag", "noindex, nofollow");
  const token = req.params.token;
  if (!SHARE_TOKEN_PATTERN.test(token)) {
    return res.status(404).json({ error: "Shared board not found or revoked." });
  }

  try {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const [rows] = await pool.query(
      `SELECT s.id, s.board_id, s.access_type, s.role, b.title, b.canvas_json
       FROM board_shares AS s
       INNER JOIN boards AS b ON b.id = s.board_id
       WHERE s.token_hash = ? AND s.revoked_at IS NULL`,
      [tokenHash],
    );
    if (!rows.length) {
      return res.status(404).json({ error: "Shared board not found or revoked." });
    }

    const share = rows[0];
    const respondWithBoard = async () => {
      try {
        if (share.access_type === "private") {
          if (!req.user?.email) {
            return res.status(401).json({
              error: "Sign in with an invited email address to view this private link.",
            });
          }
          const [invites] = await pool.query(
            `SELECT 1
             FROM board_share_invites AS i
             INNER JOIN users AS u ON u.id = ? AND u.email = i.email
             WHERE i.share_id = ? AND u.email = ?
             LIMIT 1`,
            [req.user.id, share.id, req.user.email.trim().toLowerCase()],
          );
          if (!invites.length) {
            return res.status(403).json({
              error: "This private link is not shared with your account.",
            });
          }
        }

        return res.json({
          board: {
            id: share.board_id,
            title: share.title,
            accessType: share.access_type,
            role: share.role || "viewer",
            canvas: projectSharedCanvas(share.canvas_json),
          },
        });
      } catch (err) {
        console.error("Load shared board error:", err);
        return res.status(500).json({ error: "Failed to load shared board" });
      }
    };

    if (share.access_type === "private") {
      return requireAuth(req, res, () => {
        void respondWithBoard();
      });
    }
    return await respondWithBoard();
  } catch (err) {
    console.error("Load shared board error:", err);
    res.status(500).json({ error: "Failed to load shared board" });
  }
});

export default router;
