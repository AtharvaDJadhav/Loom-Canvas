export const SYNC_COLLECTIONS = Object.freeze([
  "nodes",
  "edges",
  "stickies",
  "texts",
  "strokes",
]);

export const COLLECTION_LIMITS = Object.freeze({
  nodes: 3000,
  edges: 6000,
  stickies: 3000,
  texts: 3000,
  strokes: 6000,
});

const COLLECTION_SET = new Set(SYNC_COLLECTIONS);
export const MAX_OPS_PER_BATCH = 500;
export const MAX_BOARD_BYTES = 12 * 1024 * 1024;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripTransientNodeFields(node) {
  if (!isRecord(node)) return node;
  if (!Object.hasOwn(node, "previewImg")) return node;
  const copy = { ...node };
  delete copy.previewImg;
  return copy;
}

export function serializeCanvasForSync(state) {
  const source = isRecord(state) ? state : {};
  const nodes = Array.isArray(source.nodes)
    ? source.nodes.filter(isRecord).map(stripTransientNodeFields)
    : [];
  const edges = Array.isArray(source.edges)
    ? source.edges.filter(isRecord)
    : [];
  const stickies = Array.isArray(source.stickies)
    ? source.stickies.filter(isRecord)
    : [];
  const texts = Array.isArray(source.texts)
    ? source.texts.filter(isRecord)
    : [];
  const strokes = Array.isArray(source.strokes)
    ? source.strokes.filter(isRecord)
    : [];

  return {
    title:
      typeof source.title === "string"
        ? source.title.slice(0, 200)
        : "Untitled Canvas",
    nodes: JSON.parse(JSON.stringify(nodes)),
    edges: JSON.parse(JSON.stringify(edges)),
    stickies: JSON.parse(JSON.stringify(stickies)),
    texts: JSON.parse(JSON.stringify(texts)),
    strokes: JSON.parse(JSON.stringify(strokes)),
  };
}

export function getSyncItemId(item) {
  if (!isRecord(item)) return "";
  if (typeof item.id === "string" || typeof item.id === "number") {
    return String(item.id).trim();
  }
  return "";
}

export function createSyncSnapshot(canvas) {
  const clean = serializeCanvasForSync(canvas);
  const items = {};
  for (const collection of SYNC_COLLECTIONS) {
    const map = new Map();
    for (const item of clean[collection]) {
      const id = getSyncItemId(item);
      if (!id) continue;
      map.set(id, JSON.stringify(item));
    }
    items[collection] = map;
  }
  return {
    title: clean.title,
    items,
  };
}

export function computeCanvasOps(prevSnapshotOrCanvas, nextCanvas) {
  const prev =
    prevSnapshotOrCanvas &&
    typeof prevSnapshotOrCanvas === "object" &&
    prevSnapshotOrCanvas.items &&
    prevSnapshotOrCanvas.items.nodes instanceof Map
      ? prevSnapshotOrCanvas
      : createSyncSnapshot(prevSnapshotOrCanvas);

  const nextClean = serializeCanvasForSync(nextCanvas);
  const nextSnapshot = {
    title: nextClean.title,
    items: {},
  };
  const ops = [];

  if (nextClean.title !== prev.title) {
    ops.push({ op: "setTitle", title: nextClean.title });
  }

  for (const collection of SYNC_COLLECTIONS) {
    const prevMap = prev.items[collection] || new Map();
    const nextMap = new Map();

    for (const item of nextClean[collection]) {
      const id = getSyncItemId(item);
      if (!id) continue;
      const serialized = JSON.stringify(item);
      nextMap.set(id, serialized);
      if (prevMap.get(id) !== serialized) {
        ops.push({ op: "upsert", collection, item });
      }
    }

    for (const id of prevMap.keys()) {
      if (!nextMap.has(id)) {
        ops.push({ op: "delete", collection, id });
      }
    }

    nextSnapshot.items[collection] = nextMap;
  }

  return { ops, nextSnapshot };
}

export function validateCanvasOps(ops) {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new Error("Ops must be a non-empty array.");
  }
  if (ops.length > MAX_OPS_PER_BATCH) {
    throw new Error(`Too many ops in one batch (maximum ${MAX_OPS_PER_BATCH}).`);
  }

  const normalized = [];
  for (const entry of ops) {
    if (!isRecord(entry) || typeof entry.op !== "string") {
      throw new Error("Each op must be an object with an op name.");
    }

    if (entry.op === "setTitle") {
      if (typeof entry.title !== "string" || entry.title.length > 200) {
        throw new Error("Board title must be a string of at most 200 characters.");
      }
      normalized.push({ op: "setTitle", title: entry.title });
      continue;
    }

    if (entry.op === "upsert") {
      if (!COLLECTION_SET.has(entry.collection)) {
        throw new Error(`Unsupported collection: ${entry.collection}`);
      }
      if (!isRecord(entry.item)) {
        throw new Error("Upsert op item must be an object.");
      }
      const cleanItem = stripTransientNodeFields(entry.item);
      const id = getSyncItemId(cleanItem);
      if (!id || id.length > 128) {
        throw new Error("Upsert op item must include a valid id.");
      }
      normalized.push({
        op: "upsert",
        collection: entry.collection,
        item: JSON.parse(JSON.stringify(cleanItem)),
      });
      continue;
    }

    if (entry.op === "delete") {
      if (!COLLECTION_SET.has(entry.collection)) {
        throw new Error(`Unsupported collection: ${entry.collection}`);
      }
      if (typeof entry.id !== "string" || !entry.id.trim() || entry.id.length > 128) {
        throw new Error("Delete op must include a valid string id.");
      }
      normalized.push({
        op: "delete",
        collection: entry.collection,
        id: entry.id.trim(),
      });
      continue;
    }

    throw new Error(`Unsupported op type: ${entry.op}`);
  }

  return normalized;
}

export function applyCanvasOps(canvas, ops) {
  const validOps = validateCanvasOps(ops);
  const next = serializeCanvasForSync(canvas);

  for (const op of validOps) {
    if (op.op === "setTitle") {
      next.title = op.title;
      continue;
    }

    const list = next[op.collection];
    if (op.op === "upsert") {
      const targetId = getSyncItemId(op.item);
      const idx = list.findIndex((existing) => getSyncItemId(existing) === targetId);
      if (idx >= 0) {
        list[idx] = op.item;
      } else {
        if (list.length >= COLLECTION_LIMITS[op.collection]) {
          throw new Error(
            `Collection ${op.collection} exceeded maximum of ${COLLECTION_LIMITS[op.collection]} items.`,
          );
        }
        list.push(op.item);
      }
      continue;
    }

    if (op.op === "delete") {
      const idx = list.findIndex((existing) => getSyncItemId(existing) === op.id);
      if (idx >= 0) {
        list.splice(idx, 1);
      }
    }
  }

  const encoded = JSON.stringify(next);
  if (encoded.length > MAX_BOARD_BYTES) {
    throw new Error("Board canvas exceeds the 12 MB storage limit.");
  }

  return next;
}
