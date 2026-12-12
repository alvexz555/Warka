import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createBufferAnalytics } from "../server/buffer-analytics.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = file => readFileSync(join(root, file), "utf8");

function fakeElement(id) {
  return {
    id, value: "", textContent: "", className: "", innerHTML: "", disabled: false, checked: false,
    children: [], style: {}, listeners: {},
    addEventListener(type, cb) { this.listeners[type] = cb; },
    appendChild(child) { this.children.push(child); return child; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = [...children]; if (this.id === "buffer-analytics-channel") this.value = ""; },
    dispatchEvent(event) { this.listeners[event.type]?.({ target: this }); return true; },
    setAttribute(name, value) { this[name] = value; },
    focus() {}
  };
}
function fakeDocument(ids) {
  const elements = Object.fromEntries(ids.map(id => [id, fakeElement(id)]));
  return { elements, getElementById: id => elements[id] || null, createElement: tag => fakeElement(tag) };
}

test("layout nasce sem afirmar conexão e mantém o aviso experimental", () => {
  const window = {};
  const context = vm.createContext({ window });
  for (const file of ["warka-layout-1.js", "warka-layout-2.js", "warka-layout-3-prefix.js", "warka-layout-3.js"]) {
    vm.runInContext(read(file), context, { filename: file });
  }
  const html = window.warkaLayout;
  assert.doesNotMatch(html, /Gemini validado na operação|Conectado e validado|Operação real validada|conectados e validados/);
  assert.match(html, /id="overview-gemini-value">Não verificado</);
  assert.match(html, /id="overview-operation-badge">Não verificado</);
  assert.match(html, /Aviso experimental: a qualidade das métricas ainda está em validação/);
  assert.match(read("index.html"), /warka-overview-status\.js/);
});

function runOverview(token = "") {
  const document = fakeDocument([
    "overview-operation-status", "overview-operation-title", "overview-operation-detail",
    "overview-operation-badge", "scheduled-overview-count", "scheduled-overview-period",
    "scheduled-overview-list", "warka-admin-token"
  ]);
  document.elements["scheduled-overview-count"].textContent = "—";
  document.elements["warka-admin-token"].value = token;
  const window = {};
  const context = vm.createContext({
    document, window,
    sessionStorage: { getItem: () => null },
    setScheduledListMessage: (id, message) => { document.elements[id].textContent = message; }
  });
  vm.runInContext(read("warka-overview-status.js"), context, { filename: "warka-overview-status.js" });
  return { document, window };
}

test("visão geral sem token não afirma conexão e diz o passo que falta", () => {
  const { document } = runOverview();
  assert.match(document.elements["overview-operation-status"].innerHTML, /Não verificado/);
  assert.match(document.elements["overview-operation-detail"].textContent, /Informe o token em Integrações/);
  assert.match(document.elements["scheduled-overview-period"].textContent, /Informe o token em Integrações para carregar/);
});

test("topo só diz Operação real após os três serviços confirmados; erro vira Atenção", () => {
  const { document, window } = runOverview("token-teste");
  window.warkaOverview.note("metricool", "connected");
  window.warkaOverview.note("buffer", "connected");
  assert.doesNotMatch(document.elements["overview-operation-status"].innerHTML, /Operação real/);
  window.warkaOverview.note("gemini", "connected");
  assert.match(document.elements["overview-operation-status"].innerHTML, /Operação real · métricas em validação/);
  assert.equal(document.elements["overview-operation-badge"].textContent, "Conectado");
  window.warkaOverview.note("gemini", "error");
  assert.match(document.elements["overview-operation-status"].innerHTML, /Atenção: Gemini/);
  assert.equal(document.elements["overview-operation-badge"].textContent, "Atenção");
});

function runGemini(request, token = "") {
  const document = fakeDocument([
    "gemini-status-check", "gemini-generate", "gemini-prompt", "gemini-output",
    "gemini-integration-badge", "gemini-integration-note", "gemini-buffer-transfer",
    "gemini-buffer-transfer-status", "overview-gemini-value", "overview-gemini-detail",
    "overview-gemini-activity-detail", "overview-gemini-activity-badge",
    "overview-gemini-connector-badge", "warka-admin-token"
  ]);
  document.elements["warka-admin-token"].value = token;
  const calls = [];
  const context = vm.createContext({
    document, Event,
    sessionStorage: { getItem: () => null },
    metricoolRequest: async path => { calls.push(path); return request(path); }
  });
  vm.runInContext(read("warka-gemini-ui.js"), context, { filename: "warka-gemini-ui.js" });
  return { document, calls };
}

test("Gemini sem token: nenhuma chamada e visão geral em Não verificado", () => {
  const { document, calls } = runGemini(async () => ({ configured: true }));
  assert.equal(calls.length, 0);
  assert.equal(document.elements["overview-gemini-value"].textContent, "Não verificado");
  assert.match(document.elements["overview-gemini-detail"].textContent, /Informe o token em Integrações/);
});

