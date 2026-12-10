import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const frontend = readFileSync(new URL('../warka-buffer.js', import.meta.url), 'utf8') + '\n' + readFileSync(new URL('../warka-buffer-ui.js', import.meta.url), 'utf8');
const parserStart = frontend.indexOf('function parseBufferScheduledPosts(');
const parserEnd = frontend.indexOf('\nfunction bufferSetListMessage(', parserStart);
assert.ok(parserStart >= 0 && parserEnd > parserStart, 'Buffer schedule parser should exist');
const parserSource = frontend.slice(parserStart, parserEnd) + '\nglobalThis.parse = parseBufferScheduledPosts;';
const parserContext = vm.createContext({ Date, Intl, Number, Array });
vm.runInContext(parserSource, parserContext);

class FakeElement {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.textContent = ''; this.className = ''; this.style = {}; }
  replaceChildren(...children) { this.children = [...children]; }
  appendChild(child) { this.children.push(child); return child; }
}
function fakeDocument(ids) {
  const elements = Object.fromEntries(ids.map(id => [id, new FakeElement()]));
  return { elements, getElementById(id) { return elements[id] || null; }, createElement(tag) { return new FakeElement(tag); } };
}
const renderStart = frontend.indexOf('function bufferSetListMessage(');
const renderEnd = frontend.indexOf('\nlet bufferConnectionState=', renderStart);
assert.ok(renderStart >= 0 && renderEnd > renderStart, 'Buffer renderer should exist');
const renderSource = frontend.slice(renderStart, renderEnd) + '\nglobalThis.render = renderBufferScheduledPosts;';

const validPost = {
  id: 'post-1', text: 'Olá, mundo', dueAt: '2026-05-09T10:30:00-03:00',
  channel: { name: 'Instagram A.RISE', service: 'instagram' }
};

test('parses the Buffer contract and recognizes a genuinely empty schedule', () => {
  const parsed = parserContext.parse({ posts: [validPost] });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.posts.length, 1);
  assert.equal(parsed.posts[0].channelName, 'Instagram A.RISE');
  assert.match(parsed.posts[0].when, /09\/05\/2026/);
  assert.deepEqual(JSON.parse(JSON.stringify(parserContext.parse({ posts: [] }))), { ok: true, posts: [], truncated: false });
});

test('invalid or unrecognized Buffer responses never look like an empty list', () => {
  assert.equal(parserContext.parse({ data: [] }).ok, false);
  assert.equal(parserContext.parse({ posts: [{ ...validPost, dueAt: '2026-02-30T10:00:00Z' }] }).ok, false);
  assert.equal(parserContext.parse({ posts: [{ ...validPost, dueAt: 'not-a-date' }] }).ok, false);
  assert.equal(parserContext.parse({ posts: [{ ...validPost, dueAt: '2026-05-09T10:30:00+14:30' }] }).ok, false);
  assert.equal(parserContext.parse({ posts: [{ ...validPost, channel: null }] }).ok, false);
});

test('renders Buffer text through safe text nodes in both separate views', () => {
  const document = fakeDocument(['buffer-overview-list', 'buffer-integration-list']);
  const context = vm.createContext({ document, Date, Intl, Number, Array });
  vm.runInContext(parserSource + '\n' + renderSource, context);
  const hostile = '<img src=x onerror=alert(1)>';
  const result = context.render({ posts: [{ ...validPost, text: hostile }] });
  assert.equal(result.ok, true);
  for (const id of ['buffer-overview-list', 'buffer-integration-list']) {
    const root = document.elements[id];
    assert.equal(root.children.length, 1);
    assert.equal(root.children[0].children[1].textContent, hostile);
    assert.equal(root.children[0].innerHTML, undefined);
  }
  context.render({ posts: [] });
  assert.equal(document.elements['buffer-overview-list'].children[0].textContent, 'Nenhuma publicação agendada encontrada no Buffer.');
  context.render({ posts: [{ ...validPost, dueAt: 'invalid' }] });
  assert.match(document.elements['buffer-overview-list'].children[0].textContent, /data inválida/);
});

test('adds a distinct read-only Buffer module and overview without changing Metricool sources', () => {
  const layoutContext = vm.createContext({ window: {} });
  for (const file of ['warka-layout-1.js', 'warka-layout-2.js', 'warka-layout-3-prefix.js', 'warka-layout-3.js']) {
    vm.runInContext(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), layoutContext);
  }
  const layout = layoutContext.window.warkaLayout;
  assert.match(layout, /Publicações agendadas · Buffer/);
  assert.match(layout, /id="buffer-integration-list"/);
  assert.match(layout, /id="buffer-overview-list"/);
  assert.match(layout, /id="buffer-connectors-status-badge"/);
  assert.match(layout, /somente leitura/);
  assert.match(frontend, /bufferRequest\('\/api\/buffer\/status'\)/);
  assert.match(frontend, /bufferRequest\('\/api\/buffer\/connect'/);
  assert.match(frontend, /bufferRequest\('\/api\/buffer\/scheduled'\)/);
  assert.doesNotMatch(frontend, /\/api\/buffer\/(publish|edit|delete)/i);
});

