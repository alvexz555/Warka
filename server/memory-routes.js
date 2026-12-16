// Endpoints /api/memory/* — requireAdmin em tudo, write-protection nas escritas.
import { runSeed } from "./memory-seed.js";

function handle(res, fn) {
  return Promise.resolve().then(fn).catch(error => {
    const status = error?.status || 500;
    res.status(status).json({ ok: false, error: error?.message || "Erro interno." });
  });
}

export function registerMemoryRoutes({ app, requireAdmin, requireWriteProtection, store }) {
  const write = [requireAdmin, requireWriteProtection];
  const read = [requireAdmin];
  const body = req => req.body || {};
  const actor = req => body(req).actor || "junior";

  app.get("/api/memory/content", ...read, (req, res) =>
    handle(res, async () => res.json({ ok: true, items: await store.listContent(req.query) })));
  app.post("/api/memory/content", ...write, (req, res) =>
    handle(res, async () => {
      const { row, created } = await store.createContent(body(req));
      res.status(created ? 201 : 200).json({ ok: true, created, item: row });
    }));
  app.patch("/api/memory/content/:id", ...write, (req, res) =>
    handle(res, async () => {
      const items = await store.listContent({ limit: 200 });
      const item = items.find(i => i.id === req.params.id);
      if (!item) return res.status(404).json({ ok: false, error: "Conteúdo não encontrado." });
      await store.logEvent({ actor: actor(req), action: "content.correction", status: "correction",
                             content_item_id: item.id, detail: body(req) });
      res.json({ ok: true, item });
    }));

  app.get("/api/memory/publications", ...read, (req, res) =>
    handle(res, async () => res.json({ ok: true, items: await store.listPublications(req.query) })));
  app.post("/api/memory/publications", ...write, (req, res) =>
    handle(res, async () => {
      const { row, created } = await store.createPublication(body(req));
      res.status(created ? 201 : 200).json({ ok: true, created, item: row });
    }));
  app.patch("/api/memory/publications/:id", ...write, (req, res) =>
    handle(res, async () => {
      const { state, correction } = body(req);
      if (!state) return res.status(400).json({ ok: false, error: "state obrigatório." });
      const item = await store.transitionPublication(req.params.id, state,
        { actor: actor(req), correction: correction === true });
      res.json({ ok: true, item });
    }));

  app.get("/api/memory/tasks", ...read, (req, res) =>
    handle(res, async () => res.json({ ok: true, items: await store.listTasks(req.query) })));
  app.post("/api/memory/tasks", ...write, (req, res) =>
    handle(res, async () => {
      const { row, created } = await store.createTask(body(req), { actor: actor(req) });
      res.status(created ? 201 : 200).json({ ok: true, created, item: row });
    }));
  app.post("/api/memory/tasks/claim", ...write, (req, res) =>
    handle(res, async () => {
      const task = await store.claimTask(body(req).worker_id || "warka",
        { kinds: body(req).kinds || null });
      res.json({ ok: true, item: task });
    }));
  app.post("/api/memory/tasks/recover-expired", ...write, (req, res) =>
    handle(res, async () => res.json({ ok: true, recovered: await store.recoverExpiredLeases() })));
  for (const action of ["heartbeat", "complete", "fail", "cancel"]) {
    app.post(`/api/memory/tasks/:id/${action}`, ...write, (req, res) =>
      handle(res, async () => {
        const { lease_token, error } = body(req);
        const item = action === "cancel" ? await store.cancelTask(req.params.id)
          : action === "heartbeat" ? await store.heartbeatTask(req.params.id, lease_token)
          : action === "complete" ? await store.completeTask(req.params.id, lease_token)
          : await store.failTask(req.params.id, lease_token, error);
        res.json({ ok: true, item });
      }));
  }

  app.get("/api/memory/operations", ...read, (req, res) =>
    handle(res, async () => res.json({ ok: true, items: await store.listOperations(req.query) })));
  app.get("/api/memory/operations/verify-chain", ...read, (req, res) =>
    handle(res, async () => res.json({ ok: true, ...(await store.verifyLogChain()) })));

  app.get("/api/memory/results", ...read, (req, res) =>
    handle(res, async () => res.json({ ok: true, items: await store.listResults(req.query) })));
  app.post("/api/memory/results", ...write, (req, res) =>
    handle(res, async () => res.status(201).json({ ok: true, item: await store.upsertResult(body(req)) })));

  app.post("/api/memory/seed", ...write, (req, res) =>
    handle(res, async () => {
      const { items = [], confirmed = false } = body(req);
      const result = await runSeed(store, items, { confirmed: confirmed === true, actor: actor(req) });
      res.json({ ok: true, ...result });
    }));

  app.get("/api/memory/flags/autonomy_mode", ...read, (req, res) =>
    handle(res, async () => res.json({ ok: true, ...(await store.getAutonomy()) })));
  app.post("/api/memory/flags/autonomy_mode", ...write, (req, res) =>
    handle(res, async () => {
      const { mode, reason } = body(req);
      const result = await store.setAutonomyMode(mode, { actor: actor(req), reason });
      res.json({ ok: true, ...result, ...(await store.getAutonomy()) });
    }));
}
