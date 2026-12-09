import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = ["../warka-1.js","../warka-2.js","../warka-3.js","../warka-4.js"].map(path => readFileSync(new URL(path, import.meta.url), "utf8")).join('');
const start = html.indexOf("function isValidTimeZone(");
const end = html.indexOf("function safePostText(", start);
assert.ok(start >= 0 && end > start, "scheduled-post parser helpers should exist in index.html");
const source = html.slice(start, end) + `\nglobalThis.api = { isValidTimeZone, getBrandTimezone, extractScheduledPosts, isValidCalendarDate, scheduledPostDate, parseScheduledPosts };`;
const context = vm.createContext({ Intl, Date, Object, Array, Number, String, Boolean, RegExp, JSON });
vm.runInContext(source, context);
const api = context.api;

test("uses a valid timezone provided by brand and refuses invalid/missing values", () => {
  assert.equal(api.getBrandTimezone({ timezone: "America/Sao_Paulo" }), "America/Sao_Paulo");
  assert.equal(api.getBrandTimezone({ timezone: "Mars/Olympus" }), "");
  assert.equal(api.getBrandTimezone({}), "");
});

test("extracts recognized post arrays from MCP structured and text content", () => {
  assert.equal(api.extractScheduledPosts({ structuredContent: { posts: [] } }).ok, true);
  const parsed = api.extractScheduledPosts({ content: [{ type: "text", text: JSON.stringify({ data: { scheduled_posts: [{ date: "2026-05-04" }] } }) }] });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.posts.length, 1);
});

test("does not mistake unknown or malformed responses for an empty schedule", () => {
  assert.equal(api.extractScheduledPosts({ result: { arbitrary: [] } }).ok, false);
  assert.equal(api.extractScheduledPosts({ content: [{ type: "text", text: "not JSON" }] }).ok, false);
  assert.equal(api.parseScheduledPosts({ posts: [{ title: "sem data" }] }, "2026-05-01", "2026-05-31", "UTC").ok, false);
  assert.equal(api.isValidCalendarDate("2026-02-31"), false);
  assert.equal(api.scheduledPostDate({ date: "2026-02-31T10:00:00Z" }, "UTC"), null);
});

test("counts only recognized scheduled dates inside the visible period and brand timezone", () => {
  const result = api.parseScheduledPosts({ posts: [
    { title: "Dentro", publish_at: "2026-05-02" },
    { title: "Fora", publish_at: "2026-06-01" },
    { title: "Offset em dia anterior no fuso", publish_at: "2026-05-01T00:30:00Z" }
  ] }, "2026-04-30", "2026-05-31", "America/Sao_Paulo");
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.posts, item => item.date), ["2026-05-02", "2026-04-30"]);
});

test("treats a recognized empty list as a genuine zero", () => {
  const result = api.parseScheduledPosts({ data: { posts: [] } }, "2026-05-01", "2026-05-31", "UTC");
  assert.equal(result.ok, true);
  assert.equal(result.posts.length, 0);
});

test("reconhece data local e lista data no formato da API Metricool", () => {
  const post = { publicationDate: { dateTime: "2026-05-09T10:00:00", timezone: "America/Sao_Paulo" }, text: "Olá", providers: [{ network: "instagram" }] };
  const result = api.parseScheduledPosts({ data: [post] }, "2026-05-01", "2026-05-31", "America/Sao_Paulo");
  assert.equal(result.ok, true);
  assert.equal(result.posts[0].date, "2026-05-09");
  assert.equal(api.scheduledPostDate(post, "UTC"), null);
});
