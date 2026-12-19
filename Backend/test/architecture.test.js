import assert from "node:assert/strict";
import test from "node:test";
import {
  applyArchitecturePatch,
  analyzeArchitecture,
  createArchitectureMarkdown,
  parseMermaidFlowchart,
} from "../../Frontend/architecture.mjs";

test("parses Mermaid declarations, edge labels, directions, and inferred tiers", () => {
  const diagram = parseMermaidFlowchart(`
    flowchart LR
      client["Web Client"] -->|HTTPS| api[API Service]
      api --> worker[Order Service]
      api -.->|events| queue[Kafka Queue]
      api --> cache[(Redis Cache)]
  `);

  const nodes = new Map(diagram.nodes.map((node) => [node.id, node]));
  assert.equal(nodes.get("client").tier, "CLIENT");
  assert.equal(nodes.get("api").tier, "SERVICE");
  assert.equal(nodes.get("queue").tier, "ASYNC");
  assert.equal(nodes.get("cache").tier, "DATA");
  assert.equal(nodes.get("cache").title, "Redis Cache");
  assert.equal(nodes.get("client").status, "Planned");
  assert.deepEqual(nodes.get("client").technologies, []);
  assert.deepEqual(nodes.get("client").links, []);
  assert.equal(nodes.get("client").singlePointOfFailure, false);
  assert.ok(nodes.get("client").x < nodes.get("api").x);
  assert.ok(nodes.get("api").x < nodes.get("queue").x);
  assert.equal(nodes.get("api").x, nodes.get("worker").x);
  assert.notEqual(nodes.get("api").y, nodes.get("worker").y);
  assert.deepEqual(diagram.edges[0], {
    id: "mermaid_e_1",
    from: "client",
    to: "api",
    label: "HTTPS",
    dashed: false,
  });
  assert.equal(diagram.edges[2].dashed, true);
  assert.equal(diagram.edges[2].label, "events");
});

test("parses graph headers and reverse-directed edges", () => {
  const diagram = parseMermaidFlowchart("graph TD; api[API] <-- client[Mobile Client]");
  assert.equal(diagram.nodes.length, 2);
  assert.equal(diagram.edges[0].from, "client");
  assert.equal(diagram.edges[0].to, "api");
});

test("places inferred tiers in fixed left-to-right columns", () => {
  const diagram = parseMermaidFlowchart(`
    flowchart LR
      partner[External Partner]
      db[Primary Database]
      queue[Message Queue]
      service[API Service]
      cdn[CDN]
      client[Web Client]
  `);
  const nodes = new Map(diagram.nodes.map((node) => [node.id, node]));
  const orderedIds = ["client", "cdn", "service", "queue", "db", "partner"];
  orderedIds.forEach((id, column) => {
    assert.equal(nodes.get(id).x, 120 + column * 280);
  });
});

test("reorders nodes within a tier to reduce crossings", () => {
  const diagram = parseMermaidFlowchart(`
    flowchart LR
      c1[Client One]
      c2[Client Two]
      s1[API One]
      s2[API Two]
      c1 --> s2
      c2 --> s1
  `);
  const nodes = new Map(diagram.nodes.map((node) => [node.id, node]));
  assert.ok(nodes.get("s2").y < nodes.get("s1").y);
});

test("rejects malformed or unsupported flowchart syntax with a useful error", () => {
  assert.throws(
    () => parseMermaidFlowchart("client --> service"),
    /start with a declaration/,
  );
  assert.throws(
    () => parseMermaidFlowchart("flowchart LR\n  client -->"),
    /expected a node identifier/,
  );
  assert.throws(
    () => parseMermaidFlowchart("flowchart LR\n  client --> service ???"),
    /unsupported or invalid connector/,
  );
});

test("reports articulation points as possible single points of failure", () => {
  const findings = analyzeArchitecture(
    [
      { id: "a", title: "API A", tier: "SERVICE" },
      { id: "b", title: "Core Router", tier: "SERVICE" },
      { id: "c", title: "API C", tier: "SERVICE" },
    ],
    [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ],
  );
  const finding = findings.find((item) =>
    item.title.includes("single point of failure"),
  );
  assert.deepEqual(finding?.nodeIds, ["b"]);
  assert.equal(finding?.severity, "high");
  assert.deepEqual(
    Object.keys(finding || {}).sort(),
    ["explanation", "nodeIds", "severity", "suggestedFix", "title"],
  );
});

