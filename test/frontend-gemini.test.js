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

function runGeminiUi(metricoolRequest, bufferDraft = "", composerDisabled = false) {
  const ids = ["gemini-status-check", "gemini-generate", "gemini-prompt", "gemini-metricool-opt-in", "gemini-output", "gemini-integration-badge", "gemini-integration-note", "gemini-buffer-transfer", "gemini-buffer-transfer-status", "buffer-compose-text", "buffer-compose-confirm"];
  const elements = Object.fromEntries(ids.map(id => [id, {
    id, value: id === "buffer-compose-text" ? bufferDraft : "", textContent: "", className: "",
    disabled: ["gemini-generate", "gemini-buffer-transfer"].includes(id) || (id === "buffer-compose-text" && composerDisabled), checked: false,
    listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback; },
    dispatchEvent(event) { this.lastEvent = event.type; this.listeners[event.type]?.({ target: this, isTrusted: false }); return true; },
    setAttribute(name, value) { this[name] = value; }, focus() { this.focused = true; }
  }]));
  const navigations = [];
  const context = vm.createContext({ document: { getElementById: id => elements[id] || null }, metricoolRequest, Event, navigate: id => navigations.push(id) });
  vm.runInContext(readFileSync(join(root, "warka-gemini-ui.js"), "utf8"), context, { filename: "warka-gemini-ui.js" });
  elements.navigations = navigations;
  return elements;
}

test("Gemini integration UI is labelled, accessible, and loaded on the page", () => {
  const html = renderLayout();
  assert.match(html, /id="gemini-integration-badge"/);
  assert.match(html, /id="gemini-integration-note" role="status" aria-live="polite"/);
  assert.match(html, /<label class="field-label" for="gemini-prompt">/);
  assert.match(html, /id="gemini-output" role="status" aria-live="polite"/);
  assert.match(html, /maxlength="12000"/);
  assert.match(html, /id="gemini-metricool-opt-in"/);
  assert.match(html, /dados de marcas serão enviados ao Google\/Gemini/);
  assert.doesNotMatch(html.match(/<input type="checkbox" id="gemini-metricool-opt-in"[^>]*>/)?.[0] || "", /checked/);
  assert.match(html, /id="gemini-buffer-transfer"/);
  assert.match(html, /id="gemini-buffer-transfer-status" role="status" aria-live="polite"/);
  assert.match(html, /não agenda nem envia/);
  assert.match(readFileSync(join(root, "index.html"), "utf8"), /warka-gemini-ui\.js/);
});

test("Gemini UI starts without network calls and honestly reports missing server configuration", async () => {
  let calls = 0;
  const elements = runGeminiUi(async () => { calls++; return { configured: false }; });
  assert.equal(calls, 0);
  assert.equal(elements["gemini-generate"].disabled, true);
  await elements["gemini-status-check"].listeners.click();
  assert.equal(calls, 1);
  assert.equal(elements["gemini-integration-badge"].textContent, "Não configurado");
  assert.match(elements["gemini-integration-note"].textContent, /GEMINI_API_KEY.*backend/);
  assert.equal(elements["gemini-generate"].disabled, true);
});

test("configured Gemini generates text only through the authenticated Warka request helper", async () => {
  const calls = [];
  const elements = runGeminiUi(async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith("/status")) return { configured: true, model: "gemini-3.8-flash" };
    return { text: "Rascunho gerado", model: "gemini-3.8-flash" };
  });
  await elements["gemini-status-check"].listeners.click();
  assert.equal(elements["gemini-generate"].disabled, false);
  elements["gemini-prompt"].value = "Escreva um rascunho";
  await elements["gemini-generate"].listeners.click();
  assert.deepEqual(calls.map(call => call.path), ["/api/gemini/status", "/api/gemini/generate"]);
  assert.equal(elements["gemini-metricool-opt-in"].checked, false);
  assert.deepEqual(JSON.parse(calls[1].options.body), { prompt: "Escreva um rascunho", useMetricool: false });
  assert.equal(elements["gemini-output"].textContent, "Rascunho gerado");
  assert.match(elements["gemini-integration-note"].textContent, /Nada foi enviado ao Metricool ou ao Buffer/);
  assert.equal(elements["gemini-output"]["aria-busy"], "false");
});


test("Gemini UI sends Metricool opt-in only when the per-request checkbox is selected", async () => {
  const calls = [];
  const elements = runGeminiUi(async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith("/status")) return { configured: true };
    return { text: "Marcas consultadas", model: "modelo-teste" };
  });
  await elements["gemini-status-check"].listeners.click();
  elements["gemini-prompt"].value = "Consulte minhas marcas";
  elements["gemini-metricool-opt-in"].checked = true;
  await elements["gemini-generate"].listeners.click();
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { prompt: "Consulte minhas marcas", useMetricool: true });
});

