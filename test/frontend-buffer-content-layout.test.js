import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const layoutContext = vm.createContext({ window: {} });
for (const file of ['warka-layout-1.js', 'warka-layout-2.js', 'warka-layout-3-prefix.js', 'warka-layout-3.js']) {
  vm.runInContext(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), layoutContext, { filename: file });
}
const html = layoutContext.window.warkaLayout;
const overviewStart = html.indexOf('<section class="page active" id="overview">');
const contentStart = html.indexOf('<section class="page" id="content">');
const studioStart = html.indexOf('<section class="page" id="studio">');
assert.ok(overviewStart >= 0 && contentStart > overviewStart && studioStart > contentStart, 'overview, content, and studio pages should exist in order');
const overview = html.slice(overviewStart, contentStart);
const content = html.slice(contentStart, studioStart);

test('places the Buffer panel inside Content, not the Overview page', () => {
  assert.match(content, /<section id="buffer-content-section" aria-labelledby="buffer-content-title">/);
  assert.match(content, /<h2 id="buffer-content-title">Buffer<\/h2>/);
  assert.match(content, /id="buffer-compose"/);
  assert.match(content, /id="buffer-overview-list"/);
  assert.doesNotMatch(overview, /buffer-content-section|buffer-compose|buffer-overview-/);
  assert.doesNotMatch(content, /id="overview"/);
});

test('preserves the Metricool scheduled-post controls in Content alongside Buffer', () => {
  for (const id of [
    'metricool-content-badge', 'metricool-content-note', 'scheduled-brands-load',
    'scheduled-brand', 'scheduled-timezone', 'scheduled-start', 'scheduled-end',
    'scheduled-extended', 'scheduled-load', 'scheduled-period', 'scheduled-list'
  ]) {
    assert.match(content, new RegExp(`\\bid="${id}"`), `Metricool control ${id} should remain in Content`);
  }
  assert.match(content, /onclick="loadMetricoolBrands\(\)"/);
  assert.match(content, /onclick="loadScheduledPosts\(\)"/);
  assert.match(content, /id="buffer-content-section"/);
});

test('keeps every rendered HTML id unique across all layout fragments', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual([...new Set(duplicates)], [], `duplicate HTML ids found: ${[...new Set(duplicates)].join(', ')}`);
});
