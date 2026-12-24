const API_BASE_URL =
  window.ARCHFLOW_API_URL ||
  (window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1"
    ? "http://localhost:5000"
    : "https://loom-canvas-7e34.onrender.com");
const SVG_NS = "http://www.w3.org/2000/svg";
const TIER_COLORS = {
  CLIENT: "#38bdf8",
  EDGE: "#818cf8",
  SERVICE: "#3b82f6",
  ASYNC: "#f59e0b",
  DATA: "#10b981",
  EXTERNAL: "#f43f5e",
};

const status = document.getElementById("shareStatus");
const title = document.getElementById("sharedTitle");
const summary = document.getElementById("sharedSummary");
const svg = document.getElementById("architectureSvg");
const componentList = document.getElementById("sharedComponents");
const privateShareActions = document.getElementById("privateShareActions");
const openLiveEditorLink = document.getElementById("openLiveEditorLink");
const shareLabel = document.querySelector(".readonly");

function setStatus(message, isError = false) {
  status.textContent = message;
  status.classList.toggle("is-error", isError);
}

function createSvgElement(tag, attributes = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  Object.entries(attributes).forEach(([name, value]) => {
    element.setAttribute(name, String(value));
  });
  return element;
}

function safeNumber(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number)
    ? Math.max(min, Math.min(max, number))
    : fallback;
}

function renderDiagram(nodes, edges) {
  svg.replaceChildren();
  if (!nodes.length) {
    svg.setAttribute("viewBox", "0 0 900 400");
    setStatus("This shared board has no architecture components.");
    return;
  }

  const positionedNodes = nodes.map((node, index) => ({
    ...node,
    x: safeNumber(node.x, 100 + (index % 4) * 240, -50000, 50000),
    y: safeNumber(node.y, 100 + Math.floor(index / 4) * 150, -50000, 50000),
    w: safeNumber(node.w, 195, 140, 600),
    h: safeNumber(node.h, 86, 70, 300),
  }));
  const nodeById = new Map(
    positionedNodes.map((node) => [String(node.id), node]),
  );
  const minX = Math.min(...positionedNodes.map((node) => node.x));
  const minY = Math.min(...positionedNodes.map((node) => node.y));
  const maxX = Math.max(...positionedNodes.map((node) => node.x + node.w));
  const maxY = Math.max(...positionedNodes.map((node) => node.y + node.h));
  const viewX = minX - 60;
  const viewY = minY - 60;
  const viewWidth = Math.max(700, maxX - minX + 120);
  const viewHeight = Math.max(360, maxY - minY + 120);
  svg.setAttribute("viewBox", `${viewX} ${viewY} ${viewWidth} ${viewHeight}`);

  const defs = createSvgElement("defs");
  const marker = createSvgElement("marker", {
    id: "sharedArrow",
    viewBox: "0 0 10 10",
    refX: 9,
    refY: 5,
    markerWidth: 7,
    markerHeight: 7,
    orient: "auto-start-reverse",
  });
  marker.appendChild(
    createSvgElement("path", {
      d: "M 0 0 L 10 5 L 0 10 z",
      fill: "#a1a1aa",
    }),
  );
  defs.appendChild(marker);
  svg.appendChild(defs);

  edges.forEach((edge) => {
    const from = nodeById.get(String(edge.from));
    const to = nodeById.get(String(edge.to));
    if (!from || !to) return;
    const x1 = from.x + from.w / 2;
    const y1 = from.y + from.h / 2;
    const x2 = to.x + to.w / 2;
    const y2 = to.y + to.h / 2;
    svg.appendChild(
      createSvgElement("line", {
        x1,
        y1,
        x2,
        y2,
        class: "edge-line",
        "marker-end": "url(#sharedArrow)",
        "stroke-dasharray": edge.dashed ? "6 5" : "",
      }),
    );
    if (edge.label) {
      const label = createSvgElement("text", {
        x: (x1 + x2) / 2,
        y: (y1 + y2) / 2 - 7,
        "text-anchor": "middle",
        class: "edge-label",
      });
      label.textContent = edge.label;
      svg.appendChild(label);
    }
  });

  positionedNodes.forEach((node) => {
    const tier = String(node.tier || "SERVICE").toUpperCase();
    const color = /^#[0-9a-f]{6}$/i.test(node.color || "")
      ? node.color
      : TIER_COLORS[tier] || TIER_COLORS.SERVICE;
    const group = createSvgElement("g");
    group.appendChild(
      createSvgElement("rect", {
        x: node.x,
        y: node.y,
        width: node.w,
        height: node.h,
        rx: 14,
        class: "node-card",
        stroke: color,
      }),
    );

    const nodeTitle = createSvgElement("text", {
      x: node.x + 14,
      y: node.y + 35,
      class: "node-title",
      textLength: Math.min(node.w - 28, 230),
      lengthAdjust: "spacingAndGlyphs",
    });
    nodeTitle.textContent = node.title || "Untitled";
    group.appendChild(nodeTitle);

    const subtitle = createSvgElement("text", {
      x: node.x + 14,
      y: node.y + 57,
      class: "node-subtitle",
      textLength: Math.min(node.w - 28, 210),
      lengthAdjust: "spacingAndGlyphs",
    });
    subtitle.textContent = node.subtitle || tier;
    group.appendChild(subtitle);

    const badgeText = String(node.status || "Planned");
    const badge = createSvgElement("text", {
      x: node.x + 14,
      y: node.y + node.h - 10,
      class: "node-status",
      fill: color,
    });
    badge.textContent = badgeText.toUpperCase();
    group.appendChild(badge);
    svg.appendChild(group);
  });

  setStatus("");
}

