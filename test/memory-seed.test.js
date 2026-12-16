import test from "node:test";
import assert from "node:assert/strict";
import { planSeed, runSeed } from "../server/memory-seed.js";

const items = [{
  content: { source: "instagram", external_id: "m1", title: "Duelo", data_quality: "manual" },
  publications: [{ platform: "instagram", provider: "instagram_direct",
                   external_id: "m1", idempotency_key: "ig:m1", state: "scheduled",
                   data_quality: "manual" }]
}];

test("seed dry-run planeja sem gravar", async () => {
  let writes = 0;
  const store = {
    listContent: async () => [], listPublications: async () => [],
    createContent: async () => { writes++; }, createPublication: async () => { writes++; },
    logEvent: async () => {}
  };
  const r = await runSeed(store, items, { confirmed: false });
  assert.equal(r.dryRun, true);
  assert.equal(r.summary.createContent, 1);
  assert.equal(r.summary.createPublications, 1);
  assert.equal(writes, 0);
});

test("seed confirmado grava e reexecução é idempotente", async () => {
  const content = [], pubs = [];
  const store = {
    listContent: async () => content, listPublications: async () => pubs,
    createContent: async c => { const row = { id: "c1", ...c }; content.push(row); return { row, created: true }; },
    createPublication: async p => { const row = { id: "p1", ...p }; pubs.push(row); return { row, created: true }; },
    logEvent: async () => {}
  };
  const first = await runSeed(store, items, { confirmed: true });
  assert.equal(first.createdPublications, 1);
  const second = await runSeed(store, items, { confirmed: true });
  assert.equal(second.summary.createContent, 0);
  assert.equal(second.summary.createPublications, 0);
});

test("seed não rebaixa confirmed_api nem inventa dados", () => {
  const existing = {
    content: [{ id: "c1", source: "instagram", external_id: "m1", data_quality: "confirmed_api" }],
    publications: []
  };
  const plan = planSeed(items, existing);
  assert.equal(plan.summary.createContent, 0);
  assert.ok(plan.skip.some(s => s.reason === "quality_downgrade"));
});
