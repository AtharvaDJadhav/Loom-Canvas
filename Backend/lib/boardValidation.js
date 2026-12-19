const BOARD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const SHARE_ID_PATTERN = /^\d{1,20}$/;
const CANVAS_ARRAY_LIMITS = {
  nodes: 3000,
  edges: 6000,
  stickies: 3000,
  texts: 3000,
  strokes: 6000,
};

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateBoardId(id) {
  const normalized = typeof id === "string" ? id.trim() : id;
  if (typeof normalized !== "string" || !BOARD_ID_PATTERN.test(normalized)) {
    throw new Error("Board id is invalid.");
  }
  return normalized;
}

export function validateShareId(id) {
  if (typeof id !== "string" || !SHARE_ID_PATTERN.test(id)) {
    throw new Error("Share id is invalid.");
  }
  return id;
}

export function validateBoardWrite(body, { requireCanvas = false } = {}) {
  if (!isRecord(body)) throw new Error("Request body must be an object.");
  if (Object.keys(body).some((key) => !["id", "title", "canvas"].includes(key))) {
    throw new Error("Request contains unsupported board fields.");
  }

  let id;
  let title;
  if (
    body.id !== undefined &&
    body.id !== null &&
    !(typeof body.id === "string" && !body.id.trim())
  ) {
    id = validateBoardId(body.id);
  }
  if (body.title !== undefined && body.title !== null) {
    if (
      typeof body.title !== "string" ||
      body.title.trim().length > 200
    ) {
      throw new Error("Board title must be a string of at most 200 characters.");
    }
    title = body.title.trim() || undefined;
  }

  if (requireCanvas && body.canvas === undefined) {
    throw new Error("Board canvas is required.");
  }

  let canvasJson;
  if (body.canvas !== undefined) {
    if (!isRecord(body.canvas)) throw new Error("Board canvas must be an object.");
    Object.entries(CANVAS_ARRAY_LIMITS).forEach(([key, limit]) => {
      const collection = body.canvas[key];
      if (collection === undefined) return;
      if (
        !Array.isArray(collection) ||
        collection.length > limit ||
        collection.some((item) => !isRecord(item))
      ) {
        throw new Error(`Board canvas ${key} must be an array of valid items (maximum ${limit}).`);
      }
    });

    try {
      canvasJson = JSON.stringify(body.canvas);
    } catch {
      throw new Error("Board canvas must be valid JSON.");
    }
    if (Buffer.byteLength(canvasJson, "utf8") > 12 * 1024 * 1024) {
      throw new Error("Board canvas exceeds the 12 MB storage limit.");
    }
  }

  return { id, title, canvas: body.canvas, canvasJson };
}