function renderComponents(nodes) {
  componentList.replaceChildren();
  nodes.forEach((node) => {
    const card = document.createElement("article");
    card.className = "component";
    const tier = document.createElement("div");
    tier.className = "component-tier";
    tier.textContent = String(node.tier || "SERVICE").toUpperCase();
    const heading = document.createElement("h2");
    heading.textContent = node.title || "Untitled";
    const notes = document.createElement("p");
    notes.textContent = node.notes || node.subtitle || "No component notes.";
    card.append(tier, heading, notes);

    const technologies = Array.isArray(node.technologies)
      ? node.technologies.filter((item) => typeof item === "string")
      : [];
    if (technologies.length) {
      const technologyLine = document.createElement("p");
      technologyLine.textContent = `Technology: ${technologies.join(", ")}`;
      card.appendChild(technologyLine);
    }
    if (node.owner) {
      const owner = document.createElement("p");
      owner.textContent = `Owner: ${node.owner}`;
      card.appendChild(owner);
    }
    if (Array.isArray(node.links) && node.links.length) {
      const links = document.createElement("p");
      links.textContent = `Links: ${node.links.filter((item) => typeof item === "string").join(", ")}`;
      card.appendChild(links);
    }
    if (node.singlePointOfFailure) {
      const warning = document.createElement("p");
      warning.textContent = "Marked as a single point of failure.";
      warning.style.color = "#fb7185";
      card.appendChild(warning);
    }
    componentList.appendChild(card);
  });
}

async function loadSharedBoard() {
  privateShareActions.hidden = true;
  if (openLiveEditorLink) openLiveEditorLink.hidden = true;
  const token = new URLSearchParams(window.location.search).get("token");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) {
    title.textContent = "Shared board unavailable";
    setStatus("This share link is invalid or has been revoked.", true);
    return;
  }

  try {
    const headers = { Accept: "application/json" };
    const authToken = localStorage.getItem("archflow_jwt_token");
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const response = await fetch(
      `${API_BASE_URL}/api/shares/${encodeURIComponent(token)}`,
      { headers, cache: "no-store" },
    );
    const data = await response.json().catch(() => ({}));
    if (response.status === 403) {
      title.textContent = "Private architecture";
      setStatus(
        "This private link is not shared with your signed-in email address.",
        true,
      );
      privateShareActions.hidden = false;
      return;
    }
    if (!response.ok || !data.board) {
      if (response.status === 401) {
        title.textContent = "Private architecture";
        setStatus(
          "This link is limited to invited Loom accounts. Sign in with an invited email, then try again.",
          true,
        );
        privateShareActions.hidden = false;
        return;
      }
      throw new Error(data.error || "This share link is invalid or revoked.");
    }
    const board = data.board;
    const nodes = Array.isArray(board.canvas?.nodes) ? board.canvas.nodes : [];
    const edges = Array.isArray(board.canvas?.edges) ? board.canvas.edges : [];
    title.textContent = board.title || "Shared architecture";
    const isEditor = board.role === "editor";
    shareLabel.textContent =
      board.accessType === "private"
        ? isEditor
          ? "Private · live edit"
          : "Private · read-only"
        : isEditor
          ? "Public · live edit"
          : "Public · read-only";
    if (isEditor && openLiveEditorLink) {
      const editorUrl = new URL("./index.html", window.location.href);
      editorUrl.searchParams.set("share", token);
      openLiveEditorLink.href = editorUrl.href;
      openLiveEditorLink.hidden = false;
    }
    summary.textContent = `${nodes.length} component${nodes.length === 1 ? "" : "s"} · ${edges.length} connection${edges.length === 1 ? "" : "s"}`;
    renderDiagram(nodes, edges);
    renderComponents(nodes);
  } catch (error) {
    title.textContent = "Shared board unavailable";
    summary.textContent = "";
    setStatus(error.message, true);
  }
}

document
  .getElementById("retryPrivateShare")
  .addEventListener("click", () => loadSharedBoard());

loadSharedBoard();
