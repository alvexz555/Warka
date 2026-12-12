import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const workflowPath = join(
  here,
  "..",
  "docs",
  "n8n",
  "warka-metricool-buffer-fallback.workflow.json"
);
const raw = readFileSync(workflowPath, "utf8");
const workflow = JSON.parse(raw);

const nodes = workflow.nodes ?? [];
const byName = new Map(nodes.map((node) => [node.name, node]));

// Directed edges from the n8n connections map: name -> [target names].
function edges() {
  const map = new Map(nodes.map((node) => [node.name, []]));
  for (const [source, outputs] of Object.entries(workflow.connections ?? {})) {
    for (const branch of outputs.main ?? []) {
      for (const target of branch ?? []) {
        map.get(source)?.push(target.node);
      }
    }
  }
  return map;
}

function reachableFrom(start, graph) {
  const seen = new Set();
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    queue.push(...(graph.get(current) ?? []));
  }
  return seen;
}

// Every path from `start` to `goal`, as arrays of node names (graph is small).
function allPaths(start, goal, graph, path = [start], found = []) {
  if (start === goal) {
    found.push([...path]);
    return found;
  }
  for (const next of graph.get(start) ?? []) {
    if (path.includes(next)) continue;
    path.push(next);
    allPaths(next, goal, graph, path, found);
    path.pop();
  }
  return found;
}

function nodeByType(type) {
  return nodes.filter((node) => node.type === type);
}

function httpNodes() {
  return nodeByType("n8n-nodes-base.httpRequest");
}

function bodyOf(node) {
  return String(node.parameters?.jsonBody ?? "");
}

const dryRunNode = httpNodes().find((node) => bodyOf(node).includes("'dry-run'"));
const executeNode = httpNodes().find((node) => bodyOf(node).includes("'execute'"));
const healthNode = httpNodes().find((node) =>
  String(node.parameters?.url ?? "").includes("/api/health")
);
const waitNode = nodeByType("n8n-nodes-base.wait")[0];

test("workflow JSON parses and is inactive by default", () => {
  assert.equal(typeof workflow.name, "string");
  assert.ok(nodes.length >= 10);
  assert.equal(workflow.active, false, "must be imported inactive");
  assert.equal(workflow.settings?.timezone, "America/Sao_Paulo");
  for (const node of nodes) {
    assert.ok(node.id, `node ${node.name} needs an id`);
    assert.ok(node.type, `node ${node.name} needs a type`);
    assert.ok(Array.isArray(node.position), `node ${node.name} needs a position`);
  }
  const names = nodes.map((node) => node.name);
  assert.equal(new Set(names).size, names.length, "node names must be unique");
});

test("essential nodes are present by type and name", () => {
  assert.equal(nodeByType("n8n-nodes-base.scheduleTrigger").length, 1);
  assert.ok(nodeByType("n8n-nodes-base.code").length >= 3);
  assert.ok(nodeByType("n8n-nodes-base.if").length >= 3);
  assert.equal(nodeByType("n8n-nodes-base.wait").length, 1);
  assert.equal(httpNodes().length, 3, "health + dry-run + execute");
  for (const name of [
    "Config",
    "Health check",
    "Health ok?",
    "Dry-run (plano, sem escrever)",
    "Resumir dry-run",
    "Precisa de ação?",
    "Aprovação humana (Wait)",
    "Aprovado?",
    "Execute (só após aprovação)",
    "Registrar resultado final",
    "Registrar sem bloqueio",
  ]) {
    assert.ok(byName.has(name), `missing node: ${name}`);
  }
  assert.ok(healthNode, "health HTTP node");
  assert.ok(dryRunNode, "dry-run HTTP node");
  assert.ok(executeNode, "execute HTTP node");
  assert.ok(waitNode, "approval Wait node");
});

