import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const layoutFiles = [
  'warka-layout-1.js',
  'warka-layout-2.js',
  'warka-layout-3-prefix.js',
  'warka-layout-3.js',
];

function renderLayout() {
  const window = {};
  const context = vm.createContext({ window });
  for (const file of layoutFiles) {
    vm.runInContext(readFileSync(join(root, file), 'utf8'), context, { filename: file });
  }
  return window.warkaLayout;
}

function settingsMarkup(html = renderLayout()) {
  const start = html.indexOf('<section class="page" id="settings">');
  assert.notEqual(start, -1, 'Configurações deve continuar como uma página renderizável');
  const end = html.indexOf('</section>', start) + '</section>'.length;
  assert.ok(end > start, 'A seção Configurações deve estar fechada');
  return html.slice(start, end);
}

test('Configurações descreve o escopo real da proteção administrativa', () => {
  const settings = settingsMarkup();
  assert.match(settings, /Proteção administrativa por token/);
  assert.match(settings, /WARKA_ADMIN_TOKEN/);
  assert.match(settings, /não é login individual/);
  assert.match(settings, /só protege as rotas que validam esse token/);
});

test('explica armazenamento do token da sessão e das credenciais de integração', () => {
  const settings = settingsMarkup();
  assert.match(settings, /sessionStorage \(sessão da aba\)/);
  assert.match(settings, /não é persistido em localStorage/);
  assert.match(settings, /Credenciais das integrações/);
  assert.match(settings, /Metricool e Buffer/);
  assert.match(settings, /configurados no servidor/);

  const frontend = readFileSync(join(root, 'warka-1.js'), 'utf8');
  assert.match(frontend, /sessionStorage\.getItem\('warka-admin-token'\)/);
  assert.match(frontend, /sessionStorage\.setItem\('warka-admin-token',token\)/);
});

test('identifica exatamente o que confirma e evita alegar confirmação universal', () => {
  const settings = settingsMarkup();
  const exactBufferConfirmation = 'Confirmo criar esta publicação no canal selecionado. Entendo que esta confirmação enviará o conteúdo ao Buffer.';
  assert.ok(settings.includes(exactBufferConfirmation));
  assert.match(settings, /fluxo de Conteúdo/);
  assert.match(settings, /Essa confirmação não comprova quem realizou a ação/);
  assert.match(settings, /não reconhecidas como leitura pedem confirmação/);
  assert.match(settings, /não promete validação para toda ação/);

  const contentLayout = readFileSync(join(root, 'warka-layout-3.js'), 'utf8');
  assert.ok(contentLayout.includes(exactBufferConfirmation), 'o texto deve corresponder ao checkbox real do fluxo Buffer');
});

test('distingue consultas reais de indicadores ilustrativos sem oferecer toggle enganoso', () => {
  const settings = settingsMarkup();
  assert.match(settings, /Dados reais e ilustrativos/);
  assert.match(settings, /podem ser dados reais quando a integração está conectada/);
  assert.match(settings, /podem ser placeholders ou ilustrativos/);
  assert.doesNotMatch(settings, /class="switch/);
  assert.doesNotMatch(settings, /Alternar aprovação/);
  assert.doesNotMatch(settings, /onclick=/);
  assert.doesNotMatch(settings, /type="checkbox"/);
});

test('mantém navegação existente e fluxos de Conteúdo e Integrações', () => {
  const html = renderLayout();
  assert.match(html, /data-page="settings"/);
  assert.match(html, /data-page="integrations"/);
  assert.match(html, /id="content"/);
  assert.match(html, /id="metricool-tool-select"/);
  assert.match(html, /id="buffer-content-section"/);
});
