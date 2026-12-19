import assert from "node:assert/strict";
import test from "node:test";
import {
  validateBoardId,
  validateBoardWrite,
  validateShareId,
} from "../lib/boardValidation.js";

test("validates cloud board ids and writes", () => {
  assert.equal(validateBoardId("board_123"), "board_123");
  assert.equal(validateShareId("12345"), "12345");
  const result = validateBoardWrite(
    {
      id: "board_123",
      title: "Architecture",
      canvas: { nodes: [{ id: "api" }], edges: [] },
    },
    { requireCanvas: true },
  );
  assert.equal(result.id, "board_123");
  assert.equal(result.title, "Architecture");
  assert.equal(result.canvasJson, '{"nodes":[{"id":"api"}],"edges":[]}');
});

test("keeps optional ids, titles, and canvases compatible with board creation defaults", () => {
  const result = validateBoardWrite({ id: "  ", title: "  " });
  assert.equal(result.id, undefined);
  assert.equal(result.title, undefined);
  assert.equal(result.canvasJson, undefined);
});

test("rejects malformed or oversized cloud board writes", () => {
  assert.throws(() => validateBoardId("../private"), /Board id is invalid/);
  assert.throws(() => validateShareId("not-a-number"), /Share id is invalid/);
  assert.throws(
    () =>
      validateBoardWrite({
        title: "a".repeat(201),
        canvas: { nodes: [], edges: [] },
      }),
    /Board title/,
  );
  assert.throws(
    () => validateBoardWrite({ canvas: { nodes: "not-an-array" } }),
    /canvas nodes/,
  );
  assert.throws(() => validateBoardWrite({}, { requireCanvas: true }), /canvas is required/);
});
