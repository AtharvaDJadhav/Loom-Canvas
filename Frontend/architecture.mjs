const TIER_ORDER = ["CLIENT", "EDGE", "SERVICE", "ASYNC", "DATA", "EXTERNAL"];
const TIER_COLORS = {
  CLIENT: "#38bdf8",
  EDGE: "#818cf8",
  SERVICE: "#3b82f6",
  ASYNC: "#f59e0b",
  DATA: "#10b981",
  EXTERNAL: "#f43f5e",
};

const NODE_ID_PATTERN = /^[A-Za-z0-9_][\w.-]*/;
const CONNECTOR_PATTERN = /^(<-->|<--|-->|---|-.->|==>|--o|--x|o-->|x-->|~~~)(?:\|([^|]*)\|)?/;

function inferTier(value) {
  const text = String(value || "").toLowerCase();
  if (/\b(database|databases|db|sql|postgres|mysql|mongodb|dynamo|storage|warehouse)\b/.test(text)) {
    return "DATA";
  }
  if (/\b(cache|redis|memcached)\b/.test(text)) return "DATA";
  if (/\b(queue|kafka|rabbitmq|broker|pub[\s-]?sub|event bus)\b/.test(text)) {
    return "ASYNC";
  }
  if (/\b(cdn|load[\s-]?balancer|gateway|waf|ingress|edge)\b/.test(text)) {
    return "EDGE";
  }
  if (/\b(client|browser|frontend|web app|mobile|user)\b/.test(text)) {
    return "CLIENT";
  }
  if (/\b(external|third.party|partner)\b/.test(text)) return "EXTERNAL";
  return "SERVICE";
}

function splitStatements(source) {
  return source
    .split(/\r?\n/)
    .flatMap((line, index) =>
      line
        .replace(/%%.*$/, "")
        .split(";")
        .map((statement) => ({
          text: statement.trim(),
          lineNumber: index + 1,
        })),
    )
    .filter((statement) => statement.text);
}

