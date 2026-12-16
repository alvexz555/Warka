// Warka Etapa 3 — memória operacional (content_items, publications, tasks,
// operations_log append-only, publication_results, system_flags).
// Registra/organiza/protege: NÃO publica nem agenda (autonomia é Etapa 4).
import { createHash, randomUUID } from "node:crypto";

export const DATA_QUALITY_RANK = { incomplete: 0, manual: 1, confirmed_api: 2 };
export const AUTONOMY_MODES = ["on", "pause_new", "pause_all"];
export const PUBLICATION_TRANSITIONS = {
  planned: ["scheduled", "published", "error", "cancelled", "uncertain"],
  scheduled: ["published", "error", "cancelled", "uncertain"],
  published: ["error"], // nunca volta silencioso para planned/scheduled
  error: ["planned", "cancelled"],
  cancelled: [],
  uncertain: ["planned", "scheduled", "published", "error", "cancelled"]
};

export class MemoryConflictError extends Error {
  constructor(message) { super(message); this.name = "MemoryConflictError"; this.status = 409; }
}
export class MemoryValidationError extends Error {
  constructor(message) { super(message); this.name = "MemoryValidationError"; this.status = 400; }
}
export class AutonomyBlockedError extends Error {
  constructor(message) { super(message); this.name = "AutonomyBlockedError"; this.status = 403; }
}

// Serialização canônica v1: chaves ordenadas recursivamente, sem campos mutáveis.
export function canonicalize(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalize(value[k])).join(",") + "}";
}

export function entryHash(prevHash, event) {
  const payload = canonicalize({
    v: 1,
    actor: event.actor, action: event.action, status: event.status,
    content_item_id: event.content_item_id ?? null,
    publication_id: event.publication_id ?? null,
    task_id: event.task_id ?? null,
    operation_id: event.operation_id ?? null,
    worker_id: event.worker_id ?? null,
    detail: event.detail ?? {},
    created_at: event.created_at
  });
  return createHash("sha256").update((prevHash || "GENESIS") + "|" + payload, "utf8").digest("hex");
}

export function backoffMs(attempts) {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
}

export function qualityWouldDowngrade(current, next) {
  return (DATA_QUALITY_RANK[next] ?? -1) < (DATA_QUALITY_RANK[current] ?? -1);
}