test("generated text moves into an empty Buffer composer without scheduling or sending", async () => {
  const calls = [];
  const elements = runGeminiUi(async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith("/status")) return { configured: true };
    return { text: "Rascunho Gemini\nsegunda linha", model: "modelo-teste" };
  });
  const composer = elements["buffer-compose-text"];
  const confirmation = elements["buffer-compose-confirm"];
  confirmation.checked = true;
  composer.addEventListener("input", () => { confirmation.checked = false; });
  await elements["gemini-status-check"].listeners.click();
  elements["gemini-prompt"].value = "Escreva";
  await elements["gemini-generate"].listeners.click();
  assert.equal(elements["gemini-buffer-transfer"].disabled, false);
  elements["gemini-buffer-transfer"].listeners.click();
  assert.equal(composer.value, "Rascunho Gemini\nsegunda linha");
  assert.equal(composer.lastEvent, "change");
  assert.equal(confirmation.checked, false);
  assert.deepEqual(elements.navigations, ["content"]);
  assert.match(elements["gemini-buffer-transfer-status"].textContent, /nada foi agendado ou enviado/);
  assert.deepEqual(calls.map(call => call.path), ["/api/gemini/status", "/api/gemini/generate"]);
  assert.equal(elements["gemini-output"].textContent, "Rascunho Gemini\nsegunda linha");
});

test("invalid follow-up generation cannot leave a stale transfer action enabled", async () => {
  const elements = runGeminiUi(async path => path.endsWith("/status") ? { configured: true } : { text: "Texto anterior" });
  await elements["gemini-status-check"].listeners.click();
  elements["gemini-prompt"].value = "Gere algo";
  await elements["gemini-generate"].listeners.click();
  assert.equal(elements["gemini-buffer-transfer"].disabled, false);
  elements["gemini-prompt"].value = "   ";
  await elements["gemini-generate"].listeners.click();
  assert.equal(elements["gemini-buffer-transfer"].disabled, true);
  assert.equal(elements["buffer-compose-text"].value, "");
  assert.match(elements["gemini-output"].textContent, /Escreva uma solicitação/);
});

test("existing Buffer draft is never overwritten by Gemini transfer", async () => {
  const elements = runGeminiUi(async path => path.endsWith("/status") ? { configured: true } : { text: "Texto novo" }, "Rascunho editado pelo usuário");
  await elements["gemini-status-check"].listeners.click();
  elements["gemini-prompt"].value = "Escreva";
  await elements["gemini-generate"].listeners.click();
  elements["gemini-buffer-transfer"].listeners.click();
  assert.equal(elements["buffer-compose-text"].value, "Rascunho editado pelo usuário");
  assert.match(elements["gemini-buffer-transfer-status"].textContent, /já contém texto; ele foi preservado/);
  assert.deepEqual(elements.navigations, []);
});

test("transfer refuses over-limit and disabled Buffer composers", async () => {
  for (const { text, disabled, message } of [
    { text: "x".repeat(10001), disabled: false, message: /excede o limite de 10.000/ },
    { text: "Texto", disabled: true, message: /compositor está bloqueado/ }
  ]) {
    const elements = runGeminiUi(async path => path.endsWith("/status") ? { configured: true } : { text }, "", disabled);
    await elements["gemini-status-check"].listeners.click();
    elements["gemini-prompt"].value = "Escreva";
    await elements["gemini-generate"].listeners.click();
    elements["gemini-buffer-transfer"].listeners.click();
    assert.equal(elements["buffer-compose-text"].value, "");
    assert.match(elements["gemini-buffer-transfer-status"].textContent, message);
    assert.deepEqual(elements.navigations, []);
  }
});

test("Gemini UI reports status and response failures without losing the user's prompt", async () => {
  const elements = runGeminiUi(async path => {
    if (path.endsWith("/status")) throw new Error("Token administrativo inválido.");
    throw new Error("Backend unavailable");
  });
  await elements["gemini-status-check"].listeners.click();
  assert.match(elements["gemini-integration-note"].textContent, /Token administrativo inválido/);
  assert.equal(elements["gemini-generate"].disabled, true);
  assert.equal(elements["gemini-prompt"].value, "");
});


test("Gemini generation 503 does not falsely report missing configuration", async () => {
  const elements = runGeminiUi(async path => {
    if (path.endsWith("/status")) return { configured: true, model: "gemini-3.8-flash" };
    const error = new Error("O serviço Gemini está temporariamente indisponível.");
    error.status = 503;
    throw error;
  });
  await elements["gemini-status-check"].listeners.click();
  elements["gemini-prompt"].value = "Meu rascunho";
  await elements["gemini-generate"].listeners.click();
  assert.equal(elements["gemini-output"].textContent, "O serviço Gemini está temporariamente indisponível.");
  assert.equal(elements["gemini-integration-badge"].textContent, "Configurado");
  assert.equal(elements["gemini-generate"].disabled, false);
  assert.equal(elements["gemini-prompt"].value, "Meu rascunho");
});
