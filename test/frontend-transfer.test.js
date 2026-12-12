import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const layoutFiles = ["warka-layout-1.js", "warka-layout-2.js", "warka-layout-3-prefix.js", "warka-layout-3.js"];

function renderLayout() {
  const window = {};
  const context = vm.createContext({ window });
  for (const file of layoutFiles) vm.runInContext(readFileSync(join(root, file), "utf8"), context, { filename: file });
  return window.warkaLayout;
}

function runTransferUi(metricoolRequest) {
  const ids = ["transfer-brand-id", "transfer-start", "transfer-end", "transfer-timezone",
    "transfer-force", "transfer-dry-run", "transfer-confirm", "transfer-confirm-label",
    "transfer-execute", "transfer-status", "transfer-summary", "transfer-details"];
  const elements = Object.fromEntries(ids.map(id => [id, {
    id,
    value: id === "transfer-brand-id" ? "8261900" : id === "transfer-timezone" ? "America/Sao_Paulo" : "",
    textContent: "", className: "", disabled: id === "transfer-execute", checked: false,
    listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback; },
    setAttribute(name, value) { this[name] = value; }, focus() { this.focused = true; }
  }]));
  const context = vm.createContext({
    document: { getElementById: id => elements[id] || null }, metricoolRequest, Intl, Date
  });
  vm.runInContext(readFileSync(join(root, "warka-transfer-ui.js"), "utf8"), context, { filename: "warka-transfer-ui.js" });
  return elements;
}

const dryRunResult = {
  mode: "dry-run",
  fallback: { triggered: true, forced: false, reasons: ["metricool_limit_or_block_error"] },
  summary: { would_transfer: 2, pending_manual: 1, skipped: 1 },
  items: [
    { sourceId: "1", network: "threads", dueAt: "2026-12-12T21:30:00.000Z", status: "would_transfer", textPreview: "UM ARCADE. UMA MISSÃO: SOBREVIVER.", mediaKind: "video", mediaCount: 1 },
    { sourceId: "2", network: "instagram", dueAt: "2026-12-13T21:30:00.000Z", status: "would_transfer", textPreview: "O RICOCHETE PODE VIRAR A PARTIDA.", mediaKind: "image", mediaCount: 1 },
    { sourceId: "3", network: "tiktok", dueAt: "2026-12-13T21:30:00.000Z", status: "pending_manual", reason: "channel_flow_unsupported" },
    { sourceId: "4", network: "instagram", dueAt: "2026-12-10T21:30:00.000Z", status: "skipped", reason: "already_published" }
  ]
};

test("transfer panel is labelled, prefilled, honest about Instagram, and loaded", () => {
  const html = renderLayout();
  assert.match(html, /Transferência Metricool → Buffer/);
  assert.match(html, /id="transfer-brand-id"[^>]*value="8261900"/);
  assert.match(html, /id="transfer-timezone"[^>]*value="America\/Sao_Paulo"/);
  assert.match(html, /Simular transferência \(dry-run\)/);
  assert.match(html, /id="transfer-execute" disabled/);
  assert.match(html, /Instagram conectado ao Buffer pela Página do Facebook publica automaticamente/);
  assert.match(html, /não anexa áudio em alta da biblioteca/);
  assert.match(html, /Reels com áudio em alta continuam pelo Business Suite/);
  assert.match(html, /Nada é apagado ou editado no Metricool/);
  assert.match(readFileSync(join(root, "index.html"), "utf8"), /warka-transfer-ui\.js/);
});

