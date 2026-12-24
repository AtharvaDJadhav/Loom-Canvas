import {
  applyCanvasOps,
  computeCanvasOps,
  createSyncSnapshot,
} from "./collabOps.mjs";
import {
  analyzeArchitecture,
  applyArchitecturePatch,
  createArchitectureMarkdown,
  parseMermaidFlowchart,
} from "./architecture.mjs";

const API_BASE_URL =
  window.ARCHFLOW_API_URL ||
  (window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1"
    ? "http://localhost:5000"
    : "https://loom-canvas-7e34.onrender.com");
const AUTH_TOKEN_KEY = "archflow_jwt_token";
const ACTIVE_BOARD_KEY = "archflow_active_board_id";
const PENDING_DRAFT_KEY = "archflow_pending_draft";

const archflowApi = {
  getToken() {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  },

  setSession(token, user) {
    if (token) {
      localStorage.setItem(AUTH_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(AUTH_TOKEN_KEY);
    }
    if (user) {
      localStorage.setItem("archflow_user_v1", JSON.stringify(user));
    } else {
      localStorage.removeItem("archflow_user_v1");
    }
  },

  getActiveBoardId() {
    return localStorage.getItem(ACTIVE_BOARD_KEY);
  },

  setActiveBoardId(boardId) {
    if (boardId) {
      localStorage.setItem(ACTIVE_BOARD_KEY, boardId);
    } else {
      localStorage.removeItem(ACTIVE_BOARD_KEY);
    }
  },

  async request(path, { method = "GET", body = null, auth = true } = {}) {
    const headers = { "Content-Type": "application/json" };
    const token = this.getToken();
    if (auth && token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data.error || `Request failed (${res.status})`;
      const error = new Error(
        data.details ? `${message}: ${data.details}` : message,
      );
      error.status = res.status;
      throw error;
    }
    return data;
  },

  // --- Auth & Account ---
  async register({ name, email, password }) {
    const data = await this.request("/api/auth/register", {
      method: "POST",
      body: { name, email, password },
      auth: false,
    });
    this.setSession(data.token, data.user);
    return data.user;
  },

  async login({ email, password }) {
    const data = await this.request("/api/auth/login", {
      method: "POST",
      body: { email, password },
      auth: false,
    });
    this.setSession(data.token, data.user);
    return data.user;
  },

  logout() {
    this.setSession(null, null);
    this.setActiveBoardId(null);
  },

  async getMe() {
    const data = await this.request("/api/auth/me");
    return data.user;
  },

  async updateProfile(name) {
    const data = await this.request("/api/auth/me", {
      method: "PATCH",
      body: { name },
    });
    this.setSession(this.getToken(), data.user);
    return data.user;
  },

  async deleteAccount() {
    const data = await this.request("/api/auth/me", { method: "DELETE" });
    this.logout();
    return data;
  },

  // --- Boards CRUD & Auto-Save ---
  async listBoards() {
    const data = await this.request("/api/boards");
    return data.boards || [];
  },

  async getBoard(boardId) {
    const data = await this.request(
      `/api/boards/${encodeURIComponent(boardId)}`,
    );
    return data.board;
  },

  async createBoard({ id, title, canvas }) {
    const data = await this.request("/api/boards", {
      method: "POST",
      body: { id, title, canvas },
    });
    if (data.board?.id) {
      this.setActiveBoardId(data.board.id);
    }
    return data.board;
  },

  async saveBoard(boardId, { title, canvas }) {
    const data = await this.request(
      `/api/boards/${encodeURIComponent(boardId)}`,
      {
        method: "PUT",
        body: { title, canvas },
      },
    );
    return data.board;
  },

  async syncBoard({ id, title, canvas }) {
    try {
      return await this.saveBoard(id, { title, canvas });
    } catch (error) {
      if (error.status !== 404) throw error;
      return this.createBoard({ id, title, canvas });
    }
  },

  async deleteBoard(boardId) {
    const data = await this.request(
      `/api/boards/${encodeURIComponent(boardId)}`,
      {
        method: "DELETE",
      },
    );
    if (this.getActiveBoardId() === boardId) {
      this.setActiveBoardId(null);
    }
    return data;
  },

  async listBoardShares(boardId) {
    const data = await this.request(
      `/api/boards/${encodeURIComponent(boardId)}/shares`,
    );
    return data.shares || [];
  },

  async createBoardShare(
    boardId,
    { accessType = "public", role = "viewer", emails = [] } = {},
  ) {
    return this.request(`/api/boards/${encodeURIComponent(boardId)}/shares`, {
      method: "POST",
      body: { accessType, role, emails },
    });
  },

  async revokeBoardShare(boardId, shareId) {
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/shares/${encodeURIComponent(shareId)}`,
      { method: "DELETE" },
    );
  },

  async listBoardVersions(boardId, { before = null, limit = 50 } = {}) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (before) params.set("before", before);
    return this.request(
      `/api/boards/${encodeURIComponent(boardId)}/versions?${params.toString()}`,
    );
  },

  async getBoardVersion(boardId, versionId) {
    const data = await this.request(
      `/api/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(versionId)}`,
    );
    return data.version;
  },

  async restoreBoardVersion(boardId, versionId) {
    const data = await this.request(
      `/api/boards/${encodeURIComponent(boardId)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: "POST" },
    );
    return data.board;
  },

  // --- Gemini AI Architecture Assistant ---
  async generateArchitecture(prompt) {
    const data = await this.request("/api/ai/generate", {
      method: "POST",
      body: { prompt },
    });
    return data.architecture;
  },

  async editArchitecture({ request, nodes, edges }) {
    const data = await this.request("/api/ai/edit", {
      method: "POST",
      body: { request, nodes, edges },
    });
    return data.patch;
  },

  async reviewArchitecture({ nodes, edges, goal = "" }) {
    const data = await this.request("/api/ai/review", {
      method: "POST",
      body: { nodes, edges, goal },
    });
    return data.review;
  },

  async generateMermaid({ nodes, edges }) {
    const data = await this.request("/api/ai/mermaid", {
      method: "POST",
      body: { nodes, edges },
    });
    return data.mermaid;
  },
};

