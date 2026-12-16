// Seed da memória operacional: dry-run por padrão, confirmed:true para gravar,
// não destrutivo, nunca rebaixa data_quality, nunca inventa dados.
import { qualityWouldDowngrade } from "./memory-store.js";

// items: [{ content: {...}, publications: [{...}] }]
export function planSeed(items, existing = { content: [], publications: [] }) {
  const plan = { createContent: [], reuseContent: [], createPublications: [], skip: [] };
  const byKey = new Map(existing.content.map(c => [c.source + "|" + c.external_id, c]));
  const byHash = new Map(existing.content.filter(c => c.content_hash)
    .map(c => [c.content_hash, c]));
  const pubKeys = new Set(existing.publications.map(p => p.idempotency_key));
  const pubExternal = new Set(existing.publications
    .filter(p => p.external_id).map(p => p.provider + "|" + p.external_id));

  for (const item of items) {
    const c = item.content;
    const found = (c.external_id && byKey.get(c.source + "|" + c.external_id)) ||
                  (c.content_hash && byHash.get(c.content_hash)) || null;
    if (found) {
      if (qualityWouldDowngrade(found.data_quality, c.data_quality || "incomplete")) {
        plan.skip.push({ reason: "quality_downgrade", source: c.source, external_id: c.external_id || null });
      }
      plan.reuseContent.push({ content: c, existingId: found.id });
    } else {
      plan.createContent.push(c);
    }
    for (const p of item.publications || []) {
      if (pubKeys.has(p.idempotency_key) ||
          (p.external_id && pubExternal.has(p.provider + "|" + p.external_id))) {
        plan.skip.push({ reason: "publication_exists", idempotency_key: p.idempotency_key });
      } else {
        plan.createPublications.push({ publication: p, content: c });
      }
    }
  }
  return {
    ...plan,
    summary: {
      createContent: plan.createContent.length,
      reuseContent: plan.reuseContent.length,
      createPublications: plan.createPublications.length,
      skipped: plan.skip.length
    }
  };
}

export async function runSeed(store, items, { confirmed = false, actor = "junior" } = {}) {
  const existingContent = await store.listContent({ limit: 200 });
  const existingPubs = await store.listPublications({ limit: 200 });
  const plan = planSeed(items, { content: existingContent, publications: existingPubs });
  if (!confirmed) {
    await store.logEvent({ actor, action: "seed.dry_run", status: "dry_run",
                           detail: plan.summary }).catch(() => {});
    return { dryRun: true, ...plan };
  }
  const idByContent = new Map();
  for (const c of plan.createContent) {
    const { row } = await store.createContent(c);
    idByContent.set(c, row.id);
  }
  for (const r of plan.reuseContent) idByContent.set(r.content, r.existingId);
  let createdPubs = 0;
  for (const entry of plan.createPublications) {
    const contentId = idByContent.get(entry.content);
    if (!contentId) continue;
    const { created } = await store.createPublication({
      ...entry.publication, content_item_id: contentId, confirm_duplicate: true
    });
    if (created) createdPubs++;
  }
  await store.logEvent({ actor, action: "seed.execute", status: "ok",
                         detail: { ...plan.summary, createdPublications: createdPubs } });
  return { dryRun: false, ...plan, createdPublications: createdPubs };
}