function parseNodeToken(source, offset, lineNumber) {
  while (/\s/.test(source[offset] || "")) offset += 1;
  const remaining = source.slice(offset);
  const idMatch = remaining.match(NODE_ID_PATTERN);
  if (!idMatch) {
    throw new Error(`Line ${lineNumber}: expected a node identifier.`);
  }

  const id = idMatch[0];
  let next = offset + id.length;
  while (/\s/.test(source[next] || "")) next += 1;

  const openingToClosing = { "[": "]", "(": ")", "{": "}" };
  const opening = source[next];
  if (!openingToClosing[opening]) return { id, title: id, next };

  const closers = [openingToClosing[opening]];
  let end = next + 1;
  let quote = "";
  while (end < source.length && closers.length > 0) {
    const character = source[end];
    if (quote) {
      if (character === quote && source[end - 1] !== "\\") quote = "";
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (openingToClosing[character]) {
      closers.push(openingToClosing[character]);
    } else if (character === closers[closers.length - 1]) {
      closers.pop();
    }
    end += 1;
  }
  if (closers.length !== 0 || quote) {
    throw new Error(`Line ${lineNumber}: unclosed node label for "${id}".`);
  }

  let title = source
    .slice(next + 1, end - 1)
    .trim()
    .replace(/^[\[(\s{]+/g, "")
    .replace(/[)\]}\s]+$/g, "");
  if (
    title.length >= 2 &&
    ((title.startsWith('"') && title.endsWith('"')) ||
      (title.startsWith("'") && title.endsWith("'")))
  ) {
    title = title.slice(1, -1);
  }
  return { id, title: title || id, next: end };
}

function parseConnector(source, lineNumber) {
  const remaining = source.trimStart();
  const offset = source.length - remaining.length;
  const directMatch = remaining.match(CONNECTOR_PATTERN);
  if (directMatch) {
    return {
      label: directMatch[2] || "",
      dashed: directMatch[1].includes("."),
      reverse: directMatch[1].startsWith("<"),
      next: offset + directMatch[0].length,
    };
  }

  const labeledMatch = remaining.match(
    /^(--|==|-\.)\s+(.+?)\s+(-->|==>|\.->)/,
  );
  if (labeledMatch) {
    return {
      label: labeledMatch[2].trim(),
      dashed: labeledMatch[1].includes(".") || labeledMatch[3].includes("."),
      reverse: false,
      next: offset + labeledMatch[0].length,
    };
  }

  if (!remaining) return null;
  throw new Error(`Line ${lineNumber}: unsupported or invalid connector.`);
}

function layoutNodes(nodes, edges) {
  const columns = TIER_ORDER.map(() => []);
  nodes.forEach((node) => {
    const tier = TIER_ORDER.includes(node.tier) ? node.tier : "SERVICE";
    const column = TIER_ORDER.indexOf(tier);
    columns[column].push({ ...node, tier });
  });

  const neighbors = new Map(nodes.map((node) => [String(node.id), []]));
  edges.forEach((edge) => {
    const from = String(edge.from);
    const to = String(edge.to);
    if (!neighbors.has(from) || !neighbors.has(to) || from === to) return;
    neighbors.get(from).push(to);
    neighbors.get(to).push(from);
  });

  const ranks = new Map();
  const updateRanks = () => {
    columns.forEach((column, columnIndex) => {
      column.forEach((node, rowIndex) => {
        ranks.set(String(node.id), {
          column: columnIndex,
          row: rowIndex,
          count: column.length,
        });
      });
    });
  };

  updateRanks();
  const reorderColumn = (columnIndex) => {
    const column = columns[columnIndex];
    if (column.length < 2) return;
    const currentRows = new Map(
      column.map((node, rowIndex) => [String(node.id), rowIndex]),
    );
    const score = (node) => {
      let total = 0;
      let totalWeight = 0;
      neighbors.get(String(node.id)).forEach((neighborId) => {
        const neighborRank = ranks.get(neighborId);
        if (!neighborRank || neighborRank.column === columnIndex) return;
        const neighborPosition =
          neighborRank.count < 2
            ? 0.5
            : neighborRank.row / (neighborRank.count - 1);
        const weight = 1 / Math.abs(neighborRank.column - columnIndex);
        total += neighborPosition * weight;
        totalWeight += weight;
      });
      if (totalWeight === 0) {
        return currentRows.get(String(node.id)) / Math.max(1, column.length - 1);
      }
      return total / totalWeight;
    };

    column.sort((a, b) => {
      const scoreDifference = score(a) - score(b);
      if (Math.abs(scoreDifference) > 1e-9) return scoreDifference;
      return currentRows.get(String(a.id)) - currentRows.get(String(b.id));
    });
    updateRanks();
  };

  for (let sweep = 0; sweep < 6; sweep += 1) {
    for (let column = 1; column < columns.length; column += 1) {
      reorderColumn(column);
    }
    for (let column = columns.length - 2; column >= 0; column -= 1) {
      reorderColumn(column);
    }
  }

  return columns.flatMap((column, columnIndex) =>
    column.map((node, rowIndex) => ({
      ...node,
      x: 120 + columnIndex * 280,
      y: 120 + rowIndex * 150,
    })),
  );
}

export function parseMermaidFlowchart(source) {
  if (typeof source !== "string" || !source.trim()) {
    throw new Error("Paste Mermaid flowchart code or choose an .mmd file.");
  }

  const statements = splitStatements(source);
  const header = statements.shift()?.text;
  if (!header || !/^(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)$/i.test(header)) {
    throw new Error(
      'Invalid Mermaid flowchart: start with a declaration such as "flowchart LR".',
    );
  }

  const nodesById = new Map();
  const edges = [];
  const addNode = ({ id, title }) => {
    const existing = nodesById.get(id);
    if (existing) {
      if (title !== id) {
        existing.title = title;
        existing.tier = inferTier(`${id} ${title}`);
        existing.color = TIER_COLORS[existing.tier];
      }
      return;
    }
    const tier = inferTier(`${id} ${title}`);
    nodesById.set(id, {
      id,
      title,
      subtitle: "",
      x: 0,
      y: 0,
      w: 195,
      h: 86,
      tier,
      color: TIER_COLORS[tier],
      notes: "",
      attachments: [],
      technologies: [],
      status: "Planned",
      owner: "",
      links: [],
      singlePointOfFailure: false,
    });
  };

  statements.forEach(({ text: statement, lineNumber }) => {
    if (/^(?:subgraph\b|end\b|direction\b)/i.test(statement)) return;

    let offset = 0;
    let previous = parseNodeToken(statement, offset, lineNumber);
    addNode(previous);
    offset = previous.next;
    let hadEdge = false;

    while (offset < statement.length) {
      const connector = parseConnector(statement.slice(offset), lineNumber);
      if (!connector) break;
      hadEdge = true;
      const nextNode = parseNodeToken(
        statement,
        offset + connector.next,
        lineNumber,
      );
      addNode(nextNode);
      const from = connector.reverse ? nextNode.id : previous.id;
      const to = connector.reverse ? previous.id : nextNode.id;
      edges.push({
        id: `mermaid_e_${edges.length + 1}`,
        from,
        to,
        label: connector.label,
        dashed: connector.dashed,
      });
      previous = nextNode;
      offset = nextNode.next;
    }

    if (!hadEdge && statement.slice(offset).trim()) {
      throw new Error(`Line ${lineNumber}: unexpected text after node declaration.`);
    }
  });

  return {
    nodes: layoutNodes([...nodesById.values()], edges),
    edges,
  };
}

export function analyzeArchitecture(nodes = [], edges = []) {
  if (!Array.isArray(nodes) || !Array.isArray(edges) || nodes.length === 0) {
    return [];
  }

  const findings = [];
  const nodeById = new Map(nodes.map((node) => [String(node.id), node]));
  const labelFor = (node) =>
    [node.title, node.subtitle, node.notes, node.tier, node.category]
      .filter(Boolean)
      .join(" ");
  const tierFor = (node) =>
    String(node.tier || node.category || node.type || inferTier(labelFor(node)))
      .toUpperCase();
  const addFinding = (severity, title, explanation, nodeIds, suggestedFix) => {
    findings.push({
      severity,
      title,
      explanation,
      nodeIds: [...new Set(nodeIds.map(String))],
      suggestedFix,
    });
  };

  const adjacency = new Map(nodes.map((node) => [String(node.id), new Set()]));
  edges.forEach((edge) => {
    const from = String(edge.from);
    const to = String(edge.to);
    if (!adjacency.has(from) || !adjacency.has(to) || from === to) return;
    adjacency.get(from).add(to);
    adjacency.get(to).add(from);
  });

  let visitIndex = 0;
  const discovered = new Map();
  const low = new Map();
  const articulationPoints = new Set();
  const visit = (id, parent) => {
    discovered.set(id, ++visitIndex);
    low.set(id, visitIndex);
    let childCount = 0;
    adjacency.get(id).forEach((neighbor) => {
      if (!discovered.has(neighbor)) {
        childCount += 1;
        visit(neighbor, id);
        low.set(id, Math.min(low.get(id), low.get(neighbor)));
        if (parent !== null && low.get(neighbor) >= discovered.get(id)) {
          articulationPoints.add(id);
        }
      } else if (neighbor !== parent) {
        low.set(id, Math.min(low.get(id), discovered.get(neighbor)));
      }
    });
    if (parent === null && childCount > 1) articulationPoints.add(id);
  };
  adjacency.forEach((_, id) => {
    if (!discovered.has(id)) visit(id, null);
  });

  articulationPoints.forEach((id) => {
    const node = nodeById.get(id);
    addFinding(
      "high",
      `${node.title || id} may be a single point of failure`,
      "Removing this connected component would split part of the architecture into disconnected paths.",
      [id],
      "Add a redundant instance or alternate path, then verify failover behavior.",
    );
  });

  const byTier = new Map();
  nodes.forEach((node) => {
    const tier = tierFor(node);
    if (!byTier.has(tier)) byTier.set(tier, []);
    byTier.get(tier).push(node);
  });
  ["EDGE", "SERVICE", "ASYNC", "DATA"].forEach((tier) => {
    const tierNodes = byTier.get(tier) || [];
    if (tierNodes.length === 1) {
      const [node] = tierNodes;
      addFinding(
        "medium",
        `${tier} tier has no redundancy`,
        `Only one ${tier.toLowerCase()} component is modeled, so this tier has no visible redundant peer.`,
        [node.id],
        `Add a second ${tier.toLowerCase()} component and connect it to the same upstream and downstream paths.`,
      );
    }
  });

  const allText = nodes.map(labelFor).join(" ");
  [
    ["cache", /\b(cache|redis|memcached)\b/i, "Add a cache for frequently accessed or expensive-to-compute data where appropriate."],
    ["queue", /\b(queue|kafka|rabbitmq|broker|pub[\s-]?sub|event bus)\b/i, "Add a queue or event bus to buffer asynchronous work and absorb traffic spikes."],
    ["load balancer", /\b(load[\s-]?balanc(?:er|ing)|ingress|gateway|alb|elb)\b/i, "Add a load balancer or ingress layer to distribute traffic and provide a controlled entry point."],
  ].forEach(([name, pattern, suggestedFix]) => {
    if (!pattern.test(allText)) {
      addFinding(
        "low",
        `No ${name} is modeled`,
        `The diagram does not identify a ${name}; this may be intentional for a small or low-traffic system.`,
        [],
        suggestedFix,
      );
    }
  });

  const hasAuth = nodes.some((node) =>
    /\b(auth|authentication|identity|oauth|jwt|login|iam|oidc|sso)\b/i.test(
      labelFor(node),
    ),
  );
  if (!hasAuth) {
    addFinding(
      "high",
      "No authentication component is modeled",
      "The architecture does not show an identity or authentication boundary for users or services.",
      nodes.filter((node) => tierFor(node) === "CLIENT").map((node) => node.id),
      "Add an identity provider or authentication service and show where credentials and authorization are enforced.",
    );
  }

  edges.forEach((edge) => {
    const from = nodeById.get(String(edge.from));
    const to = nodeById.get(String(edge.to));
    if (!from || !to) return;
    const fromTier = tierFor(from);
    const toTier = tierFor(to);
    if (
      (fromTier === "CLIENT" && toTier === "DATA") ||
      (fromTier === "DATA" && toTier === "CLIENT")
    ) {
      addFinding(
        "high",
        "Client connects directly to data storage",
        "A client-to-database connection bypasses the application and authorization boundary.",
        [from.id, to.id],
        "Route client requests through an authenticated service or API layer; keep database credentials server-side.",
      );
    }
  });

  const externalNodes = nodes.filter(
    (node) =>
      tierFor(node) === "EXTERNAL" ||
      /\b(external|third.party|partner)\b/i.test(labelFor(node)),
  );
  externalNodes.forEach((external) => {
    edges.forEach((edge) => {
      const from = nodeById.get(String(edge.from));
      const to = nodeById.get(String(edge.to));
      if (!from || !to) return;
      const other =
        String(from.id) === String(external.id)
          ? to
          : String(to.id) === String(external.id)
            ? from
            : null;
      if (!other || !["CLIENT", "DATA"].includes(tierFor(other))) return;
      addFinding(
        "high",
        "External service lacks an isolation boundary",
        "The external integration is directly connected to a client or data tier without a modeled service boundary.",
        [external.id, other.id],
        "Place an integration service or gateway between the external system and internal clients or data stores.",
      );
    });
  });

  return findings;
}

const PATCH_TIERS = new Set(TIER_ORDER);
const PATCH_NODE_FIELDS = new Set([
  "title",
  "tier",
  "x",
  "y",
  "subtitle",
  "notes",
  "technologies",
  "status",
  "owner",
  "links",
  "singlePointOfFailure",
]);
const PATCH_STATUSES = new Set(["Planned", "Live", "Deprecated"]);
const PATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

function patchError(message) {
  throw new Error(`Invalid architecture patch: ${message}`);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertExactKeys(value, allowed, required, label) {
  if (!isRecord(value)) patchError(`${label} must be an object.`);
  const keys = Object.keys(value);
  const unexpected = keys.find((key) => !allowed.includes(key));
  if (unexpected) patchError(`${label} contains unsupported field "${unexpected}".`);
  const missing = required.find((key) => !Object.hasOwn(value, key));
  if (missing) patchError(`${label} is missing "${missing}".`);
}

function validatePatchId(value, label) {
  if (typeof value !== "string" || !PATCH_ID_PATTERN.test(value)) {
    patchError(`${label} must be a valid string identifier.`);
  }
}

function validatePatchField(field, value) {
  if (field === "title") {
    if (typeof value !== "string" || !value.trim() || value.length > 160) {
      patchError("node title must be a non-empty string of at most 160 characters.");
    }
    return;
  }
  if (field === "tier") {
    if (!PATCH_TIERS.has(value)) patchError("node tier is not supported.");
    return;
  }
  if (field === "x" || field === "y") {
    if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 50000) {
      patchError(`node ${field} must be a finite coordinate within ±50000.`);
    }
    return;
  }
  if (field === "subtitle" || field === "notes") {
    const maxLength = field === "notes" ? 4000 : 500;
    if (typeof value !== "string" || value.length > maxLength) {
      patchError(`node ${field} must be a string of at most ${maxLength} characters.`);
    }
    return;
  }
  if (field === "technologies" || field === "links") {
    const maxItems = field === "technologies" ? 16 : 20;
    const maxLength = field === "technologies" ? 80 : 500;
    if (
      !Array.isArray(value) ||
      value.length > maxItems ||
      value.some((item) => typeof item !== "string" || item.length > maxLength)
    ) {
      patchError(`node ${field} must be an array of at most ${maxItems} short strings.`);
    }
    return;
  }
  if (field === "status") {
    if (!PATCH_STATUSES.has(value)) patchError("node status is not supported.");
    return;
  }
  if (field === "owner") {
    if (typeof value !== "string" || value.length > 120) {
      patchError("node owner must be a string of at most 120 characters.");
    }
    return;
  }
  if (field === "singlePointOfFailure" && typeof value !== "boolean") {
    patchError("singlePointOfFailure must be a boolean.");
  }
}

function validateEdgeField(field, value) {
  if (field === "from" || field === "to") {
    validatePatchId(value, `edge ${field}`);
  } else if (field === "label") {
    if (typeof value !== "string" || value.length > 200) {
      patchError("edge label must be a string of at most 200 characters.");
    }
  } else if (field === "dashed" && typeof value !== "boolean") {
    patchError("edge dashed must be a boolean.");
  }
}

function clonePatchNode(node) {
  return {
    ...node,
    technologies: Array.isArray(node.technologies) ? [...node.technologies] : node.technologies,
    links: Array.isArray(node.links) ? [...node.links] : node.links,
    attachments: Array.isArray(node.attachments) ? [...node.attachments] : node.attachments,
  };
}

export function applyArchitecturePatch(nodes, edges, patch) {
  if (!Array.isArray(nodes) || !Array.isArray(edges)) {
    patchError("the current board must contain node and edge arrays.");
  }
  if (!isRecord(patch) || Object.keys(patch).some((key) => key !== "operations")) {
    patchError('the patch must contain only an "operations" array.');
  }
  if (
    !Array.isArray(patch.operations) ||
    patch.operations.length === 0 ||
    patch.operations.length > 100
  ) {
    patchError("operations must contain between 1 and 100 changes.");
  }
  if (nodes.length > 500 || edges.length > 1000) {
    patchError("the board is too large to safely edit.");
  }
  if (nodes.some((node) => !isRecord(node))) {
    patchError("the current board contains an invalid node.");
  }
  if (edges.some((edge) => !isRecord(edge))) {
    patchError("the current board contains an invalid edge.");
  }

  const nextNodes = nodes.map(clonePatchNode);
  const nextEdges = edges.map((edge) => ({ ...edge }));
  const nodeIds = new Set();
  const edgeIds = new Set();

  nextNodes.forEach((node) => {
    validatePatchId(node.id, "existing node id");
    const id = String(node.id);
    if (nodeIds.has(id)) patchError(`the current board has duplicate node id "${id}".`);
    nodeIds.add(id);
  });
  nextEdges.forEach((edge) => {
    validatePatchId(edge.id, "existing edge id");
    const id = String(edge.id);
    if (edgeIds.has(id)) patchError(`the current board has duplicate edge id "${id}".`);
    edgeIds.add(id);
  });

  patch.operations.forEach((operation, index) => {
    if (!isRecord(operation) || typeof operation.op !== "string") {
      patchError(`operation ${index + 1} must be an object with an op.`);
    }

    if (operation.op === "addNode") {
      assertExactKeys(
        operation,
        ["op", "node"],
        ["op", "node"],
        `operation ${index + 1}`,
      );
      const source = operation.node;
      assertExactKeys(
        source,
        ["id", ...PATCH_NODE_FIELDS],
        ["id", "title", "tier", "x", "y"],
        `operation ${index + 1} node`,
      );
      validatePatchId(source.id, "new node id");
      Object.keys(source).forEach((field) => {
        if (field !== "id") validatePatchField(field, source[field]);
      });
      if (nodeIds.has(source.id)) patchError(`node id "${source.id}" already exists.`);
      nodeIds.add(source.id);
      nextNodes.push({
        id: source.id,
        title: source.title,
        subtitle: source.subtitle || "",
        notes: source.notes || "",
        x: source.x,
        y: source.y,
        w: 195,
        h: 86,
        tier: source.tier,
        color: TIER_COLORS[source.tier],
        attachments: [],
        technologies: source.technologies ? [...source.technologies] : [],
        status: source.status || "Planned",
        owner: source.owner || "",
        links: source.links ? [...source.links] : [],
        singlePointOfFailure: source.singlePointOfFailure === true,
      });
      return;
    }

    if (operation.op === "updateNode") {
      assertExactKeys(
        operation,
        ["op", "id", "changes"],
        ["op", "id", "changes"],
        `operation ${index + 1}`,
      );
      validatePatchId(operation.id, "updated node id");
      const node = nextNodes.find((item) => String(item.id) === operation.id);
      if (!node) patchError(`node "${operation.id}" does not exist.`);
      if (!isRecord(operation.changes)) {
        patchError(`operation ${index + 1} changes must be an object.`);
      }
      const changes = Object.keys(operation.changes);
      if (!changes.length) patchError(`operation ${index + 1} has no node changes.`);
      changes.forEach((field) => {
        if (!PATCH_NODE_FIELDS.has(field)) {
          patchError(`node update contains unsupported field "${field}".`);
        }
        validatePatchField(field, operation.changes[field]);
      });
      changes.forEach((field) => {
        const value = operation.changes[field];
        node[field] = Array.isArray(value) ? [...value] : value;
      });
      if (changes.includes("tier")) node.color = TIER_COLORS[node.tier];
      return;
    }

    if (operation.op === "removeNode") {
      assertExactKeys(
        operation,
        ["op", "id"],
        ["op", "id"],
        `operation ${index + 1}`,
      );
      validatePatchId(operation.id, "removed node id");
      const nodeIndex = nextNodes.findIndex((item) => String(item.id) === operation.id);
      if (nodeIndex < 0) patchError(`node "${operation.id}" does not exist.`);
      nextNodes.splice(nodeIndex, 1);
      nodeIds.delete(operation.id);
      return;
    }

    if (operation.op === "addEdge") {
      assertExactKeys(
        operation,
        ["op", "edge"],
        ["op", "edge"],
        `operation ${index + 1}`,
      );
      const source = operation.edge;
      assertExactKeys(
        source,
        ["id", "from", "to", "label", "dashed"],
        ["id", "from", "to"],
        `operation ${index + 1} edge`,
      );
      validatePatchId(source.id, "new edge id");
      validateEdgeField("from", source.from);
      validateEdgeField("to", source.to);
      if (Object.hasOwn(source, "label")) validateEdgeField("label", source.label);
      if (Object.hasOwn(source, "dashed")) validateEdgeField("dashed", source.dashed);
      if (edgeIds.has(source.id)) patchError(`edge id "${source.id}" already exists.`);
      edgeIds.add(source.id);
      nextEdges.push({
        id: source.id,
        from: source.from,
        to: source.to,
        label: source.label || "",
        dashed: source.dashed === true,
      });
      return;
    }

    if (operation.op === "updateEdge") {
      assertExactKeys(
        operation,
        ["op", "id", "changes"],
        ["op", "id", "changes"],
        `operation ${index + 1}`,
      );
      validatePatchId(operation.id, "updated edge id");
      const edge = nextEdges.find((item) => String(item.id) === operation.id);
      if (!edge) patchError(`edge "${operation.id}" does not exist.`);
      if (!isRecord(operation.changes)) {
        patchError(`operation ${index + 1} changes must be an object.`);
      }
      const changes = Object.keys(operation.changes);
      if (!changes.length) patchError(`operation ${index + 1} has no edge changes.`);
      changes.forEach((field) => {
        if (!["from", "to", "label", "dashed"].includes(field)) {
          patchError(`edge update contains unsupported field "${field}".`);
        }
        validateEdgeField(field, operation.changes[field]);
      });
      changes.forEach((field) => {
        edge[field] = operation.changes[field];
      });
      return;
    }

    if (operation.op === "removeEdge") {
      assertExactKeys(
        operation,
        ["op", "id"],
        ["op", "id"],
        `operation ${index + 1}`,
      );
      validatePatchId(operation.id, "removed edge id");
      const edgeIndex = nextEdges.findIndex((item) => String(item.id) === operation.id);
      if (edgeIndex < 0) patchError(`edge "${operation.id}" does not exist.`);
      nextEdges.splice(edgeIndex, 1);
      edgeIds.delete(operation.id);
      return;
    }

    patchError(`operation ${index + 1} uses unsupported op "${operation.op}".`);
  });

  if (nextNodes.length > 500 || nextEdges.length > 1000) {
    patchError("the resulting board is too large.");
  }
  const finalNodeIds = new Set(nextNodes.map((node) => String(node.id)));
  nextEdges.forEach((edge) => {
    if (!finalNodeIds.has(String(edge.from)) || !finalNodeIds.has(String(edge.to))) {
      patchError(`edge "${edge.id}" refers to a node that does not exist.`);
    }
  });

  return { nodes: nextNodes, edges: nextEdges };
}

function markdownText(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/([`*_{}\[\]()#+.!])/g, "\\$1")
    .replace(/[|]/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r?\n/g, "<br>")
    .trim();
}

export function createArchitectureMarkdown({
  title = "Untitled Canvas",
  nodes = [],
  edges = [],
} = {}) {
  const tiers = [...TIER_ORDER, "OTHER"];
  const nodeById = new Map(nodes.map((node) => [String(node.id), node]));
  const groupedNodes = new Map(tiers.map((tier) => [tier, []]));
  nodes.forEach((node) => {
    const tier = String(node.tier || "OTHER").toUpperCase();
    groupedNodes.get(groupedNodes.has(tier) ? tier : "OTHER").push(node);
  });
  const representedTiers = tiers.filter((tier) => groupedNodes.get(tier).length);
  const tierSummary = representedTiers.length
    ? representedTiers.join(", ")
    : "none";
  const lines = [
    `# ${markdownText(title) || "Untitled Canvas"}`,
    "",
    "## Overview",
    "",
    `This architecture contains ${nodes.length} component${nodes.length === 1 ? "" : "s"} across ${representedTiers.length} tier${representedTiers.length === 1 ? "" : "s"} (${tierSummary}) and ${edges.length} data flow${edges.length === 1 ? "" : "s"}. Component notes below are taken from the board.`,
    "",
    "## Components by tier",
    "",
  ];

  representedTiers.forEach((tier) => {
    lines.push(
      `### ${tier}`,
      "",
      "| Component | Notes | Technologies | Status | Owner |",
      "| --- | --- | --- | --- | --- |",
    );
    groupedNodes.get(tier).forEach((node) => {
      const notes = node.notes || node.subtitle || "No notes";
      const technologies = Array.isArray(node.technologies)
        ? node.technologies.join(", ")
        : "";
      lines.push(
        `| ${markdownText(node.title || node.id)} | ${markdownText(notes)} | ${markdownText(technologies || "—")} | ${markdownText(node.status || "Planned")} | ${markdownText(node.owner || "—")} |`,
      );
    });
    lines.push("");
  });

  lines.push("## Data flows", "");
  if (!edges.length) {
    lines.push("No connections are defined on the board.", "");
  } else {
    edges.forEach((edge) => {
      const from = nodeById.get(String(edge.from));
      const to = nodeById.get(String(edge.to));
      const source = from?.title || String(edge.from || "Unknown");
      const target = to?.title || String(edge.to || "Unknown");
      const label = edge.label ? ` — ${markdownText(edge.label)}` : "";
      lines.push(`- ${markdownText(source)} -> ${markdownText(target)}${label}`);
    });
    lines.push("");
  }

  lines.push("## Risks", "");
  const findings = analyzeArchitecture(nodes, edges);
  if (!findings.length) {
    lines.push("No risks were flagged by the local architecture checks.", "");
  } else {
    findings.forEach((finding) => {
      lines.push(
        `- **${markdownText(finding.severity.toUpperCase())}: ${markdownText(finding.title)}** — ${markdownText(finding.explanation)} Suggested fix: ${markdownText(finding.suggestedFix)}`,
      );
    });
    lines.push("");
  }

  return lines.join("\n");
}
