import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const chromium = process.env.CHROME_BIN || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find(existsSync);

test('Integrações não estouram viewport mobile com textos extensos', { skip: !chromium && !process.env.CI && 'Navegador não está instalado' }, () => {
  assert.ok(chromium && existsSync(chromium), 'Navegador configurado não está disponível');
  const css = readFileSync(join(root, 'warka.css'), 'utf8');
  assert.ok(css, 'CSS deve existir');

  const dir = mkdtempSync(join(tmpdir(), 'warka-mobile-'));
  const page = join(dir, 'mobile.html');
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head>
    <body><main class="content"><section id="integrations" class="page active">
      <div class="cards-3"><article class="panel feature">
        <div class="connect-status" id="status"></div>
        <label class="field-label" for="backend">Endereço do backend</label>
        <input class="connect-input" id="backend" value="https://example.invalid">
        <pre class="connect-output" id="output"></pre>
      </article></div>
      <div class="panel integrations"><div class="integration" id="row">
        <div class="integration-logo">M</div><div class="integration-info"><b id="name"></b><small>Serviço de integração</small></div>
        <span class="tag" id="badge"></span>
      </div></div>
    </section></main><script>
      const repeat = (text, count) => text.repeat(count);
      document.getElementById('status').textContent = repeat('status-sem-quebra-', 30);
      document.getElementById('output').textContent = repeat('token_sem_quebra_', 200);
      document.getElementById('name').textContent = repeat('integracao-sem-quebra-', 12);
      document.getElementById('badge').textContent = repeat('estado-sem-quebra-', 12);
      const ids = ['integrations','row','status','output','backend'];
      const widths = Object.fromEntries(ids.map(id => {
        const el = document.getElementById(id);
        return [id, {clientWidth: el.clientWidth, scrollWidth: el.scrollWidth}];
      }));
      document.body.insertAdjacentHTML('beforeend', '<pre id="layout-result">' + JSON.stringify({
        viewport: innerWidth, documentWidth: document.documentElement.scrollWidth,
        widths, outputLength: document.getElementById('output').textContent.length
      }) + '</pre>');
    </script></body></html>`;

  try {
    writeFileSync(page, html);
    // Headless Chrome occasionally hangs on CI runners before dumping the DOM
    // (observed 2026-12-11: the test step took ~34s vs ~5s on the previous
    // green run, matching this spawn timeout, on a PR that touches no
    // frontend/CSS). Retry once, with a fresh profile, only when no layout
    // result was emitted at all (infra failure). A real overflow still fails
    // on the measurements below and is never retried away.
    const runChrome = (headlessFlag, profile) => spawnSync(chromium, [
      headlessFlag, '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-background-networking', '--disable-sync', '--mute-audio',
      '--hide-scrollbars', '--window-size=500,900', '--virtual-time-budget=1000',
      `--user-data-dir=${join(dir, profile)}`,
      '--dump-dom', `file://${page}`
    ], { encoding: 'utf8', timeout: 20000 });
    const extractJson = result => [...(result.stdout || '')
      .matchAll(/<pre id="layout-result">([^<]+)<\/pre>/g)].at(-1)?.[1];
    let result = runChrome('--headless=new', 'chromium-profile');
    let json = extractJson(result);
    if (!json) {
      result = runChrome('--headless', 'chromium-profile-retry');
      json = extractJson(result);
    }
    assert.ifError(result.error);
    assert.equal(result.status, 0,
      `Chromium failed (status=${result.status} signal=${result.signal}): ${result.stderr || 'no stderr'}`);
    assert.ok(json, 'layout measurements should be emitted by the page');
    const measurements = JSON.parse(json);
    assert.ok(measurements.viewport <= 500, `expected a narrow mobile viewport, got ${measurements.viewport}px`);
    assert.ok(measurements.documentWidth <= measurements.viewport,
      `document overflows horizontally: ${measurements.documentWidth}px > ${measurements.viewport}px`);
    for (const id of ['integrations', 'row', 'status', 'output', 'backend']) {
      assert.ok(measurements.widths[id].scrollWidth <= measurements.widths[id].clientWidth,
        `${id} overflows: ${JSON.stringify(measurements.widths[id])}`);
    }
    assert.equal(measurements.outputLength, 3400, 'long output text remains present');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