test("panel starts without network calls, execute disabled, window prefilled", () => {
  let calls = 0;
  const elements = runTransferUi(async () => { calls++; return dryRunResult; });
  assert.equal(calls, 0);
  assert.equal(elements["transfer-execute"].disabled, true);
  assert.match(elements["transfer-start"].value, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(elements["transfer-end"].value, /^\d{4}-\d{2}-\d{2}$/);
  const days = (Date.parse(elements["transfer-end"].value) - Date.parse(elements["transfer-start"].value)) / 86400000;
  assert.equal(days, 21);
});

test("dry-run sends the route contract and renders a readable summary", async () => {
  const calls = [];
  const elements = runTransferUi(async (path, options) => { calls.push([path, options]); return dryRunResult; });
  await elements["transfer-dry-run"].listeners.click();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "/api/transfer/metricool-buffer");
  const payload = JSON.parse(calls[0][1].body);
  assert.equal(payload.blog_id, "8261900");
  assert.equal(payload.mode, "dry-run");
  assert.equal(payload.force, false);
  assert.equal(payload.timezone, "America/Sao_Paulo");
  assert.equal(payload.confirmed, undefined);
  assert.match(elements["transfer-summary"].textContent, /4 item\(ns\)/);
  assert.match(elements["transfer-summary"].textContent, /2 transferíveis/);
  assert.match(elements["transfer-summary"].textContent, /1 pendentes manuais/);
  assert.match(elements["transfer-summary"].textContent, /Fallback disparado/);
  assert.match(elements["transfer-details"].textContent, /tiktok/);
  assert.match(elements["transfer-details"].textContent, /12\/12 18:30 · vídeo · “UM ARCADE\. UMA MISSÃO: SOBREVIVER\.”/);
  assert.match(elements["transfer-details"].textContent, /imagem · “O RICOCHETE PODE VIRAR A PARTIDA\.”/);
  // Execute still needs the explicit confirmation checkbox.
  assert.equal(elements["transfer-execute"].disabled, true);
  assert.match(elements["transfer-confirm-label"].textContent, /Confirmo transferir 2 item/);
  elements["transfer-confirm"].checked = true;
  elements["transfer-confirm"].listeners.change();
  assert.equal(elements["transfer-execute"].disabled, false);
});

test("execute sends confirmed:true with the simulated plan and then locks again", async () => {
  const calls = [];
  const elements = runTransferUi(async (path, options) => {
    calls.push(JSON.parse(options.body));
    return calls.length === 1 ? dryRunResult : {
      mode: "execute", fallback: { triggered: true, forced: false },
      summary: { transferred: 2, pending_manual: 1, skipped: 1 },
      items: dryRunResult.items.map(item =>
        item.status === "would_transfer" ? { ...item, status: "transferred" } : item)
    };
  });
  await elements["transfer-dry-run"].listeners.click();
  elements["transfer-confirm"].checked = true;
  elements["transfer-confirm"].listeners.change();
  await elements["transfer-execute"].listeners.click();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].mode, "execute");
  assert.equal(calls[1].confirmed, true);
  assert.equal(calls[1].blog_id, calls[0].blog_id);
  assert.equal(calls[1].start, calls[0].start);
  assert.equal(calls[1].end, calls[0].end);
  assert.match(elements["transfer-summary"].textContent, /2 transferidos/);
  assert.equal(elements["transfer-execute"].disabled, true);
  assert.equal(elements["transfer-confirm"].checked, false);
});

test("without a triggered fallback, execute needs force; changing fields invalidates the plan", async () => {
  const elements = runTransferUi(async () => ({
    ...dryRunResult, fallback: { triggered: false, forced: false, reasons: [] }
  }));
  await elements["transfer-dry-run"].listeners.click();
  assert.match(elements["transfer-summary"].textContent, /Fallback NÃO disparado/);
  elements["transfer-confirm"].checked = true;
  elements["transfer-confirm"].listeners.change();
  assert.equal(elements["transfer-execute"].disabled, true);
  elements["transfer-force"].checked = true;
  elements["transfer-force"].listeners.change();
  assert.equal(elements["transfer-execute"].disabled, false);
  elements["transfer-end"].value = "2027-01-31";
  elements["transfer-end"].listeners.input();
  assert.equal(elements["transfer-execute"].disabled, true);
  assert.match(elements["transfer-status"].textContent, /nova simulação/);
});

test("dry-run failure is reported clearly and execute stays disabled", async () => {
  const elements = runTransferUi(async () => { throw new Error("Não autorizado."); });
  await elements["transfer-dry-run"].listeners.click();
  assert.match(elements["transfer-status"].textContent, /Não foi possível simular: Não autorizado\./);
  assert.equal(elements["transfer-execute"].disabled, true);
});
