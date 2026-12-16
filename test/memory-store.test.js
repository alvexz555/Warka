import test from "node:test";
import assert from "node:assert/strict";
import {
  MemoryStore, SCHEMA_SQL, canonicalize, entryHash, backoffMs,
  qualityWouldDowngrade, authorizeAutonomy, PUBLICATION_TRANSITIONS
} from "../server/memory-store.js";

// Pool fake: registra SQL e devolve linhas programadas por padrão de query.
function fakePool(handlers = []) {
  const queries = [];
  const client = {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      for (const [pattern, rows] of handlers) {
        if (sql.includes(pattern)) return { rows: typeof rows === "function" ? rows(sql, params) : rows };
      }
      return { rows: [] };
    },
    release() {}
  };
  return { queries, query: client.query, connect: async () => client };
}

test("schema cria as seis tabelas, trigger append-only e flag inicial pause_all", () => {
  for (const t of ["content_items","publications","tasks","operations_log","publication_results","system_flags"]) {
    assert.match(SCHEMA_SQL, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}`));
  }
  assert.match(SCHEMA_SQL, /BEFORE UPDATE OR DELETE ON operations_log/);
  assert.match(SCHEMA_SQL, /'autonomy_mode','pause_all'/);
  assert.match(SCHEMA_SQL, /UNIQUE \(source, external_id\)/);
  assert.match(SCHEMA_SQL, /UNIQUE \(publication_id, window_label, source\)/);
});

test("serialização canônica ignora ordem de chaves; hash encadeia", () => {
  assert.equal(canonicalize({ b: 1, a: { d: 2, c: 3 } }), canonicalize({ a: { c: 3, d: 2 }, b: 1 }));
  const ev = { actor: "warka", action: "x", status: "ok", created_at: "2026-12-15T00:00:00.000Z" };
  assert.notEqual(entryHash(null, ev), entryHash("abc", ev));
  assert.equal(entryHash(null, ev), entryHash(null, { ...ev }));
});

test("logEvent usa advisory lock e encadeia prev_hash", async () => {
  const pool = fakePool([
    ["SELECT entry_hash", [{ entry_hash: "prev123" }]],
    ["INSERT INTO operations_log", (sql, p) => [{ id: 2, prev_hash: p[9], entry_hash: p[10] }]]
  ]);
  const store = new MemoryStore(pool, { env: {} });
  const row = await store.logEvent({ actor: "warka", action: "a", status: "ok" });
  assert.ok(pool.queries.some(q => q.sql.includes("pg_advisory_xact_lock")));
  assert.equal(row.prev_hash, "prev123");
  assert.match(row.entry_hash, /^[0-9a-f]{64}$/);
});

test("verifyLogChain detecta adulteração", async () => {
  const ev = { actor: "warka", action: "a", status: "ok", detail: {},
               created_at: "2026-12-15T00:00:00.000Z" };
  const good = { ...ev, id: 1, prev_hash: null, entry_hash: entryHash(null, ev) };
  const pool = fakePool([["FROM operations_log ORDER BY id ASC", [good]]]);
  assert.equal((await new MemoryStore(pool, { env: {} }).verifyLogChain()).ok, true);
  const bad = { ...good, detail: { adulterado: true } };
  const pool2 = fakePool([["FROM operations_log ORDER BY id ASC", [bad]]]);
  assert.equal((await new MemoryStore(pool2, { env: {} }).verifyLogChain()).ok, false);
});

test("kill-switch: três modos, trava de ambiente e falha fechada", async () => {
  assert.equal(authorizeAutonomy({ env: {}, mode: "on", phase: "external" }).allowed, true);
  assert.equal(authorizeAutonomy({ env: {}, mode: "pause_new", phase: "claim" }).allowed, false);
  assert.equal(authorizeAutonomy({ env: {}, mode: "pause_new", phase: "reconcile" }).allowed, true);
  assert.equal(authorizeAutonomy({ env: {}, mode: "pause_all", phase: "finish" }).allowed, false);
  assert.equal(authorizeAutonomy({ env: { WARKA_AUTONOMY: "off" }, mode: "on", phase: "external" }).allowed, false);
  const broken = { query: async () => { throw new Error("db down"); }, connect: async () => { throw new Error("db down"); } };
  const store = new MemoryStore(broken, { env: {} });
  await assert.rejects(() => store.assertAutonomy("external"), /falha fechada/);
  assert.equal((await store.getAutonomy()).effective, "pause_all");
});

test("claim usa FOR UPDATE SKIP LOCKED e incrementa attempts", async () => {
  const pool = fakePool([
    ["FROM system_flags", [{ value: "on" }]],
    ["UPDATE tasks SET status='running'", [{ id: "t1", attempts: 1, lease_token: "tok" }]]
  ]);
  const store = new MemoryStore(pool, { env: {} });
  const task = await store.claimTask("worker-1");
  assert.equal(task.id, "t1");
  const sql = pool.queries.map(q => q.sql).join("\n");
  assert.match(sql, /FOR UPDATE SKIP LOCKED/);
  assert.match(sql, /attempts=attempts\+1/);
});

test("claim bloqueado em pause_new", async () => {
  const pool = fakePool([["FROM system_flags", [{ value: "pause_new" }]]]);
  await assert.rejects(() => new MemoryStore(pool, { env: {} }).claimTask("w"), /bloqueada/);
});

test("lease inválido/expirado retorna conflito 409", async () => {
  const pool = fakePool([["SELECT * FROM tasks WHERE id=$1",
    [{ id: "t1", status: "running", lease_token: "outro", lease_until: new Date(Date.now() + 60000) }]]]);
  const store = new MemoryStore(pool, { env: {} });
  await assert.rejects(() => store.completeTask("t1", "errado"),
    e => e.status === 409);
});

test("backoff progressivo limitado", () => {
  assert.equal(backoffMs(1), 30_000);
  assert.equal(backoffMs(2), 60_000);
  assert.equal(backoffMs(20), 30 * 60_000);
});

test("transições de publicação: published nunca volta a planned sem correção", () => {
  assert.ok(!PUBLICATION_TRANSITIONS.published.includes("planned"));
  assert.ok(PUBLICATION_TRANSITIONS.uncertain.includes("scheduled"));
});

test("data_quality nunca rebaixa", () => {
  assert.equal(qualityWouldDowngrade("confirmed_api", "manual"), true);
  assert.equal(qualityWouldDowngrade("manual", "confirmed_api"), false);
});

test("operação externa: 429 vira blocked, timeout vira uncertain + reconciliação", async () => {
  const mk = () => {
    const pool = fakePool([
      ["FROM system_flags", [{ value: "on" }]],
      ["INSERT INTO operations_log", [{ id: 1 }]],
      ["SELECT entry_hash", []],
      ["SELECT * FROM publications", [{ id: "p1", state: "scheduled" }]],
      ["UPDATE publications SET state", [{ id: "p1", state: "uncertain" }]],
      ["INSERT INTO tasks", [{ id: "t9" }]]
    ]);
    return new MemoryStore(pool, { env: {} });
  };
  const blocked = await mk().runExternalOperation({ publicationId: "p1",
    execute: async () => { const e = new Error("rate"); e.status = 429; throw e; } });
  assert.equal(blocked.outcome, "blocked");
  const uncertain = await mk().runExternalOperation({ publicationId: "p1",
    execute: async () => { const e = new Error("timeout"); e.name = "TimeoutError"; throw e; } });
  assert.equal(uncertain.outcome, "uncertain");
  const ok = await mk().runExternalOperation({ publicationId: "p1",
    execute: async () => ({ external_id: "ext1" }) });
  assert.equal(ok.outcome, "ok");
});

test("createTask exige idempotency_key e é idempotente", async () => {
  const pool = fakePool([["INSERT INTO tasks", []], ["SELECT * FROM tasks WHERE idempotency_key", [{ id: "t1" }]]]);
  const store = new MemoryStore(pool, { env: {} });
  await assert.rejects(() => store.createTask({ kind: "x" }), /idempotency_key/);
  const r = await store.createTask({ kind: "x", idempotency_key: "k1" });
  assert.equal(r.created, false);
  assert.equal(r.row.id, "t1");
});