test("flags direct client-to-database connections and missing safeguards", () => {
  const findings = analyzeArchitecture(
    [
      { id: "client", title: "Web Client", tier: "CLIENT" },
      { id: "db", title: "Postgres Database", tier: "DATA" },
    ],
    [{ from: "client", to: "db" }],
  );
  const titles = findings.map((item) => item.title);
  assert.ok(titles.includes("Client connects directly to data storage"));
  assert.ok(titles.includes("No authentication component is modeled"));
  assert.ok(titles.includes("No cache is modeled"));
  assert.ok(titles.includes("No queue is modeled"));
  assert.ok(titles.includes("No load balancer is modeled"));
  assert.ok(titles.includes("DATA tier has no redundancy"));
});

test("flags an external service connected directly to a data tier", () => {
  const findings = analyzeArchitecture(
    [
      { id: "partner", title: "Partner API", tier: "EXTERNAL" },
      { id: "db", title: "SQL Database", tier: "DATA" },
      { id: "auth", title: "Authentication Gateway", tier: "EDGE" },
      { id: "cache", title: "Redis Cache", tier: "DATA" },
      { id: "queue", title: "Kafka Queue", tier: "ASYNC" },
    ],
    [{ from: "partner", to: "db" }],
  );
  assert.ok(
    findings.some((item) =>
      item.title.includes("External service lacks an isolation boundary"),
    ),
  );
});

test("applies validated node and edge operations without mutating the source board", () => {
  const nodes = [
    { id: "api", title: "API", tier: "SERVICE", x: 100, y: 120 },
    { id: "db", title: "Postgres", tier: "DATA", x: 600, y: 120 },
  ];
  const edges = [{ id: "api-db", from: "api", to: "db", label: "SQL" }];
  const result = applyArchitecturePatch(nodes, edges, {
    operations: [
      { op: "removeEdge", id: "api-db" },
      {
        op: "addNode",
        node: {
          id: "redis",
          title: "Redis Cache",
          tier: "DATA",
          x: 350,
          y: 120,
          notes: "Cache hot reads",
        },
      },
      {
        op: "addEdge",
        edge: { id: "api-cache", from: "api", to: "redis", label: "Cache lookup" },
      },
      {
        op: "addEdge",
        edge: { id: "cache-db", from: "redis", to: "db", label: "Cache miss" },
      },
    ],
  });

  assert.equal(result.nodes.length, 3);
  assert.equal(result.nodes.find((node) => node.id === "redis").status, "Planned");
  assert.deepEqual(
    result.edges.map(({ from, to }) => [from, to]),
    [
      ["api", "redis"],
      ["redis", "db"],
    ],
  );
  assert.equal(nodes.length, 2);
  assert.equal(edges.length, 1);
});

test("rejects unsupported patch fields and patches that leave dangling edges", () => {
  const nodes = [{ id: "api", title: "API", tier: "SERVICE" }];
  assert.throws(
    () =>
      applyArchitecturePatch(nodes, [], {
        operations: [
          {
            op: "updateNode",
            id: "api",
            changes: { arbitraryProperty: "unsafe" },
          },
        ],
      }),
    /unsupported field/,
  );
  assert.throws(
    () =>
      applyArchitecturePatch(nodes, [], {
        operations: [
          {
            op: "addEdge",
            edge: { id: "bad-edge", from: "api", to: "missing-node" },
          },
        ],
      }),
    /refers to a node that does not exist/,
  );
});

test("generates a Markdown architecture document with notes, flows, and risks", () => {
  const markdown = createArchitectureMarkdown({
    title: "Sample Architecture",
    nodes: [
      {
        id: "api",
        title: "API Service",
        tier: "SERVICE",
        notes: "Routes requests | validates input",
      },
      { id: "db", title: "Postgres", tier: "DATA", notes: "Stores records" },
    ],
    edges: [{ from: "api", to: "db", label: "SQL" }],
  });

  assert.match(markdown, /## Overview/);
  assert.match(markdown, /### SERVICE/);
  assert.match(markdown, /Routes requests \\| validates input/);
  assert.match(markdown, /## Data flows/);
  assert.match(markdown, /API Service -> Postgres — SQL/);
  assert.match(markdown, /## Risks/);
  assert.match(markdown, /No authentication component is modeled/);
});