test('shows reauthorization-required status and lets the user reconnect Buffer without touching Metricool', async () => {
  const uiSource = readFileSync(new URL('../warka-buffer-ui.js', import.meta.url), 'utf8') +
    '\nglobalThis.testUI={refreshBufferStatus,connectBuffer,get state(){return bufferConnectionState;}};';
  const ids = [
    'buffer-overview-connect','buffer-integration-connect','buffer-overview-load','buffer-integration-load',
    'buffer-overview-badge','buffer-integration-badge','buffer-connectors-status-badge','buffer-overview-note','buffer-integration-note',
    'buffer-overview-list','buffer-integration-list'
  ];
  const document = fakeDocument(ids);
  const calls = [];
  let assigned = null;
  const adminTokenInput = { value: '', addEventListener() {} };
  const apiBaseInput = { addEventListener() {} };
  const context = vm.createContext({
    document,
    adminTokenInput,
    apiBaseInput,
    sessionStorage: { getItem() { return null; } },
    window: { location: { assign(url) { assigned = url; } } },
    URL,
    bufferRequest: async (path, options = {}) => {
      calls.push({ path, method: options.method || 'GET' });
      if (path === '/api/buffer/status') return { connected: false, configured: true, reauthorizationRequired: true };
      if (path === '/api/buffer/connect') return { url: 'https://auth.buffer.com/auth?state=one-time' };
      throw new Error(`unexpected endpoint ${path}`);
    },
    bufferSetListMessage(rootId, message) {
      document.getElementById(rootId).textContent = message;
    }
  });
  vm.runInContext(uiSource, context);
  const result = await context.testUI.refreshBufferStatus();
  assert.equal(result.state, 'reauthorization-required');
  assert.equal(context.testUI.state, 'reauthorization-required');
  assert.equal(document.elements['buffer-connectors-status-badge'].textContent, 'Reconexão necessária');
  assert.equal(document.elements['buffer-overview-badge'].textContent, 'Reconexão necessária');
  assert.match(document.elements['buffer-integration-note'].textContent, /Reconecte/);
  for (const id of ['buffer-overview-connect','buffer-integration-connect']) {
    assert.equal(document.elements[id].disabled, false);
    assert.equal(document.elements[id].textContent, 'Reconectar Buffer');
  }
  for (const id of ['buffer-overview-load','buffer-integration-load']) assert.equal(document.elements[id].disabled, true);

  await context.testUI.connectBuffer();
  assert.equal(assigned, 'https://auth.buffer.com/auth?state=one-time');
  assert.deepEqual(calls, [
    { path: '/api/buffer/status', method: 'GET' },
    { path: '/api/buffer/connect', method: 'POST' }
  ]);
});


test('overview Buffer badge follows verified status without claiming access was tested', async () => {
  async function verify(response, expectedState, expectedLabel) {
    const uiSource = readFileSync(new URL('../warka-buffer-ui.js', import.meta.url), 'utf8') +
      '\nglobalThis.testUI={refreshBufferStatus,get state(){return bufferConnectionState;}};';
    const ids = [
      'buffer-overview-connect','buffer-integration-connect','buffer-overview-load','buffer-integration-load',
      'buffer-overview-badge','buffer-integration-badge','buffer-connectors-status-badge','buffer-overview-note','buffer-integration-note',
      'buffer-overview-list','buffer-integration-list'
    ];
    const document = fakeDocument(ids);
    const context = vm.createContext({
      document,
      adminTokenInput: { value: '', addEventListener() {} },
      apiBaseInput: { addEventListener() {} },
      sessionStorage: { getItem() { return null; } },
      window: { location: { assign() {} } }, URL,
      bufferRequest: async path => {
        assert.equal(path, '/api/buffer/status');
        if (response instanceof Error) throw response;
        return response;
      },
      bufferSetListMessage(rootId, message) { document.getElementById(rootId).textContent = message; }
    });
    vm.runInContext(uiSource, context);
    const result = await context.testUI.refreshBufferStatus();
    assert.equal(context.testUI.state, expectedState);
    assert.equal(document.elements['buffer-connectors-status-badge'].textContent, expectedLabel);
    assert.equal(document.elements['buffer-overview-badge'].textContent, expectedLabel);
    assert.equal(document.elements['buffer-integration-badge'].textContent, expectedLabel);
    return { result, document };
  }

  const connected = await verify({ connected: true, configured: true }, 'connected', 'Autorização salva');
  assert.equal(connected.result.ok, true);
  assert.match(connected.document.elements['buffer-overview-note'].textContent, /confirmar se o acesso/);

  const disconnected = await verify({ connected: false, configured: true }, 'disconnected', 'Desconectado');
  assert.equal(disconnected.result.ok, true);
  assert.match(disconnected.document.elements['buffer-overview-note'].textContent, /Conecte para consultar/);

  const failed = await verify(new Error('backend unavailable'), 'error', 'Erro');
  assert.equal(failed.result.ok, false);
  assert.match(failed.document.elements['buffer-overview-note'].textContent, /Não foi possível verificar/);
});
