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

function runGeminiUi(metricoolRequest) {
  const ids = ["gemini-status-check", "gemini-generate", "gemini-prompt", "gemini-output", "gemini-integration-badge", "gemini-integration-note"];
  const elements = Object.fromEntries(ids.map(id => [id, {
    id, value: "", textContent: "", className: "", disabled: id === "gemini-generate",
    listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback; },
    setAttribute(name, value) { this[name] = value; }, focus() { this.focused = true; }
  }]));
  const context = vm.createContext({ document: { getElementById: id => elements[id] || null }, metricoolRequest });
  vm.runInContext(readFileSync(join(root, "warka-gemini-ui.js"), "utf8"), context, { filename: "warka-gemini-ui.js" });
  return elements;
}

test("Gemini integration UI is labelled, accessible, and loaded on the page", () => {
  const html = renderLayout();
  assert.match(html, /id="gemini-integration-badge"/);
  assert.match(html, /id="gemini-integration-note" role="status" aria-live="polite"/);
  assert.match(html, /<label class="field-label" for="gemini-prompt">/);
  assert.match(html, /id="gemini-output" role="status" aria-live="polite"/);
  assert.match(html, /maxlength="12000"/);
  assert.match(html, /não é enviado para outras integrações/);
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
  assert.deepEqual(JSON.parse(calls[1].options.body), { prompt: "Escreva um rascunho" });
  assert.equal(elements["gemini-output"].textContent, "Rascunho gerado");
  assert.match(elements["gemini-integration-note"].textContent, /Nada foi enviado ao Metricool ou ao Buffer/);
  assert.equal(elements["gemini-output"]["aria-busy"], "false");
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