// Autorização central: trava de ambiente acima do banco; falha fechada.
export function authorizeAutonomy({ env = process.env, mode, phase }) {
  if (env.WARKA_AUTONOMY === "off") return { allowed: false, reason: "env_lock" };
  if (!AUTONOMY_MODES.includes(mode)) return { allowed: false, reason: "unknown_mode" };
  if (mode === "on") return { allowed: true, reason: "on" };
  if (mode === "pause_new") {
    // concluir/reconciliar o já iniciado é permitido; criar/claim/chamar novo, não
    return phase === "finish" || phase === "reconcile"
      ? { allowed: true, reason: "pause_new_finish" }
      : { allowed: false, reason: "pause_new" };
  }
  return { allowed: false, reason: "pause_all" };
}

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS content_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL,
  external_id TEXT,
  content_hash TEXT,
  title TEXT,
  base_caption TEXT,
  media_kind TEXT,
  format TEXT,
  state TEXT NOT NULL DEFAULT 'available' CHECK (state IN ('available','used','archived','error')),
  data_quality TEXT NOT NULL DEFAULT 'incomplete' CHECK (data_quality IN ('confirmed_api','manual','incomplete')),
  verified_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, external_id)
);
CREATE INDEX IF NOT EXISTS content_items_hash_idx ON content_items (content_hash);
CREATE INDEX IF NOT EXISTS content_items_state_format_idx ON content_items (state, format);
CREATE TABLE IF NOT EXISTS publications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content_item_id UUID NOT NULL REFERENCES content_items(id),
  platform TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  caption TEXT,
  state TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned','scheduled','published','error','cancelled','uncertain')),
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  permalink TEXT,
  data_quality TEXT NOT NULL DEFAULT 'incomplete' CHECK (data_quality IN ('confirmed_api','manual','incomplete')),
  verified_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, external_id)
);
CREATE INDEX IF NOT EXISTS publications_content_idx ON publications (content_item_id);
CREATE INDEX IF NOT EXISTS publications_platform_state_idx ON publications (platform, state);
CREATE INDEX IF NOT EXISTS publications_scheduled_idx ON publications (scheduled_at);
CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','waiting_approval','done','failed','cancelled')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  content_item_id UUID REFERENCES content_items(id),
  publication_id UUID REFERENCES publications(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  run_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  worker_id TEXT,
  lease_token TEXT,
  lease_until TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS tasks_claim_idx ON tasks (status, run_after);
CREATE TABLE IF NOT EXISTS operations_log (
  id BIGSERIAL PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('intended','ok','error','blocked','dry_run','uncertain','correction')),
  content_item_id UUID,
  publication_id UUID,
  task_id UUID,
  operation_id TEXT,
  worker_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT,
  entry_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS operations_log_action_idx ON operations_log (action, status);
CREATE OR REPLACE FUNCTION warka_operations_log_append_only() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'operations_log is append-only'; END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS operations_log_no_update ON operations_log;
CREATE TRIGGER operations_log_no_update BEFORE UPDATE OR DELETE ON operations_log
  FOR EACH ROW EXECUTE FUNCTION warka_operations_log_append_only();
CREATE TABLE IF NOT EXISTS publication_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  publication_id UUID NOT NULL REFERENCES publications(id),
  window_label TEXT NOT NULL,
  source TEXT NOT NULL,
  external_id TEXT,
  views BIGINT, reach BIGINT, likes BIGINT, comments BIGINT, shares BIGINT,
  saves BIGINT, follows BIGINT, skip_rate DOUBLE PRECISION,
  avg_watch_s DOUBLE PRECISION, non_follower_pct DOUBLE PRECISION,
  raw JSONB NOT NULL DEFAULT '{}'::jsonb,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  collected_by TEXT,
  UNIQUE (publication_id, window_label, source)
);
CREATE TABLE IF NOT EXISTS system_flags (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO system_flags (key, value, updated_by) VALUES ('autonomy_mode','pause_all','system')
  ON CONFLICT (key) DO NOTHING;
`;

const LOG_LOCK_KEY = 727272;

export class MemoryStore {
  constructor(pool, { env = process.env } = {}) {
    if (!pool) throw new Error("MemoryStore exige um pool PostgreSQL.");
    this.pool = pool;
    this.env = env;
  }

  static async create({ connectionString, env = process.env } = {}) {
    if (!connectionString) throw new Error("DATABASE_URL não configurado.");
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString, max: 3, idleTimeoutMillis: 30_000 });
    const store = new MemoryStore(pool, { env });
    await store.ensureSchema();
    return store;
  }

  async ensureSchema() { await this.pool.query(SCHEMA_SQL); }

  async tx(fn) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  // Append-only: só INSERT, serializado por advisory lock p/ cadeia de hashes.
  async logEvent(event, client = null) {
    const run = async c => {
      await c.query("SELECT pg_advisory_xact_lock($1)", [LOG_LOCK_KEY]);
      const last = await c.query("SELECT entry_hash FROM operations_log ORDER BY id DESC LIMIT 1");
      const prev = last.rows[0]?.entry_hash || null;
      const created = event.created_at || new Date().toISOString();
      const full = { ...event, detail: event.detail || {}, created_at: created };
      const hash = entryHash(prev, full);
      const r = await c.query(
        `INSERT INTO operations_log (actor,action,status,content_item_id,publication_id,task_id,operation_id,worker_id,detail,prev_hash,entry_hash,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [full.actor, full.action, full.status, full.content_item_id || null, full.publication_id || null,
         full.task_id || null, full.operation_id || null, full.worker_id || null,
         JSON.stringify(full.detail), prev, hash, created]);
      return r.rows[0];
    };
    return client ? run(client) : this.tx(run);
  }

  async verifyLogChain() {
    const r = await this.pool.query("SELECT * FROM operations_log ORDER BY id ASC");
    let prev = null;
    for (const row of r.rows) {
      if ((row.prev_hash || null) !== prev) return { ok: false, at: row.id, reason: "prev_hash_mismatch" };
      const created = row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at;
      const hash = entryHash(prev, { ...row, created_at: created });
      if (hash !== row.entry_hash) return { ok: false, at: row.id, reason: "entry_hash_mismatch" };
      prev = row.entry_hash;
    }
    return { ok: true, events: r.rows.length, head: prev };
  }

  async getAutonomy() {
    let mode = null, dbError = false;
    try {
      const r = await this.pool.query("SELECT value FROM system_flags WHERE key='autonomy_mode'");
      mode = r.rows[0]?.value || null;
    } catch { dbError = true; }
    const envLock = this.env.WARKA_AUTONOMY === "off";
    return { mode, envLock, dbError,
             effective: envLock || dbError || !mode ? "pause_all" : mode };
  }

  async assertAutonomy(phase) {
    const { mode, dbError } = await this.getAutonomy();
    if (dbError) throw new AutonomyBlockedError("Banco indisponível: autonomia bloqueada (falha fechada).");
    const verdict = authorizeAutonomy({ env: this.env, mode, phase });
    if (!verdict.allowed) throw new AutonomyBlockedError("Autonomia bloqueada: " + verdict.reason);
    return verdict;
  }

  async setAutonomyMode(mode, { actor, reason }) {
    if (!AUTONOMY_MODES.includes(mode)) throw new MemoryValidationError("autonomy_mode inválido.");
    if (!reason?.trim()) throw new MemoryValidationError("Motivo obrigatório.");
    return this.tx(async c => {
      await c.query(
        `INSERT INTO system_flags (key,value,updated_by,updated_at) VALUES ('autonomy_mode',$1,$2,NOW())
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
        [mode, actor]);
      await this.logEvent({ actor, action: "autonomy_mode.change", status: "ok",
                            detail: { mode, reason } }, c);
      return { mode };
    });
  }

  async createContent(input) {
    const r = await this.pool.query(
      `INSERT INTO content_items (source,external_id,content_hash,title,base_caption,media_kind,format,state,data_quality,verified_at,metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (source, external_id) DO NOTHING RETURNING *`,
      [input.source, input.external_id || null, input.content_hash || null, input.title || null,
       input.base_caption || null, input.media_kind || null, input.format || null,
       input.state || "available", input.data_quality || "incomplete",
       input.data_quality === "confirmed_api" ? (input.verified_at || new Date().toISOString()) : (input.verified_at || null),
       JSON.stringify(input.metadata || {})]);
    if (r.rows[0]) return { row: r.rows[0], created: true };
    const existing = await this.pool.query(
      "SELECT * FROM content_items WHERE source=$1 AND external_id=$2",
      [input.source, input.external_id]);
    return { row: existing.rows[0], created: false };
  }

  async listContent({ state, format, data_quality, limit = 50 } = {}) {
    const where = [], params = [];
    for (const [col, val] of [["state", state], ["format", format], ["data_quality", data_quality]]) {
      if (val) { params.push(val); where.push(`${col}=$${params.length}`); }
    }
    params.push(Math.min(Number(limit) || 50, 200));
    const r = await this.pool.query(
      `SELECT * FROM content_items ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY created_at DESC LIMIT $${params.length}`, params);
    return r.rows;
  }

  async createPublication(input) {
    if (!input.content_item_id) throw new MemoryValidationError("content_item_id obrigatório.");
    const dup = await this.pool.query(
      "SELECT id FROM publications WHERE content_item_id=$1 AND platform=$2 AND state NOT IN ('cancelled','error')",
      [input.content_item_id, input.platform]);
    if (dup.rows.length && !input.confirm_duplicate) {
      throw new MemoryConflictError("Conteúdo já tem publicação nesta plataforma; confirme a reutilização.");
    }
    const r = await this.pool.query(
      `INSERT INTO publications (content_item_id,platform,provider,external_id,idempotency_key,caption,state,scheduled_at,published_at,permalink,data_quality,verified_at,metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      [input.content_item_id, input.platform, input.provider, input.external_id || null,
       input.idempotency_key || randomUUID(), input.caption || null, input.state || "planned",
       input.scheduled_at || null, input.published_at || null, input.permalink || null,
       input.data_quality || "incomplete",
       input.data_quality === "confirmed_api" ? (input.verified_at || new Date().toISOString()) : (input.verified_at || null),
       JSON.stringify(input.metadata || {})]);
    if (r.rows[0]) return { row: r.rows[0], created: true };
    const existing = await this.pool.query(
      "SELECT * FROM publications WHERE idempotency_key=$1", [input.idempotency_key]);
    return { row: existing.rows[0], created: false };
  }

  async transitionPublication(id, nextState, { actor = "system", correction = false } = {}) {
    return this.tx(async c => {
      const r = await c.query("SELECT * FROM publications WHERE id=$1 FOR UPDATE", [id]);
      const pub = r.rows[0];
      if (!pub) throw new MemoryValidationError("Publicação não encontrada.");
      const allowed = PUBLICATION_TRANSITIONS[pub.state] || [];
      if (!allowed.includes(nextState) && !correction) {
        throw new MemoryConflictError(`Transição ${pub.state} → ${nextState} não permitida.`);
      }
      const u = await c.query(
        "UPDATE publications SET state=$2, updated_at=NOW() WHERE id=$1 RETURNING *", [id, nextState]);
      await this.logEvent({ actor, action: "publication.transition",
        status: correction ? "correction" : "ok", publication_id: id,
        detail: { from: pub.state, to: nextState } }, c);
      return u.rows[0];
    });
  }

  async listPublications({ platform, state, limit = 50 } = {}) {
    const where = [], params = [];
    for (const [col, val] of [["platform", platform], ["state", state]]) {
      if (val) { params.push(val); where.push(`${col}=$${params.length}`); }
    }
    params.push(Math.min(Number(limit) || 50, 200));
    const r = await this.pool.query(
      `SELECT * FROM publications ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY created_at DESC LIMIT $${params.length}`, params);
    return r.rows;
  }

  async createTask(input, { actor = "system", autonomous = false } = {}) {
    if (autonomous) await this.assertAutonomy("create");
    if (!input.idempotency_key) throw new MemoryValidationError("idempotency_key obrigatória.");
    const r = await this.pool.query(
      `INSERT INTO tasks (kind,payload,content_item_id,publication_id,idempotency_key,max_attempts,run_after)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      [input.kind, JSON.stringify(input.payload || {}), input.content_item_id || null,
       input.publication_id || null, input.idempotency_key, input.max_attempts || 3,
       input.run_after || new Date().toISOString()]);
    if (r.rows[0]) return { row: r.rows[0], created: true };
    const existing = await this.pool.query(
      "SELECT * FROM tasks WHERE idempotency_key=$1", [input.idempotency_key]);
    return { row: existing.rows[0], created: false };
  }

  // Claim atômico: FOR UPDATE SKIP LOCKED dentro de transação.
  async claimTask(workerId, { leaseSeconds = 120, kinds = null } = {}) {
    await this.assertAutonomy("claim");
    const token = randomUUID();
    return this.tx(async c => {
      const params = [workerId, token, leaseSeconds];
      let kindFilter = "";
      if (kinds?.length) { params.push(kinds); kindFilter = "AND kind = ANY($4)"; }
      const r = await c.query(
        `UPDATE tasks SET status='running', worker_id=$1, lease_token=$2,
           lease_until=NOW() + ($3 || ' seconds')::interval, attempts=attempts+1, updated_at=NOW()
         WHERE id = (SELECT id FROM tasks WHERE status='pending' AND run_after<=NOW() ${kindFilter}
                     ORDER BY run_after ASC FOR UPDATE SKIP LOCKED LIMIT 1)
         RETURNING *`, params);
      return r.rows[0] || null;
    });
  }

  async #leasedTask(c, id, token) {
    const r = await c.query("SELECT * FROM tasks WHERE id=$1 FOR UPDATE", [id]);
    const task = r.rows[0];
    if (!task || task.status !== "running" || task.lease_token !== token ||
        new Date(task.lease_until) <= new Date()) {
      throw new MemoryConflictError("Lease inválido, expirado ou tarefa reassumida.");
    }
    return task;
  }

  async heartbeatTask(id, token, { leaseSeconds = 120 } = {}) {
    return this.tx(async c => {
      await this.#leasedTask(c, id, token);
      const r = await c.query(
        "UPDATE tasks SET lease_until=NOW() + ($3 || ' seconds')::interval, updated_at=NOW() WHERE id=$1 AND lease_token=$2 RETURNING *",
        [id, token, leaseSeconds]);
      return r.rows[0];
    });
  }

  async completeTask(id, token) {
    return this.tx(async c => {
      await this.#leasedTask(c, id, token);
      const r = await c.query(
        "UPDATE tasks SET status='done', worker_id=NULL, lease_token=NULL, lease_until=NULL, updated_at=NOW() WHERE id=$1 RETURNING *", [id]);
      return r.rows[0];
    });
  }

  async failTask(id, token, error) {
    return this.tx(async c => {
      const task = await this.#leasedTask(c, id, token);
      const exhausted = task.attempts >= task.max_attempts;
      const runAfter = new Date(Date.now() + backoffMs(task.attempts)).toISOString();
      const r = await c.query(
        `UPDATE tasks SET status=$2, run_after=$3, last_error=$4, worker_id=NULL,
           lease_token=NULL, lease_until=NULL, updated_at=NOW() WHERE id=$1 RETURNING *`,
        [id, exhausted ? "failed" : "pending", runAfter, String(error || "erro")]);
      return r.rows[0];
    });
  }

  async cancelTask(id) {
    const r = await this.pool.query(
      "UPDATE tasks SET status='cancelled', updated_at=NOW() WHERE id=$1 AND status IN ('pending','waiting_approval') RETURNING *", [id]);
    if (!r.rows[0]) throw new MemoryConflictError("Tarefa não cancelável no estado atual.");
    return r.rows[0];
  }

  // Recuperação dedicada: só leases expirados, com backoff e log.
  async recoverExpiredLeases() {
    return this.tx(async c => {
      const r = await c.query(
        "SELECT * FROM tasks WHERE status='running' AND lease_until<=NOW() FOR UPDATE SKIP LOCKED");
      const recovered = [];
      for (const task of r.rows) {
        const exhausted = task.attempts >= task.max_attempts;
        const runAfter = new Date(Date.now() + backoffMs(task.attempts)).toISOString();
        await c.query(
          `UPDATE tasks SET status=$2, run_after=$3, worker_id=NULL, lease_token=NULL,
             lease_until=NULL, updated_at=NOW() WHERE id=$1`,
          [task.id, exhausted ? "failed" : "pending", runAfter]);
        await this.logEvent({ actor: "system", action: "task.lease_recovered", status: "ok",
          task_id: task.id, detail: { exhausted, attempts: task.attempts } }, c);
        recovered.push(task.id);
      }
      return recovered;
    });
  }

  async listTasks({ status, limit = 50 } = {}) {
    const params = [];
    let where = "";
    if (status) { params.push(status); where = "WHERE status=$1"; }
    params.push(Math.min(Number(limit) || 50, 200));
    const r = await this.pool.query(
      `SELECT * FROM tasks ${where} ORDER BY created_at DESC LIMIT $${params.length}`, params);
    return r.rows;
  }

  // Operação externa em 3 fases; uncertain nunca repete: cria reconciliação.
  async runExternalOperation({ publicationId, actor = "warka", execute }) {
    await this.assertAutonomy("external");
    const operationId = randomUUID();
    await this.logEvent({ actor, action: "external.intended", status: "intended",
                          publication_id: publicationId, operation_id: operationId });
    let result;
    try {
      result = await execute();
    } catch (error) {
      const uncertain = error?.uncertain === true || error?.name === "TimeoutError" ||
                        error?.code === "ETIMEDOUT" || error?.code === "ECONNRESET";
      if (error?.status === 429 || error?.code === 429) {
        await this.logEvent({ actor, action: "external.blocked", status: "blocked",
          publication_id: publicationId, operation_id: operationId,
          detail: { reason: "rate_limit" } });
        return { outcome: "blocked", operationId };
      }
      if (uncertain) {
        await this.transitionPublication(publicationId, "uncertain", { actor }).catch(() => {});
        await this.logEvent({ actor, action: "external.uncertain", status: "uncertain",
          publication_id: publicationId, operation_id: operationId });
        await this.createTask({ kind: "reconcile_publication", publication_id: publicationId,
          idempotency_key: "reconcile:" + operationId, payload: { operationId } });
        return { outcome: "uncertain", operationId };
      }
      await this.logEvent({ actor, action: "external.error", status: "error",
        publication_id: publicationId, operation_id: operationId,
        detail: { message: String(error?.message || error) } });
      return { outcome: "error", operationId };
    }
    await this.logEvent({ actor, action: "external.ok", status: "ok",
      publication_id: publicationId, operation_id: operationId,
      detail: { external_id: result?.external_id || null } });
    return { outcome: "ok", operationId, result };
  }

  async upsertResult(input) {
    const cols = ["views","reach","likes","comments","shares","saves","follows",
                  "skip_rate","avg_watch_s","non_follower_pct"];
    const values = cols.map(c => input[c] ?? null);
    const r = await this.pool.query(
      `INSERT INTO publication_results (publication_id,window_label,source,external_id,${cols.join(",")},raw,collected_by)
       VALUES ($1,$2,$3,$4,${cols.map((_, i) => "$" + (5 + i)).join(",")},$${5 + cols.length},$${6 + cols.length})
       ON CONFLICT (publication_id, window_label, source) DO UPDATE SET
         ${cols.map(c => `${c}=EXCLUDED.${c}`).join(",")},
         raw=EXCLUDED.raw, collected_at=NOW(), collected_by=EXCLUDED.collected_by
       RETURNING *`,
      [input.publication_id, input.window_label, input.source, input.external_id || null,
       ...values, JSON.stringify(input.raw || {}), input.collected_by || null]);
    return r.rows[0];
  }

  async listResults({ publication_id, limit = 50 } = {}) {
    const params = [];
    let where = "";
    if (publication_id) { params.push(publication_id); where = "WHERE publication_id=$1"; }
    params.push(Math.min(Number(limit) || 50, 200));
    const r = await this.pool.query(
      `SELECT * FROM publication_results ${where} ORDER BY collected_at DESC LIMIT $${params.length}`, params);
    return r.rows;
  }

  async listOperations({ action, actor, status, publication_id, limit = 50 } = {}) {
    const where = [], params = [];
    for (const [col, val] of [["action", action], ["actor", actor], ["status", status],
                              ["publication_id", publication_id]]) {
      if (val) { params.push(val); where.push(`${col}=$${params.length}`); }
    }
    params.push(Math.min(Number(limit) || 50, 200));
    const r = await this.pool.query(
      `SELECT * FROM operations_log ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY id DESC LIMIT $${params.length}`, params);
    return r.rows;
  }
}
