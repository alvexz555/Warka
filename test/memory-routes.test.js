import test from "node:test";
import assert from "node:assert/strict";
import { registerMemoryRoutes } from "../server/memory-routes.js";

function build({ authorized = true, store }) {
  const routes = new Map();
  const app = {};
  for (const m of ["get", "post", "patch"]) {
    app[m] = (path, ...handlers) => routes.set(`${m.toUpperCase()} ${path}`, handlers);
  }
  registerMemoryRoutes({
    app,
    requireAdmin: (_req, res, next) => authorized ? next() : res.status(401).json({ error: "Não autorizado." }),
    requireWriteProtection: (_req, _res, next) => next(),
    store
  });
  return routes;
}

async function invoke(routes, method, path, req = {}) {
  const res = { statusCode: 200, body: undefined,
    status(v) { this.statusCode = v; return this; },
    json(v) { this.body = v; return this; } };
  for (const handler of routes.get(`${method} ${path}`)) {
    let next = false;
    await handler({ query: {}, params: {}, body: {}, ...req }, res, () => { next = true; });
    if (!next) break;
  }
  return res;
}

const stubStore = {
  listContent: async () => [], listPublications: async () => [], listTasks: async () => [],
  listOperations: async () => [], listResults: async () => [],
  getAutonomy: async () => ({ mode: "pause_all", envLock: false, effective: "pause_all" }),
  setAutonomyMode: async mode => ({ mode }),
  verifyLogChain: async () => ({ ok: true, events: 0 }),
  logEvent: async () => {}
};

test("todas as rotas de memória exigem admin", async () => {
  const routes = build({ authorized: false, store: stubStore });
  for (const [method, path] of [["GET", "/api/memory/content"], ["POST", "/api/memory/seed"],
      ["GET", "/api/memory/flags/autonomy_mode"], ["POST", "/api/memory/tasks/claim"]]) {
    assert.equal((await invoke(routes, method, path)).statusCode, 401, `${method} ${path}`);
  }
});

test("leitura de autonomia mostra estado efetivo", async () => {
  const routes = build({ store: stubStore });
  const res = await invoke(routes, "GET", "/api/memory/flags/autonomy_mode");
  assert.equal(res.body.effective, "pause_all");
});

test("seed sem confirmed é dry-run", async () => {
  const routes = build({ store: stubStore });
  const res = await invoke(routes, "POST", "/api/memory/seed", { body: { items: [] } });
  assert.equal(res.body.dryRun, true);
});