test("Gemini com token verifica sozinho e só então a visão geral diz Conectado", async () => {
  const { document, calls } = runGemini(async () => ({ configured: true, verified: true, model: "modelo-x" }), "token-teste");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["/api/gemini/status"]);
  assert.equal(document.elements["overview-gemini-value"].textContent, "Conectado");
  assert.equal(document.elements["overview-gemini-connector-badge"].textContent, "Conectado");
});

test("falha na verificação do Gemini mostra o estado real, não Conectado", async () => {
  const { document } = runGemini(async () => { throw new Error("Não autorizado."); }, "token-errado");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.elements["overview-gemini-value"].textContent, "Indisponível");
  assert.match(document.elements["overview-gemini-detail"].textContent, /Não autorizado/);
});

function runAnalytics(request, token = "") {
  const document = fakeDocument([
    "buffer-analytics-note", "buffer-analytics-results", "buffer-analytics-updated",
    "buffer-analytics-load-channels", "buffer-analytics-channel", "buffer-analytics-query",
    "warka-admin-token"
  ]);
  document.elements["warka-admin-token"].value = token;
  const calls = [];
  const context = vm.createContext({
    document, URLSearchParams, Intl,
    sessionStorage: { getItem: () => null },
    bufferRequest: async path => { calls.push(path); return request(path); }
  });
  vm.runInContext(
    read("warka-buffer-analytics.js") + "\nglobalThis.api={loadBufferAnalyticsChannels,loadBufferAnalytics,bufferAnalyticsAutoStart};",
    context, { filename: "warka-buffer-analytics.js" }
  );
  return { document, calls, api: context.api };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("analytics sem token explica o passo 1 e não chama o backend", async () => {
  const { document, calls } = runAnalytics(async () => ({}));
  await tick();
  assert.equal(calls.length, 0);
  assert.match(document.elements["buffer-analytics-note"].textContent, /Passo 1: informe o token/);
  assert.equal(document.elements["buffer-analytics-query"].disabled, true);
});

test("analytics sem chave pessoal diz exatamente o que configurar, sem tentar canais", async () => {
  const { document, calls } = runAnalytics(async () => ({ configured: false, experimental: true }), "token-teste");
  await tick(); await tick();
  assert.deepEqual(calls, ["/api/buffer/analytics/status"]);
  assert.match(document.elements["buffer-analytics-note"].textContent, /BUFFER_PERSONAL_API_KEY/);
  assert.match(document.elements["buffer-analytics-note"].textContent, /insightsRead/);
});

test("analytics configurado carrega canais sozinho e habilita consulta após seleção", async () => {
  const channels = { channels: [{ id: "ch1", organizationId: "org1", name: "alvex.rise", service: "instagram" }] };
  const { document, calls } = runAnalytics(
    async path => path.endsWith("/status") ? { configured: true, experimental: true } : channels,
    "token-teste"
  );
  await tick(); await tick();
  assert.deepEqual(calls, ["/api/buffer/analytics/status", "/api/buffer/channels"]);
  const select = document.elements["buffer-analytics-channel"];
  assert.equal(select.disabled, false);
  assert.equal(document.elements["buffer-analytics-query"].disabled, true);
  select.value = "0";
  select.listeners.change();
  assert.equal(document.elements["buffer-analytics-query"].disabled, false);
});

test("erro ao carregar canais mostra o motivo real em linguagem simples", async () => {
  const { document, api } = runAnalytics(async path => {
    if (path.endsWith("/status")) return { configured: true, experimental: true };
    throw new Error("authorization_required");
  }, "token-teste");
  await tick(); await tick();
  assert.match(document.elements["buffer-analytics-note"].textContent, /Buffer ainda não está conectado/);
  const result = await api.loadBufferAnalyticsChannels();
  assert.equal(result.ok, false);
});

test("status de analytics no servidor não chama o Buffer e reflete a chave", () => {
  let upstream = 0;
  const fetchImpl = async () => { upstream++; throw new Error("não deveria chamar"); };
  assert.deepEqual(createBufferAnalytics({ env: {}, fetchImpl }).status(), { configured: false, experimental: true });
  assert.deepEqual(
    createBufferAnalytics({ env: { BUFFER_PERSONAL_API_KEY: "chave-teste" }, fetchImpl }).status(),
    { configured: true, experimental: true }
  );
  assert.equal(upstream, 0);
});

test("Gemini configurado mas não validado não vira Conectado na visão geral", async () => {
  const { document } = runGemini(
    async () => ({ configured: true, verified: false, model: "modelo-x", error: "A autenticação foi recusada." }),
    "token-teste"
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.elements["overview-gemini-value"].textContent, "Não validado");
  assert.match(document.elements["overview-gemini-detail"].textContent, /não foi confirmada/);
  assert.equal(document.elements["gemini-generate"].disabled, true);
});

test("informar o token depois da página aberta dispara a verificação do Metricool", () => {
  const warka4 = read("warka-4.js");
  assert.match(warka4, /adminTokenInput\.addEventListener\('change'.*testMetricool\(\)/s);
  const index = read("index.html");
  assert.ok(index.indexOf("warka-overview-status.js") < index.indexOf("warka-1.js"),
    "overview precisa carregar antes dos módulos que reportam estado");
});