(() => {
  const canvas = document.getElementById("archCanvas");
  const ctx = canvas.getContext("2d");

  // Workspace Settings
  const workspaceSettings = {
    gridMode: "dots", // 'dots' | 'lines' | 'off'
    arrowStyle: "curved", // 'curved' | 'straight'
    snapToGrid: false,
    autoSave: true,
  };

  const penSettings = {
    color: "#3b82f6",
    size: 3,
    eraserSize: 18,
  };

  const textSettings = {
    fontFamily: "Inter",
    fontSize: 20,
    fontWeight: "400",
    fontStyle: "normal",
    textDecoration: "none",
    textAlign: "left",
    lineHeight: 1.35,
    letterSpacing: 0,
    color: "#F5F5F7",
    backgroundColor: "transparent",
    padding: 0,
    borderRadius: 12,
    maxWidth: 280,
  };

  const TIER_COLORS = {
    CLIENT: "#38bdf8",
    EDGE: "#818cf8",
    SERVICE: "#3b82f6",
    ASYNC: "#f59e0b",
    DATA: "#10b981",
    EXTERNAL: "#f43f5e",
  };
  const NODE_STATUSES = ["Planned", "Live", "Deprecated"];
  const NODE_STATUS_COLORS = {
    Planned: { fill: "rgba(245,158,11,0.18)", text: "#fbbf24" },
    Live: { fill: "rgba(16,185,129,0.18)", text: "#34d399" },
    Deprecated: { fill: "rgba(244,63,94,0.18)", text: "#fb7185" },
  };

  // Application State
  let state = {
    id: "board_" + Date.now(),
    title: "",
    camera: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
    stickies: [],
    texts: [],
    strokes: [],
  };

  let undoStack = [];
  let redoStack = [];
  let activeTool = "select";
  let selection = null; // { type: 'node'|'edge'|'sticky'|'text', id }
  let hoveredNodeId = null;
  let highlightedNodeIds = new Set();
  let connectStartNodeId = null;
  let pointerWorld = { x: 0, y: 0 };
  let isDragging = false;
  let isPanning = false;
  let isDrawingStroke = false;
  let currentStroke = null;
  let isErasing = false;
  let eraserMode = false;
  let dragOffset = { x: 0, y: 0 };
  let panStart = { x: 0, y: 0 };
  let spacePressed = false;
  let autoSaveTimer = null;
  let lightboxCurrentNode = null;
  let activeTextResize = null;
  let frameDraft = null; // { startX, startY, currentX, currentY }
  let activeFrameResize = null; // { item, handle, startX, startY, origX, origY, origW, origH }
  let frameDragChildren = null; // [{ item, offsetX, offsetY }]

  // Real-time multiplayer collaboration client (WebSocket + per-item op sync + named cursors)
  const WS_BASE_URL = API_BASE_URL.replace(/^http/i, "ws");
  const collabClient = {
    ws: null,
    connected: false,
    connecting: false,
    manualClose: false,
    boardId: null,
    shareToken: null,
    guestName: null,
    self: null,
    remoteCursors: new Map(),
    lastSyncedSnapshot: null,
    applyingRemote: false,
    opSyncTimer: null,
    reconnectTimer: null,
    reconnectDelay: 1200,
    lastCursorSentAt: 0,
    lastCursorX: null,
    lastCursorY: null,
    lastCursorTool: null,
    lastCursorSelectionKey: "",

    isLive() {
      return this.connected && this.ws?.readyState === WebSocket.OPEN;
    },

    canEdit() {
      if (!this.isLive()) return true;
      return this.self?.role === "owner" || this.self?.role === "editor";
    },

    isShareSession() {
      return Boolean(this.shareToken);
    },

    getSelectedIds() {
      if (!selection) return [];
      const id = selection.id ?? selection.item?.id;
      return id !== undefined && id !== null ? [String(id)] : [];
    },

    updatePresenceUI() {
      const bar = document.getElementById("collabPresenceBar");
      const dot = document.getElementById("collabStatusDot");
      const avatars = document.getElementById("collabAvatars");
      const badge = document.getElementById("collabRoleBadge");
      if (!bar || !dot || !avatars || !badge) return;

      const shouldShow =
        this.isLive() || this.connecting || Boolean(this.shareToken);
      bar.classList.toggle("hidden", !shouldShow);
      if (!shouldShow) return;

      if (this.isLive()) {
        dot.className = "w-2 h-2 rounded-full bg-emerald-400 shrink-0";
        dot.title = "Live collaboration connected";
      } else if (this.connecting) {
        dot.className = "w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0";
        dot.title = "Connecting to live session...";
      } else {
        dot.className = "w-2 h-2 rounded-full bg-rose-400 shrink-0";
        dot.title = "Disconnected — retrying...";
      }

      avatars.replaceChildren();
      const people = [];
      if (this.self) people.push({ ...this.self, isSelf: true });
      for (const peer of this.remoteCursors.values()) {
        people.push({ ...peer, isSelf: false });
      }

      const maxVisible = 4;
      people.slice(0, maxVisible).forEach((person) => {
        const chip = document.createElement("div");
        const initials = String(person.name || "?")
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((part) => part[0].toUpperCase())
          .join("");
        chip.className =
          "w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold text-white ring-2 ring-black/40 select-none";
        chip.style.background = person.color || "#3b82f6";
        chip.textContent = initials || "?";
        chip.title = `${person.name}${person.isSelf ? " (You)" : ""} · ${person.role || "editor"}`;
        avatars.appendChild(chip);
      });

      if (people.length > maxVisible) {
        const overflow = document.createElement("div");
        overflow.className =
          "w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold text-white bg-zinc-700 ring-2 ring-black/40";
        overflow.textContent = `+${people.length - maxVisible}`;
        overflow.title = people
          .slice(maxVisible)
          .map((p) => p.name)
          .join(", ");
        avatars.appendChild(overflow);
      }

      if (this.self?.role === "viewer") {
        badge.textContent = "View only";
        badge.className =
          "text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300";
        badge.classList.remove("hidden");
      } else if (people.length > 1) {
        badge.textContent = `${people.length} live`;
        badge.className =
          "text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300";
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }
    },

    disconnect() {
      this.manualClose = true;
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.opSyncTimer);
      this.reconnectTimer = null;
      this.opSyncTimer = null;
      this.connected = false;
      this.connecting = false;
      this.self = null;
      this.remoteCursors.clear();
      this.lastSyncedSnapshot = null;
      if (this.ws) {
        try {
          this.ws.close();
        } catch {
          // Ignore close error.
        }
        this.ws = null;
      }
      this.updatePresenceUI();
    },

    connect({ boardId = null, shareToken = null, guestName = null } = {}) {
      if (!boardId && !shareToken) return;
      const sameTarget =
        this.boardId === boardId &&
        this.shareToken === shareToken &&
        (this.connected || this.connecting);
      if (sameTarget) return;

      this.disconnect();
      this.manualClose = false;
      this.boardId = boardId;
      this.shareToken = shareToken;
      if (guestName !== null) this.guestName = guestName;
      this.openSocket();
    },

    openSocket() {
      if (this.manualClose || (!this.boardId && !this.shareToken)) return;
      this.connecting = true;
      this.updatePresenceUI();

      let ws;
      try {
        ws = new WebSocket(`${WS_BASE_URL}/ws`);
      } catch (err) {
        console.warn("WebSocket creation failed:", err);
        this.connecting = false;
        this.scheduleReconnect();
        return;
      }
      this.ws = ws;

      ws.addEventListener("open", () => {
        if (this.ws !== ws) return;
        ws.send(
          JSON.stringify({
            type: "join",
            boardId: this.boardId,
            shareToken: this.shareToken,
            token: archflowApi.getToken() || undefined,
            guestName: this.guestName || undefined,
          }),
        );
      });

      ws.addEventListener("message", (event) => {
        if (this.ws !== ws) return;
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        this.handleMessage(msg);
      });

      ws.addEventListener("close", (event) => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.connected = false;
        this.connecting = false;
        this.remoteCursors.clear();
        this.updatePresenceUI();
        if (!this.manualClose && event.code !== 1008) {
          this.scheduleReconnect();
        }
      });

      ws.addEventListener("error", () => {
        // close listener handles reconnect.
      });
    },

    scheduleReconnect() {
      if (this.manualClose || this.reconnectTimer) return;
      const delay = this.reconnectDelay;
      this.reconnectDelay = Math.min(10000, this.reconnectDelay * 1.6);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.openSocket();
      }, delay);
    },

    handleMessage(msg) {
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "error") {
        if (msg.code === 401 || msg.code === 403 || msg.code === 404) {
          this.manualClose = true;
          showToast(msg.message || "Unable to join live board");
          if (this.shareToken && msg.code === 401) {
            openAuthModal(
              "Sign in with an invited email to join this private board.",
            );
          }
        } else if (msg.message) {
          showToast(msg.message);
        }
        this.updatePresenceUI();
        return;
      }

      if (msg.type === "welcome") {
        this.connecting = false;
        this.connected = true;
        this.reconnectDelay = 1200;
        this.self = msg.self;
        this.boardId = msg.boardId;

        const preserveCamera = state.id === msg.boardId;
        const previousCamera = state.camera;

        this.applyingRemote = true;
        try {
          state = {
            id: msg.boardId,
            title: msg.title || "Untitled Canvas",
            camera: preserveCamera
              ? previousCamera
              : msg.canvas?.camera || { x: 0, y: 0, zoom: 1 },
            nodes: Array.isArray(msg.canvas?.nodes) ? msg.canvas.nodes : [],
            edges: Array.isArray(msg.canvas?.edges) ? msg.canvas.edges : [],
            stickies: Array.isArray(msg.canvas?.stickies)
              ? msg.canvas.stickies
              : [],
            texts: (Array.isArray(msg.canvas?.texts) ? msg.canvas.texts : []).map(
              (text) => normalizeTextItem(text),
            ),
            strokes: Array.isArray(msg.canvas?.strokes)
              ? msg.canvas.strokes
              : [],
          };
          restoreImagePreviews();
          const titleInput = document.getElementById("boardTitleInput");
          if (titleInput) titleInput.value = state.title;
          autoResizeBoardTitleInput();
          updateZoomReadout();
          this.lastSyncedSnapshot = createSyncSnapshot(state);
        } finally {
          this.applyingRemote = false;
        }

        this.remoteCursors.clear();
        (msg.peers || []).forEach((peer) => {
          this.remoteCursors.set(peer.clientId, {
            ...peer,
            targetX: Number(peer.x) || 0,
            targetY: Number(peer.y) || 0,
            renderX: Number(peer.x) || 0,
            renderY: Number(peer.y) || 0,
            hasCursor: Boolean(peer.hasCursor),
            lastSeen: Date.now(),
          });
        });

        this.updatePresenceUI();
        setSaveStatus("Saved");
        if (this.shareToken) {
          showToast(
            msg.self?.role === "viewer"
              ? `Viewing "${state.title}" live (read-only)`
              : `Editing "${state.title}" live as ${msg.self?.name || "Guest"}`,
          );
        } else if (this.remoteCursors.size > 0) {
          showToast(`${this.remoteCursors.size} collaborator(s) here now`);
        }
        return;
      }

      if (msg.type === "peer:join" && msg.peer) {
        this.remoteCursors.set(msg.peer.clientId, {
          ...msg.peer,
          targetX: Number(msg.peer.x) || 0,
          targetY: Number(msg.peer.y) || 0,
          renderX: Number(msg.peer.x) || 0,
          renderY: Number(msg.peer.y) || 0,
          hasCursor: Boolean(msg.peer.hasCursor),
          lastSeen: Date.now(),
        });
        this.updatePresenceUI();
        showToast(`${msg.peer.name} joined`);
        return;
      }

      if (msg.type === "peer:leave") {
        const leaving = this.remoteCursors.get(msg.clientId);
        this.remoteCursors.delete(msg.clientId);
        this.updatePresenceUI();
        if (leaving?.name) showToast(`${leaving.name} left`);
        return;
      }

      if (msg.type === "cursor" && msg.clientId) {
        const existing = this.remoteCursors.get(msg.clientId);
        const targetX = Number(msg.x) || 0;
        const targetY = Number(msg.y) || 0;
        if (existing) {
          if (!existing.hasCursor) {
            existing.renderX = targetX;
            existing.renderY = targetY;
          }
          existing.name = msg.name || existing.name;
          existing.color = msg.color || existing.color;
          existing.role = msg.role || existing.role;
          existing.targetX = targetX;
          existing.targetY = targetY;
          existing.hasCursor = true;
          existing.tool = msg.tool || "select";
          existing.selectedIds = Array.isArray(msg.selectedIds)
            ? msg.selectedIds
            : [];
          existing.lastSeen = Date.now();
        } else {
          this.remoteCursors.set(msg.clientId, {
            clientId: msg.clientId,
            name: msg.name || "Collaborator",
            color: msg.color || "#3b82f6",
            role: msg.role || "editor",
            targetX,
            targetY,
            renderX: targetX,
            renderY: targetY,
            hasCursor: true,
            tool: msg.tool || "select",
            selectedIds: Array.isArray(msg.selectedIds) ? msg.selectedIds : [],
            lastSeen: Date.now(),
          });
          this.updatePresenceUI();
        }
        return;
      }

      if (msg.type === "ops" && Array.isArray(msg.ops)) {
        this.applyingRemote = true;
        try {
          const prevTitle = state.title;
          const updated = applyCanvasOps(state, msg.ops);
          state.title = updated.title;
          state.nodes = updated.nodes;
          state.edges = updated.edges;
          state.stickies = updated.stickies;
          state.texts = updated.texts.map((text) => normalizeTextItem(text));
          state.strokes = updated.strokes;
          restoreImagePreviews();

          if (selection?.id !== undefined) {
            const listMap = {
              node: state.nodes,
              edge: state.edges,
              sticky: state.stickies,
              text: state.texts,
            };
            const list = listMap[selection.type];
            const found = Array.isArray(list)
              ? list.find((item) => String(item.id) === String(selection.id))
              : null;
            if (found) {
              selection.item = found;
            } else {
              clearSelection();
            }
          }

          if (state.title !== prevTitle) {
            const titleInput = document.getElementById("boardTitleInput");
            if (titleInput && document.activeElement !== titleInput) {
              titleInput.value = state.title;
              autoResizeBoardTitleInput();
            }
          }

          this.lastSyncedSnapshot = createSyncSnapshot(state);
          setSaveStatus("Saved");
        } catch (err) {
          console.warn("Failed to apply remote ops:", err);
        } finally {
          this.applyingRemote = false;
        }
        return;
      }

      if (msg.type === "replace" && msg.canvas) {
        this.applyingRemote = true;
        try {
          state.title = msg.title || state.title;
          state.nodes = Array.isArray(msg.canvas.nodes) ? msg.canvas.nodes : [];
          state.edges = Array.isArray(msg.canvas.edges) ? msg.canvas.edges : [];
          state.stickies = Array.isArray(msg.canvas.stickies)
            ? msg.canvas.stickies
            : [];
          state.texts = (
            Array.isArray(msg.canvas.texts) ? msg.canvas.texts : []
          ).map((text) => normalizeTextItem(text));
          state.strokes = Array.isArray(msg.canvas.strokes)
            ? msg.canvas.strokes
            : [];
          restoreImagePreviews();
          const titleInput = document.getElementById("boardTitleInput");
          if (titleInput) titleInput.value = state.title;
          autoResizeBoardTitleInput();
          clearSelection();
          this.lastSyncedSnapshot = createSyncSnapshot(state);
          showToast("Board updated from saved version");
        } finally {
          this.applyingRemote = false;
        }
      }
    },

    queueLocalSync(immediate = false) {
      if (!this.isLive() || this.applyingRemote || !this.canEdit()) return;
      if (immediate) {
        clearTimeout(this.opSyncTimer);
        this.opSyncTimer = null;
        this.flushLocalOps();
        return;
      }
      if (this.opSyncTimer) return;
      this.opSyncTimer = setTimeout(() => {
        this.opSyncTimer = null;
        this.flushLocalOps();
      }, 55);
    },

    flushLocalOps() {
      if (!this.isLive() || this.applyingRemote || !this.canEdit()) return;
      if (!this.lastSyncedSnapshot) {
        this.lastSyncedSnapshot = createSyncSnapshot(state);
        return;
      }
      try {
        const { ops, nextSnapshot } = computeCanvasOps(
          this.lastSyncedSnapshot,
          state,
        );
        if (!ops.length) return;
        this.lastSyncedSnapshot = nextSnapshot;
        if (ops.length <= 500) {
          this.ws.send(JSON.stringify({ type: "ops", ops }));
        } else {
          for (let i = 0; i < ops.length; i += 400) {
            this.ws.send(
              JSON.stringify({ type: "ops", ops: ops.slice(i, i + 400) }),
            );
          }
        }
        setSaveStatus("Saved");
      } catch (err) {
        console.warn("Collab op sync error:", err);
      }
    },

    sendCursor(worldX, worldY) {
      if (!this.isLive()) return;
      const now = performance.now();
      const selectedIds = this.getSelectedIds();
      const selKey = selectedIds.join(",");
      const moved =
        this.lastCursorX === null ||
        Math.hypot(worldX - this.lastCursorX, worldY - this.lastCursorY) > 0.5;
      const metaChanged =
        activeTool !== this.lastCursorTool ||
        selKey !== this.lastCursorSelectionKey;
      if (!moved && !metaChanged) return;
      if (now - this.lastCursorSentAt < 35 && !metaChanged) return;

      this.lastCursorSentAt = now;
      this.lastCursorX = worldX;
      this.lastCursorY = worldY;
      this.lastCursorTool = activeTool;
      this.lastCursorSelectionKey = selKey;
      try {
        this.ws.send(
          JSON.stringify({
            type: "cursor",
            x: Math.round(worldX * 10) / 10,
            y: Math.round(worldY * 10) / 10,
            tool: activeTool,
            selectedIds,
          }),
        );
      } catch {
        // Ignore transient socket error.
      }
    },

    drawRemoteSelections() {
      if (!this.remoteCursors.size) return;
      const now = Date.now();
      for (const peer of this.remoteCursors.values()) {
        if (!Array.isArray(peer.selectedIds) || !peer.selectedIds.length) {
          continue;
        }
        if (now - peer.lastSeen > 15000) continue;
        peer.selectedIds.forEach((id) => {
          const node = state.nodes.find((n) => String(n.id) === String(id));
          const sticky = node
            ? null
            : state.stickies.find((s) => String(s.id) === String(id));
          const target = node || sticky;
          if (!target) return;
          const w = target.w || (sticky ? 170 : 195);
          const h = target.h || (sticky ? 140 : 86);
          ctx.save();
          ctx.strokeStyle = peer.color || "#3b82f6";
          ctx.lineWidth = 2.2 / Math.max(0.4, state.camera.zoom);
          ctx.setLineDash([5 / Math.max(0.4, state.camera.zoom), 3 / Math.max(0.4, state.camera.zoom)]);
          ctx.strokeRect(target.x - 4, target.y - 4, w + 8, h + 8);
          ctx.setLineDash([]);
          ctx.restore();
        });
      }
    },

    drawRemoteCursors() {
      if (!this.remoteCursors.size) return;
      const now = Date.now();
      for (const peer of this.remoteCursors.values()) {
        if (!peer.hasCursor) continue;
        const idleMs = now - peer.lastSeen;
        if (idleMs > 30000) continue;
        const alpha = idleMs > 6000 ? Math.max(0.28, 1 - (idleMs - 6000) / 10000) : 1;

        peer.renderX += (peer.targetX - peer.renderX) * 0.28;
        peer.renderY += (peer.targetY - peer.renderY) * 0.28;
        const sp = worldToScreen(peer.renderX, peer.renderY);
        if (
          sp.x < -120 ||
          sp.y < -80 ||
          sp.x > window.innerWidth + 120 ||
          sp.y > window.innerHeight + 80
        ) {
          continue;
        }

        const color = peer.color || "#3b82f6";
        const label = String(peer.name || "Collaborator");

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(sp.x, sp.y);

        // Crisp screen-space cursor arrow with subtle shadow + white outline
        ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
        ctx.shadowBlur = 5;
        ctx.shadowOffsetY = 2;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, 17);
        ctx.lineTo(4.6, 13.1);
        ctx.lineTo(8.2, 20.2);
        ctx.lineTo(10.8, 18.8);
        ctx.lineTo(7.3, 11.9);
        ctx.lineTo(12.6, 11.4);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();

        // Username pill label
        ctx.shadowBlur = 4;
        ctx.font =
          "600 11px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
        const textW = Math.ceil(ctx.measureText(label).width);
        const pillX = 12;
        const pillY = 16;
        const pillW = textW + 14;
        const pillH = 20;
        const radius = 10;

        ctx.beginPath();
        ctx.moveTo(pillX + radius, pillY);
        ctx.lineTo(pillX + pillW - radius, pillY);
        ctx.quadraticCurveTo(pillX + pillW, pillY, pillX + pillW, pillY + radius);
        ctx.lineTo(pillX + pillW, pillY + pillH - radius);
        ctx.quadraticCurveTo(
          pillX + pillW,
          pillY + pillH,
          pillX + pillW - radius,
          pillY + pillH,
        );
        ctx.lineTo(pillX + radius, pillY + pillH);
        ctx.quadraticCurveTo(pillX, pillY + pillH, pillX, pillY + pillH - radius);
        ctx.lineTo(pillX, pillY + radius);
        ctx.quadraticCurveTo(pillX, pillY, pillX + radius, pillY);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "rgba(255,255,255,0.45)";
        ctx.stroke();

        ctx.shadowColor = "transparent";
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.fillText(label, pillX + 7, pillY + pillH / 2 + 0.5);
        ctx.restore();
      }
    },
  };

  // User & Saved Boards Storage
  const STORAGE_BOARDS_KEY = "archflow_boards_v1";
  let cloudBoards = null;
  let isAuthenticated = false;
  let authCloseTimer = null;
  let pendingBoardDeletion = null;
  let boardSearchQuery = "";

  function getSavedUser() {
    try {
      return JSON.parse(localStorage.getItem("archflow_user_v1")) || null;
    } catch {
      return null;
    }
  }

  function getSavedBoards() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_BOARDS_KEY)) || [];
    } catch {
      return [];
    }
  }

  function saveBoardsList(list) {
    try {
      localStorage.setItem(STORAGE_BOARDS_KEY, JSON.stringify(list));
    } catch (e) {
      console.warn("Storage limit reached", e);
    }
  }

  async function refreshBoardsFromApi() {
    if (!archflowApi.getToken()) return;
    try {
      const boards = await archflowApi.listBoards();
      cloudBoards = boards;
      renderSavedCanvasesList();
    } catch (error) {
      console.warn("Unable to refresh cloud boards:", error);
    }
  }

  function showToast(msg) {
    const el = document.getElementById("toastPill");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  const prefersReducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );

  function animateColumnsUp() {
    const loader = document.getElementById("archflowLoader");
    const logo = loader?.querySelector(".archflow-loader__logo");
    const columns = loader?.querySelectorAll(".archflow-loader__col");

    if (
      !window.gsap ||
      !loader ||
      !logo ||
      !columns?.length ||
      prefersReducedMotion.matches
    ) {
      loader?.classList.remove("is-active");
      if (loader) loader.style.display = "none";
      resizeCanvas();
      return Promise.resolve();
    }

    loader.style.display = "flex";
    loader.classList.add("is-active", "is-covered");
    window.gsap.set(columns, { yPercent: 0, opacity: 1 });

    return new Promise((resolve) => {
      const cleanup = () => {
        logo.removeEventListener("animationiteration", onAnimationIteration);
        prefersReducedMotion.removeEventListener(
          "change",
          onMotionPreferenceChange,
        );
      };
      const finish = () => {
        cleanup();
        loader.classList.remove("is-active", "is-covered");
        loader.style.display = "none";
        resizeCanvas();
        resolve();
      };
      const onAnimationIteration = (event) => {
        if (event.animationName !== "loom-loader-cycle") return;
        cleanup();
        logo.classList.add("is-exiting");
        loader.classList.remove("is-covered");
        window.gsap.to(columns, {
          yPercent: -102,
          duration: 0.68,
          stagger: {
            each: 0.26 / Math.max(columns.length - 1, 1),
            from: "start",
          },
          ease: "power4.inOut",
          onComplete: finish,
        });
      };
      const onMotionPreferenceChange = () => {
        if (!prefersReducedMotion.matches) return;
        cleanup();
        loader.classList.remove("is-active");
        loader.style.display = "none";
        resizeCanvas();
        resolve();
      };
      logo.addEventListener("animationiteration", onAnimationIteration);
      prefersReducedMotion.addEventListener("change", onMotionPreferenceChange);
    });
  }

  function animateColumnsDown() {
    const loader = document.getElementById("archflowLoader");
    const columns = loader?.querySelectorAll(".archflow-loader__col");

    if (
      !window.gsap ||
      !loader ||
      !columns?.length ||
      prefersReducedMotion.matches
    ) {
      loader?.classList.remove("is-active");
      if (loader) loader.style.display = "none";
      return Promise.resolve();
    }

    loader.classList.remove("is-exiting", "is-covered");
    const logo = loader.querySelector(".archflow-loader__logo");
    if (logo) window.gsap.set(logo, { clearProps: "opacity,transform" });
    loader.style.display = "flex";
    loader.classList.add("is-active");
    window.gsap.set(columns, { yPercent: 102, opacity: 1 });

    return new Promise((resolve) => {
      window.gsap.to(columns, {
        yPercent: 0,
        duration: 0.68,
        stagger: {
          each: 0.26 / Math.max(columns.length - 1, 1),
          from: "start",
        },
        ease: "power4.inOut",
        onComplete: () => {
          loader.classList.add("is-covered");
          resolve();
        },
      });
    });
  }

  async function playColumnWipe(callback) {
    await animateColumnsDown();
    if (typeof callback === "function") {
      await callback();
    }
    await animateColumnsUp();
  }

  function initBarbaTransitions() {
    if (!window.barba || !window.gsap) return;

    window.barba.init({
      transitions: [
        {
          name: "archflow-canvas",
          once() {
            return animateColumnsUp();
          },
          leave() {
            return animateColumnsDown();
          },
          enter(data) {
            window.gsap.fromTo(
              data.next.container,
              { opacity: 0, y: 12 },
              {
                opacity: 1,
                y: 0,
                duration: 0.45,
                ease: "power2.out",
              },
            );
            return animateColumnsUp();
          },
        },
      ],
    });
  }

  window.playColumnWipe = playColumnWipe;

  function getNodeMetadata(node) {
    const links = Array.isArray(node.links)
      ? node.links
      : typeof node.links === "string"
        ? node.links.split(/\r?\n/)
        : [];
    return {
      technologies: Array.isArray(node.technologies)
        ? [
            ...new Set(
              node.technologies.filter((tech) => typeof tech === "string"),
            ),
          ]
        : [],
      status: NODE_STATUSES.includes(node.status) ? node.status : "Planned",
      owner: typeof node.owner === "string" ? node.owner : "",
      links: links.map((link) => String(link).trim()).filter(Boolean),
      singlePointOfFailure: node.singlePointOfFailure === true,
    };
  }

  function getSerializableBoard() {
    return {
      id: state.id,
      title: state.title || "Untitled Canvas",
      updatedAt: Date.now(),
      camera: state.camera,
      nodes: state.nodes.map((n) => {
        const copy = { ...n, ...getNodeMetadata(n) };
        delete copy.previewImg;
        return copy;
      }),
      edges: state.edges,
      stickies: state.stickies,
      texts: state.texts,
      strokes: state.strokes,
    };
  }

  function getCanvasPayload(serializable = getSerializableBoard()) {
    return {
      camera: serializable.camera,
      nodes: serializable.nodes,
      edges: serializable.edges,
      stickies: serializable.stickies,
      texts: serializable.texts,
      strokes: serializable.strokes,
    };
  }

  function snapshotPendingDraft() {
    const serializable = getSerializableBoard();
    sessionStorage.setItem(
      PENDING_DRAFT_KEY,
      JSON.stringify({
        id: serializable.id,
        title: serializable.title,
        canvas: getCanvasPayload(serializable),
      }),
    );
  }

  function openAuthModal(subtitle = "Sign in to continue to your workspace.") {
    const modal = document.getElementById("authModal");
    document.getElementById("authModalSubtitle").textContent = subtitle;
    clearAuthFeedback();
    clearTimeout(authCloseTimer);
    modal.classList.remove("hidden");
    requestAnimationFrame(() => modal.classList.add("is-open"));
  }

  function closeAuthModal() {
    const modal = document.getElementById("authModal");
    modal.classList.remove("is-open");
    clearTimeout(authCloseTimer);
    authCloseTimer = setTimeout(() => modal.classList.add("hidden"), 260);
  }

  function clearAuthFeedback() {
    const feedback = document.getElementById("authModalFeedback");
    if (!feedback) return;
    feedback.textContent = "";
    feedback.className = "auth-modal-feedback";
  }

  function showAuthFeedback(message, kind = "error") {
    const feedback = document.getElementById("authModalFeedback");
    if (!feedback) return;
    feedback.textContent = message;
    feedback.className = `auth-modal-feedback is-visible is-${kind}`;
  }

  function setSaveStatus(status) {
    const dot = document.getElementById("saveStatusDot");
    const label = document.getElementById("saveStatusLabel");
    if (!dot || !label) return;

    if (status === "Saved") {
      dot.className = "w-2 h-2 rounded-full bg-emerald-400";
      label.textContent = "Saved";
    } else if (status === "Local") {
      dot.className = "w-2 h-2 rounded-full bg-amber-400";
      label.textContent = "Local";
    } else {
      dot.className = "w-2 h-2 rounded-full bg-amber-400";
      label.textContent = "Saving";
    }
  }

  async function flushPendingDraft() {
    const rawDraft = sessionStorage.getItem(PENDING_DRAFT_KEY);
    if (!rawDraft || !archflowApi.getToken()) return false;

    let draft;
    try {
      draft = JSON.parse(rawDraft);
    } catch (error) {
      console.warn("Invalid pending draft:", error);
      sessionStorage.removeItem(PENDING_DRAFT_KEY);
      return false;
    }

    if (!draft?.title || !draft?.canvas) {
      sessionStorage.removeItem(PENDING_DRAFT_KEY);
      return false;
    }

    setSaveStatus("Saving");
    const board = await archflowApi.createBoard({
      id: draft.id || state.id,
      title: draft.title,
      canvas: draft.canvas,
    });
    archflowApi.setActiveBoardId(board.id);
    sessionStorage.removeItem(PENDING_DRAFT_KEY);
    setSaveStatus("Saved");
    await refreshBoardsFromApi();
    showToast("Board saved to the cloud");
    return true;
  }

  function autoResizeBoardTitleInput() {
    const input = document.getElementById("boardTitleInput");
    if (!input) return;
    const val = input.value || "Untitled";
    document.title = `${state.title.trim() || "Untitled Architecture"} — Loom`;
    ctx.save();
    ctx.font =
      "600 13.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif";
    const textWidth = Math.ceil(ctx.measureText(val).width);
    ctx.restore();
    const maxAllowed = Math.max(90, window.innerWidth - 290);
    input.style.width =
      Math.min(maxAllowed, Math.max(48, textWidth + 6)) + "px";
  }

  function markDirty() {
    if (collabClient.applyingRemote) return;
    if (collabClient.isLive()) {
      collabClient.queueLocalSync();
      return;
    }
    const dot = document.getElementById("saveStatusDot");
    const lbl = document.getElementById("saveStatusLabel");
    if (dot && lbl) {
      dot.className = "w-2 h-2 rounded-full bg-amber-400";
      lbl.textContent = "Save*";
    }
    if (workspaceSettings.autoSave) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = setTimeout(() => persistCurrentBoard(true), 1600);
    }

    function scheduleBoardAutoSave() {
      markDirty();
    }
  }

  function cloneStateForHistory() {
    return JSON.parse(
      JSON.stringify({
        title: state.title,
        nodes: state.nodes.map((n) => {
          const copy = { ...n };
          delete copy.previewImg;
          return copy;
        }),
        edges: state.edges,
        stickies: state.stickies,
        texts: state.texts,
        strokes: state.strokes,
      }),
    );
  }

  function pushHistory() {
    undoStack.push(cloneStateForHistory());
    if (undoStack.length > 40) undoStack.shift();
    redoStack = [];
    markDirty();
  }

  function restoreImagePreviews() {
    state.nodes.forEach((n) => {
      if (
        n.kind === "doc" &&
        n.dataUrl &&
        n.mimeType &&
        n.mimeType.startsWith("image/")
      ) {
        const img = new Image();
        img.src = n.dataUrl;
        n.previewImg = img;
      }
    });
  }

  function undo() {
    if (!undoStack.length || !collabClient.canEdit()) return;
    redoStack.push(cloneStateForHistory());
    const prev = undoStack.pop();
    Object.assign(state, prev);
    restoreImagePreviews();
    document.getElementById("boardTitleInput").value = state.title;
    autoResizeBoardTitleInput();
    clearSelection();
    collabClient.queueLocalSync(true);
    showToast("Undid last action");
  }

  function redo() {
    if (!redoStack.length || !collabClient.canEdit()) return;
    undoStack.push(cloneStateForHistory());
    const next = redoStack.pop();
    Object.assign(state, next);
    restoreImagePreviews();
    document.getElementById("boardTitleInput").value = state.title;
    autoResizeBoardTitleInput();
    clearSelection();
    collabClient.queueLocalSync(true);
    showToast("Redid action");
  }

  function persistCurrentBoard(silent = false) {
    if (collabClient.isShareSession()) {
      if (collabClient.isLive()) {
        collabClient.queueLocalSync(true);
        setSaveStatus("Saved");
        if (!silent) showToast("Synced live with collaborators");
      }
      return;
    }
    if (collabClient.isLive()) {
      collabClient.queueLocalSync(true);
    }
    const boards = getSavedBoards();
    const serializable = getSerializableBoard();
    const idx = boards.findIndex((b) => b.id === state.id);
    if (idx >= 0) boards[idx] = serializable;
    else boards.unshift(serializable);
    saveBoardsList(boards);

    setSaveStatus("Saving");
    renderSavedCanvasesList();
    const token = archflowApi.getToken();
    if (!token) {
      setSaveStatus("Local");
      if (!silent) showToast("Saved locally");
      if (!silent) {
        snapshotPendingDraft();
        openAuthModal("Sign in to save your board to the cloud.");
      }
      return;
    }

    archflowApi
      .syncBoard({
        id: serializable.id,
        title: serializable.title,
        canvas: {
          camera: serializable.camera,
          nodes: serializable.nodes,
          edges: serializable.edges,
          stickies: serializable.stickies,
          texts: serializable.texts,
          strokes: serializable.strokes,
        },
      })
      .then(() => {
        setSaveStatus("Saved");
        refreshBoardsFromApi();
        if (
          archflowApi.getToken() &&
          !collabClient.isShareSession() &&
          serializable.id &&
          !String(serializable.id).startsWith("b_")
        ) {
          collabClient.connect({ boardId: serializable.id });
        }
      })
      .catch((error) => {
        console.warn(error);
        setSaveStatus("Local");
        if (!silent) showToast(`Cloud save failed: ${error.message}`);
      });
    if (!silent) showToast("Saving canvas");
  }

  function renderSavedCanvasesList() {
    const container = document.getElementById("savedCanvasesList");
    if (!container) return;
    const localBoards = getSavedBoards();
    const localById = new Map(localBoards.map((board) => [board.id, board]));
    const cloudIds = new Set((cloudBoards || []).map((board) => board.id));
    const boards = [
      ...(cloudBoards || []).map((board) => ({
        ...(localById.get(board.id) || {}),
        ...board,
        source: "cloud",
      })),
      ...localBoards
        .filter((board) => !cloudIds.has(board.id))
        .map((board) => ({ ...board, source: "local" })),
    ];
    const countLabel = document.getElementById("sidebarBoardCount");
    countLabel.textContent = `${boards.length} ${boards.length === 1 ? "board" : "boards"}`;
    container.innerHTML = "";
    if (!boards.length) {
      const empty = document.createElement("div");
      empty.className = "sidebar-empty-state";
      empty.innerHTML = `
        <svg class="sidebar-empty-state__illustration" viewBox="0 0 120 84" fill="none" aria-hidden="true">
          <rect x="12" y="12" width="96" height="60" rx="13" />
          <path d="M37 33h14m18 18h14M50 36l18 12" />
          <rect x="27" y="27" width="18" height="15" rx="4" />
          <rect x="67" y="45" width="20" height="16" rx="4" />
          <circle cx="92" cy="27" r="7" />
        </svg>
        <h3>Your canvas space is ready</h3>
        <p>Create a board to start mapping your architecture.</p>
        <button type="button" class="sidebar-empty-state__action">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
            <path stroke-linecap="round" d="M12 5v14M5 12h14" />
          </svg>
          Create your first board
        </button>
      `;
      empty
        .querySelector("button")
        .addEventListener("click", () =>
          document.getElementById("btnNewBlankCanvas").click(),
        );
      container.appendChild(empty);
      return;
    }

    const filteredBoards = boards.filter((board) =>
      String(board.title || "Untitled")
        .toLowerCase()
        .includes(boardSearchQuery),
    );
    if (!filteredBoards.length) {
      const empty = document.createElement("div");
      empty.className = "sidebar-search-empty";
      const message = document.createElement("span");
      message.textContent = "No canvases match your search.";
      const clearButton = document.createElement("button");
      clearButton.type = "button";
      clearButton.textContent = "Clear search";
      clearButton.addEventListener("click", () => {
        boardSearchQuery = "";
        document.getElementById("boardSearchInput").value = "";
        renderSavedCanvasesList();
      });
      empty.append(message, clearButton);
      container.appendChild(empty);
      return;
    }

    filteredBoards.forEach((b) => {
      const isCurrent = b.id === state.id;
      const card = document.createElement("article");
      card.className = `sidebar-board-card${isCurrent ? " is-active" : ""}`;

      const select = document.createElement("button");
      select.type = "button";
      select.className = "sidebar-board-card__select";
      select.setAttribute("aria-label", `Open ${b.title || "Untitled canvas"}`);
      select.appendChild(createSidebarThumbnail(b));

      const details = document.createElement("span");
      details.className = "sidebar-board-card__details";
      const title = document.createElement("span");
      title.className = "sidebar-board-card__title";
      title.textContent = b.title || "Untitled";
      const edited = document.createElement("span");
      edited.className = "sidebar-board-card__edited";
      edited.textContent = getSidebarEditedLabel(b);
      details.append(title, edited);

      const badge = document.createElement("span");
      badge.className = `sidebar-board-card__badge is-${b.source}`;
      badge.textContent = b.source === "cloud" ? "Cloud" : "Local";
      select.append(details, badge);
      select.addEventListener("click", () => openSavedBoard(b));

      const menuButton = document.createElement("button");
      menuButton.type = "button";
      menuButton.className = "sidebar-board-card__menu-button";
      menuButton.title = "Canvas actions";
      menuButton.setAttribute(
        "aria-label",
        `Actions for ${b.title || "Untitled canvas"}`,
      );
      menuButton.setAttribute("aria-expanded", "false");
      menuButton.innerHTML = `
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.7" />
          <circle cx="12" cy="12" r="1.7" />
          <circle cx="19" cy="12" r="1.7" />
        </svg>
      `;

      const menu = document.createElement("div");
      menu.className = "sidebar-board-menu hidden";
      menuButton.addEventListener("click", (event) => {
        event.stopPropagation();
        const shouldOpen = menu.classList.contains("hidden");
        closeSidebarBoardMenus();
        document.getElementById("settingsPopover").classList.add("hidden");
        menu.classList.toggle("hidden", !shouldOpen);
        menuButton.setAttribute("aria-expanded", String(shouldOpen));
      });
      [
        ["Rename", "rename"],
        ["Duplicate", "duplicate"],
        ["Delete", "delete"],
      ].forEach(([label, action]) => {
        const actionButton = document.createElement("button");
        actionButton.type = "button";
        actionButton.className = `sidebar-board-menu__item${action === "delete" ? " is-danger" : ""}`;
        actionButton.textContent = label;
        actionButton.addEventListener("click", (event) => {
          event.stopPropagation();
          closeSidebarBoardMenus();
          if (action === "rename") renameSavedBoard(b);
          if (action === "duplicate") duplicateSavedBoard(b);
          if (action === "delete") openBoardDeleteModal(b);
        });
        menu.appendChild(actionButton);
      });

      card.append(select, menuButton, menu);
      container.appendChild(card);
    });
  }

  function createSidebarThumbnail(board) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 72 48");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("sidebar-board-card__thumbnail");

    const canvas = board.canvas || board;
    const nodes = Array.isArray(canvas.nodes) ? canvas.nodes.slice(0, 3) : [];
    const count = Math.max(2, nodes.length);
    const positions = count === 2 ? [18, 46] : [12, 32, 52];
    const tiers = ["#60a5fa", "#34d399", "#f59e0b"];
    const line = (x1, y1, x2, y2) => {
      const element = document.createElementNS(svgNS, "path");
      element.setAttribute("d", `M${x1} ${y1}L${x2} ${y2}`);
      element.setAttribute("class", "sidebar-board-card__connector");
      svg.appendChild(element);
    };

    for (let index = 0; index < count - 1; index += 1) {
      line(positions[index] + 7, 24, positions[index + 1] + 7, 24);
    }
    positions.slice(0, count).forEach((x, index) => {
      const node = nodes[index];
      const tier = String(node?.tier || "").toUpperCase();
      const color =
        tier === "DATA"
          ? "#34d399"
          : tier === "ASYNC"
            ? "#f59e0b"
            : tier === "CLIENT"
              ? "#38bdf8"
              : tier === "EXTERNAL"
                ? "#fb7185"
                : tiers[index % tiers.length];
      const rect = document.createElementNS(svgNS, "rect");
      rect.setAttribute("x", String(x));
      rect.setAttribute("y", "16");
      rect.setAttribute("width", "14");
      rect.setAttribute("height", "16");
      rect.setAttribute("rx", "4");
      rect.setAttribute("class", "sidebar-board-card__node");
      rect.setAttribute("stroke", color);
      svg.appendChild(rect);
      const dot = document.createElementNS(svgNS, "circle");
      dot.setAttribute("cx", String(x + 7));
      dot.setAttribute("cy", "24");
      dot.setAttribute("r", "2");
      dot.setAttribute("fill", color);
      svg.appendChild(dot);
    });
    return svg;
  }

  function getSidebarEditedLabel(board) {
    const timestamp =
      board.updated_at ||
      board.updatedAt ||
      board.created_at ||
      board.createdAt;
    const editedAt = timestamp ? new Date(timestamp).getTime() : Date.now();
    if (!Number.isFinite(editedAt)) return "edited recently";
    const minutes = Math.max(0, Math.floor((Date.now() - editedAt) / 60000));
    if (minutes < 1) return "edited just now";
    if (minutes < 60) return `edited ${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `edited ${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `edited ${days}d ago`;
    return `edited ${new Date(editedAt).toLocaleDateString()}`;
  }

  function closeSidebarBoardMenus() {
    document.querySelectorAll(".sidebar-board-menu").forEach((menu) => {
      menu.classList.add("hidden");
    });
    document
      .querySelectorAll(".sidebar-board-card__menu-button")
      .forEach((button) => button.setAttribute("aria-expanded", "false"));
  }

  async function openSavedBoard(board) {
    try {
      const isCloudBoard =
        archflowApi.getToken() &&
        cloudBoards?.some((item) => item.id === board.id);
      const fullBoard = isCloudBoard
        ? await archflowApi.getBoard(board.id)
        : board;
      archflowApi.setActiveBoardId(isCloudBoard ? board.id : null);
      loadBoardData(fullBoard);
      renderSavedCanvasesList();
      toggleDrawer(false);
    } catch (error) {
      console.error("Board load failed:", error);
      showToast(`Unable to load board: ${error.message}`);
    }
  }

  async function renameSavedBoard(board) {
    const nextTitle = window.prompt("Rename canvas", board.title || "Untitled");
    if (nextTitle === null) return;
    const title = nextTitle.trim();
    if (!title) {
      showToast("Canvas name cannot be empty");
      return;
    }

    const isCloudBoard =
      archflowApi.getToken() &&
      cloudBoards?.some((item) => item.id === board.id);
    try {
      let updatedCloudBoard = null;
      if (isCloudBoard) {
        updatedCloudBoard = await archflowApi.saveBoard(board.id, { title });
      }
      const localBoards = getSavedBoards();
      const localBoard = localBoards.find((item) => item.id === board.id);
      if (localBoard) {
        localBoard.title = title;
        localBoard.updatedAt = Date.now();
      } else if (board.id === state.id) {
        localBoards.unshift({ ...getSerializableBoard(), title });
      }
      saveBoardsList(localBoards);

      if (board.id === state.id) {
        state.title = title;
        document.getElementById("boardTitleInput").value = title;
        autoResizeBoardTitleInput();
      }
      if (isCloudBoard) {
        cloudBoards = cloudBoards.map((item) =>
          item.id === board.id
            ? { ...item, title, updated_at: updatedCloudBoard.updated_at }
            : item,
        );
      }
      renderSavedCanvasesList();
      showToast("Canvas renamed");
    } catch (error) {
      console.error("Canvas rename failed:", error);
      showToast(`Unable to rename canvas: ${error.message}`);
    }
  }

  async function duplicateSavedBoard(board) {
    const isCloudBoard =
      archflowApi.getToken() &&
      cloudBoards?.some((item) => item.id === board.id);
    try {
      const source =
        isCloudBoard && !board.nodes && !board.canvas
          ? await archflowApi.getBoard(board.id)
          : board;
      const canvas = source.canvas || source;
      const duplicate = {
        id: `board_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        title: `${source.title || "Untitled"} copy`,
        updatedAt: Date.now(),
        camera: JSON.parse(
          JSON.stringify(canvas.camera || { x: 0, y: 0, zoom: 1 }),
        ),
        nodes: JSON.parse(JSON.stringify(canvas.nodes || [])),
        edges: JSON.parse(JSON.stringify(canvas.edges || [])),
        stickies: JSON.parse(JSON.stringify(canvas.stickies || [])),
        texts: JSON.parse(JSON.stringify(canvas.texts || [])),
        strokes: JSON.parse(JSON.stringify(canvas.strokes || [])),
      };

      if (isCloudBoard) {
        const created = await archflowApi.createBoard({
          id: duplicate.id,
          title: duplicate.title,
          canvas: getCanvasPayload(duplicate),
        });
        cloudBoards = [
          created,
          ...(cloudBoards || []).filter((item) => item.id !== created.id),
        ];
      }
      saveBoardsList([
        duplicate,
        ...getSavedBoards().filter((item) => item.id !== duplicate.id),
      ]);
      loadBoardData(duplicate);
      archflowApi.setActiveBoardId(isCloudBoard ? duplicate.id : null);
      renderSavedCanvasesList();
      toggleDrawer(false);
      showToast("Canvas duplicated");
    } catch (error) {
      console.error("Canvas duplication failed:", error);
      showToast(`Unable to duplicate canvas: ${error.message}`);
    }
  }

  document
    .getElementById("boardSearchInput")
    .addEventListener("input", (event) => {
      boardSearchQuery = event.currentTarget.value.trim().toLowerCase();
      renderSavedCanvasesList();
    });

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".sidebar-board-card")) {
      closeSidebarBoardMenus();
    }
  });

  function openBoardDeleteModal(board) {
    pendingBoardDeletion = board;
    document.getElementById("deleteCanvasName").textContent =
      board.title || "Untitled Canvas";
    document.getElementById("deleteCanvasModal").classList.remove("hidden");
  }

  function closeBoardDeleteModal() {
    pendingBoardDeletion = null;
    document.getElementById("deleteCanvasModal").classList.add("hidden");
  }

  async function deletePendingBoard() {
    if (!pendingBoardDeletion) return;
    const board = pendingBoardDeletion;
    const button = document.getElementById("btnConfirmDeleteCanvas");
    const cancelButton = document.getElementById("btnCancelDeleteCanvas");
    button.disabled = true;
    cancelButton.disabled = true;
    try {
      const isCloudBoard =
        cloudBoards && cloudBoards.some((item) => item.id === board.id);
      if (archflowApi.getToken() && isCloudBoard) {
        await archflowApi.deleteBoard(board.id);
      }
      saveBoardsList(getSavedBoards().filter((item) => item.id !== board.id));
      if (cloudBoards) {
        cloudBoards = cloudBoards.filter((item) => item.id !== board.id);
      }
      closeBoardDeleteModal();
      renderSavedCanvasesList();
      showToast("Canvas deleted");
    } catch (error) {
      console.error("Canvas delete failed:", error);
      showToast(`Unable to delete canvas: ${error.message}`);
    } finally {
      button.disabled = false;
      cancelButton.disabled = false;
    }
  }

  function loadBoardData(b) {
    const canvasData = b.canvas || b;
    state = {
      id: b.id,
      title: b.title || "Untitled Canvas",
      camera: canvasData.camera || { x: 0, y: 0, zoom: 1 },
      nodes: canvasData.nodes || [],
      edges: canvasData.edges || [],
      stickies: canvasData.stickies || [],
      texts: (canvasData.texts || []).map((text) => normalizeTextItem(text)),
      strokes: canvasData.strokes || [],
    };
    restoreImagePreviews();
    document.getElementById("boardTitleInput").value = state.title;
    autoResizeBoardTitleInput();
    updateZoomReadout();
    clearSelection();
    if (
      archflowApi.getToken() &&
      !collabClient.applyingRemote &&
      !collabClient.isShareSession() &&
      b.id &&
      !String(b.id).startsWith("b_")
    ) {
      collabClient.connect({ boardId: b.id });
    }
  }

  function escapeHtml(str) {
    return String(str).replace(
      /[&<>"']/g,
      (s) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[s],
    );
  }

  function normalizeTextItem(t) {
    const legacyFontFamily =
      t.fontFamily === "JetBrains Mono" ? "SF Mono" : t.fontFamily;
    const backgroundColor =
      t.backgroundColor ||
      (t.highlight ? "rgba(59, 130, 246, 0.16)" : "transparent");
    const normalized = {
      ...textSettings,
      ...t,
      fontFamily: legacyFontFamily || "Inter",
      fontSize: Math.max(12, Math.min(96, Number(t.fontSize) || 20)),
      fontWeight: t.fontWeight || (t.bold ? "700" : "400"),
      fontStyle: t.fontStyle || (t.italic ? "italic" : "normal"),
      textDecoration: t.textDecoration || (t.underline ? "underline" : "none"),
      textAlign: t.textAlign || t.align || "left",
      lineHeight: Math.max(1.1, Math.min(2, Number(t.lineHeight) || 1.35)),
      letterSpacing: Math.max(-1, Math.min(8, Number(t.letterSpacing) || 0)),
      color: t.color || "#F5F5F7",
      backgroundColor,
      padding:
        backgroundColor === "transparent"
          ? 0
          : Math.max(0, Math.min(28, Number(t.padding) || 8)),
      borderRadius: Math.max(0, Math.min(24, Number(t.borderRadius) || 12)),
      maxWidth: Math.max(60, Math.min(1200, Number(t.maxWidth) || 280)),
    };

    Object.assign(t, normalized);
    return t;
  }

  // Seed Initial Payment Gateway Architecture
  function seedInitialArchitecture() {
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    state.camera = { x: cx - 440, y: cy - 230, zoom: 1 };

    state.nodes = [
      {
        id: "n1",
        x: 60,
        y: 150,
        w: 195,
        h: 86,
        tier: "CLIENT",
        title: "Mobile & Web SDK",
        subtitle: "React / iOS / Android",
        color: "#38bdf8",
        notes: "Tokenizes card details via PCI-DSS iframe.",
        attachments: [],
      },
      {
        id: "n2",
        x: 320,
        y: 150,
        w: 195,
        h: 86,
        tier: "EDGE",
        title: "API Gateway & WAF",
        subtitle: "Cloudflare + Kong",
        color: "#818cf8",
        notes: "Rate limiting, mTLS, idempotency keys.",
        attachments: [],
      },
      {
        id: "n3",
        x: 585,
        y: 70,
        w: 205,
        h: 86,
        tier: "SERVICE",
        title: "Payment Orchestrator",
        subtitle: "Go · gRPC Cluster",
        color: "#3b82f6",
        notes: "Smart routing across Stripe, Adyen & UPI.",
        attachments: [],
      },
      {
        id: "n4",
        x: 585,
        y: 230,
        w: 205,
        h: 86,
        tier: "SERVICE",
        title: "Fraud & Risk Engine",
        subtitle: "Python · ML Scoring",
        color: "#f43f5e",
        notes: "Sub-35ms real-time velocity & device scoring.",
        attachments: [],
      },
      {
        id: "n5",
        x: 865,
        y: 70,
        w: 200,
        h: 86,
        tier: "DATA",
        title: "Double-Entry Ledger",
        subtitle: "CockroachDB Multi-Region",
        color: "#10b981",
        notes: "ACID serializable immutable transaction journal.",
        attachments: [],
      },
      {
        id: "n6",
        x: 865,
        y: 230,
        w: 200,
        h: 86,
        tier: "ASYNC",
        title: "Settlement Bus",
        subtitle: "Apache Kafka",
        color: "#f59e0b",
        notes: "Async webhooks, reconciliation & payouts.",
        attachments: [],
      },
    ];

    state.edges = [
      {
        id: "e1",
        from: "n1",
        to: "n2",
        label: "HTTPS / TLS 1.3",
        dashed: false,
      },
      { id: "e2", from: "n2", to: "n3", label: "gRPC", dashed: false },
      {
        id: "e3",
        from: "n2",
        to: "n4",
        label: "Score Req",
        dashed: true,
      },
      {
        id: "e4",
        from: "n3",
        to: "n5",
        label: "ACID Commit",
        dashed: false,
      },
      { id: "e5", from: "n3", to: "n6", label: "Event", dashed: true },
    ];

    state.stickies = [
      {
        id: "s1",
        x: 60,
        y: 295,
        w: 205,
        h: 112,
        fontSize: 13,
        text: "SLA Target:\n• p99 < 140ms\n• 99.995% Uptime",
        color: "#fef08a",
        textColor: "#1e1b18",
      },
    ];

    state.texts = [
      {
        id: "t1",
        x: 60,
        y: 48,
        text: "Core Payment Flow v2.4",
        fontFamily: "Space Grotesk",
        fontSize: 22,
        bold: true,
        italic: false,
        underline: false,
        bullet: false,
        highlight: false,
        align: "left",
        color: "#f4f4f6",
      },
    ];
  }

  // Coordinate Transforms
  function screenToWorld(sx, sy) {
    return {
      x: (sx - state.camera.x) / state.camera.zoom,
      y: (sy - state.camera.y) / state.camera.zoom,
    };
  }

  function worldToScreen(wx, wy) {
    return {
      x: wx * state.camera.zoom + state.camera.x,
      y: wy * state.camera.zoom + state.camera.y,
    };
  }

  function snapVal(v) {
    return workspaceSettings.snapToGrid ? Math.round(v / 26) * 26 : v;
  }

  // Canvas Sizing
  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = window.innerWidth * dpr;
    canvas.height = window.innerHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener("resize", resizeCanvas);
  resizeCanvas();

  // Text Measurement Helper
  function measureTextBox(t) {
    normalizeTextItem(t);
    const fontStyle = `${t.fontStyle} ${t.fontWeight} ${t.fontSize}px ${getCanvasFontFamily(t.fontFamily)}`;
    ctx.save();
    ctx.font = fontStyle;
    const lines = wrapTextLines(t);
    const contentWidth = Math.max(
      60,
      ...lines.map((line) => measureTextWithSpacing(line, t.letterSpacing)),
    );
    ctx.restore();
    const lineH = t.fontSize * t.lineHeight;
    const padding = t.backgroundColor === "transparent" ? 0 : t.padding;
    return {
      w: Math.max(t.maxWidth, contentWidth) + padding * 2,
      h: Math.max(t.fontSize, lines.length * lineH + padding * 2),
      lines,
      contentWidth,
      padding,
      lineH,
    };
  }

  function getCanvasFontFamily(fontFamily) {
    const families = {
      Inter: '"Inter", -apple-system, BlinkMacSystemFont, sans-serif',
      "SF Mono": '"SFMono-Regular", "JetBrains Mono", Menlo, Monaco, monospace',
      Georgia: 'Georgia, "Times New Roman", serif',
      "Playfair Display":
        '"Playfair Display", Georgia, "Times New Roman", serif',
      "Space Grotesk": '"Space Grotesk", Inter, -apple-system, sans-serif',
    };
    return families[fontFamily] || families.Inter;
  }

  function measureTextWithSpacing(text, letterSpacing) {
    const width = ctx.measureText(text).width;
    return width + Math.max(0, text.length - 1) * letterSpacing;
  }

  function wrapTextLines(t) {
    const text = String(t.text || "Text");
    const paragraphs = text.split("\n");
    const lines = [];
    const contentWidth = t.maxWidth;

    paragraphs.forEach((paragraph) => {
      if (!paragraph) {
        lines.push("");
        return;
      }

      const words = paragraph.split(" ");
      let line = "";
      words.forEach((word) => {
        const test = line ? `${line} ${word}` : word;
        if (measureTextWithSpacing(test, t.letterSpacing) <= contentWidth) {
          line = test;
          return;
        }

        if (line) lines.push(line);
        if (measureTextWithSpacing(word, t.letterSpacing) <= contentWidth) {
          line = word;
          return;
        }

        let chunk = "";
        for (const ch of word) {
          const candidate = chunk + ch;
          if (
            chunk &&
            measureTextWithSpacing(candidate, t.letterSpacing) > contentWidth
          ) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk = candidate;
          }
        }
        line = chunk;
      });
      lines.push(line);
    });

    return lines;
  }

  // Drawing Helpers
  function drawRoundedRect(x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function drawGrid() {
    if (workspaceSettings.gridMode === "off") return;
    const step = 26 * state.camera.zoom;
    if (step < 6) return;

    const offsetX = ((state.camera.x % step) + step) % step;
    const offsetY = ((state.camera.y % step) + step) % step;
    const isLight = document.documentElement.classList.contains("light");

    if (workspaceSettings.gridMode === "dots") {
      ctx.fillStyle = isLight ? "rgba(0,0,0,0.15)" : "rgba(255,255,255,0.13)";
      for (let x = offsetX; x < window.innerWidth; x += step) {
        for (let y = offsetY; y < window.innerHeight; y += step) {
          ctx.beginPath();
          ctx.arc(x, y, 1.25, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (workspaceSettings.gridMode === "lines") {
      ctx.strokeStyle = isLight
        ? "rgba(0,0,0,0.06)"
        : "rgba(255,255,255,0.055)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = offsetX; x < window.innerWidth; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, window.innerHeight);
      }
      for (let y = offsetY; y < window.innerHeight; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(window.innerWidth, y);
      }
      ctx.stroke();
    }
  }

  function getAnchorPoint(node, targetNode) {
    const cx = node.x + node.w / 2;
    const cy = node.y + node.h / 2;
    const tx = targetNode.x + targetNode.w / 2;
    const ty = targetNode.y + targetNode.h / 2;
    const dx = tx - cx;
    const dy = ty - cy;

    if (Math.abs(dx) > Math.abs(dy)) {
      return dx >= 0
        ? { x: node.x + node.w, y: cy, dir: "right" }
        : { x: node.x, y: cy, dir: "left" };
    } else {
      return dy >= 0
        ? { x: cx, y: node.y + node.h, dir: "bottom" }
        : { x: cx, y: node.y, dir: "top" };
    }
  }

  function drawAppleEdge(edge) {
    const fromNode = state.nodes.find((n) => n.id === edge.from);
    const toNode = state.nodes.find((n) => n.id === edge.to);
    if (!fromNode || !toNode) return;

    const p1 = getAnchorPoint(fromNode, toNode);
    const p2 = getAnchorPoint(toNode, fromNode);
    const isSelected =
      selection && selection.type === "edge" && selection.id === edge.id;
    const isLight = document.documentElement.classList.contains("light");

    ctx.save();
    ctx.strokeStyle = isSelected
      ? "#3b82f6"
      : isLight
        ? "rgba(30,41,59,0.52)"
        : "rgba(226,232,240,0.48)";
    ctx.lineWidth = isSelected ? 2.6 : 1.9;
    if (edge.dashed) ctx.setLineDash([6, 5]);

    let midX = (p1.x + p2.x) / 2;
    let midY = (p1.y + p2.y) / 2;
    let angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);

    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);

    if (workspaceSettings.arrowStyle === "straight") {
      ctx.lineTo(p2.x, p2.y);
    } else {
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const pull = Math.min(90, Math.max(36, dist * 0.35));
      const c1 = {
        x: p1.x + (p1.dir === "right" ? pull : p1.dir === "left" ? -pull : 0),
        y: p1.y + (p1.dir === "bottom" ? pull : p1.dir === "top" ? -pull : 0),
      };
      const c2 = {
        x: p2.x + (p2.dir === "right" ? pull : p2.dir === "left" ? -pull : 0),
        y: p2.y + (p2.dir === "bottom" ? pull : p2.dir === "top" ? -pull : 0),
      };
      ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p2.x, p2.y);
      midX = 0.125 * p1.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p2.x;
      midY = 0.125 * p1.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p2.y;
      angle = Math.atan2(p2.y - c2.y, p2.x - c2.x);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead
    const headLen = 9;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.moveTo(p2.x, p2.y);
    ctx.lineTo(
      p2.x - headLen * Math.cos(angle - Math.PI / 6),
      p2.y - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      p2.x - headLen * Math.cos(angle + Math.PI / 6),
      p2.y - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();

    // Edge Label Pill
    if (edge.label) {
      ctx.font = "600 10.5px Inter, sans-serif";
      const tw = ctx.measureText(edge.label).width;
      const pw = tw + 14;
      const ph = 20;
      drawRoundedRect(midX - pw / 2, midY - ph / 2, pw, ph, 10);
      ctx.fillStyle = isLight ? "#ffffff" : "#1c1c21";
      ctx.fill();
      ctx.strokeStyle = isSelected
        ? "#3b82f6"
        : isLight
          ? "rgba(0,0,0,0.12)"
          : "rgba(255,255,255,0.14)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = isLight ? "#334155" : "#cbd5e1";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(edge.label, midX, midY + 0.5);
    }
    ctx.restore();
  }

  function drawNodeStatusBadge(node) {
    const status = NODE_STATUSES.includes(node.status)
      ? node.status
      : "Planned";
    const palette = NODE_STATUS_COLORS[status];
    const label = status.toUpperCase();
    ctx.save();
    ctx.font = "700 8px Inter, sans-serif";
    const width = ctx.measureText(label).width + 10;
    drawRoundedRect(node.x + 28, node.y + 8, width, 16, 8);
    ctx.fillStyle = palette.fill;
    ctx.fill();
    ctx.fillStyle = palette.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, node.x + 33, node.y + 16);
    ctx.restore();
  }

  function drawAppleNode(node) {
    const isSelected =
      selection && selection.type === "node" && selection.id === node.id;
    const isHighlighted = highlightedNodeIds.has(String(node.id));
    const isHovered = hoveredNodeId === node.id;
    const isLight = document.documentElement.classList.contains("light");

    ctx.save();

    // Figma-style Frame Rendering
    if (node.kind === "frame") {
      const accent = node.color || "#3b82f6";
      const labelText = node.title || "Frame";
      const z = Math.max(0.25, state.camera.zoom);
      const fontSize = Math.max(10, Math.min(18, 12 / z));
      const pad = 6 / z;

      // Subtle frame surface fill
      drawRoundedRect(node.x, node.y, node.w, node.h, 8);
      if (node.fillColor) {
        ctx.fillStyle = node.fillColor;
      } else {
        ctx.fillStyle = isLight
          ? "rgba(255, 255, 255, 0.72)"
          : "rgba(24, 24, 30, 0.56)";
      }
      ctx.fill();

      // Frame border (blue when selected/hovered, subtle dashed/solid otherwise)
      ctx.lineWidth = (isSelected ? 2 : isHighlighted ? 2.5 : 1.25) / z;
      ctx.strokeStyle = isSelected
        ? "#3b82f6"
        : isHighlighted
          ? "#f59e0b"
          : isHovered
            ? accent
            : isLight
              ? "rgba(15, 23, 42, 0.18)"
              : "rgba(255, 255, 255, 0.22)";
      ctx.stroke();

      // Figma-style title label above top-left corner
      ctx.font = `600 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.textBaseline = "bottom";
      ctx.fillStyle = isSelected
        ? "#3b82f6"
        : isHovered
          ? accent
          : isLight
            ? "rgba(15, 23, 42, 0.68)"
            : "rgba(244, 244, 246, 0.7)";
      ctx.fillText(labelText, node.x + 2 / z, node.y - pad);

      // Resize handles + dimension pill when selected
      if (isSelected) {
        const hs = 8 / z;
        const pts = getFrameHandlePositions(node);
        ctx.lineWidth = 1.6 / z;
        pts.forEach((pt) => {
          ctx.fillStyle = "#ffffff";
          ctx.strokeStyle = "#3b82f6";
          ctx.fillRect(pt.x - hs / 2, pt.y - hs / 2, hs, hs);
          ctx.strokeRect(pt.x - hs / 2, pt.y - hs / 2, hs, hs);
        });

        const dimText = `${Math.round(node.w)} × ${Math.round(node.h)}`;
        const dimFont = Math.max(9, Math.min(14, 10.5 / z));
        ctx.font = `600 ${dimFont}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
        const tw = ctx.measureText(dimText).width;
        const pillW = tw + 12 / z;
        const pillH = dimFont + 7 / z;
        const pillX = node.x + node.w / 2 - pillW / 2;
        const pillY = node.y + node.h + 8 / z;
        drawRoundedRect(pillX, pillY, pillW, pillH, 4 / z);
        ctx.fillStyle = "#3b82f6";
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(dimText, node.x + node.w / 2, pillY + pillH / 2 + 0.5 / z);
        ctx.textAlign = "left";
      }

      ctx.restore();
      return;
    }

    // Minimal Document Card Rendering
    if (node.kind === "doc") {
      drawRoundedRect(node.x, node.y, node.w, node.h, 18);
      ctx.fillStyle = isLight ? "#ffffff" : "#18181d";
      ctx.shadowColor = "rgba(0,0,0,0.22)";
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 6;
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;

      ctx.lineWidth = isSelected ? 2 : isHighlighted ? 3 : 1;
      ctx.strokeStyle = isSelected
        ? "#3b82f6"
        : isHighlighted
          ? "#f59e0b"
          : isLight
            ? "rgba(0,0,0,0.1)"
            : "rgba(255,255,255,0.12)";
      ctx.stroke();

      // Thumbnail or File Extension Badge
      if (
        node.previewImg &&
        node.previewImg.complete &&
        node.previewImg.naturalWidth > 0
      ) {
        ctx.save();
        drawRoundedRect(node.x + 10, node.y + 10, node.w - 20, node.h - 54, 11);
        ctx.clip();
        ctx.drawImage(
          node.previewImg,
          node.x + 10,
          node.y + 10,
          node.w - 20,
          node.h - 54,
        );
        ctx.restore();
      } else {
        drawRoundedRect(node.x + 10, node.y + 10, node.w - 20, node.h - 54, 11);
        ctx.fillStyle = isLight ? "#f4f4f6" : "#222229";
        ctx.fill();

        if (node.textContent) {
          ctx.fillStyle = isLight ? "#4b5563" : "#9ca3af";
          ctx.font = '400 9px "JetBrains Mono", monospace';
          const snippetLines = node.textContent.split("\n").slice(0, 4);
          snippetLines.forEach((ln, idx) => {
            ctx.fillText(ln.slice(0, 26), node.x + 18, node.y + 25 + idx * 12);
          });
        } else {
          const ext = (node.fileExt || "DOC").toUpperCase();
          ctx.fillStyle = "#3b82f6";
          drawRoundedRect(node.x + node.w / 2 - 24, node.y + 30, 48, 24, 7);
          ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.font = "700 10px Inter, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(ext, node.x + node.w / 2, node.y + 45);
          ctx.textAlign = "left";
        }
      }

      // Clean File Name + Meta Line
      ctx.fillStyle = isLight ? "#111114" : "#f4f4f6";
      ctx.font = "600 12px Inter, sans-serif";
      const shortName =
        node.title.length > 22 ? node.title.slice(0, 20) + "…" : node.title;
      ctx.fillText(shortName, node.x + 13, node.y + node.h - 24);

      ctx.fillStyle = isLight ? "#6b7280" : "#9ca3af";
      ctx.font = "500 10px Inter, sans-serif";
      ctx.fillText(
        node.subtitle || "Document",
        node.x + 13,
        node.y + node.h - 10,
      );

      ctx.restore();
      return;
    }

    // Standard System Architecture Node Card
    drawRoundedRect(node.x, node.y, node.w, node.h, 18);
    ctx.fillStyle = isLight ? "#ffffff" : "#16161b";
    ctx.shadowColor = isSelected ? "rgba(59,130,246,0.28)" : "rgba(0,0,0,0.28)";
    ctx.shadowBlur = isSelected ? 22 : 16;
    ctx.shadowOffsetY = 6;
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;

    ctx.lineWidth = isSelected ? 2 : isHighlighted ? 3 : 1;
    ctx.strokeStyle = isSelected
      ? "#3b82f6"
      : isHighlighted
        ? "#f59e0b"
        : isLight
          ? "rgba(0,0,0,0.1)"
          : "rgba(255,255,255,0.12)";
    ctx.stroke();

    // Top-Left Accent Pill
    const accent = node.color || TIER_COLORS[node.tier] || "#3b82f6";
    drawRoundedRect(node.x + 14, node.y + 13, 8, 8, 4);
    ctx.fillStyle = accent;
    ctx.fill();
    drawNodeStatusBadge(node);
    // Attachment & Notes Count Indicators
    let rightBadgeX = node.x + node.w - 14;
    ctx.textAlign = "right";
    ctx.font = "600 9.5px Inter, sans-serif";
    if (node.attachments && node.attachments.length > 0) {
      ctx.fillStyle = isLight ? "#64748b" : "#94a3b8";
      ctx.fillText(`📎 ${node.attachments.length}`, rightBadgeX, node.y + 20.5);
      rightBadgeX -= 30;
    }
    if (node.notes && node.notes.trim().length > 0) {
      ctx.fillStyle = isLight ? "#2563eb" : "#60a5fa";
      ctx.fillText("📝 Spec", rightBadgeX, node.y + 20.5);
    }
    ctx.textAlign = "left";

    // Title
    ctx.fillStyle = isLight ? "#111114" : "#f4f4f6";
    ctx.font = "600 13.5px Inter, sans-serif";
    const displayTitle =
      node.title.length > 23 ? node.title.slice(0, 21) + "…" : node.title;
    ctx.fillText(displayTitle, node.x + 14, node.y + 44);

    // Subtitle
    ctx.fillStyle = isLight ? "#63636e" : "#9898a2";
    ctx.font = "400 11.5px Inter, sans-serif";
    const displaySub =
      (node.subtitle || "").length > 28
        ? node.subtitle.slice(0, 26) + "…"
        : node.subtitle || "";
    ctx.fillText(displaySub, node.x + 14, node.y + 64);

    // Connection Ports on Hover or Connect Tool
    if (isHovered || isSelected || activeTool === "connect") {
      const ports = [
        { x: node.x + node.w / 2, y: node.y },
        { x: node.x + node.w, y: node.y + node.h / 2 },
        { x: node.x + node.w / 2, y: node.y + node.h },
        { x: node.x, y: node.y + node.h / 2 },
      ];
      ports.forEach((pt) => {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "#3b82f6";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      });
    }

    ctx.restore();
  }

  function wrapStickyLines(text, maxWidth, fontSize) {
    ctx.save();
    ctx.font = `500 ${fontSize}px Inter, -apple-system, sans-serif`;
    const paragraphs = String(text || "").split("\n");
    const wrapped = [];

    paragraphs.forEach((para) => {
      if (!para) {
        wrapped.push("");
        return;
      }
      const words = para.split(" ");
      let line = "";
      words.forEach((word) => {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width <= maxWidth) {
          line = test;
        } else {
          if (line) wrapped.push(line);
          // Break single extra-long tokens cleanly
          if (ctx.measureText(word).width > maxWidth) {
            let chunk = "";
            for (const ch of word) {
              if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
                wrapped.push(chunk);
                chunk = ch;
              } else {
                chunk += ch;
              }
            }
            line = chunk;
          } else {
            line = word;
          }
        }
      });
      wrapped.push(line);
    });
    ctx.restore();
    return wrapped;
  }

  function drawSticky(s) {
    const isSelected =
      selection && selection.type === "sticky" && selection.id === s.id;
    const fontSize = s.fontSize || 13;
    const lineHeight = Math.round(fontSize * 1.42);
    const padX = 15;
    const padTop = 22;
    const padBottom = 16;
    const w = Math.max(185, s.w || 205);

    const lines = wrapStickyLines(
      s.text || "Double-click to write note...",
      w - padX * 2,
      fontSize,
    );
    const computedH = Math.max(
      108,
      padTop + lines.length * lineHeight + padBottom,
    );
    s.w = w;
    s.h = computedH;

    ctx.save();
    drawRoundedRect(s.x, s.y, s.w, s.h, 16);
    ctx.fillStyle = s.color || "#fef08a";
    ctx.shadowColor = isSelected ? "rgba(59,130,246,0.28)" : "rgba(0,0,0,0.24)";
    ctx.shadowBlur = isSelected ? 20 : 14;
    ctx.shadowOffsetY = 5;
    ctx.fill();
    ctx.shadowBlur = 0;

    // Subtle folded corner accent
    const fold = 14;
    ctx.beginPath();
    ctx.moveTo(s.x + s.w - fold, s.y + s.h);
    ctx.lineTo(s.x + s.w, s.y + s.h - fold);
    ctx.lineTo(s.x + s.w - fold, s.y + s.h - fold);
    ctx.closePath();
    ctx.fillStyle = "rgba(0,0,0,0.08)";
    ctx.fill();

    if (isSelected) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#3b82f6";
      ctx.stroke();
    } else {
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(0,0,0,0.08)";
      ctx.stroke();
    }

    ctx.fillStyle = s.textColor || "#1e1b18";
    ctx.globalAlpha = s.text ? 1 : 0.5;
    ctx.font = `500 ${fontSize}px Inter, -apple-system, sans-serif`;
    lines.forEach((line, i) => {
      ctx.fillText(line, s.x + padX, s.y + padTop + i * lineHeight);
    });
    ctx.restore();
  }

  function drawTextLabel(t) {
    normalizeTextItem(t);
    const isSelected =
      selection && selection.type === "text" && selection.id === t.id;
    const box = measureTextBox(t);
    ctx.save();

    if (t.backgroundColor !== "transparent") {
      drawRoundedRect(t.x, t.y, box.w, box.h, t.borderRadius);
      ctx.fillStyle = t.backgroundColor;
      ctx.fill();
    }

    if (isSelected) {
      drawRoundedRect(t.x - 4, t.y - 4, box.w + 8, box.h + 8, 10);
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const size = t.fontSize;
    ctx.font = `${t.fontStyle} ${t.fontWeight} ${size}px ${getCanvasFontFamily(t.fontFamily)}`;
    ctx.fillStyle = t.color;
    ctx.textAlign = t.textAlign;

    const contentX =
      t.textAlign === "center"
        ? t.x + box.padding + t.maxWidth / 2
        : t.textAlign === "right"
          ? t.x + box.padding + t.maxWidth
          : t.x + box.padding;
    const baseline = t.y + box.padding + size;
    box.lines.forEach((line, idx) => {
      const content = (t.bullet ? "• " : "") + line;
      const drawY = baseline + idx * box.lineH;
      drawTextWithLetterSpacing(
        content,
        contentX,
        drawY,
        t.textAlign,
        t.letterSpacing,
      );

      if (t.textDecoration === "underline") {
        const width = measureTextWithSpacing(content, t.letterSpacing);
        const underlineX =
          t.textAlign === "center"
            ? contentX - width / 2
            : t.textAlign === "right"
              ? contentX - width
              : contentX;
        ctx.beginPath();
        ctx.moveTo(underlineX, drawY + 3);
        ctx.lineTo(underlineX + width, drawY + 3);
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = Math.max(1, size / 14);
        ctx.stroke();
      }
    });

    if (isSelected) drawTextSelectionHandles(t, box);
    ctx.restore();
  }

  function drawTextWithLetterSpacing(text, x, y, align, letterSpacing) {
    ctx.textAlign = "left";
    const width = measureTextWithSpacing(text, letterSpacing);
    let cursor =
      align === "center" ? x - width / 2 : align === "right" ? x - width : x;
    Array.from(text).forEach((char, index) => {
      ctx.fillText(char, cursor, y);
      cursor += ctx.measureText(char).width + letterSpacing;
    });
  }

  function drawTextSelectionHandles(t, box) {
    const handleSize = 5 / state.camera.zoom;
    const handles = [
      { x: t.x, y: t.y + box.h / 2, type: "left" },
      { x: t.x + box.w, y: t.y + box.h / 2, type: "right" },
      { x: t.x, y: t.y, type: "top-left" },
      { x: t.x + box.w, y: t.y, type: "top-right" },
      { x: t.x, y: t.y + box.h, type: "bottom-left" },
      { x: t.x + box.w, y: t.y + box.h, type: "bottom-right" },
    ];

    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#0A84FF";
    ctx.lineWidth = 1.5 / state.camera.zoom;
    handles.forEach((handle) => {
      ctx.beginPath();
      ctx.rect(
        handle.x - handleSize,
        handle.y - handleSize,
        handleSize * 2,
        handleSize * 2,
      );
      ctx.fill();
      ctx.stroke();
    });
    ctx.restore();
  }

  function drawStrokes() {
    const all = currentStroke
      ? [...state.strokes, currentStroke]
      : state.strokes;
    all.forEach((st) => {
      if (!st.points || st.points.length < 2) return;
      ctx.save();
      ctx.strokeStyle = st.color || "#3b82f6";
      ctx.lineWidth = st.size || 3;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(st.points[0].x, st.points[0].y);
      for (let i = 1; i < st.points.length; i++) {
        ctx.lineTo(st.points[i].x, st.points[i].y);
      }
      ctx.stroke();
      ctx.restore();
    });
  }

  function eraseStrokeAtPoint(point) {
    const radius = penSettings.eraserSize / Math.max(1, state.camera.zoom);
    const remaining = [];

    function segmentIsHit(from, to) {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const lengthSquared = dx * dx + dy * dy;
      if (lengthSquared === 0) {
        return Math.hypot(point.x - from.x, point.y - from.y) <= radius;
      }
      const projection =
        ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared;
      const clamped = Math.max(0, Math.min(1, projection));
      const nearestX = from.x + dx * clamped;
      const nearestY = from.y + dy * clamped;
      return Math.hypot(point.x - nearestX, point.y - nearestY) <= radius;
    }

    state.strokes.forEach((stroke) => {
      if (!stroke.points || stroke.points.length < 2) {
        remaining.push(stroke);
        return;
      }

      let segment = [];
      const flushSegment = () => {
        if (segment.length > 1) {
          remaining.push({
            ...stroke,
            id: `${stroke.id || "stroke"}_${remaining.length}`,
            points: segment,
          });
        }
        segment = [];
      };

      stroke.points.forEach((strokePoint, index) => {
        if (index === 0) {
          segment.push(strokePoint);
          return;
        }

        const previous = stroke.points[index - 1];
        if (segmentIsHit(previous, strokePoint)) {
          flushSegment();
          segment.push(strokePoint);
        } else {
          segment.push(strokePoint);
        }
      });
      flushSegment();
    });

    state.strokes = remaining;
  }

  // Main Render Loop
  function renderLoop() {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    drawGrid();

    ctx.save();
    ctx.translate(state.camera.x, state.camera.y);
    ctx.scale(state.camera.zoom, state.camera.zoom);

    // Draw frames first so cards, stickies, edges, text, and strokes sit inside them
    state.nodes.forEach((n) => {
      if (n.kind === "frame") drawAppleNode(n);
    });
    state.stickies.forEach(drawSticky);
    state.nodes.forEach((n) => {
      if (n.kind !== "frame") drawAppleNode(n);
    });
    state.edges.forEach(drawAppleEdge);
    state.texts.forEach(drawTextLabel);
    drawStrokes();
    collabClient.drawRemoteSelections();

    // Live Frame Drag-to-Create Preview (Figma-style)
    if (frameDraft) {
      const fx = Math.min(frameDraft.startX, frameDraft.currentX);
      const fy = Math.min(frameDraft.startY, frameDraft.currentY);
      const fw = Math.abs(frameDraft.currentX - frameDraft.startX);
      const fh = Math.abs(frameDraft.currentY - frameDraft.startY);
      const z = Math.max(0.25, state.camera.zoom);
      ctx.save();
      drawRoundedRect(fx, fy, fw, fh, 6 / z);
      ctx.fillStyle = "rgba(59, 130, 246, 0.08)";
      ctx.fill();
      ctx.lineWidth = 1.6 / z;
      ctx.strokeStyle = "#3b82f6";
      ctx.setLineDash([6 / z, 4 / z]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (fw > 4 && fh > 4) {
        const dimText = `${Math.round(fw)} × ${Math.round(fh)}`;
        const dimFont = Math.max(9, Math.min(14, 10.5 / z));
        ctx.font = `600 ${dimFont}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
        const tw = ctx.measureText(dimText).width;
        const pillW = tw + 12 / z;
        const pillH = dimFont + 7 / z;
        const pillX = fx + fw / 2 - pillW / 2;
        const pillY = fy + fh + 8 / z;
        drawRoundedRect(pillX, pillY, pillW, pillH, 4 / z);
        ctx.fillStyle = "#3b82f6";
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(dimText, fx + fw / 2, pillY + pillH / 2 + 0.5 / z);
      }
      ctx.restore();
    }

    // Live Connector Line Preview
    if (activeTool === "connect" && connectStartNodeId) {
      const startNode = state.nodes.find((n) => n.id === connectStartNodeId);
      if (startNode) {
        ctx.save();
        ctx.strokeStyle = "#3b82f6";
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(
          startNode.x + startNode.w / 2,
          startNode.y + startNode.h / 2,
        );
        ctx.lineTo(pointerWorld.x, pointerWorld.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
    collabClient.drawRemoteCursors();
    updateDocActionCapsulePosition();
    updateStickyActionCapsulePosition();
    requestAnimationFrame(renderLoop);
  }

  // Frame handle helpers (Figma-style 8-point resize)
  function getFrameHandlePositions(node) {
    return [
      { type: "nw", x: node.x, y: node.y, cursor: "nwse-resize" },
      { type: "n", x: node.x + node.w / 2, y: node.y, cursor: "ns-resize" },
      { type: "ne", x: node.x + node.w, y: node.y, cursor: "nesw-resize" },
      { type: "e", x: node.x + node.w, y: node.y + node.h / 2, cursor: "ew-resize" },
      { type: "se", x: node.x + node.w, y: node.y + node.h, cursor: "nwse-resize" },
      { type: "s", x: node.x + node.w / 2, y: node.y + node.h, cursor: "ns-resize" },
      { type: "sw", x: node.x, y: node.y + node.h, cursor: "nesw-resize" },
      { type: "w", x: node.x, y: node.y + node.h / 2, cursor: "ew-resize" },
    ];
  }

  function getFrameResizeHandle(screenX, screenY, node) {
    if (!node || node.kind !== "frame") return null;
    const handles = getFrameHandlePositions(node);
    for (const h of handles) {
      const sp = worldToScreen(h.x, h.y);
      if (Math.abs(sp.x - screenX) <= 10 && Math.abs(sp.y - screenY) <= 10) {
        return h;
      }
    }
    return null;
  }

  function getFrameTitleHit(wx, wy, node) {
    if (!node || node.kind !== "frame") return false;
    const z = Math.max(0.25, state.camera.zoom);
    const fontSize = Math.max(10, Math.min(18, 12 / z));
    const pad = 6 / z;
    ctx.save();
    ctx.font = `600 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, sans-serif`;
    const labelW = Math.max(48 / z, ctx.measureText(node.title || "Frame").width + 8 / z);
    ctx.restore();
    return (
      wx >= node.x - 4 / z &&
      wx <= node.x + labelW &&
      wy >= node.y - pad - fontSize - 6 / z &&
      wy <= node.y
    );
  }

  function nextFrameTitle() {
    const count = state.nodes.filter((n) => n.kind === "frame").length;
    return `Frame ${count + 1}`;
  }

  function collectFrameChildren(frame) {
    const children = [];
    const inside = (item) => {
      if (!item || item.id === frame.id) return false;
      const w = item.w || 160;
      const h = item.h || 60;
      const cx = item.x + w / 2;
      const cy = item.y + h / 2;
      return (
        cx >= frame.x &&
        cx <= frame.x + frame.w &&
        cy >= frame.y &&
        cy <= frame.y + frame.h
      );
    };
    state.nodes.forEach((n) => {
      if (n.kind !== "frame" && inside(n)) {
        children.push({ item: n, offsetX: n.x - frame.x, offsetY: n.y - frame.y });
      }
    });
    state.stickies.forEach((s) => {
      if (inside(s)) {
        children.push({ item: s, offsetX: s.x - frame.x, offsetY: s.y - frame.y });
      }
    });
    state.texts.forEach((t) => {
      const box = measureTextBox(t);
      const cx = t.x + box.w / 2;
      const cy = t.y + box.h / 2;
      if (
        cx >= frame.x &&
        cx <= frame.x + frame.w &&
        cy >= frame.y &&
        cy <= frame.y + frame.h
      ) {
        children.push({ item: t, offsetX: t.x - frame.x, offsetY: t.y - frame.y });
      }
    });
    return children;
  }

  // Hit Testing
  function hitTest(wx, wy) {
    for (let i = state.texts.length - 1; i >= 0; i--) {
      const t = state.texts[i];
      const box = measureTextBox(t);
      if (
        wx >= t.x - 6 &&
        wx <= t.x + box.w + 6 &&
        wy >= t.y - 4 &&
        wy <= t.y + box.h + 4
      ) {
        return { type: "text", id: t.id, item: t };
      }
    }
    // Non-frame nodes always sit above frames
    for (let i = state.nodes.length - 1; i >= 0; i--) {
      const n = state.nodes[i];
      if (n.kind === "frame") continue;
      if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) {
        return { type: "node", id: n.id, item: n };
      }
    }
    for (let i = state.stickies.length - 1; i >= 0; i--) {
      const s = state.stickies[i];
      if (wx >= s.x && wx <= s.x + s.w && wy >= s.y && wy <= s.y + s.h) {
        return { type: "sticky", id: s.id, item: s };
      }
    }
    for (let i = state.edges.length - 1; i >= 0; i--) {
      const e = state.edges[i];
      const n1 = state.nodes.find((n) => n.id === e.from);
      const n2 = state.nodes.find((n) => n.id === e.to);
      if (!n1 || !n2) continue;
      const p1 = getAnchorPoint(n1, n2);
      const p2 = getAnchorPoint(n2, n1);
      const dist = pointToSegmentDist(wx, wy, p1.x, p1.y, p2.x, p2.y);
      if (dist < 12) return { type: "edge", id: e.id, item: e };
    }
    // Frames hit-test last (body or top-left title label)
    for (let i = state.nodes.length - 1; i >= 0; i--) {
      const n = state.nodes[i];
      if (n.kind !== "frame") continue;
      if (
        getFrameTitleHit(wx, wy, n) ||
        (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h)
      ) {
        return { type: "node", id: n.id, item: n };
      }
    }
    return null;
  }

  function pointToSegmentDist(px, py, x1, y1, x2, y2) {
    const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    if (l2 === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1)));
  }

  function getTextResizeHandle(screenX, screenY, item) {
    normalizeTextItem(item);
    const box = measureTextBox(item);
    const topLeft = worldToScreen(item.x, item.y);
    const bottomRight = worldToScreen(item.x + box.w, item.y + box.h);
    const handles = [
      {
        type: "left",
        x: topLeft.x,
        y: topLeft.y + (bottomRight.y - topLeft.y) / 2,
      },
      {
        type: "right",
        x: bottomRight.x,
        y: topLeft.y + (bottomRight.y - topLeft.y) / 2,
      },
      { type: "top-left", x: topLeft.x, y: topLeft.y },
      { type: "top-right", x: bottomRight.x, y: topLeft.y },
      { type: "bottom-left", x: topLeft.x, y: bottomRight.y },
      { type: "bottom-right", x: bottomRight.x, y: bottomRight.y },
    ];
    const hit = handles.find(
      (handle) =>
        Math.abs(handle.x - screenX) <= 10 &&
        Math.abs(handle.y - screenY) <= 10,
    );
    return hit || null;
  }

  // Selection & Inspector Sync
  function setSelection(sel) {
    selection = sel;
    const insp = document.getElementById("rightInspector");
    const textBar = document.getElementById("textToolBar");

    if (!sel) {
      insp.classList.add("hidden");
      if (activeTool !== "text") textBar.classList.add("hidden");
      document.getElementById("docActionCapsule").classList.add("hidden");
      document.getElementById("stickyActionCapsule").classList.add("hidden");
      return;
    }

    document
      .getElementById("stickyActionCapsule")
      .classList.toggle("hidden", sel.type !== "sticky");

    if (sel.type === "node") {
      if (sel.item.kind === "doc") {
        insp.classList.add("hidden");
        updateDocActionCapsulePosition();
        return;
      }
      document.getElementById("docActionCapsule").classList.add("hidden");
      insp.classList.remove("hidden");
      document.getElementById("inspectorHeaderTitle").textContent =
        "Node Details";
      document.getElementById("nodeInspectorFields").classList.remove("hidden");
      document.getElementById("edgeInspectorFields").classList.add("hidden");

      document.getElementById("inspTitle").value = sel.item.title || "";
      document.getElementById("inspSubtitle").value = sel.item.subtitle || "";
      document.getElementById("inspTier").value = sel.item.tier || "SERVICE";
      const metadata = getNodeMetadata(sel.item);
      document.getElementById("inspStatus").value = metadata.status;
      document.getElementById("inspOwner").value = metadata.owner;
      document.getElementById("inspLinks").value = metadata.links.join("\n");
      document.getElementById("inspSinglePointOfFailure").checked =
        metadata.singlePointOfFailure;
      document.getElementById("inspNotes").value = sel.item.notes || "";
      document.getElementById("inspNotesCount").textContent =
        `${(sel.item.notes || "").length} / 2000`;
      syncTechnologyPicker(sel.item);
      renderNodeAttachments(sel.item);
    } else if (sel.type === "edge") {
      insp.classList.remove("hidden");
      document.getElementById("inspectorHeaderTitle").textContent =
        "Connection";
      document.getElementById("nodeInspectorFields").classList.add("hidden");
      document.getElementById("edgeInspectorFields").classList.remove("hidden");
      document.getElementById("inspEdgeLabel").value = sel.item.label || "";
      document.getElementById("inspEdgeDashed").checked = !!sel.item.dashed;
    } else if (sel.type === "sticky") {
      insp.classList.add("hidden");
      if (activeTool !== "text") textBar.classList.add("hidden");
      document.querySelectorAll(".sticky-color-btn").forEach((btn) => {
        btn.classList.toggle(
          "active",
          btn.dataset.stickyBg.toLowerCase() ===
            (sel.item.color || "").toLowerCase(),
        );
      });
      updateStickyActionCapsulePosition();
    } else if (sel.type === "text") {
      insp.classList.add("hidden");
      syncTextToolbarFromItem(sel.item);
      textBar.classList.remove("hidden");
    } else {
      insp.classList.add("hidden");
    }
  }

  function clearSelection() {
    setSelection(null);
  }

  function updateStickyActionCapsulePosition() {
    const cap = document.getElementById("stickyActionCapsule");
    if (!selection || selection.type !== "sticky") {
      cap.classList.add("hidden");
      return;
    }
    const sp = worldToScreen(
      selection.item.x + selection.item.w / 2,
      selection.item.y,
    );
    cap.style.left = `${Math.max(155, Math.min(window.innerWidth - 155, sp.x))}px`;
    cap.style.top = `${Math.max(64, sp.y - 44)}px`;
    cap.style.transform = "translateX(-50%)";
    cap.classList.remove("hidden");
  }

  function updateDocActionCapsulePosition() {
    const cap = document.getElementById("docActionCapsule");
    if (
      !selection ||
      selection.type !== "node" ||
      selection.item.kind !== "doc"
    ) {
      cap.classList.add("hidden");
      return;
    }
    const sp = worldToScreen(
      selection.item.x + selection.item.w / 2,
      selection.item.y,
    );
    cap.style.left = `${Math.max(130, Math.min(window.innerWidth - 130, sp.x))}px`;
    cap.style.top = `${Math.max(64, sp.y - 44)}px`;
    cap.style.transform = "translateX(-50%)";
    cap.classList.remove("hidden");
  }

  function setTool(tool) {
    activeTool = tool;
    connectStartNodeId = null;
    if (tool !== "pen") {
      eraserMode = false;
      isErasing = false;
      syncPenEraserUI();
    }
    document.querySelectorAll(".tool-btn[data-tool]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tool === tool);
    });
    document
      .getElementById("penToolBar")
      .classList.toggle("hidden", tool !== "pen");
    const showTextBar =
      tool === "text" || (selection && selection.type === "text");
    document
      .getElementById("textToolBar")
      .classList.toggle("hidden", !showTextBar);
    if (showTextBar) syncTextToolbarUI();
    canvas.style.cursor =
      tool === "pan" ? "grab" : tool === "pen" ? "crosshair" : "default";
  }

  function syncPenEraserUI() {
    const button = document.getElementById("btnPenEraser");
    if (!button) return;
    button.setAttribute("aria-pressed", String(eraserMode));
    button.classList.toggle("bg-blue-600", eraserMode);
    button.classList.toggle("text-white", eraserMode);
    button.style.color = eraserMode ? "" : "var(--label-secondary)";
  }

  function updateZoomReadout() {
    const el = document.getElementById("zoomReadout");
    if (el) el.textContent = `${Math.round(state.camera.zoom * 100)}%`;
  }

  function setZoomAround(
    targetZoom,
    centerX = window.innerWidth / 2,
    centerY = window.innerHeight / 2,
  ) {
    const clamped = Math.max(0.25, Math.min(3, targetZoom));
    const worldPos = screenToWorld(centerX, centerY);
    state.camera.zoom = clamped;
    state.camera.x = centerX - worldPos.x * clamped;
    state.camera.y = centerY - worldPos.y * clamped;
    updateZoomReadout();
  }

  document.querySelectorAll(".tool-btn[data-tool]").forEach((btn) => {
    btn.addEventListener("click", () => setTool(btn.dataset.tool));
  });

  document.querySelectorAll(".pen-swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      eraserMode = false;
      syncPenEraserUI();
      penSettings.color = sw.dataset.penColor;
      document
        .querySelectorAll(".pen-swatch")
        .forEach((s) => s.classList.remove("ring-2", "ring-white"));
      sw.classList.add("ring-2", "ring-white");
    });
  });

  document.querySelectorAll(".pen-size-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      eraserMode = false;
      syncPenEraserUI();
      penSettings.size = Number(btn.dataset.penSize) || 3;
      document.querySelectorAll(".pen-size-btn").forEach((b) => {
        b.classList.remove("bg-blue-600", "text-white");
        b.style.color = "var(--label-secondary)";
      });

      btn.classList.add("bg-blue-600", "text-white");
      btn.style.color = "";
    });
  });

  document.getElementById("btnPenEraser").addEventListener("click", () => {
    if (activeTool !== "pen") {
      setTool("pen");
    }
    eraserMode = !eraserMode;
    syncPenEraserUI();
    canvas.style.cursor = "crosshair";
  });

  document.getElementById("btnUndo").addEventListener("click", undo);
  document.getElementById("btnRedo").addEventListener("click", redo);
  document
    .getElementById("btnZoomIn")
    .addEventListener("click", () => setZoomAround(state.camera.zoom * 1.15));
  document
    .getElementById("btnZoomOut")
    .addEventListener("click", () => setZoomAround(state.camera.zoom / 1.15));
  document
    .getElementById("btnZoomReset")
    .addEventListener("click", () => setZoomAround(1));

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.08 : 0.92;
        setZoomAround(state.camera.zoom * factor, e.clientX, e.clientY);
      } else {
        state.camera.x -= e.deltaX;
        state.camera.y -= e.deltaY;
      }
    },
    { passive: false },
  );

  function renderNodeAttachments(node) {
    const list = document.getElementById("inspAttachmentsList");
    list.innerHTML = "";
    (node.attachments || []).forEach((att, idx) => {
      const row = document.createElement("div");
      row.className =
        "flex items-center justify-between px-2.5 py-1.5 rounded-xl text-[11px]";
      row.style.background = "var(--pill-bg)";
      row.innerHTML = `
            <span class="truncate flex-1">${escapeHtml(att.name)}</span>
            <button class="text-rose-400 ml-2 font-bold">✕</button>
          `;
      row.querySelector("button").addEventListener("click", () => {
        pushHistory();
        node.attachments.splice(idx, 1);
        renderNodeAttachments(node);
      });
      list.appendChild(row);
    });
  }

  function syncTechnologyPicker(node) {
    const selected = new Set(getNodeMetadata(node).technologies);
    document.querySelectorAll(".technology-option").forEach((button) => {
      const isSelected = selected.has(button.dataset.technology);
      button.classList.toggle("is-selected", isSelected);
      button.setAttribute("aria-pressed", String(isSelected));
    });
  }

  // Pointer Events on Canvas
  canvas.addEventListener("pointerdown", (e) => {
    closeInlineEditor();
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const w = screenToWorld(sx, sy);
    pointerWorld = w;

    if (selection && selection.type === "text") {
      const handle = getTextResizeHandle(sx, sy, selection.item);
      if (handle) {
        activeTextResize = {
          type: handle.type,
          startWorld: w,
          originalX: selection.item.x,
          originalMaxWidth: selection.item.maxWidth,
          originalFontSize: selection.item.fontSize,
          originalDistance: Math.max(
            1,
            Math.hypot(w.x - selection.item.x, w.y - selection.item.y),
          ),
        };
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }
    }

    if (activeTool === "pan" || spacePressed || e.button === 1) {
      isPanning = true;
      panStart = { x: sx - state.camera.x, y: sy - state.camera.y };
      canvas.style.cursor = "grabbing";
      return;
    }

    if (!collabClient.canEdit()) {
      showToast("View-only link — ask the owner for an edit link to change this board");
      return;
    }

    if (activeTool === "pen") {
      if (eraserMode) {
        pushHistory();
        isErasing = true;
        eraseStrokeAtPoint(w);
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }
      pushHistory();
      isDrawingStroke = true;
      currentStroke = {
        color: penSettings.color,
        size: penSettings.size,
        points: [w],
      };
      return;
    }

    if (selection && selection.type === "node" && selection.item?.kind === "frame" && collabClient.canEdit()) {
      const fh = getFrameResizeHandle(sx, sy, selection.item);
      if (fh) {
        pushHistory();
        activeFrameResize = {
          item: selection.item,
          handle: fh.type,
          origX: selection.item.x,
          origY: selection.item.y,
          origW: selection.item.w,
          origH: selection.item.h,
        };
        canvas.setPointerCapture?.(e.pointerId);
        return;
      }
    }

    if (activeTool === "node") {
      frameDraft = {
        startX: snapVal(w.x),
        startY: snapVal(w.y),
        currentX: snapVal(w.x),
        currentY: snapVal(w.y),
      };
      canvas.setPointerCapture?.(e.pointerId);
      return;
    }

    if (activeTool === "sticky") {
      pushHistory();
      const st = {
        id: "s_" + Date.now(),
        x: snapVal(w.x - 102),
        y: snapVal(w.y - 54),
        w: 205,
        h: 110,
        fontSize: 13,
        text: "",
        color: "#fef08a",
        textColor: "#1e1b18",
      };
      state.stickies.push(st);
      setTool("select");
      setSelection({ type: "sticky", id: st.id, item: st });
      openInlineEditor(st, "sticky", false);
      return;
    }

    if (activeTool === "text") {
      pushHistory();
      const tx = normalizeTextItem({
        id: "t_" + Date.now(),
        x: snapVal(w.x),
        y: snapVal(w.y - 12),
        text: "Heading",
        ...textSettings,
      });
      state.texts.push(tx);
      setTool("select");
      setSelection({ type: "text", id: tx.id, item: tx });
      openInlineEditor(tx, "text", false);
      return;
    }

    const hit = hitTest(w.x, w.y);

    if (activeTool === "connect") {
      if (hit && hit.type === "node") {
        connectStartNodeId = hit.id;
      }
      return;
    }

    if (hit) {
      setSelection(hit);
      if (hit.type === "node" || hit.type === "sticky" || hit.type === "text") {
        pushHistory();
        isDragging = true;
        dragOffset = { x: w.x - hit.item.x, y: w.y - hit.item.y };
        frameDragChildren =
          hit.type === "node" && hit.item.kind === "frame"
            ? collectFrameChildren(hit.item)
            : null;
      }
    } else {
      clearSelection();
      isPanning = true;
      panStart = { x: sx - state.camera.x, y: sy - state.camera.y };
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const w = screenToWorld(sx, sy);
    pointerWorld = w;

    if (isPanning) {
      state.camera.x = sx - panStart.x;
      state.camera.y = sy - panStart.y;
      return;
    }

    if (isDrawingStroke && currentStroke) {
      currentStroke.points.push(w);
      collabClient.sendCursor(w.x, w.y);
      return;
    }

    if (isErasing) {
      eraseStrokeAtPoint(w);
      collabClient.queueLocalSync();
      collabClient.sendCursor(w.x, w.y);
      return;
    }

    if (frameDraft) {
      frameDraft.currentX = snapVal(w.x);
      frameDraft.currentY = snapVal(w.y);
      canvas.style.cursor = "crosshair";
      collabClient.sendCursor(w.x, w.y);
      return;
    }

    if (activeFrameResize) {
      const r = activeFrameResize;
      const minSize = 40;
      let nextX = r.origX;
      let nextY = r.origY;
      let nextW = r.origW;
      let nextH = r.origH;
      const wx = snapVal(w.x);
      const wy = snapVal(w.y);
      if (r.handle.includes("e")) {
        nextW = Math.max(minSize, wx - r.origX);
      }
      if (r.handle.includes("s")) {
        nextH = Math.max(minSize, wy - r.origY);
      }
      if (r.handle.includes("w")) {
        const right = r.origX + r.origW;
        nextX = Math.min(wx, right - minSize);
        nextW = right - nextX;
      }
      if (r.handle.includes("n")) {
        const bottom = r.origY + r.origH;
        nextY = Math.min(wy, bottom - minSize);
        nextH = bottom - nextY;
      }
      r.item.x = nextX;
      r.item.y = nextY;
      r.item.w = nextW;
      r.item.h = nextH;
      collabClient.queueLocalSync();
      collabClient.sendCursor(w.x, w.y);
      return;
    }

    if (isDragging && selection && selection.item) {
      selection.item.x = snapVal(w.x - dragOffset.x);
      selection.item.y = snapVal(w.y - dragOffset.y);
      if (frameDragChildren && selection.item.kind === "frame") {
        frameDragChildren.forEach((child) => {
          child.item.x = selection.item.x + child.offsetX;
          child.item.y = selection.item.y + child.offsetY;
        });
      }
      collabClient.queueLocalSync();
      collabClient.sendCursor(w.x, w.y);
      return;
    }

    if (activeTextResize && selection?.type === "text") {
      const item = selection.item;
      const start = activeTextResize;
      if (start.type === "left") {
        const rightEdge = start.originalX + start.originalMaxWidth;
        const nextX = Math.min(w.x, rightEdge - 60);
        item.x = snapVal(nextX);
        item.maxWidth = Math.max(60, rightEdge - nextX);
      } else if (start.type === "right") {
        item.maxWidth = Math.max(60, w.x - item.x);
      } else {
        const distance = Math.max(1, Math.hypot(w.x - item.x, w.y - item.y));
        item.fontSize = Math.max(
          12,
          Math.min(
            96,
            Math.round(
              start.originalFontSize * (distance / start.originalDistance),
            ),
          ),
        );
      }
      syncTextToolbarFromItem(item);
      return;
    }

    if (selection && selection.type === "node" && selection.item?.kind === "frame" && collabClient.canEdit()) {
      const fh = getFrameResizeHandle(sx, sy, selection.item);
      if (fh) {
        canvas.style.cursor = fh.cursor;
        collabClient.sendCursor(w.x, w.y);
        return;
      }
    }

    const hit = hitTest(w.x, w.y);
    hoveredNodeId = hit && hit.type === "node" ? hit.id : null;
    canvas.style.cursor =
      activeTool === "node"
        ? "crosshair"
        : hit
          ? "pointer"
          : activeTool === "pan" || spacePressed
            ? "grab"
            : "default";
    collabClient.sendCursor(w.x, w.y);
  });

  canvas.addEventListener("pointerup", () => {
    if (frameDraft) {
      const rawW = Math.abs(frameDraft.currentX - frameDraft.startX);
      const rawH = Math.abs(frameDraft.currentY - frameDraft.startY);
      const isClick = rawW < 16 && rawH < 16;
      const fx = isClick
        ? snapVal(frameDraft.startX - 210)
        : Math.min(frameDraft.startX, frameDraft.currentX);
      const fy = isClick
        ? snapVal(frameDraft.startY - 140)
        : Math.min(frameDraft.startY, frameDraft.currentY);
      const fw = isClick ? 420 : Math.max(40, rawW);
      const fh = isClick ? 280 : Math.max(40, rawH);

      pushHistory();
      const newFrame = {
        id: "f_" + Date.now(),
        kind: "frame",
        x: fx,
        y: fy,
        w: fw,
        h: fh,
        tier: "SERVICE",
        title: nextFrameTitle(),
        subtitle: "",
        color: "#3b82f6",
        fillColor: "",
        notes: "",
        attachments: [],
        technologies: [],
        status: "Planned",
        owner: "",
        links: [],
        singlePointOfFailure: false,
      };
      state.nodes.push(newFrame);
      frameDraft = null;
      setTool("select");
      setSelection({ type: "node", id: newFrame.id, item: newFrame });
      collabClient.queueLocalSync(true);
      showToast(`Created ${newFrame.title} (${Math.round(fw)} × ${Math.round(fh)})`);
      return;
    }
    if (activeFrameResize) {
      activeFrameResize = null;
      collabClient.queueLocalSync(true);
    }
    if (frameDragChildren) {
      frameDragChildren = null;
    }
    if (isPanning) {
      isPanning = false;
      canvas.style.cursor =
        activeTool === "pan" || spacePressed ? "grab" : "default";
    }
    if (isDrawingStroke && currentStroke) {
      if (currentStroke.points.length > 1) {
        state.strokes.push(currentStroke);
        collabClient.queueLocalSync(true);
      }
      currentStroke = null;
      isDrawingStroke = false;
    }
    if (isErasing) {
      scheduleBoardAutoSave();
      collabClient.queueLocalSync(true);
      isErasing = false;
    }
    if (isDragging) {
      collabClient.queueLocalSync(true);
    }
    if (activeTool === "connect" && connectStartNodeId) {
      const hit = hitTest(pointerWorld.x, pointerWorld.y);
      if (hit && hit.type === "node" && hit.id !== connectStartNodeId) {
        pushHistory();
        state.edges.push({
          id: "e_" + Date.now(),
          from: connectStartNodeId,
          to: hit.id,
          label: "HTTPS",
          dashed: false,
        });
      }
      connectStartNodeId = null;
    }
    if (activeTextResize) {
      scheduleBoardAutoSave();
      activeTextResize = null;
    }
    isDragging = false;
  });

  canvas.addEventListener("dblclick", (e) => {
    const rect = canvas.getBoundingClientRect();
    const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
    const hit = hitTest(w.x, w.y);
    if (!hit) return;
    if (hit.type === "node" && hit.item.kind === "doc") {
      openDocumentLightbox(hit.item);
    } else if (
      hit.type === "node" ||
      hit.type === "sticky" ||
      hit.type === "text"
    ) {
      openInlineEditor(hit.item, hit.type, true);
    }
  });

  // Inline Editor
  let inlineTarget = null;
  function openInlineEditor(item, type, captureHistory = true) {
    if (captureHistory) pushHistory();
    inlineTarget = { item, type };
    if (type === "text") {
      setSelection({ type: "text", id: item.id, item });
    }
    const ed = document.getElementById("inlineCanvasEditor");
    const sp = worldToScreen(item.x, item.y);
    ed.style.left = `${sp.x}px`;
    ed.style.top = `${sp.y}px`;
    const zoom = Math.min(1.35, Math.max(0.75, state.camera.zoom));

    if (type === "sticky") {
      ed.style.background = item.color || "#fef08a";
      ed.style.color = item.textColor || "#1e1b18";
      ed.style.fontSize = `${(item.fontSize || 13) * zoom}px`;
      ed.style.fontFamily = "Inter, -apple-system, sans-serif";
      ed.style.minHeight = `${Math.max(108, (item.h || 110) * zoom)}px`;
      ed.style.height = "auto";
      ed.style.padding = `${12 * zoom}px ${14 * zoom}px`;
      ed.style.borderRadius = "16px";
      ed.placeholder = "Write your note...";
    } else if (type === "text") {
      normalizeTextItem(item);
      const box = measureTextBox(item);
      ed.style.width = `${Math.max(60, box.w * zoom)}px`;
      ed.style.maxWidth = `${window.innerWidth - 24}px`;
      ed.style.height = `${Math.max(36, box.h * zoom)}px`;
      ed.style.minHeight = `${Math.max(36, box.h * zoom)}px`;
      ed.style.background =
        item.backgroundColor === "transparent"
          ? "transparent"
          : item.backgroundColor;
      ed.style.color = item.color;
      ed.style.fontSize = `${item.fontSize * zoom}px`;
      ed.style.fontFamily = getCanvasFontFamily(item.fontFamily);
      ed.style.fontWeight = item.fontWeight;
      ed.style.fontStyle = item.fontStyle;
      ed.style.textDecoration = item.textDecoration;
      ed.style.textAlign = item.textAlign;
      ed.style.lineHeight = String(item.lineHeight);
      ed.style.letterSpacing = `${item.letterSpacing * zoom}px`;
      ed.style.padding = `${item.padding * zoom}px`;
      ed.style.borderRadius = `${item.borderRadius * zoom}px`;
      ed.style.border = "none";
      ed.style.outline = "none";
      ed.style.boxShadow = "none";
      ed.style.resize = "none";
      ed.style.overflow = "hidden";
      ed.style.whiteSpace = "pre-wrap";
      ed.placeholder = "";
    } else {
      ed.style.background = "var(--card-bg)";
      ed.style.color = "var(--label-primary)";
      ed.style.fontSize = "";
      ed.style.fontFamily = "Inter, sans-serif";
      ed.style.minHeight = "36px";
      ed.style.padding = "6px 12px";
      ed.style.borderRadius = "12px";
      ed.placeholder = "";
    }

    ed.value = type === "node" ? item.title : item.text || "";
    ed.rows = Math.max(
      type === "sticky" ? 4 : 1,
      ed.value.split("\n").length + 1,
    );
    if (type === "sticky") {
      requestAnimationFrame(() => {
        ed.style.height = "auto";
        ed.style.height = `${Math.max(108, ed.scrollHeight + 4)}px`;
      });
    } else if (type === "text") {
      requestAnimationFrame(() => {
        ed.style.height = "auto";
        ed.style.height = `${Math.max(36, ed.scrollHeight + 4)}px`;
      });
    }
    ed.classList.remove("hidden");
    ed.focus();
    if (ed.value) ed.select();
  }

  function closeInlineEditor() {
    if (!inlineTarget) return;
    const ed = document.getElementById("inlineCanvasEditor");
    const rawVal = ed.value;
    const trimmed = rawVal.trim();
    if (inlineTarget.type === "node") {
      if (trimmed) {
        inlineTarget.item.title = trimmed;
        document.getElementById("inspTitle").value = trimmed;
      }
    } else if (inlineTarget.type === "sticky") {
      inlineTarget.item.text = rawVal.replace(/\s+$/, "");
    } else if (inlineTarget.type === "text") {
      inlineTarget.item.text = rawVal;
      scheduleBoardAutoSave();
    }
    ed.classList.add("hidden");
    inlineTarget = null;
  }

  document
    .getElementById("inlineCanvasEditor")
    .addEventListener("input", (e) => {
      if (!inlineTarget) return;
      if (inlineTarget.type === "sticky") {
        inlineTarget.item.text = e.target.value;
        markDirty();
      }
      if (inlineTarget.type === "text") {
        e.target.style.height = "auto";
        e.target.style.height = `${Math.max(36, e.target.scrollHeight + 4)}px`;
      }
      e.target.rows = Math.max(
        inlineTarget.type === "sticky" ? 4 : 1,
        e.target.value.split("\n").length + 1,
      );
      if (inlineTarget.type === "sticky") {
        e.target.style.height = "auto";
        e.target.style.height = `${Math.max(108, e.target.scrollHeight + 4)}px`;
      }
    });

  document
    .getElementById("inlineCanvasEditor")
    .addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeInlineEditor();
        return;
      }
      if (e.key === "Enter") {
        const isSticky = inlineTarget && inlineTarget.type === "sticky";
        const isNode = inlineTarget && inlineTarget.type === "node";
        if (isNode || (isSticky && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          closeInlineEditor();
        }
      }
    });

  document.addEventListener(
    "pointerdown",
    (e) => {
      const ed = document.getElementById("inlineCanvasEditor");
      if (inlineTarget && e.target !== ed && !ed.contains(e.target)) {
        closeInlineEditor();
      }
    },
    true,
  );

  // Sticky Floating Capsule Controls
  document.querySelectorAll(".sticky-color-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (selection && selection.type === "sticky") {
        pushHistory();
        selection.item.color = btn.dataset.stickyBg;
        selection.item.textColor = btn.dataset.stickyFg;
        document.querySelectorAll(".sticky-color-btn").forEach((colorBtn) => {
          colorBtn.classList.toggle("active", colorBtn === btn);
        });
      }
    });
  });

  document.getElementById("btnStickyFontUp").addEventListener("click", () => {
    if (selection && selection.type === "sticky") {
      pushHistory();
      selection.item.fontSize = Math.min(
        22,
        (selection.item.fontSize || 13) + 1.5,
      );
    }
  });

  document.getElementById("btnStickyFontDown").addEventListener("click", () => {
    if (selection && selection.type === "sticky") {
      pushHistory();
      selection.item.fontSize = Math.max(
        10,
        (selection.item.fontSize || 13) - 1.5,
      );
    }
  });

  document.getElementById("btnStickyEdit").addEventListener("click", () => {
    if (selection && selection.type === "sticky") {
      openInlineEditor(selection.item, "sticky", true);
    }
  });

  document
    .getElementById("btnStickyDelete")
    .addEventListener("click", deleteSelectedItem);
  // Rich Text Toolbar Controls
  function applyTextProp(prop, val) {
    if (selection && selection.type === "text") {
      pushHistory();
      selection.item[prop] = val;
      normalizeTextItem(selection.item);
      syncTextToolbarFromItem(selection.item);
    } else {
      textSettings[prop] = val;
      syncTextToolbarUI();
    }
  }

  function syncTextToolbarFromItem(item) {
    normalizeTextItem(item);
    Object.assign(textSettings, {
      fontFamily: item.fontFamily,
      fontSize: item.fontSize,
      fontWeight: item.fontWeight,
      fontStyle: item.fontStyle,
      textDecoration: item.textDecoration,
      textAlign: item.textAlign,
      lineHeight: item.lineHeight,
      letterSpacing: item.letterSpacing,
      color: item.color,
      backgroundColor: item.backgroundColor,
      padding: item.padding,
      borderRadius: item.borderRadius,
      maxWidth: item.maxWidth,
    });
    syncTextToolbarUI();
  }

  function syncTextToolbarUI() {
    document.getElementById("textFontSelect").value = textSettings.fontFamily;
    document.getElementById("textSizeReadout").value = String(
      textSettings.fontSize,
    );
    document
      .getElementById("btnFmtBold")
      .classList.toggle("is-active", textSettings.fontWeight === "700");
    document
      .getElementById("btnFmtItalic")
      .classList.toggle("is-active", textSettings.fontStyle === "italic");
    document
      .getElementById("btnFmtUnderline")
      .classList.toggle(
        "is-active",
        textSettings.textDecoration === "underline",
      );
    document.querySelectorAll(".text-align-btn").forEach((btn) => {
      btn.classList.toggle(
        "is-active",
        btn.dataset.align === textSettings.textAlign,
      );
    });
    document.getElementById("textLineHeightInput").value = String(
      textSettings.lineHeight,
    );
    document.getElementById("textLineHeightReadout").textContent = Number(
      textSettings.lineHeight,
    ).toFixed(2);
    document.getElementById("textLetterSpacingInput").value = String(
      textSettings.letterSpacing,
    );
    document.getElementById("textLetterSpacingReadout").textContent = String(
      textSettings.letterSpacing,
    );
    document.getElementById("textColorInput").value = normalizeHexColor(
      textSettings.color,
    );
    document.getElementById("textFillInput").value =
      textSettings.backgroundColor === "transparent"
        ? "#000000"
        : normalizeHexColor(textSettings.backgroundColor);
    document.getElementById("textCornerRadiusInput").value = String(
      textSettings.borderRadius,
    );
    document.getElementById("textCornerRadiusReadout").textContent = String(
      textSettings.borderRadius,
    );
  }

  function normalizeHexColor(value) {
    const match = String(value).match(/^#[0-9a-f]{6}$/i);
    return match ? match[0] : "#F5F5F7";
  }

  document
    .getElementById("textFontSelect")
    .addEventListener("change", (e) =>
      applyTextProp("fontFamily", e.target.value),
    );
  document
    .getElementById("btnTextSizeUp")
    .addEventListener("click", () =>
      applyTextProp("fontSize", Math.min(96, textSettings.fontSize + 2)),
    );
  document
    .getElementById("btnTextSizeDown")
    .addEventListener("click", () =>
      applyTextProp("fontSize", Math.max(12, textSettings.fontSize - 2)),
    );
  document
    .getElementById("textSizeReadout")
    .addEventListener("change", (e) =>
      applyTextProp(
        "fontSize",
        Math.max(12, Math.min(96, Number(e.target.value) || 20)),
      ),
    );
  document.querySelectorAll(".text-size-preset").forEach((btn) => {
    btn.addEventListener("click", () =>
      applyTextProp("fontSize", Number(btn.dataset.size)),
    );
  });
  document
    .getElementById("btnFmtBold")
    .addEventListener("click", () =>
      applyTextProp(
        "fontWeight",
        textSettings.fontWeight === "700" ? "400" : "700",
      ),
    );
  document
    .getElementById("btnFmtItalic")
    .addEventListener("click", () =>
      applyTextProp(
        "fontStyle",
        textSettings.fontStyle === "italic" ? "normal" : "italic",
      ),
    );
  document
    .getElementById("btnFmtUnderline")
    .addEventListener("click", () =>
      applyTextProp(
        "textDecoration",
        textSettings.textDecoration === "underline" ? "none" : "underline",
      ),
    );
  document.querySelectorAll(".text-align-btn").forEach((btn) => {
    btn.addEventListener("click", () =>
      applyTextProp("textAlign", btn.dataset.align),
    );
  });
  document
    .getElementById("textLineHeightInput")
    .addEventListener("input", (e) =>
      applyTextProp("lineHeight", Number(e.target.value)),
    );
  document
    .getElementById("textLetterSpacingInput")
    .addEventListener("input", (e) =>
      applyTextProp("letterSpacing", Number(e.target.value)),
    );
  document
    .getElementById("textColorInput")
    .addEventListener("input", (e) => applyTextProp("color", e.target.value));
  document.querySelectorAll(".text-ink-swatch").forEach((btn) => {
    btn.addEventListener("click", () =>
      applyTextProp("color", btn.dataset.inkColor),
    );
  });
  document.getElementById("textFillInput").addEventListener("input", (e) => {
    applyTextProp("backgroundColor", e.target.value);
    if (selection?.type === "text" && selection.item.padding === 0) {
      selection.item.padding = 8;
    }
  });
  document.querySelectorAll(".text-fill-swatch").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTextProp("backgroundColor", btn.dataset.fillColor);
      if (selection?.type === "text" && selection.item.padding === 0) {
        selection.item.padding = 8;
      }
    });
  });
  document.getElementById("btnTextNoFill").addEventListener("click", () => {
    applyTextProp("backgroundColor", "transparent");
    if (selection?.type === "text") selection.item.padding = 0;
  });
  document
    .getElementById("textCornerRadiusInput")
    .addEventListener("input", (e) =>
      applyTextProp("borderRadius", Number(e.target.value)),
    );

  // Inspector Bindings
  document
    .getElementById("btnCloseInspector")
    .addEventListener("click", clearSelection);
  document.getElementById("inspTitle").addEventListener("input", (e) => {
    if (selection && selection.type === "node") {
      selection.item.title = e.target.value;
      markDirty();
    }
  });
  document.getElementById("inspSubtitle").addEventListener("input", (e) => {
    if (selection && selection.type === "node") {
      selection.item.subtitle = e.target.value;
      markDirty();
    }
  });
  document.getElementById("inspTier").addEventListener("change", (e) => {
    if (selection && selection.type === "node") {
      pushHistory();
      selection.item.tier = e.target.value;
      selection.item.color =
        TIER_COLORS[e.target.value] || selection.item.color;
    }
  });
  document.getElementById("inspStatus").addEventListener("change", (e) => {
    if (selection && selection.type === "node") {
      pushHistory();
      selection.item.status = e.target.value;
    }
  });
  document.getElementById("inspOwner").addEventListener("input", (e) => {
    if (selection && selection.type === "node") {
      selection.item.owner = e.target.value;
      markDirty();
    }
  });
  document.getElementById("inspLinks").addEventListener("input", (e) => {
    if (selection && selection.type === "node") {
      selection.item.links = e.target.value
        .split(/\r?\n/)
        .map((link) => link.trim())
        .filter(Boolean);
      markDirty();
    }
  });
  document
    .getElementById("inspSinglePointOfFailure")
    .addEventListener("change", (e) => {
      if (selection && selection.type === "node") {
        pushHistory();
        selection.item.singlePointOfFailure = e.target.checked;
      }
    });
  document.querySelectorAll(".technology-option").forEach((button) => {
    button.addEventListener("click", () => {
      if (!selection || selection.type !== "node") return;
      const technologies = getNodeMetadata(selection.item).technologies;
      const technology = button.dataset.technology;
      pushHistory();
      selection.item.technologies = technologies.includes(technology)
        ? technologies.filter((item) => item !== technology)
        : [...technologies, technology];
      syncTechnologyPicker(selection.item);
    });
  });
  document.getElementById("inspNotes").addEventListener("input", (e) => {
    if (selection && selection.type === "node") {
      selection.item.notes = e.target.value;
      document.getElementById("inspNotesCount").textContent =
        `${e.target.value.length} / 2000`;
      markDirty();
    }
  });
  document.querySelectorAll(".insp-color-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (selection && selection.type === "node") {
        pushHistory();
        selection.item.color = btn.dataset.nodeColor;
      }
    });
  });
  document.getElementById("inspEdgeLabel").addEventListener("input", (e) => {
    if (selection && selection.type === "edge") {
      selection.item.label = e.target.value;
      markDirty();
    }
  });
  document.getElementById("inspEdgeDashed").addEventListener("change", (e) => {
    if (selection && selection.type === "edge") {
      pushHistory();
      selection.item.dashed = e.target.checked;
    }
  });
  document
    .getElementById("btnDeleteSelected")
    .addEventListener("click", deleteSelectedItem);
  document
    .getElementById("btnDuplicateNode")
    .addEventListener("click", duplicateSelectedNode);

  function duplicateSelectedNode() {
    if (!selection || selection.type !== "node") return;
    const source = selection.item;
    let id = `${source.id}_copy`;
    let suffix = 2;
    while (state.nodes.some((node) => String(node.id) === id)) {
      id = `${source.id}_copy_${suffix++}`;
    }
    pushHistory();
    const duplicate = JSON.parse(
      JSON.stringify({
        ...source,
        ...getNodeMetadata(source),
        id,
        x: source.x + 32,
        y: source.y + 32,
      }),
    );
    state.nodes.push(duplicate);
    setSelection({ type: "node", id: duplicate.id, item: duplicate });
  }

  function deleteSelectedItem() {
    if (!selection) return;
    pushHistory();
    if (selection.type === "node") {
      state.nodes = state.nodes.filter((n) => n.id !== selection.id);
      state.edges = state.edges.filter(
        (e) => e.from !== selection.id && e.to !== selection.id,
      );
    } else if (selection.type === "edge") {
      state.edges = state.edges.filter((e) => e.id !== selection.id);
    } else if (selection.type === "sticky") {
      state.stickies = state.stickies.filter((s) => s.id !== selection.id);
    } else if (selection.type === "text") {
      state.texts = state.texts.filter((t) => t.id !== selection.id);
    }
    clearSelection();
  }

  // Document Upload & Minimal Card Creation
  document.getElementById("btnAttachDocTool").addEventListener("click", () => {
    document.getElementById("globalDocFileInput").click();
  });

  document
    .getElementById("globalDocFileInput")
    .addEventListener("change", (e) => {
      Array.from(e.target.files).forEach((file, idx) =>
        createDocCardFromFile(file, idx),
      );
      e.target.value = "";
    });

  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files.length) {
      Array.from(e.dataTransfer.files).forEach((file, idx) =>
        createDocCardFromFile(file, idx),
      );
    }
  });

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function createDocCardFromFile(file, offsetIdx = 0) {
    const reader = new FileReader();
    const ext = (file.name.split(".").pop() || "FILE").toUpperCase();
    const isText =
      /^(TXT|MD|JSON|CSV|JS|TS|PY|HTML|CSS|YML|YAML|SQL|XML|LOG)$/i.test(ext) ||
      file.type.startsWith("text/");

    reader.onload = () => {
      const dataUrl = reader.result;
      const centerW = screenToWorld(
        window.innerWidth / 2,
        window.innerHeight / 2,
      );
      const docNode = {
        id: "doc_" + Date.now() + "_" + offsetIdx,
        kind: "doc",
        x: snapVal(centerW.x - 100 + offsetIdx * 24),
        y: snapVal(centerW.y - 70 + offsetIdx * 24),
        w: 200,
        h: 140,
        title: file.name,
        subtitle: `${ext} · ${formatBytes(file.size)}`,
        fileExt: ext,
        mimeType: file.type,
        dataUrl: dataUrl,
        textContent: "",
      };

      if (file.type.startsWith("image/")) {
        const img = new Image();
        img.src = dataUrl;
        docNode.previewImg = img;
      }

      if (isText) {
        const txtReader = new FileReader();
        txtReader.onload = () => {
          docNode.textContent = String(txtReader.result || "");
        };
        txtReader.readAsText(file);
      }

      pushHistory();
      state.nodes.push(docNode);
      setSelection({ type: "node", id: docNode.id, item: docNode });
      showToast(`Added ${file.name}`);
    };
    reader.readAsDataURL(file);
  }

  // Document Capsule & Lightbox Preview
  document.getElementById("btnDocOpen").addEventListener("click", () => {
    if (
      selection &&
      selection.type === "node" &&
      selection.item.kind === "doc"
    ) {
      openDocumentLightbox(selection.item);
    }
  });

  document.getElementById("btnDocDownload").addEventListener("click", () => {
    if (
      selection &&
      selection.type === "node" &&
      selection.item.kind === "doc"
    ) {
      triggerDownload(selection.item.dataUrl, selection.item.title);
    }
  });

  document
    .getElementById("btnDocDelete")
    .addEventListener("click", deleteSelectedItem);

  function openDocumentLightbox(docNode) {
    lightboxCurrentNode = docNode;
    document.getElementById("lightboxDocBadge").textContent =
      docNode.fileExt || "FILE";
    document.getElementById("lightboxDocTitle").textContent = docNode.title;
    const body = document.getElementById("lightboxBody");
    body.innerHTML = "";

    if (docNode.mimeType && docNode.mimeType.startsWith("image/")) {
      const img = document.createElement("img");
      img.src = docNode.dataUrl;
      img.className = "max-h-[68vh] max-w-full rounded-xl object-contain";
      body.appendChild(img);
    } else if (
      docNode.mimeType === "application/pdf" ||
      docNode.fileExt === "PDF"
    ) {
      const iframe = document.createElement("iframe");
      iframe.src = docNode.dataUrl + "#toolbar=0";
      iframe.className = "w-full h-[65vh] rounded-xl border-0";
      body.appendChild(iframe);
    } else if (docNode.textContent) {
      const pre = document.createElement("pre");
      pre.className =
        "w-full h-[60vh] overflow-auto text-xs font-mono p-3 whitespace-pre-wrap";
      pre.style.color = "var(--label-primary)";
      pre.textContent = docNode.textContent;
      body.appendChild(pre);
    } else {
      body.innerHTML = `<div class="text-center p-6"><p class="text-sm font-semibold mb-1">${escapeHtml(docNode.title)}</p><p class="text-xs" style="color: var(--label-secondary);">${escapeHtml(docNode.subtitle)}</p></div>`;
    }

    document.getElementById("docLightboxModal").classList.remove("hidden");
  }

  document.getElementById("btnCloseLightbox").addEventListener("click", () => {
    document.getElementById("docLightboxModal").classList.add("hidden");
  });
  document
    .getElementById("btnLightboxDownload")
    .addEventListener("click", () => {
      if (lightboxCurrentNode)
        triggerDownload(lightboxCurrentNode.dataUrl, lightboxCurrentNode.title);
    });

  // Smart Multi-Row Staggered Cleanup Layout
  document.getElementById("btnCleanup").addEventListener("click", () => {
    if (!state.nodes.length) return;
    pushHistory();
    const tierOrder = [
      "CLIENT",
      "EDGE",
      "SERVICE",
      "ASYNC",
      "DATA",
      "EXTERNAL",
    ];
    const sorted = [...state.nodes].sort((a, b) => {
      const ia = tierOrder.indexOf((a.tier || "SERVICE").toUpperCase());
      const ib = tierOrder.indexOf((b.tier || "SERVICE").toUpperCase());
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });

    const cols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(sorted.length))));
    const startX = 80;
    const startY = 110;
    const gapX = 250;
    const gapY = 145;

    sorted.forEach((n, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      n.x = startX + col * gapX;
      n.y = startY + row * gapY + (col % 2 === 1 ? 24 : 0);
    });
    showToast("Canvas aligned");
  });

  // Architecture Assist Blueprints
  document.getElementById("btnAssist").addEventListener("click", () => {
    document.getElementById("assistModal").classList.remove("hidden");
  });
  document.getElementById("btnCloseAssist").addEventListener("click", () => {
    document.getElementById("assistModal").classList.add("hidden");
  });

  let pendingArchitecturePatch = null;
  let pendingPatchBoardSignature = "";

  function getArchitectureEditContext() {
    const serializable = getSerializableBoard();
    const fullNodes = serializable.nodes;
    const fullEdges = serializable.edges;
    return {
      signature: JSON.stringify({
        id: serializable.id,
        nodes: fullNodes,
        edges: fullEdges,
      }),
      nodes: fullNodes.map((node) => ({
        id: String(node.id),
        title: node.title || "Untitled",
        tier: node.tier || "SERVICE",
        x: Number(node.x) || 0,
        y: Number(node.y) || 0,
        subtitle: node.subtitle || "",
        notes: node.notes || "",
        technologies: Array.isArray(node.technologies) ? node.technologies : [],
      })),
      edges: fullEdges.map((edge) => ({
        id: String(edge.id),
        from: String(edge.from),
        to: String(edge.to),
        label: edge.label || "",
        dashed: edge.dashed === true,
      })),
    };
  }

  function addArchitectureEditMessage(role, message) {
    const list = document.getElementById("assistEditMessages");
    document.getElementById("assistEditEmpty")?.remove();
    const bubble = document.createElement("div");
    bubble.className =
      role === "user"
        ? "self-end max-w-[90%] rounded-2xl rounded-br-md px-3 py-2 text-[11px] leading-relaxed bg-blue-500/20 text-blue-100"
        : "self-start max-w-[90%] rounded-2xl rounded-bl-md px-3 py-2 text-[11px] leading-relaxed";
    if (role !== "user") {
      bubble.style.background = "var(--glass-hover)";
      bubble.style.color = "var(--label-primary)";
    }
    bubble.textContent = message;
    list.appendChild(bubble);
    list.scrollTop = list.scrollHeight;
  }

  function describeArchitecturePatch(patch, nodes, edges) {
    const nodeNames = new Map(
      nodes.map((node) => [String(node.id), node.title || String(node.id)]),
    );
    const edgeNames = new Map(
      edges.map((edge) => [
        String(edge.id),
        `${nodeNames.get(String(edge.from)) || edge.from} -> ${nodeNames.get(String(edge.to)) || edge.to}`,
      ]),
    );
    patch.operations.forEach((operation) => {
      if (operation.op === "addNode") {
        nodeNames.set(operation.node.id, operation.node.title);
      }
    });

    return patch.operations.map((operation) => {
      if (operation.op === "addNode") {
        return `Add ${operation.node.tier} node: ${operation.node.title}`;
      }
      if (operation.op === "updateNode") {
        const node = nodeNames.get(operation.id) || operation.id;
        return `Update node ${node}: ${Object.keys(operation.changes).join(", ")}`;
      }
      if (operation.op === "removeNode") {
        return `Remove node: ${nodeNames.get(operation.id) || operation.id}`;
      }
      if (operation.op === "addEdge") {
        const edge = operation.edge;
        return `Connect ${nodeNames.get(edge.from) || edge.from} -> ${nodeNames.get(edge.to) || edge.to}${edge.label ? ` (${edge.label})` : ""}`;
      }
      if (operation.op === "updateEdge") {
        return `Update connection ${edgeNames.get(operation.id) || operation.id}: ${Object.keys(operation.changes).join(", ")}`;
      }
      return `Remove connection: ${edgeNames.get(operation.id) || operation.id}`;
    });
  }

  function renderArchitecturePatchPreview(patch, context) {
    const panel = document.getElementById("assistPatchPreview");
    const list = document.getElementById("assistPatchOperations");
    list.replaceChildren();
    describeArchitecturePatch(patch, context.nodes, context.edges).forEach(
      (text) => {
        const item = document.createElement("li");
        item.className = "text-[11px] leading-relaxed";
        item.style.color = "var(--label-primary)";
        item.textContent = text;
        list.appendChild(item);
      },
    );
    setArchitectureEditStatus(
      `${patch.operations.length} proposed change${patch.operations.length === 1 ? "" : "s"}. Nothing has been applied yet.`,
    );
    panel.classList.remove("hidden");
  }

  function clearArchitecturePatchPreview() {
    pendingArchitecturePatch = null;
    pendingPatchBoardSignature = "";
    document.getElementById("assistPatchPreview").classList.add("hidden");
    document.getElementById("assistPatchOperations").replaceChildren();
  }

  function setArchitectureEditStatus(message, isError = false) {
    const status = document.getElementById("assistEditStatus");
    status.textContent = message;
    status.style.color = isError ? "#fb7185" : "var(--label-secondary)";
  }

  document
    .getElementById("assistEditForm")
    .addEventListener("submit", async (event) => {
      event.preventDefault();
      const input = document.getElementById("assistEditInput");
      const prompt = input.value.trim();
      const button = document.getElementById("btnSuggestBoardEdits");
      if (!prompt) {
        setArchitectureEditStatus(
          "Describe the change you want to make.",
          true,
        );
        return;
      }
      if (!archflowApi.getToken()) {
        snapshotPendingDraft();
        openAuthModal("Sign in to ask Architecture Assist to edit this board.");
        return;
      }

      const context = getArchitectureEditContext();
      addArchitectureEditMessage("user", prompt);
      input.value = "";
      button.disabled = true;
      button.textContent = "Thinking...";
      setArchitectureEditStatus("Preparing a validated change proposal...");
      clearArchitecturePatchPreview();

      try {
        const patch = await archflowApi.editArchitecture({
          request: prompt,
          nodes: context.nodes,
          edges: context.edges,
        });
        applyArchitecturePatch(context.nodes, context.edges, patch);
        pendingArchitecturePatch = patch;
        pendingPatchBoardSignature = context.signature;
        renderArchitecturePatchPreview(patch, context);
        addArchitectureEditMessage(
          "assistant",
          "I prepared a board change proposal. Review it below and confirm to apply it.",
        );
      } catch (error) {
        console.error("Architecture board edit failed:", error);
        setArchitectureEditStatus(
          `Unable to prepare changes: ${error.message}`,
          true,
        );
        addArchitectureEditMessage(
          "assistant",
          `I couldn't prepare a valid change proposal: ${error.message}`,
        );
      } finally {
        button.disabled = false;
        button.textContent = "Suggest Board Changes";
      }
    });

  document
    .getElementById("btnCancelAssistPatch")
    .addEventListener("click", () => {
      clearArchitecturePatchPreview();
      setArchitectureEditStatus("Proposal cancelled.");
    });

  document
    .getElementById("btnApplyAssistPatch")
    .addEventListener("click", () => {
      if (!pendingArchitecturePatch) return;
      const currentContext = getArchitectureEditContext();
      if (currentContext.signature !== pendingPatchBoardSignature) {
        clearArchitecturePatchPreview();
        setArchitectureEditStatus(
          "The board changed after this proposal was created. Ask for a new proposal before applying.",
          true,
        );
        return;
      }

      let updatedBoard;
      try {
        updatedBoard = applyArchitecturePatch(
          state.nodes,
          state.edges,
          pendingArchitecturePatch,
        );
      } catch (error) {
        clearArchitecturePatchPreview();
        setArchitectureEditStatus(
          `The proposal is no longer valid: ${error.message}`,
          true,
        );
        return;
      }

      pushHistory();
      state.nodes = updatedBoard.nodes;
      state.edges = updatedBoard.edges;
      clearSelection();
      clearArchitecturePatchPreview();
      setArchitectureEditStatus("Changes applied as one undoable action.");
      addArchitectureEditMessage(
        "assistant",
        "Applied the proposed changes. Use Undo to restore the previous board.",
      );
      showToast("Architecture changes applied");
    });

  document
    .getElementById("btnReviewArchitecture")
    .addEventListener("click", () => {
      const findings = analyzeArchitecture(state.nodes, state.edges);
      renderArchitectureFindings(findings);
      document.getElementById("assistModal").classList.add("hidden");
      document
        .getElementById("architectureReviewPanel")
        .classList.remove("hidden");
    });

  function renderArchitectureFindings(findings) {
    const panel = document.getElementById("architectureReviewPanel");
    const summary = document.getElementById("reviewPanelSummary");
    const list = document.getElementById("architectureReviewFindings");
    const nodeById = new Map(
      state.nodes.map((node) => [String(node.id), node]),
    );

    highlightedNodeIds = new Set();
    list.replaceChildren();
    summary.textContent = state.nodes.length
      ? `${findings.length} finding${findings.length === 1 ? "" : "s"} · analyzed locally`
      : "Add architecture nodes to run a review.";

    if (!findings.length && state.nodes.length) {
      const empty = document.createElement("p");
      empty.className = "text-xs leading-relaxed";
      empty.style.color = "var(--label-secondary)";
      empty.textContent = "No findings from the current architecture checks.";
      list.appendChild(empty);
    }

    findings.forEach((finding) => {
      const relatedNodes = finding.nodeIds
        .map((id) => nodeById.get(String(id)))
        .filter(Boolean);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "review-finding";
      button.disabled = relatedNodes.length === 0;

      const severity = document.createElement("span");
      severity.className = `review-finding__severity review-finding__severity--${finding.severity}`;
      severity.textContent = finding.severity;

      const title = document.createElement("span");
      title.className = "mt-1 block text-xs font-semibold";
      title.textContent = finding.title;

      const explanation = document.createElement("span");
      explanation.className = "mt-1 block text-[11px] leading-relaxed";
      explanation.style.color = "var(--label-secondary)";
      explanation.textContent = finding.explanation;

      const fix = document.createElement("span");
      fix.className = "mt-2 block text-[11px] leading-relaxed";
      fix.textContent = `Suggested fix: ${finding.suggestedFix}`;

      button.append(severity, title, explanation, fix);
      button.addEventListener("click", () => {
        highlightedNodeIds = new Set(finding.nodeIds.map(String));
        fitNodesOnCanvas(
          relatedNodes,
          panel.getBoundingClientRect().width + 24,
        );
      });
      list.appendChild(button);
    });
  }

  function fitNodesOnCanvas(nodes, reservedRight = 0) {
    if (!nodes.length) return;
    const minX = Math.min(...nodes.map((node) => node.x));
    const minY = Math.min(...nodes.map((node) => node.y));
    const maxX = Math.max(...nodes.map((node) => node.x + (node.w || 195)));
    const maxY = Math.max(...nodes.map((node) => node.y + (node.h || 86)));
    const contentWidth = Math.max(1, maxX - minX);
    const contentHeight = Math.max(1, maxY - minY);
    const availableWidth = Math.max(
      120,
      window.innerWidth - reservedRight - 48,
    );
    const availableHeight = Math.max(120, window.innerHeight - 160);
    state.camera.zoom = Math.max(
      0.25,
      Math.min(
        1.5,
        availableWidth / (contentWidth + 120),
        availableHeight / (contentHeight + 120),
      ),
    );
    state.camera.x =
      (window.innerWidth - reservedRight) / 2 -
      (minX + contentWidth / 2) * state.camera.zoom;
    state.camera.y =
      window.innerHeight / 2 - (minY + contentHeight / 2) * state.camera.zoom;
    updateZoomReadout();
  }

  function closeArchitectureReview() {
    document.getElementById("architectureReviewPanel").classList.add("hidden");
    highlightedNodeIds.clear();
  }

  document
    .getElementById("btnCloseReviewPanel")
    .addEventListener("click", closeArchitectureReview);

  const PRESETS = {
    saas: {
      title: "Multi-Tenant SaaS Platform",
      nodes: [
        {
          id: "p1",
          x: 70,
          y: 140,
          w: 195,
          h: 86,
          tier: "CLIENT",
          title: "Next.js Web App",
          subtitle: "SSR + Edge Middleware",
          color: "#38bdf8",
        },
        {
          id: "p2",
          x: 330,
          y: 140,
          w: 195,
          h: 86,
          tier: "EDGE",
          title: "Auth & Tenant Router",
          subtitle: "OAuth2 + JWT Claims",
          color: "#818cf8",
        },
        {
          id: "p3",
          x: 590,
          y: 80,
          w: 195,
          h: 86,
          tier: "SERVICE",
          title: "Core API Cluster",
          subtitle: "Node.js / GraphQL",
          color: "#3b82f6",
        },
        {
          id: "p4",
          x: 590,
          y: 210,
          w: 195,
          h: 86,
          tier: "ASYNC",
          title: "Billing & Webhooks",
          subtitle: "BullMQ + Redis",
          color: "#f59e0b",
        },
        {
          id: "p5",
          x: 855,
          y: 140,
          w: 195,
          h: 86,
          tier: "DATA",
          title: "PostgreSQL RLS",
          subtitle: "Row-Level Isolation",
          color: "#10b981",
        },
      ],
      edges: [
        {
          id: "pe1",
          from: "p1",
          to: "p2",
          label: "HTTPS",
          dashed: false,
        },
        {
          id: "pe2",
          from: "p2",
          to: "p3",
          label: "Tenant JWT",
          dashed: false,
        },
        {
          id: "pe3",
          from: "p3",
          to: "p4",
          label: "Usage Event",
          dashed: true,
        },
        {
          id: "pe4",
          from: "p3",
          to: "p5",
          label: "Pooled SQL",
          dashed: false,
        },
      ],
    },
    ai: {
      title: "Production RAG AI Pipeline",
      nodes: [
        {
          id: "a1",
          x: 70,
          y: 140,
          w: 195,
          h: 86,
          tier: "CLIENT",
          title: "Copilot Chat UI",
          subtitle: "Streaming SSE",
          color: "#38bdf8",
        },
        {
          id: "a2",
          x: 330,
          y: 140,
          w: 195,
          h: 86,
          tier: "SERVICE",
          title: "Query Orchestrator",
          subtitle: "Python · FastAPI",
          color: "#3b82f6",
        },
        {
          id: "a3",
          x: 590,
          y: 75,
          w: 195,
          h: 86,
          tier: "DATA",
          title: "Vector Store",
          subtitle: "pgvector / Qdrant",
          color: "#10b981",
        },
        {
          id: "a4",
          x: 590,
          y: 215,
          w: 195,
          h: 86,
          tier: "EXTERNAL",
          title: "LLM Inference Gateway",
          subtitle: "Semantic Cache + Guardrails",
          color: "#f43f5e",
        },
      ],
      edges: [
        {
          id: "ae1",
          from: "a1",
          to: "a2",
          label: "SSE Stream",
          dashed: false,
        },
        {
          id: "ae2",
          from: "a2",
          to: "a3",
          label: "Top-K Hybrid",
          dashed: false,
        },
        {
          id: "ae3",
          from: "a2",
          to: "a4",
          label: "Context Prompt",
          dashed: false,
        },
      ],
    },
    ecommerce: {
      title: "Event-Driven Order Mesh",
      nodes: [
        {
          id: "c1",
          x: 70,
          y: 140,
          w: 195,
          h: 86,
          tier: "EDGE",
          title: "Storefront Edge",
          subtitle: "GraphQL Federation",
          color: "#818cf8",
        },
        {
          id: "c2",
          x: 330,
          y: 140,
          w: 195,
          h: 86,
          tier: "SERVICE",
          title: "Order Saga Service",
          subtitle: "Rust · gRPC",
          color: "#3b82f6",
        },
        {
          id: "c3",
          x: 590,
          y: 140,
          w: 195,
          h: 86,
          tier: "ASYNC",
          title: "Order Event Stream",
          subtitle: "Kafka Topics",
          color: "#f59e0b",
        },
        {
          id: "c4",
          x: 850,
          y: 80,
          w: 195,
          h: 86,
          tier: "SERVICE",
          title: "Inventory Reserve",
          subtitle: "Redis Lua Locks",
          color: "#10b981",
        },
        {
          id: "c5",
          x: 850,
          y: 210,
          w: 195,
          h: 86,
          tier: "EXTERNAL",
          title: "Fulfillment & Notify",
          subtitle: "3PL + Push",
          color: "#f43f5e",
        },
      ],
      edges: [
        {
          id: "ce1",
          from: "c1",
          to: "c2",
          label: "CreateOrder",
          dashed: false,
        },
        {
          id: "ce2",
          from: "c2",
          to: "c3",
          label: "OrderPlaced",
          dashed: true,
        },
        {
          id: "ce3",
          from: "c3",
          to: "c4",
          label: "ReserveStock",
          dashed: true,
        },
        {
          id: "ce4",
          from: "c3",
          to: "c5",
          label: "Dispatch",
          dashed: true,
        },
      ],
    },
  };

  document.querySelectorAll(".assist-preset").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("assistPromptInput").value = btn.textContent;
      document.getElementById("assistPromptInput").dataset.selectedPreset =
        btn.dataset.preset;
    });
  });

  document.getElementById("btnRunAssist").addEventListener("click", () => {
    const input = document.getElementById("assistPromptInput");
    const prompt = input.value.trim();
    const key = input.dataset.selectedPreset;
    const button = document.getElementById("btnRunAssist");

    if (!prompt && !key) {
      showToast("Describe an architecture or choose a blueprint");
      return;
    }

    if (!archflowApi.getToken()) {
      if (!key) {
        showToast("Sign in to generate an AI architecture");
        snapshotPendingDraft();
        openAuthModal("Sign in to generate an AI architecture.");
        return;
      }
      const tpl = PRESETS[key] || PRESETS.saas;
      applyGeneratedArchitecture(tpl);
      document.getElementById("assistModal").classList.add("hidden");
      showToast("Blueprint generated");
      return;
    }

    button.disabled = true;
    button.textContent = "Generating...";
    archflowApi
      .generateArchitecture(prompt || PRESETS[key].title)
      .then((architecture) => {
        applyGeneratedArchitecture({
          title: architecture.title,
          nodes: architecture.nodes.map((node) => {
            const category = String(node.category || "").toUpperCase();
            const tier =
              category === "CLIENT"
                ? "CLIENT"
                : category === "GATEWAY"
                  ? "EDGE"
                  : category === "QUEUE"
                    ? "ASYNC"
                    : category === "DATABASE" || category === "CACHE"
                      ? "DATA"
                      : category === "EXTERNAL"
                        ? "EXTERNAL"
                        : "SERVICE";
            return {
              id: node.id,
              title: node.title,
              subtitle: node.notes,
              x: node.x,
              y: node.y,
              w: 195,
              h: 86,
              tier,
              color: TIER_COLORS[tier],
            };
          }),
          edges: architecture.edges,
        });
        document.getElementById("assistModal").classList.add("hidden");
        showToast("AI architecture generated");
      })
      .catch((error) => {
        console.error("Architecture generation failed:", error);
        showToast(`Generation failed: ${error.message}`);
      })
      .finally(() => {
        button.disabled = false;
        button.textContent = "Generate Architecture";
      });
  });

  function applyGeneratedArchitecture(architecture) {
    pushHistory();
    state.title = architecture.title || "Untitled Architecture";
    state.nodes = JSON.parse(JSON.stringify(architecture.nodes || []));
    state.edges = JSON.parse(JSON.stringify(architecture.edges || []));
    state.stickies = [];
    state.texts = [];
    state.strokes = [];
    document.getElementById("boardTitleInput").value = state.title;
    autoResizeBoardTitleInput();
  }

  // Mermaid Import
  const mermaidImportModal = document.getElementById("mermaidImportModal");
  const mermaidImportSource = document.getElementById("mermaidImportSource");
  const mermaidImportError = document.getElementById("mermaidImportError");

  function showMermaidImportError(message) {
    mermaidImportError.textContent = message;
    mermaidImportError.classList.toggle("hidden", !message);
  }

  function openMermaidImport() {
    closeArchitectureReview();
    showMermaidImportError("");
    mermaidImportModal.classList.remove("hidden");
    mermaidImportSource.focus();
  }

  function closeMermaidImport() {
    mermaidImportModal.classList.add("hidden");
    showMermaidImportError("");
  }

  function importMermaidSource() {
    let diagram;
    try {
      diagram = parseMermaidFlowchart(mermaidImportSource.value);
      if (!diagram.nodes.length) {
        throw new Error("The flowchart contains no nodes to import.");
      }
    } catch (error) {
      showMermaidImportError(error.message);
      return;
    }

    const usedNodeIds = new Set(state.nodes.map((node) => String(node.id)));
    const importedIds = new Map();
    const importedNodes = diagram.nodes.map((node) => {
      let id = String(node.id);
      const baseId = id;
      let suffix = 2;
      while (usedNodeIds.has(id)) id = `${baseId}_${suffix++}`;
      usedNodeIds.add(id);
      importedIds.set(String(node.id), id);
      return { ...node, id };
    });

    const rightEdge = state.nodes.length
      ? Math.max(...state.nodes.map((node) => node.x + (node.w || 195)))
      : null;
    const importedLeft = Math.min(...importedNodes.map((node) => node.x));
    const offsetX = rightEdge === null ? 0 : rightEdge + 160 - importedLeft;
    importedNodes.forEach((node) => {
      node.x += offsetX;
    });

    const usedEdgeIds = new Set(state.edges.map((edge) => String(edge.id)));
    const importedEdges = diagram.edges.map((edge) => {
      const baseId = String(edge.id);
      let id = baseId;
      let suffix = 2;
      while (usedEdgeIds.has(id)) id = `${baseId}_${suffix++}`;
      usedEdgeIds.add(id);
      return {
        ...edge,
        id,
        from: importedIds.get(String(edge.from)),
        to: importedIds.get(String(edge.to)),
      };
    });

    pushHistory();
    state.nodes.push(...importedNodes);
    state.edges.push(...importedEdges);
    highlightedNodeIds.clear();
    clearSelection();
    fitNodesOnCanvas(importedNodes);
    closeMermaidImport();
    clearTimeout(autoSaveTimer);
    persistCurrentBoard(true);
    showToast(
      `Imported ${importedNodes.length} Mermaid node${importedNodes.length === 1 ? "" : "s"}`,
    );
  }

  document
    .getElementById("btnImportMermaid")
    .addEventListener("click", openMermaidImport);
  document
    .getElementById("btnChooseMermaidFile")
    .addEventListener("click", () =>
      document.getElementById("mermaidFileInput").click(),
    );
  document
    .getElementById("mermaidFileInput")
    .addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        mermaidImportSource.value = String(reader.result || "");
        showMermaidImportError("");
      };
      reader.onerror = () =>
        showMermaidImportError("Unable to read the selected Mermaid file.");
      reader.readAsText(file);
      event.target.value = "";
    });
  document
    .getElementById("btnApplyMermaidImport")
    .addEventListener("click", importMermaidSource);
  document
    .getElementById("btnCloseMermaidImport")
    .addEventListener("click", closeMermaidImport);
  document
    .getElementById("btnCancelMermaidImport")
    .addEventListener("click", closeMermaidImport);

  // Theme Toggle & Workspace Settings Popover
  function applyTheme(mode) {
    const html = document.documentElement;
    const isLight = mode === "light";
    html.classList.toggle("light", isLight);
    html.classList.toggle("dark", !isLight);
    document.getElementById("iconSun").classList.toggle("hidden", !isLight);
    document.getElementById("iconMoon").classList.toggle("hidden", isLight);

    document
      .getElementById("btnSetDark")
      .classList.toggle("bg-blue-600", !isLight);
    document
      .getElementById("btnSetDark")
      .classList.toggle("text-white", !isLight);
    document
      .getElementById("btnSetLight")
      .classList.toggle("bg-blue-600", isLight);
    document
      .getElementById("btnSetLight")
      .classList.toggle("text-white", isLight);
  }

  document.getElementById("btnThemeToggle").addEventListener("click", () => {
    const isLight = document.documentElement.classList.contains("light");
    applyTheme(isLight ? "dark" : "light");
  });
  document
    .getElementById("btnSetDark")
    .addEventListener("click", () => applyTheme("dark"));
  document
    .getElementById("btnSetLight")
    .addEventListener("click", () => applyTheme("light"));

  function syncSettingsButtons() {
    document.querySelectorAll(".grid-mode-btn").forEach((b) => {
      const active = b.dataset.gridMode === workspaceSettings.gridMode;
      b.classList.toggle("bg-blue-600", active);
      b.classList.toggle("text-white", active);
    });
    document.querySelectorAll(".arrow-style-btn").forEach((b) => {
      const active = b.dataset.arrowStyle === workspaceSettings.arrowStyle;
      b.classList.toggle("bg-blue-600", active);
      b.classList.toggle("text-white", active);
    });
    const snapBtn = document.getElementById("btnToggleSnap");
    snapBtn.textContent = workspaceSettings.snapToGrid ? "On" : "Off";
    snapBtn.classList.toggle("bg-blue-600", workspaceSettings.snapToGrid);
    snapBtn.classList.toggle("text-white", workspaceSettings.snapToGrid);

    const autoBtn = document.getElementById("btnToggleAutoSave");
    autoBtn.textContent = workspaceSettings.autoSave ? "On" : "Off";
    autoBtn.classList.toggle("bg-blue-600", workspaceSettings.autoSave);
    autoBtn.classList.toggle("text-white", workspaceSettings.autoSave);
  }

  document.querySelectorAll(".grid-mode-btn").forEach((b) => {
    b.addEventListener("click", () => {
      workspaceSettings.gridMode = b.dataset.gridMode;
      syncSettingsButtons();
    });
  });
  document.querySelectorAll(".arrow-style-btn").forEach((b) => {
    b.addEventListener("click", () => {
      workspaceSettings.arrowStyle = b.dataset.arrowStyle;
      syncSettingsButtons();
    });
  });
  document.getElementById("btnToggleSnap").addEventListener("click", () => {
    workspaceSettings.snapToGrid = !workspaceSettings.snapToGrid;
    syncSettingsButtons();
  });
  document.getElementById("btnToggleAutoSave").addEventListener("click", () => {
    if (!archflowApi.getToken()) {
      snapshotPendingDraft();
      openAuthModal("Sign in to enable cloud auto-save.");
      return;
    }
    workspaceSettings.autoSave = !workspaceSettings.autoSave;
    syncSettingsButtons();
  });

  // Left Drawer & Settings Popover Toggle
  function toggleDrawer(force) {
    const drawer = document.getElementById("leftWorkspaceDrawer");
    const open =
      typeof force === "boolean"
        ? force
        : !drawer.classList.contains("is-open");
    drawer.classList.toggle("is-open", open);
    drawer.setAttribute("aria-hidden", String(!open));
    closeSidebarBoardMenus();
    if (!open)
      document.getElementById("settingsPopover").classList.add("hidden");
  }

  document
    .getElementById("btnToggleDrawer")
    .addEventListener("click", () => toggleDrawer());
  document
    .getElementById("btnCloseDrawer")
    .addEventListener("click", () => toggleDrawer(false));

  document
    .getElementById("btnOpenSettingsPopover")
    .addEventListener("click", (e) => {
      e.stopPropagation();
      closeSidebarBoardMenus();
      document.getElementById("settingsPopover").classList.toggle("hidden");
    });
  document
    .getElementById("btnCloseSettingsPopover")
    .addEventListener("click", () => {
      document.getElementById("settingsPopover").classList.add("hidden");
    });

  document.getElementById("btnNewBlankCanvas").addEventListener("click", () => {
    persistCurrentBoard(true);
    state = {
      id: "board_" + Date.now(),
      title: "Untitled Architecture",
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: [],
      edges: [],
      stickies: [],
      texts: [],
      strokes: [],
    };
    document.getElementById("boardTitleInput").value = state.title;
    autoResizeBoardTitleInput();
    clearSelection();
    persistCurrentBoard(true);
    toggleDrawer(false);
    showToast("Created blank canvas");
  });

  document.getElementById("btnNewCloudBoard").addEventListener("click", () => {
    if (!archflowApi.getToken()) {
      snapshotPendingDraft();
      openAuthModal("Sign in to create a cloud board.");
      return;
    }
    document.getElementById("btnNewBlankCanvas").click();
  });

  document.getElementById("btnMyBoards").addEventListener("click", () => {
    if (!archflowApi.getToken()) {
      snapshotPendingDraft();
      openAuthModal("Sign in to open your saved boards.");
      return;
    }
    renderSavedCanvasesList();
  });

  let cloudToolsMode = "share";
  let loadedVersionCursor = null;
  let hasMoreBoardVersions = false;
  let previewedBoardVersion = null;

  function setCloudBoardToolsStatus(message, isError = false) {
    const status = document.getElementById("cloudBoardToolsStatus");
    status.textContent = message;
    status.style.color = isError ? "#fb7185" : "var(--label-secondary)";
  }

  async function syncCurrentBoardForCloud() {
    const serializable = getSerializableBoard();
    const board = await archflowApi.syncBoard({
      id: serializable.id,
      title: serializable.title,
      canvas: getCanvasPayload(serializable),
    });
    archflowApi.setActiveBoardId(board.id);
    await refreshBoardsFromApi();
  }

  function formatCloudDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? "Unknown date"
      : date.toLocaleString();
  }

  async function openCloudBoardTools(mode) {
    if (!archflowApi.getToken()) {
      snapshotPendingDraft();
      openAuthModal("Sign in to manage cloud sharing and version history.");
      return;
    }

    cloudToolsMode = mode;
    previewedBoardVersion = null;
    document.getElementById("cloudBoardToolsTitle").textContent =
      mode === "share" ? "Share this board" : "Version history";
    document.getElementById("cloudBoardToolsSubtitle").textContent =
      mode === "share"
        ? "Create view-only or live collaborative edit links for this cloud board."
        : "Browse saved snapshots, preview them, and restore an earlier state.";
    document
      .getElementById("shareManagementSection")
      .classList.toggle("hidden", mode !== "share");
    document
      .getElementById("versionHistorySection")
      .classList.toggle("hidden", mode !== "history");
    document.getElementById("createdShareLink").classList.add("hidden");
    document.getElementById("versionPreview").classList.add("hidden");
    document.getElementById("cloudBoardToolsModal").classList.remove("hidden");
    setCloudBoardToolsStatus("Syncing current board to the cloud...");

    try {
      await syncCurrentBoardForCloud();
      if (state.id && !collabClient.isShareSession()) {
        collabClient.connect({ boardId: state.id });
      }
      if (mode === "share") {
        await loadBoardShareList();
      } else {
        await loadBoardVersionPage(false);
      }
      setCloudBoardToolsStatus("");
    } catch (error) {
      console.error("Cloud board tools failed to load:", error);
      setCloudBoardToolsStatus(error.message, true);
    }
  }

  async function loadBoardShareList() {
    const list = document.getElementById("cloudShareStatus");
    list.replaceChildren();
    const shares = await archflowApi.listBoardShares(state.id);
    if (!shares.length) {
      const empty = document.createElement("p");
      empty.className = "text-[11px]";
      empty.style.color = "var(--label-secondary)";
      empty.textContent = "No share links have been created for this board.";
      list.appendChild(empty);
      return;
    }

    shares.forEach((share) => {
      const revoked = Boolean(share.revoked_at);
      const row = document.createElement("div");
      row.className =
        "flex items-center justify-between gap-3 rounded-xl px-3 py-2";
      row.style.background = "var(--glass-hover)";
      const details = document.createElement("div");
      details.className = "min-w-0";
      const stateLabel = document.createElement("p");
      stateLabel.className = "text-[11px] font-semibold";
      const linkType =
        share.access_type === "private" ? "Private · invite-only" : "Public";
      const roleLabel =
        share.role === "editor" ? "Can edit live" : "View only";
      stateLabel.textContent = revoked
        ? `Revoked · ${linkType} · ${roleLabel}`
        : `Active · ${linkType} · ${roleLabel}`;
      stateLabel.style.color = revoked ? "var(--label-secondary)" : "#34d399";
      const created = document.createElement("p");
      created.className = "text-[10px]";
      created.style.color = "var(--label-secondary)";
      created.textContent = `Created ${formatCloudDate(share.created_at)}`;
      details.append(stateLabel, created);
      if (share.access_type === "private" && share.emails?.length) {
        const invitees = document.createElement("p");
        invitees.className = "text-[10px] break-words";
        invitees.style.color = "var(--label-secondary)";
        invitees.textContent = `Invited: ${share.emails.join(", ")}`;
        details.appendChild(invitees);
      }
      row.appendChild(details);

      if (!revoked) {
        const revoke = document.createElement("button");
        revoke.type = "button";
        revoke.className =
          "btn-ghost px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-rose-400";
        revoke.textContent = "Revoke";
        revoke.addEventListener("click", async () => {
          if (
            !window.confirm(
              "Revoke this link? Anyone using it will lose access.",
            )
          ) {
            return;
          }
          revoke.disabled = true;
          try {
            await archflowApi.revokeBoardShare(state.id, share.id);
            await loadBoardShareList();
            setCloudBoardToolsStatus("Share link revoked.");
          } catch (error) {
            revoke.disabled = false;
            setCloudBoardToolsStatus(error.message, true);
          }
        });
        row.appendChild(revoke);
      } else {
        const revokedDate = document.createElement("p");
        revokedDate.className = "text-[10px]";
        revokedDate.style.color = "var(--label-secondary)";
        revokedDate.textContent = `Revoked ${formatCloudDate(share.revoked_at)}`;
        details.appendChild(revokedDate);
      }
      list.appendChild(row);
    });
  }

  document
    .getElementById("shareAccessType")
    .addEventListener("change", (event) => {
      const isPrivate = event.currentTarget.value === "private";
      document
        .getElementById("shareInviteEmailsWrap")
        .classList.toggle("hidden", !isPrivate);
    });

  document
    .getElementById("btnCreateShareLink")
    .addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      const accessType = document.getElementById("shareAccessType").value;
      const role = document.getElementById("shareRoleType")?.value || "viewer";
      const emails =
        accessType === "private"
          ? document
              .getElementById("shareInviteEmails")
              .value.split(/[,\n;]+/)
              .map((email) => email.trim())
              .filter(Boolean)
          : [];
      setCloudBoardToolsStatus(
        role === "editor"
          ? "Creating a live collaborative edit link..."
          : "Creating a read-only link...",
      );
      try {
        const result = await archflowApi.createBoardShare(state.id, {
          accessType,
          role,
          emails,
        });
        const url =
          role === "editor"
            ? new URL("index.html", window.location.href)
            : new URL("shared.html", window.location.href);
        url.searchParams.set(role === "editor" ? "share" : "token", result.token);
        document.getElementById("shareLinkValue").value = url.href;
        document.getElementById("createdShareLink").classList.remove("hidden");
        await loadBoardShareList();
        setCloudBoardToolsStatus(
          `${accessType === "private" ? "Private" : "Public"} ${role === "editor" ? "live edit" : "read-only"} link created. Copy it now; the token is not stored in plain text.`,
        );
      } catch (error) {
        setCloudBoardToolsStatus(error.message, true);
      } finally {
        button.disabled = false;
      }
    });

  document
    .getElementById("btnCopyShareLink")
    .addEventListener("click", async () => {
      const input = document.getElementById("shareLinkValue");
      try {
        await navigator.clipboard.writeText(input.value);
      } catch {
        input.focus();
        input.select();
        if (!document.execCommand("copy")) {
          setCloudBoardToolsStatus(
            "Select and copy the share URL manually.",
            true,
          );
          return;
        }
      }
      setCloudBoardToolsStatus("Share link copied.");
    });

  function renderBoardVersions(versions, append = false) {
    const list = document.getElementById("boardVersionsList");
    if (!append) list.replaceChildren();
    versions.forEach((version) => {
      const row = document.createElement("div");
      row.className =
        "flex items-center justify-between gap-3 rounded-xl px-3 py-2";
      row.style.background = "var(--glass-hover)";
      const details = document.createElement("div");
      details.className = "min-w-0";
      const title = document.createElement("p");
      title.className = "text-[11px] font-semibold truncate";
      title.textContent = version.title || "Untitled board";
      const date = document.createElement("p");
      date.className = "text-[10px]";
      date.style.color = "var(--label-secondary)";
      date.textContent = formatCloudDate(version.created_at);
      details.append(title, date);
      const preview = document.createElement("button");
      preview.type = "button";
      preview.className =
        "btn-ghost px-2.5 py-1.5 rounded-lg text-[11px] font-semibold";
      preview.textContent = "Preview";
      preview.addEventListener("click", () => previewBoardVersion(version.id));
      row.append(details, preview);
      list.appendChild(row);
    });
  }

  async function loadBoardVersionPage(append) {
    setCloudBoardToolsStatus("Loading saved versions...");
    const response = await archflowApi.listBoardVersions(state.id, {
      before: append ? loadedVersionCursor : null,
    });
    if (!append) {
      loadedVersionCursor = null;
      document.getElementById("versionPreview").classList.add("hidden");
      previewedBoardVersion = null;
    }
    renderBoardVersions(response.versions, append);
    loadedVersionCursor = response.nextCursor;
    hasMoreBoardVersions = response.hasMore;
    document
      .getElementById("btnLoadMoreVersions")
      .classList.toggle("hidden", !hasMoreBoardVersions);
    setCloudBoardToolsStatus(
      response.versions.length
        ? `${response.versions.length} version${response.versions.length === 1 ? "" : "s"} loaded.`
        : "No saved versions are available.",
    );
  }

  async function previewBoardVersion(versionId) {
    setCloudBoardToolsStatus("Loading version preview...");
    try {
      const version = await archflowApi.getBoardVersion(state.id, versionId);
      previewedBoardVersion = version;
      const nodes = Array.isArray(version.canvas.nodes)
        ? version.canvas.nodes
        : [];
      const edges = Array.isArray(version.canvas.edges)
        ? version.canvas.edges
        : [];
      document.getElementById("versionPreviewTitle").textContent =
        version.title || "Untitled board";
      document.getElementById("versionPreviewDate").textContent =
        formatCloudDate(version.created_at);
      document.getElementById("versionPreviewSummary").textContent =
        `${nodes.length} component${nodes.length === 1 ? "" : "s"} · ${edges.length} connection${edges.length === 1 ? "" : "s"}`;

      const nodeList = document.getElementById("versionPreviewNodes");
      nodeList.replaceChildren();
      nodes.forEach((node) => {
        const item = document.createElement("li");
        item.className = "text-[10px] leading-relaxed";
        item.style.color = "var(--label-secondary)";
        item.textContent = `${node.title || "Untitled"} (${node.tier || "SERVICE"})${node.notes ? ` — ${node.notes}` : ""}`;
        nodeList.appendChild(item);
      });

      const edgeList = document.getElementById("versionPreviewEdges");
      edgeList.replaceChildren();
      const nodeNames = new Map(
        nodes.map((node) => [String(node.id), node.title || String(node.id)]),
      );
      edges.forEach((edge) => {
        const item = document.createElement("li");
        item.className = "text-[10px] leading-relaxed";
        item.style.color = "var(--label-secondary)";
        item.textContent = `${nodeNames.get(String(edge.from)) || edge.from} -> ${nodeNames.get(String(edge.to)) || edge.to}${edge.label ? ` (${edge.label})` : ""}`;
        edgeList.appendChild(item);
      });
      document.getElementById("versionPreview").classList.remove("hidden");
      setCloudBoardToolsStatus(
        "Preview loaded. Restoring replaces the current cloud board.",
      );
    } catch (error) {
      setCloudBoardToolsStatus(error.message, true);
    }
  }

  document
    .getElementById("btnLoadMoreVersions")
    .addEventListener("click", async () => {
      if (!hasMoreBoardVersions) return;
      const button = document.getElementById("btnLoadMoreVersions");
      button.disabled = true;
      try {
        await loadBoardVersionPage(true);
      } catch (error) {
        setCloudBoardToolsStatus(error.message, true);
      } finally {
        button.disabled = false;
      }
    });

  document
    .getElementById("btnRestorePreviewedVersion")
    .addEventListener("click", async () => {
      if (!previewedBoardVersion) return;
      const version = previewedBoardVersion;
      if (
        !window.confirm(
          `Restore "${version.title}"? The current board will be saved as a new version first.`,
        )
      ) {
        return;
      }

      const button = document.getElementById("btnRestorePreviewedVersion");
      button.disabled = true;
      setCloudBoardToolsStatus("Restoring selected version...");
      try {
        const restored = await archflowApi.restoreBoardVersion(
          state.id,
          version.id,
        );
        pushHistory();
        loadBoardData(restored);
        archflowApi.setActiveBoardId(restored.id);
        persistCurrentBoard(true);
        await loadBoardVersionPage(false);
        setCloudBoardToolsStatus(
          "Version restored. The previous board is available in history and Undo.",
        );
      } catch (error) {
        setCloudBoardToolsStatus(error.message, true);
      } finally {
        button.disabled = false;
      }
    });

  document
    .getElementById("btnShareBoard")
    .addEventListener("click", () => openCloudBoardTools("share"));
  document
    .getElementById("btnBoardHistory")
    .addEventListener("click", () => openCloudBoardTools("history"));
  document
    .getElementById("btnCloseCloudBoardTools")
    .addEventListener("click", () => {
      document.getElementById("cloudBoardToolsModal").classList.add("hidden");
    });

  // Export Dropdown & Actions
  const btnExportMenu = document.getElementById("btnExportMenu");
  const exportPopover = document.getElementById("exportPopover");
  const exportChevron = document.getElementById("exportChevron");

  function setExportMenuOpen(open) {
    exportPopover.classList.toggle("hidden", !open);
    exportChevron.style.transform = open ? "rotate(180deg)" : "rotate(0deg)";
  }

  btnExportMenu.addEventListener("click", (e) => {
    e.stopPropagation();
    setExportMenuOpen(exportPopover.classList.contains("hidden"));
  });

  document.addEventListener("click", (e) => {
    const expWrap = document.getElementById("exportMenuWrapper");
    if (expWrap && !expWrap.contains(e.target)) {
      setExportMenuOpen(false);
    }
    const setPop = document.getElementById("settingsPopover");
    const setBtn = document.getElementById("btnOpenSettingsPopover");
    if (!setPop.contains(e.target) && !setBtn.contains(e.target)) {
      setPop.classList.add("hidden");
    }
  });

  function triggerDownload(url, filename) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function exportArchitectureDoc(closeAssist = false) {
    setExportMenuOpen(false);
    if (closeAssist) {
      document.getElementById("assistModal").classList.add("hidden");
    }
    const serializable = getSerializableBoard();
    const markdown = createArchitectureMarkdown({
      title: serializable.title,
      nodes: serializable.nodes,
      edges: serializable.edges,
    });
    const blob = new Blob([markdown], {
      type: "text/markdown;charset=utf-8",
    });
    const filename =
      (state.title || "architecture")
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
        .replace(/\s+/g, "_")
        .toLowerCase() || "architecture";
    const url = URL.createObjectURL(blob);
    triggerDownload(url, `${filename}.md`);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Generated architecture document");
  }

  document
    .getElementById("expArchitectureDoc")
    .addEventListener("click", () => exportArchitectureDoc());
  document
    .getElementById("btnGenerateArchitectureDoc")
    .addEventListener("click", () => exportArchitectureDoc(true));

  document.getElementById("expPng").addEventListener("click", () => {
    setExportMenuOpen(false);
    const url = canvas.toDataURL("image/png");
    triggerDownload(
      url,
      `${state.title.replace(/\s+/g, "_").toLowerCase()}.png`,
    );
    showToast("Exported PNG");
  });

  document.getElementById("expSvg").addEventListener("click", () => {
    setExportMenuOpen(false);
    const svgParts = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="900" viewBox="0 0 1400 900" style="background:#0c0c0e;font-family:Inter,sans-serif;">`,
    ];
    state.edges.forEach((e) => {
      const n1 = state.nodes.find((n) => n.id === e.from);
      const n2 = state.nodes.find((n) => n.id === e.to);
      if (!n1 || !n2) return;
      const p1 = getAnchorPoint(n1, n2);
      const p2 = getAnchorPoint(n2, n1);
      svgParts.push(
        `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="#64748b" stroke-width="2"/>`,
      );
    });
    state.nodes.forEach((n) => {
      const metadata = getNodeMetadata(n);
      const statusPalette = NODE_STATUS_COLORS[metadata.status];
      const statusWidth = metadata.status.length * 5 + 12;
      svgParts.push(`<g><title>${escapeHtml(n.title)}</title>`);
      svgParts.push(
        `<desc>Status: ${escapeHtml(metadata.status)}; Technologies: ${escapeHtml(metadata.technologies.join(", ") || "None")}; Owner: ${escapeHtml(metadata.owner || "Unassigned")}; Links: ${escapeHtml(metadata.links.join(", ") || "None")}; Single point of failure: ${metadata.singlePointOfFailure ? "Yes" : "No"}</desc>`,
      );
      svgParts.push(
        `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="16" fill="#16161b" stroke="#334155"/>`,
      );
      svgParts.push(
        `<rect x="${n.x + 14}" y="${n.y + 8}" width="${statusWidth}" height="16" rx="8" fill="${statusPalette.fill}"/>`,
      );
      svgParts.push(
        `<text x="${n.x + 19}" y="${n.y + 19}" fill="${statusPalette.text}" font-size="8" font-weight="700">${escapeHtml(metadata.status.toUpperCase())}</text>`,
      );
      svgParts.push(
        `<text x="${n.x + 16}" y="${n.y + 42}" fill="#f4f4f6" font-size="14" font-weight="600">${escapeHtml(n.title)}</text>`,
      );
      svgParts.push(
        `<text x="${n.x + 16}" y="${n.y + 62}" fill="#9898a2" font-size="11">${escapeHtml(n.subtitle || "")}</text>`,
      );
      svgParts.push("</g>");
    });
    svgParts.push("</svg>");
    const blob = new Blob([svgParts.join("")], { type: "image/svg+xml" });
    triggerDownload(
      URL.createObjectURL(blob),
      `${state.title.replace(/\s+/g, "_").toLowerCase()}.svg`,
    );
    showToast("Exported SVG");
  });

  document.getElementById("expJson").addEventListener("click", () => {
    setExportMenuOpen(false);
    const blob = new Blob([JSON.stringify(getSerializableBoard(), null, 2)], {
      type: "application/json",
    });
    triggerDownload(
      URL.createObjectURL(blob),
      `${state.title.replace(/\s+/g, "_").toLowerCase()}.json`,
    );
    showToast("Exported JSON");
  });

  document.getElementById("expPdf").addEventListener("click", () => {
    setExportMenuOpen(false);
    const imgData = canvas.toDataURL("image/png");
    const printWin = window.open("", "_blank");
    if (printWin) {
      printWin.document.write(`
            <html>
              <head><title>${escapeHtml(state.title)} — Loom PDF</title></head>
              <body style="margin:0;padding:24px;font-family:Inter,sans-serif;background:#fff;color:#111;">
                <h2 style="margin:0 0 12px 0;font-size:18px;">${escapeHtml(state.title)}</h2>
                <img src="${imgData}" style="max-width:100%;border-radius:12px;border:1px solid #e5e7eb;" />
                <script>window.onload=function(){window.print();};<\/script>
              </body>
            </html>
          `);
      printWin.document.close();
    }
    showToast("Opened PDF print sheet");
  });

  document.getElementById("expMermaid").addEventListener("click", async () => {
    setExportMenuOpen(false);
    let mermaid = "";
    if (archflowApi.getToken()) {
      try {
        mermaid = await archflowApi.generateMermaid({
          nodes: state.nodes,
          edges: state.edges,
        });
      } catch (error) {
        console.error("Mermaid generation failed:", error);
        showToast(`Mermaid generation failed: ${error.message}`);
        return;
      }
    } else {
      const mmdLines = ["graph LR"];
      state.nodes.forEach((n) => mmdLines.push(`  ${n.id}["${n.title}"]`));
      state.edges.forEach((e) =>
        mmdLines.push(`  ${e.from} -->|${e.label || ""}| ${e.to}`),
      );
      mermaid = mmdLines.join("\n");
    }
    const blob = new Blob([mermaid], {
      type: "text/plain;charset=utf-8",
    });
    triggerDownload(
      URL.createObjectURL(blob),
      `${state.title.replace(/\s+/g, "_").toLowerCase()}.mmd`,
    );
    showToast("Exported Mermaid (.mmd)");
  });

  document.getElementById("expCopy").addEventListener("click", () => {
    setExportMenuOpen(false);
    const lines = [`# ${state.title}`, "", "```mermaid", "graph LR"];
    state.nodes.forEach((n) => lines.push(`  ${n.id}["${n.title}"]`));
    state.edges.forEach((e) =>
      lines.push(`  ${e.from} -->|${e.label || ""}| ${e.to}`),
    );
    lines.push("```");
    const ta = document.createElement("textarea");
    ta.value = lines.join("\n");
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    showToast("Copied Markdown & Mermaid");
  });

  // Auth, Terms & Delete Account Modals
  function refreshProfileUI() {
    const user = isAuthenticated ? getSavedUser() : null;
    const profileButton = document.getElementById("btnOpenAuthModal");
    if (user) {
      document.getElementById("sidebarUserName").textContent = user.name;
      document.getElementById("sidebarUserEmail").textContent = user.email;
      document.getElementById("sidebarUserAvatar").textContent = user.name
        .charAt(0)
        .toUpperCase();
      profileButton.title = user.email;
      profileButton.setAttribute(
        "aria-label",
        `Account for ${user.name}, ${user.email}`,
      );
    } else {
      document.getElementById("sidebarUserName").textContent =
        "Guest Architect";
      document.getElementById("sidebarUserEmail").textContent =
        "Sign in to sync";
      document.getElementById("sidebarUserAvatar").textContent = "G";
      profileButton.title = "Sign in to sync your account";
      profileButton.setAttribute("aria-label", "Sign in to your account");
    }
  }

  document.getElementById("btnOpenAuthModal").addEventListener("click", () => {
    openAuthModal();
  });
  document.getElementById("btnCloseAuthModal").addEventListener("click", () => {
    closeAuthModal();
  });
  function setAuthenticationState(authenticated) {
    isAuthenticated = authenticated;
    setSaveStatus(authenticated ? "Saved" : "Local");
    renderSavedCanvasesList();
  }
  let authMode = "login";
  const authFirstNameInput = document.getElementById("authFirstNameInput");
  const authLastNameInput = document.getElementById("authLastNameInput");
  const authNameField = document.getElementById("authNameField");
  const authEmailInput = document.getElementById("authEmailInput");
  const authPasswordInput = document.getElementById("authPasswordInput");
  const authPasswordHelp = document.getElementById("authPasswordHelp");
  const authFormError = document.getElementById("authFormError");

  function setAuthFieldError(inputId, errorId, message) {
    const input = document.getElementById(inputId);
    const error = document.getElementById(errorId);
    input.classList.toggle("is-invalid", Boolean(message));
    error.textContent = message || "";
  }

  function clearAuthValidation() {
    setAuthFieldError("authFirstNameInput", "authFirstNameError", "");
    setAuthFieldError("authLastNameInput", "authLastNameError", "");
    setAuthFieldError("authEmailInput", "authEmailError", "");
    setAuthFieldError("authPasswordInput", "authPasswordError", "");
    authFormError.textContent = "";
  }

  function updateAuthMode() {
    const registering = authMode === "register";
    authNameField.classList.toggle("is-visible", registering);
    authFirstNameInput.required = registering;
    authLastNameInput.required = registering;
    document.getElementById("authModalTitle").textContent = registering
      ? "Create Account"
      : "Sign In";
    document.getElementById("btnSubmitAuth").textContent = registering
      ? "Create Account"
      : "Sign In";
    document
      .getElementById("authModeSwitch")
      .classList.toggle("is-registering", registering);
    document
      .getElementById("btnAuthSignIn")
      .classList.toggle("is-active", !registering);
    document
      .getElementById("btnAuthCreate")
      .classList.toggle("is-active", registering);
    document
      .getElementById("btnAuthSignIn")
      .setAttribute("aria-selected", String(!registering));
    document
      .getElementById("btnAuthCreate")
      .setAttribute("aria-selected", String(registering));
    authPasswordHelp.classList.toggle("is-visible", registering);
    authPasswordInput.autocomplete = registering
      ? "new-password"
      : "current-password";
    clearAuthValidation();
  }

  document.getElementById("btnAuthSignIn").addEventListener("click", () => {
    authMode = "login";
    updateAuthMode();
  });
  document.getElementById("btnAuthCreate").addEventListener("click", () => {
    authMode = "register";
    updateAuthMode();
  });
  document
    .getElementById("btnTogglePasswordVisibility")
    .addEventListener("click", () => {
      const revealing = authPasswordInput.type === "password";
      authPasswordInput.type = revealing ? "text" : "password";
      const toggle = document.getElementById("btnTogglePasswordVisibility");
      toggle.setAttribute(
        "aria-label",
        revealing ? "Hide password" : "Show password",
      );
      toggle.setAttribute("aria-pressed", String(revealing));
    });
  document.getElementById("btnContinueGuest").addEventListener("click", () => {
    closeAuthModal();
  });
  document.getElementById("authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAuthValidation();
    const firstName = authFirstNameInput.value.trim();
    const lastName = authLastNameInput.value.trim();
    const name = `${firstName} ${lastName}`.trim();
    const email = authEmailInput.value.trim();
    const password = authPasswordInput.value;
    const button = document.getElementById("btnSubmitAuth");
    let invalid = false;

    if (authMode === "register" && !firstName) {
      setAuthFieldError(
        "authFirstNameInput",
        "authFirstNameError",
        "Enter your first name.",
      );
      invalid = true;
    }
    if (authMode === "register" && !lastName) {
      setAuthFieldError(
        "authLastNameInput",
        "authLastNameError",
        "Enter your last name.",
      );
      invalid = true;
    }
    if (!email || !email.includes("@")) {
      setAuthFieldError(
        "authEmailInput",
        "authEmailError",
        "Enter a valid email.",
      );
      invalid = true;
    }
    if (password.length < 6) {
      setAuthFieldError(
        "authPasswordInput",
        "authPasswordError",
        "Use at least 6 characters.",
      );
      invalid = true;
    }
    if (invalid) {
      return;
    }

    button.disabled = true;
    button.textContent = "Connecting...";
    try {
      const user =
        authMode === "register"
          ? await archflowApi.register({ name, email, password })
          : await archflowApi.login({ email, password });
      setAuthenticationState(true);
      refreshProfileUI();
      const flushedPendingDraft = await flushPendingDraft();
      if (!flushedPendingDraft) {
        const boards = await archflowApi.listBoards();
        cloudBoards = boards;
        if (boards.length) {
          const selected =
            boards.find(
              (board) => board.id === archflowApi.getActiveBoardId(),
            ) || boards[0];
          archflowApi.setActiveBoardId(selected.id);
          loadBoardData(await archflowApi.getBoard(selected.id));
        } else {
          archflowApi.setActiveBoardId(null);
        }
      }
      renderSavedCanvasesList();
      closeAuthModal();
      showToast(`Signed in as ${user.name}`);
    } catch (error) {
      console.error("Authentication failed:", error);
      authFormError.textContent = error.message;
    } finally {
      button.disabled = false;
      updateAuthMode();
    }
  });

  async function startOAuthProvider(provider) {
    const providerLabel =
      provider === "google"
        ? "Google"
        : provider === "apple"
          ? "Apple"
          : "GitHub";
    const buttonId =
      provider === "google"
        ? "btnOAuthGoogle"
        : provider === "apple"
          ? "btnOAuthApple"
          : "btnOAuthGitHub";
    const button = document.getElementById(buttonId);
    if (!button || button.disabled) return;

    snapshotPendingDraft();
    clearAuthFeedback();
    button.disabled = true;
    button.classList.add("is-loading");
    button.setAttribute("aria-busy", "true");

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/auth/oauth/${encodeURIComponent(provider)}?mode=json`,
      );
      const data = await response.json().catch(() => ({}));

      if (!response.ok || !data.url) {
        showAuthFeedback(
          `${providerLabel} OAuth isn't configured in Backend/.env yet. Use email/password or continue as guest.`,
        );
        return;
      }

      window.location.href = data.url;
    } catch (error) {
      console.error(`${providerLabel} OAuth pre-check failed:`, error);
      showAuthFeedback(
        `Cannot reach backend on ${API_BASE_URL}. Make sure the server is running.`,
      );
    } finally {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.removeAttribute("aria-busy");
    }
  }

  ["google", "apple", "github"].forEach((provider) => {
    const buttonId =
      provider === "google"
        ? "btnOAuthGoogle"
        : provider === "apple"
          ? "btnOAuthApple"
          : "btnOAuthGitHub";
    document
      .getElementById(buttonId)
      .addEventListener("click", () => startOAuthProvider(provider));
  });

  document
    .getElementById("btnSettingsSignOut")
    .addEventListener("click", () => {
      archflowApi.logout();
      cloudBoards = null;
      setAuthenticationState(false);
      refreshProfileUI();
      document.getElementById("settingsPopover").classList.add("hidden");
      showToast("Signed out");
    });

  document.getElementById("btnOpenTerms").addEventListener("click", () => {
    document.getElementById("settingsPopover").classList.add("hidden");
    document.getElementById("termsModal").classList.remove("hidden");
  });
  document
    .getElementById("btnCloseTermsModal")
    .addEventListener("click", () => {
      document.getElementById("termsModal").classList.add("hidden");
    });

  document
    .getElementById("btnCancelDeleteCanvas")
    .addEventListener("click", closeBoardDeleteModal);
  document
    .getElementById("btnConfirmDeleteCanvas")
    .addEventListener("click", deletePendingBoard);

  document
    .getElementById("btnSettingsDeleteAcc")
    .addEventListener("click", () => {
      document.getElementById("settingsPopover").classList.add("hidden");
      document.getElementById("deleteAccountModal").classList.remove("hidden");
    });
  document
    .getElementById("btnCancelDeleteAcc")
    .addEventListener("click", () => {
      document.getElementById("deleteAccountModal").classList.add("hidden");
    });
  document
    .getElementById("btnConfirmDeleteAcc")
    .addEventListener("click", async () => {
      const button = document.getElementById("btnConfirmDeleteAcc");
      if (!archflowApi.getToken()) {
        document.getElementById("deleteAccountModal").classList.add("hidden");
        openAuthModal();
        showToast("Sign in before deleting your account");
        return;
      }
      button.disabled = true;
      try {
        await archflowApi.deleteAccount();
        localStorage.removeItem(STORAGE_BOARDS_KEY);
        cloudBoards = null;
        setAuthenticationState(false);
        refreshProfileUI();
        document.getElementById("deleteAccountModal").classList.add("hidden");
        showToast("Account and saved boards deleted");
      } catch (error) {
        console.error("Account deletion failed:", error);
        showToast(`Unable to delete account: ${error.message}`);
      } finally {
        button.disabled = false;
      }
    });

  // Board Title Input
  const titleInput = document.getElementById("boardTitleInput");
  titleInput.addEventListener("input", () => {
    if (!collabClient.canEdit()) {
      titleInput.value = state.title;
      return;
    }
    state.title = titleInput.value;
    autoResizeBoardTitleInput();
    markDirty();
  });

  // Keyboard Shortcuts
  window.addEventListener("keydown", (e) => {
    if (
      ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
    )
      return;
    if (e.code === "Space") {
      spacePressed = true;
      canvas.style.cursor = "grab";
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      deleteSelectedItem();
    }
    if (e.key.toLowerCase() === "v") setTool("select");
    if (e.key.toLowerCase() === "h") setTool("pan");
    if (
      (e.key.toLowerCase() === "n" || e.key.toLowerCase() === "f") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      setTool("node");
    }
    if (e.key.toLowerCase() === "c" && !e.metaKey && !e.ctrlKey)
      setTool("connect");
    if (e.key.toLowerCase() === "s" && !e.metaKey && !e.ctrlKey)
      setTool("sticky");
    if (e.key.toLowerCase() === "t") setTool("text");
    if (e.key.toLowerCase() === "p") setTool("pen");
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      spacePressed = false;
      canvas.style.cursor = activeTool === "pan" ? "grab" : "default";
    }
  });

  window.addEventListener("beforeunload", () => {
    if (collabClient.isLive()) {
      collabClient.flushLocalOps();
    }
  });

  // Initialize App
  window.onload = function () {
    initBarbaTransitions();
    autoResizeBoardTitleInput();
    applyTheme("light");
    syncSettingsButtons();
    updateAuthMode();
    setAuthenticationState(false);
    refreshProfileUI();
    renderLoop();

    const urlParams = new URLSearchParams(window.location.search);
    const callbackToken = urlParams.get("token");
    if (callbackToken) {
      archflowApi.setSession(callbackToken);
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("token");
      window.history.replaceState(
        {},
        document.title,
        `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`,
      );
    }

    if (urlParams.get("signin") === "1") {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("signin");
      window.history.replaceState(
        {},
        document.title,
        `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`,
      );
      if (!callbackToken) {
        openAuthModal(
          "Sign in with an email invited to view this private link.",
        );
      }
    }

    const shareLinkToken = urlParams.get("share");
    if (shareLinkToken) {
      const startSharedSession = async () => {
        if (archflowApi.getToken()) {
          try {
            const user = await archflowApi.getMe();
            archflowApi.setSession(archflowApi.getToken(), user);
            setAuthenticationState(true);
            refreshProfileUI();
          } catch {
            archflowApi.logout();
            setAuthenticationState(false);
            refreshProfileUI();
          }
        }
        let guestName = null;
        if (!archflowApi.getToken()) {
          const savedGuest = sessionStorage.getItem("loom_guest_name") || "";
          const chosen = window.prompt(
            "Enter your name to appear on your live cursor:",
            savedGuest || "Guest",
          );
          guestName = (chosen || "Guest").trim().slice(0, 36) || "Guest";
          sessionStorage.setItem("loom_guest_name", guestName);
        }
        collabClient.connect({ shareToken: shareLinkToken, guestName });
      };
      void startSharedSession();
      return;
    }

    if (archflowApi.getToken()) {
      (async () => {
        try {
          const user = await archflowApi.getMe();
          archflowApi.setSession(archflowApi.getToken(), user);
          setAuthenticationState(true);
          refreshProfileUI();
        } catch (error) {
          console.error("Cloud session restore failed:", error);
          archflowApi.logout();
          cloudBoards = null;
          setAuthenticationState(false);
          refreshProfileUI();
          showToast(`Cloud session unavailable: ${error.message}`);
          return;
        }

        try {
          const flushedPendingDraft = await flushPendingDraft();
          if (!flushedPendingDraft) {
            const boards = await archflowApi.listBoards();
            cloudBoards = boards;
            if (boards.length) {
              const selected =
                boards.find(
                  (board) => board.id === archflowApi.getActiveBoardId(),
                ) || boards[0];
              archflowApi.setActiveBoardId(selected.id);
              loadBoardData(await archflowApi.getBoard(selected.id));
            } else {
              archflowApi.setActiveBoardId(null);
            }
          }
          renderSavedCanvasesList();
        } catch (error) {
          console.error("Pending draft restore failed:", error);
          setSaveStatus("Local");
          renderSavedCanvasesList();
          showToast(`Unable to save the pending board: ${error.message}`);
        }
      })();
    }
  };
})();