test("config uses placeholders and no real secret appears anywhere", () => {
  const configCode = String(byName.get("Config").parameters.jsCode);
  assert.match(configCode, /WARKA_BASE_URL/);
  assert.match(configCode, /BLOG_ID/);
  assert.match(configCode, /TIMEZONE = 'America\/Sao_Paulo'/);
  assert.match(configCode, /SEU-WARKA|SUBSTITUA/, "placeholders, not real values");
  // No Bearer followed by anything that looks like a real token.
  assert.doesNotMatch(raw, /Bearer\s+[A-Za-z0-9][A-Za-z0-9._\-+/=]{11,}/);
  assert.doesNotMatch(raw, /WARKA_ADMIN_TOKEN\s*[:=]\s*['"][^'"]+['"]/);
  // Transfer nodes authenticate via a named Header Auth credential placeholder.
  for (const node of [dryRunNode, executeNode]) {
    assert.equal(node.parameters.authentication, "genericCredentialType");
    assert.equal(node.parameters.genericAuthType, "httpHeaderAuth");
    assert.equal(node.credentials?.httpHeaderAuth?.id, null);
    assert.match(node.credentials?.httpHeaderAuth?.name ?? "", /Header Auth/);
    assert.match(String(node.parameters.url), /\/api\/transfer\/metricool-buffer/);
    assert.equal(node.parameters.method, "POST");
  }
});

test("dry-run never confirms; only execute sends confirmed: true", () => {
  assert.match(bodyOf(dryRunNode), /mode: 'dry-run'/);
  assert.match(bodyOf(dryRunNode), /confirmed: false/);
  assert.match(bodyOf(executeNode), /mode: 'execute'/);
  assert.match(bodyOf(executeNode), /confirmed: true/);
  const confirmedTrue = httpNodes().filter((node) =>
    /confirmed: true/.test(bodyOf(node))
  );
  assert.deepEqual(confirmedTrue.map((node) => node.name), [executeNode.name]);
  // force is never hardcoded on in the workflow.
  assert.doesNotMatch(raw, /force: true/);
});

test("execute is reachable only through human approval, after dry-run", () => {
  const graph = edges();
  const trigger = nodeByType("n8n-nodes-base.scheduleTrigger")[0].name;
  const paths = allPaths(trigger, executeNode.name, graph);
  assert.ok(paths.length > 0, "execute must be reachable from the trigger");
  for (const path of paths) {
    const waitAt = path.indexOf(waitNode.name);
    const dryRunAt = path.indexOf(dryRunNode.name);
    const healthAt = path.indexOf(healthNode.name);
    const approvedAt = path.indexOf("Aprovado?");
    assert.ok(healthAt !== -1, `health before execute: ${path.join(" -> ")}`);
    assert.ok(dryRunAt !== -1, `dry-run before execute: ${path.join(" -> ")}`);
    assert.ok(waitAt !== -1, `approval Wait before execute: ${path.join(" -> ")}`);
    assert.ok(approvedAt !== -1, `Aprovado? before execute: ${path.join(" -> ")}`);
    assert.ok(healthAt < dryRunAt, "health runs before dry-run");
    assert.ok(dryRunAt < waitAt, "dry-run runs before approval");
    assert.ok(waitAt < approvedAt, "approval check after the Wait");
    assert.ok(approvedAt < path.length - 1, "approval check before execute");
  }
  // The Wait resumes via webhook (human action), never on a timer.
  assert.equal(waitNode.parameters.resume, "webhook");
});

test("no-action and cancellation branches never reach execute", () => {
  const graph = edges();
  for (const terminal of [
    "Registrar sem bloqueio",
    "Registrar cancelamento",
    "Erro: health",
    "Erro: dry-run",
  ]) {
    assert.ok(byName.has(terminal), `missing node: ${terminal}`);
    assert.ok(
      !reachableFrom(terminal, graph).has(executeNode.name),
      `${terminal} must not lead to execute`
    );
  }
  // "Precisa de ação?" false branch ends in the no-block record.
  const needsAction = workflow.connections["Precisa de ação?"].main;
  assert.equal(needsAction[0][0].node, waitNode.name);
  assert.equal(needsAction[1][0].node, "Registrar sem bloqueio");
});

test("execute has no automatic retry and errors are routed", () => {
  assert.equal(executeNode.retryOnFail, false);
  assert.equal(executeNode.onError, "continueErrorOutput");
  const executeOutputs = workflow.connections[executeNode.name].main;
  assert.equal(executeOutputs[0][0].node, "Registrar resultado final");
  assert.equal(executeOutputs[1][0].node, "Erro: execute (sem retry)");
  for (const node of [healthNode, dryRunNode]) {
    assert.equal(node.onError, "continueErrorOutput", `${node.name} error output`);
    assert.equal(node.retryOnFail, false, `${node.name} no retry`);
    assert.equal(workflow.connections[node.name].main.length, 2);
  }
});
