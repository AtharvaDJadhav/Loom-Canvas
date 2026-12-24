import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCanvasOps,
  computeCanvasOps,
  createSyncSnapshot,
  serializeCanvasForSync,
  validateCanvasOps,
} from "../../Frontend/collabOps.mjs";
import { validateShareCreation } from "../lib/shareValidation.js";

test("strips transient previewImg fields during sync serialization", () => {
  const clean = serializeCanvasForSync({
    title: "System",
    nodes: [{ id: "n1", title: "Doc", previewImg: { fake: true } }],
    edges: [],
    stickies: [],
    texts: [],
    strokes: [],
  });
  assert.equal(Object.hasOwn(clean.nodes[0], "previewImg"), false);
});

test("computes minimal upsert, delete, and title ops", () => {
  const base = createSyncSnapshot({
    title: "V1",
    nodes: [
      { id: "a", title: "API", x: 10, y: 20 },
      { id: "b", title: "DB", x: 100, y: 20 },
    ],
    edges: [{ id: "e1", from: "a", to: "b" }],
    stickies: [],
    texts: [],
    strokes: [],
  });

  const { ops } = computeCanvasOps(base, {
    title: "V2",
    nodes: [
      { id: "a", title: "API Gateway", x: 40, y: 20 },
      { id: "c", title: "Cache", x: 200, y: 20 },
    ],
    edges: [{ id: "e1", from: "a", to: "b" }],
    stickies: [{ id: "s1", text: "Note" }],
    texts: [],
    strokes: [],
  });

  assert.ok(ops.some((op) => op.op === "setTitle" && op.title === "V2"));
  assert.ok(
    ops.some((op) => op.op === "upsert" && op.collection === "nodes" && op.item.id === "a"),
  );
  assert.ok(
    ops.some((op) => op.op === "upsert" && op.collection === "nodes" && op.item.id === "c"),
  );
  assert.ok(
    ops.some((op) => op.op === "delete" && op.collection === "nodes" && op.id === "b"),
  );
  assert.ok(
    ops.some((op) => op.op === "upsert" && op.collection === "stickies" && op.item.id === "s1"),
  );
  assert.equal(
    ops.some((op) => op.collection === "edges"),
    false,
  );
});

test("merges concurrent non-overlapping edits cleanly without overwriting", () => {
  const initial = {
    title: "Shared Board",
    nodes: [
      { id: "n1", title: "Client", x: 0, y: 0 },
      { id: "n2", title: "API", x: 250, y: 0 },
    ],
    edges: [],
    stickies: [],
    texts: [],
    strokes: [],
  };

  const userAOps = [
    { op: "upsert", collection: "nodes", item: { id: "n1", title: "Client", x: 50, y: 90 } },
  ];
  const userBOps = [
    { op: "upsert", collection: "nodes", item: { id: "n2", title: "API v2", x: 300, y: 10 } },
    { op: "upsert", collection: "stickies", item: { id: "s1", text: "Add Redis" } },
  ];

  const afterA = applyCanvasOps(initial, userAOps);
  const afterBoth = applyCanvasOps(afterA, userBOps);

  assert.deepEqual(afterBoth.nodes.find((n) => n.id === "n1"), {
    id: "n1",
    title: "Client",
    x: 50,
    y: 90,
  });
  assert.deepEqual(afterBoth.nodes.find((n) => n.id === "n2"), {
    id: "n2",
    title: "API v2",
    x: 300,
    y: 10,
  });
  assert.equal(afterBoth.stickies.length, 1);
});

test("rejects invalid op types, collections, and missing ids", () => {
  assert.throws(() => validateCanvasOps([]), /non-empty array/);
  assert.throws(() => validateCanvasOps([{ op: "wipe" }]), /Unsupported op type/);
  assert.throws(
    () => validateCanvasOps([{ op: "upsert", collection: "users", item: { id: "1" } }]),
    /Unsupported collection/,
  );
  assert.throws(
    () => validateCanvasOps([{ op: "upsert", collection: "nodes", item: { title: "No id" } }]),
    /valid id/,
  );
});

test("validates share link role defaulting to viewer and supporting editor", () => {
  assert.deepEqual(validateShareCreation({ accessType: "public" }), {
    accessType: "public",
    role: "viewer",
    emails: [],
  });
  assert.deepEqual(
    validateShareCreation({
      accessType: "private",
      role: "editor",
      emails: ["alice@example.com"],
    }),
    {
      accessType: "private",
      role: "editor",
      emails: ["alice@example.com"],
    },
  );
  assert.throws(
    () => validateShareCreation({ role: "admin" }),
    /viewer or editor/,
  );
});
