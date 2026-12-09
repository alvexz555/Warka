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


class FakeElement {
  constructor(tag='div') { this.tagName=tag; this.children=[]; this.textContent=''; this.value=''; this.className=''; this.style={}; }
  replaceChildren(...children) { this.children=[...children]; }
  appendChild(child) { this.children.push(child); return child; }
}
function fakeDocument(ids) {
  const elements=Object.fromEntries(ids.map(id=>[id,new FakeElement()]));
  return {elements, getElementById(id){return elements[id]||null;}, createElement(tag){return new FakeElement(tag);}};
}

const frontend1=readFileSync(new URL('../warka-2.js',import.meta.url),'utf8');
const frontend3=readFileSync(new URL('../warka-3.js',import.meta.url),'utf8');
const postHelperStart=frontend1.indexOf('function safePostText(');
const postHelperEnd=frontend1.indexOf('\n}',frontend1.indexOf('function safePostChannels(',postHelperStart))+2;
const postHelpers=frontend1.slice(postHelperStart,postHelperEnd);
const renderStart=frontend3.indexOf('function renderScheduledPosts(');
const renderEnd=frontend3.indexOf('let scheduledRequestId=',renderStart);
const renderSource=frontend3.slice(renderStart,renderEnd);

test('mirrors queried schedules in Content and Overview using safe text nodes', () => {
  const document=fakeDocument(['scheduled-list','scheduled-overview-list','scheduled-overview-count','scheduled-overview-period']);
  const context=vm.createContext({document,String});
  vm.runInContext(postHelpers+'\n'+renderSource+'\nglobalThis.render=renderScheduledPosts;',context);
  const hostile='<img src=x onerror=alert(1)>';
  context.render([{post:{caption:hostile,providers:['instagram']},date:'2026-05-02'}],'2026-05-01','2026-05-31','America/Sao_Paulo');
  for(const id of ['scheduled-list','scheduled-overview-list']){
    const root=document.elements[id];
    assert.equal(root.children.length,1);
    assert.equal(root.children[0].children[0].textContent,hostile);
    assert.equal(root.children[0].children[1].textContent,'2026-05-02 · instagram');
    assert.equal(root.children[0].innerHTML,undefined);
  }
  assert.equal(document.elements['scheduled-overview-count'].textContent,'1');
  assert.equal(document.elements['scheduled-overview-period'].textContent,'2026-05-01 a 2026-05-31 · America/Sao_Paulo');
});

test('brand rendering shows available timezone and distinguishes an empty account from unreadable data', () => {
  const document=fakeDocument(['metricool-brands','scheduled-brand','metricool-content-note','metricool-content-badge']);
  const context=vm.createContext({
    document, String, Array, Object,
    extractMetricoolPayload:value=>value,
    getBrandBlogId:brand=>brand.blogId??brand.id??null,
    getBrandTimezone:brand=>brand.timezone||'',
    setScheduledNote:(message,state)=>{context.status={message,state};},
    selectScheduledBrand:()=>{}
  });
  const fnStart=frontend3.indexOf('function findMetricoolBrands(');
  const fnSource=frontend3.slice(fnStart).replace(/\s+$/,'');
  vm.runInContext('let metricoolBrands=[];\n'+fnSource+'\nglobalThis.renderBrands=renderMetricoolBrands;',context);
  const loaded=context.renderBrands({brands:[{blogId:42,name:'Marca exemplo',timezone:'America/Sao_Paulo'}]});
  assert.deepEqual(JSON.parse(JSON.stringify(loaded)),{ok:true,count:1});
  assert.equal(document.elements['scheduled-brand'].children[1].textContent,'Marca exemplo · America/Sao_Paulo');
  assert.equal(context.status.state,'brandsReady');
  const empty=context.renderBrands({brands:[]});
  assert.deepEqual(JSON.parse(JSON.stringify(empty)),{ok:true,count:0});
  assert.equal(context.status.state,'brandsEmpty');
  const unreadable=context.renderBrands({unexpected:true});
  assert.equal(unreadable.ok,false);
  assert.equal(context.status.state,'brandsError');
});
