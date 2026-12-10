import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { ORGANIZATIONS_QUERY, CHANNELS_QUERY, CREATE_POST_MUTATION } from "../server/buffer-internals.js";
import { createBufferOperations } from "../server/buffer-operations.js";

const supported = ["twitter", "mastodon", "threads", "bluesky", "linkedin", "substack"];
const unsupported = ["instagram", "tiktok", "pinterest", "youtube", "facebook", "googlebusiness", "unknown-service"];

function backendFor(channel) {
  let mutations = 0;
  const operations = createBufferOperations({
    requireConfigured() {},
    clock: () => Date.parse("2026-12-10T10:00:00Z"),
    async graphQL(query, variables) {
      if (query === ORGANIZATIONS_QUERY) return { account: { organizations: [{ id: "org-1" }] } };
      if (query === CHANNELS_QUERY) return { channels: [channel] };
      if (query === CREATE_POST_MUTATION) {
        mutations++;
        return { createPost: { post: { id: "post-1", text: variables.input.text, dueAt: null } } };
      }
      throw new Error("Unexpected GraphQL query");
    }
  });
  return { operations, get mutations() { return mutations; } };
}

function input(channel, schedulingType = "automatic") {
  return { organizationId: "org-1", channelId: channel.id, text: "Texto simples", mode: "addToQueue", schedulingType };
}

test("backend allows explicit text-only services for automatic posting, including LinkedIn pages", async () => {
  for (const service of supported) {
    const channel = { id: `ch-${service}`, name: service, service, type: "profile", hasActiveMemberDevice: false };
    const backend = backendFor(channel);
    const result = await backend.operations.createPost(input(channel));
    assert.equal(result.post.text, "Texto simples", service);
    assert.equal(backend.mutations, 1, service);
  }
  const linkedinPage = { id: "ch-linkedin-page", name: "LinkedIn page", service: "linkedin", type: "page", hasActiveMemberDevice: false };
  const pageBackend = backendFor(linkedinPage);
  await pageBackend.operations.createPost(input(linkedinPage));
  assert.equal(pageBackend.mutations, 1);
});

test("backend rejects channels requiring media/metadata before any write", async () => {
  for (const service of unsupported) {
    const channel = { id: `ch-${service}`, name: service, service, type: service === "facebook" ? "group" : "profile", hasActiveMemberDevice: true };
    const backend = backendFor(channel);
    await assert.rejects(backend.operations.createPost(input(channel)), error => {
      assert.equal(error.name, "BufferInvalidInputError", service);
      assert.match(error.message, /exige|reconhecid|selecione/i);
      return true;
    });
    assert.equal(backend.mutations, 0, service);
  }
});

test("backend requires an active device only for notification scheduling", async () => {
  const channel = { id: "ch-twitter", name: "Twitter", service: "twitter", type: "profile", hasActiveMemberDevice: false };
  const backend = backendFor(channel);
  await backend.operations.createPost(input(channel, "automatic"));
  assert.equal(backend.mutations, 1);

  const noDevice = backendFor(channel);
  await assert.rejects(noDevice.operations.createPost(input(channel, "notification")), error => {
    assert.equal(error.name, "BufferSchedulingUnsupportedError");
    assert.match(error.message, /dispositivo ativo/i);
    return true;
  });
  assert.equal(noDevice.mutations, 0);
});

test("backend fails closed for unsupported channel types", async () => {
  const channel = { id: "ch-twitter-page", name: "Twitter page", service: "twitter", type: "page", hasActiveMemberDevice: true };
  const backend = backendFor(channel);
  await assert.rejects(backend.operations.createPost(input(channel)), { name: "BufferInvalidInputError" });
  assert.equal(backend.mutations, 0);
});

async function createUiHarness() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      id, value: "", checked: true, disabled: false, textContent: "", style: {}, children: [],
      appendChild(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
      addEventListener() {}
    });
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: element, createElement: () => ({ value: "", textContent: "", disabled: false }) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    bufferConnectionState: "connected",
    bufferRequest: async () => ({ channels: [] }),
    setInterval() {}, clearInterval() {}, console
  });
  const compose = await readFile(new URL("../warka-buffer-compose.js", import.meta.url), "utf8");
  const intent = await readFile(new URL("../warka-buffer-intent.js", import.meta.url), "utf8");
  const submitLock = await readFile(new URL("../warka-buffer-submit-lock.js", import.meta.url), "utf8");
  const submit = await readFile(new URL("../warka-buffer-submit.js", import.meta.url), "utf8");
  const submitUi = await readFile(new URL("../warka-buffer-submit-ui.js", import.meta.url), "utf8");
  vm.runInContext(`${compose}\n${intent}\n${submitLock}\n${submit}\n${submitUi}\nglobalThis.api={support:bufferComposeTextOnlySupport,render:bufferComposeRenderChannels,build:bufferComposeBuildPayload,update:bufferComposeUpdateControls};`, context);
  return { context, element };
}

test("UI marks unsupported channels with an honest reason and leaves text-capable channels available", async () => {
  const { context, element } = await createUiHarness();
  vm.runInContext(`bufferComposeChannels=[
    {id:'1',organizationId:'org-1',name:'Insta',displayName:'Instagram',service:'instagram',type:'profile',hasActiveMemberDevice:false},
    {id:'2',organizationId:'org-1',name:'X',displayName:'X',service:'twitter',type:'profile',hasActiveMemberDevice:false}
  ]; bufferComposeRenderChannels(bufferComposeChannels);`, context);
  const select = element("buffer-compose-channel");
  assert.equal(select.children[1].disabled, false);
  assert.match(select.children[1].textContent, /Instagram/i);
  assert.equal(select.children[2].disabled, false);
  assert.match(select.children[2].textContent, /sem dispositivo ativo para lembretes/i);
});

test("UI permits automatic text posting without a device but validates notification device and content", async () => {
  const { context, element } = await createUiHarness();
  vm.runInContext(`bufferComposeChannels=[{id:'1',organizationId:'org-1',name:'X',displayName:'X',service:'twitter',type:'profile',hasActiveMemberDevice:false}]; bufferComposeChannelsLoaded=true;`, context);
  element("buffer-compose-channel").value = "0";
  element("buffer-compose-text").value = "Texto simples";
  element("buffer-compose-mode").value = "addToQueue";
  element("buffer-compose-scheduling").value = "automatic";
  assert.equal(vm.runInContext("api.build()", context).ok, true);
  element("buffer-compose-scheduling").value = "notification";
  const notification = vm.runInContext("api.build()", context);
  assert.equal(notification.ok, false);
  assert.match(notification.error, /dispositivo ativo/i);

  vm.runInContext(`bufferComposeChannels[0]={id:'2',organizationId:'org-1',name:'Insta',displayName:'Instagram',service:'instagram',type:'profile',hasActiveMemberDevice:true};`, context);
  const mediaRequired = vm.runInContext("api.support(bufferComposeChannels[0])", context);
  assert.equal(mediaRequired.supported, true);
  const missingMedia = vm.runInContext("api.build()", context);
  assert.equal(missingMedia.ok, false);
  assert.match(missingMedia.error, /imagem ou vídeo/i);
});
