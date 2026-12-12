import { ORGANIZATIONS_QUERY, CHANNELS_QUERY, CREATE_POST_MUTATION, SCHEDULED_POSTS_QUERY, PAGE_SIZE, MAX_PAGES, MAX_POSTS, oauthError } from "./buffer-internals.js";

export function createBufferOperations({ graphQL, requireConfigured, clock }) {
  async function loadOrganizations() {
    const data = await graphQL(ORGANIZATIONS_QUERY);
    const items = data?.account?.organizations;
    if (!Array.isArray(items) || items.some(org => !org || typeof org.id !== "string" || !org.id)) {
      throw oauthError("BufferSchemaError", "A resposta Buffer não incluiu organizações válidas.");
    }
    return items;
  }

  async function channels() {
    requireConfigured();
    const orgs = await loadOrganizations();
    const results = [];
    const seen = new Set();
    for (const org of orgs) {
      const data = await graphQL(CHANNELS_QUERY, { organizationId: org.id });
      const list = data?.channels;
      if (!Array.isArray(list)) throw oauthError("BufferSchemaError", "Buffer retornou uma lista de canais inválida.");
      for (const channel of list) {
        if (!channel || typeof channel.id !== "string" || !channel.id ||
            typeof channel.name !== "string" || typeof channel.service !== "string" ||
            typeof channel.type !== "string" || typeof channel.hasActiveMemberDevice !== "boolean" ||
            (channel.displayName != null && typeof channel.displayName !== "string")) {
          throw oauthError("BufferSchemaError", "Buffer retornou um canal incompleto.");
        }
        const key = `${org.id}\u0000${channel.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          id: channel.id,
          name: channel.name,
          displayName: channel.displayName ?? channel.name,
          service: channel.service,
          type: channel.type,
          hasActiveMemberDevice: channel.hasActiveMemberDevice,
          organizationId: org.id
        });
      }
    }
    return { channels: results };
  }

  function validateCreateInput(input) {
    const invalid = () => oauthError("BufferInvalidInputError", "Dados de criação de post inválidos.");
    if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
    const allowed = new Set(["organizationId", "channelId", "text", "mode", "dueAt", "schedulingType", "asset"]);
    if (Object.keys(input).some(key => !allowed.has(key))) throw invalid();
    const idValid = value => typeof value === "string" && value.trim().length > 0 && value.length <= 256;
    if (!idValid(input.organizationId) || !idValid(input.channelId) ||
        typeof input.text !== "string" || !input.text.trim() || input.text.length > 10_000 ||
        !["addToQueue", "customScheduled"].includes(input.mode) ||
        !["automatic", "notification"].includes(input.schedulingType)) throw invalid();
    if (input.asset !== undefined && (!input.asset || typeof input.asset !== 'object' || Array.isArray(input.asset) ||
      Object.keys(input.asset).some(key => !['id', 'kind'].includes(key)) ||
      typeof input.asset.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.asset.id) ||
      !['image', 'video'].includes(input.asset.kind))) throw invalid();
    if (input.mode === "addToQueue") {
      if (Object.hasOwn(input, "dueAt")) throw invalid();
    } else {
      if (typeof input.dueAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(input.dueAt)) throw invalid();
      const dueAt = Date.parse(input.dueAt);
      if (!Number.isFinite(dueAt) || dueAt <= clock()) throw invalid();
      const parts = input.dueAt.match(/\.(\d{1,3})Z$/);
      const normalized = input.dueAt.includes(".")
        ? input.dueAt.replace(/\.(\d{1,3})Z$/, `.${(parts?.[1] || "").padEnd(3, "0")}Z`)
        : input.dueAt.replace(/Z$/, ".000Z");
      if (new Date(dueAt).toISOString() !== normalized) throw invalid();
    }
    return { ...input, organizationId: input.organizationId.trim(), channelId: input.channelId.trim() };
  }

  // Buffer's create_post minimums: Twitter/Mastodon/Threads/Bluesky need text only;
  // LinkedIn and Substack accept text without assets. This flow sends no assets/metadata,
  // so services with documented minimum assets or service metadata fail closed.
  function textOnlyChannelReason(channel) {
    const service = typeof channel?.service === "string" ? channel.service.toLowerCase() : "";
    const type = typeof channel?.type === "string" ? channel.type.toLowerCase() : "";
    const recognizedTextService = ["twitter", "mastodon", "threads", "bluesky", "linkedin", "substack"].includes(service);
    const recognizedType = type === "profile" || (service === "linkedin" && type === "page");
    if (recognizedTextService && recognizedType) return null;
    if (service === "instagram") return "Instagram exige imagem/vídeo e o tipo da publicação em metadados, indisponíveis neste fluxo.";
    if (service === "tiktok") return "TikTok exige imagem ou vídeo, indisponíveis neste fluxo.";
    if (service === "pinterest") return "Pinterest exige imagem e seleção do quadro em metadados, indisponíveis neste fluxo.";
    if (service === "youtube") return "YouTube exige vídeo, título e categoria, indisponíveis neste fluxo.";
    if (service === "facebook") return "Facebook exige o tipo da publicação em metadados, indisponíveis neste fluxo.";
    if (service === "googlebusiness") return "Google Business exige o tipo da publicação em metadados, indisponíveis neste fluxo.";
    return "Este serviço ou tipo de canal não está reconhecido para publicação somente de texto.";
  }
  function schedulingAllowed(channel, schedulingType) {
    const service = channel.service.toLowerCase();
    const type = channel.type.toLowerCase();
    if (service === "instagram" && type === "profile") return schedulingType === "notification";
    if (service === "facebook" && type === "group") return schedulingType === "notification";
    if (["instagram", "tiktok", "youtube"].includes(service)) return ["automatic", "notification"].includes(schedulingType);
    return schedulingType === "automatic" && ["twitter", "mastodon", "threads", "bluesky", "linkedin", "substack"].includes(service);
  }

  async function createPost(rawInput) {
    requireConfigured();
    const input = validateCreateInput(rawInput);
    const orgs = await loadOrganizations();
    if (!orgs.some(org => org.id === input.organizationId)) {
      throw oauthError("BufferChannelNotFoundError", "Canal Buffer indisponível para esta organização.");
    }
    const data = await graphQL(CHANNELS_QUERY, { organizationId: input.organizationId });
    const found = data?.channels;
    if (!Array.isArray(found)) throw oauthError("BufferSchemaError", "Buffer retornou uma lista de canais inválida.");
    const channel = found.find(item => item?.id === input.channelId);
    if (!channel || (channel.organizationId != null && channel.organizationId !== input.organizationId)) {
      throw oauthError("BufferChannelNotFoundError", "Canal Buffer indisponível para esta organização.");
    }
    if (typeof channel.service !== "string" || typeof channel.type !== "string" ||
        typeof channel.hasActiveMemberDevice !== "boolean") {
      throw oauthError("BufferSchemaError", "Buffer retornou um canal incompleto.");
    }
    const isInstagram = channel.service.toLowerCase() === 'instagram';
    if (input.asset && (!isInstagram || !['profile', 'business'].includes(channel.type.toLowerCase()))) throw oauthError('BufferInvalidInputError', 'Mídia disponível apenas para contas Instagram compatíveis.');
    if (isInstagram && !input.asset) throw oauthError('BufferInvalidInputError', 'Instagram exige uma imagem ou vídeo.');
    const textOnlyReason = isInstagram && input.asset ? null : textOnlyChannelReason(channel);
    if (textOnlyReason) throw oauthError("BufferInvalidInputError", textOnlyReason);
    if (input.schedulingType === "notification" && !channel.hasActiveMemberDevice) {
      throw oauthError("BufferSchedulingUnsupportedError", "Agendamento por notificação exige um dispositivo ativo no Buffer.");
    }
    if (!schedulingAllowed(channel, input.schedulingType)) {
      throw oauthError("BufferSchedulingUnsupportedError", "Tipo de agendamento não compatível com este canal.");
    }
    const mutationInput = {
      channelId: input.channelId,
      text: input.text,
      mode: input.mode,
      schedulingType: input.schedulingType,
      ...(input.mode === "customScheduled" ? { dueAt: input.dueAt } : {})
    };
    if (isInstagram && input.asset) {
      mutationInput.assets = [{ [input.asset.kind]: { id: input.asset.id } }];
      mutationInput.metadata = { instagram: { type: input.asset.kind === 'video' ? 'reel' : 'post', shouldShareToFeed: true } };
    }
    // One mutation attempt only. Network failures/timeouts can leave its result indeterminate.
    const result = await graphQL(CREATE_POST_MUTATION, { input: mutationInput }, { write: true });
    const action = result?.createPost;
    if (action && typeof action.message === "string" && !action.post) {
      throw oauthError("BufferWriteFailedError", "Buffer não confirmou a criação do post.");
    }
    const post = action?.post;
    if (!post || typeof post.id !== "string" || !post.id || typeof post.text !== "string" ||
        !(post.dueAt === null || (typeof post.dueAt === "string" && Number.isFinite(Date.parse(post.dueAt))))) {
      throw oauthError("BufferWriteIndeterminateError", "Buffer não retornou confirmação verificável; confira os posts antes de tentar novamente.");
    }
    return { post: { id: post.id, text: post.text, dueAt: post.dueAt } };
  }

  async function scheduledPosts() {
    requireConfigured();
    const organizations = await loadOrganizations();

    const posts = [];
    let truncated = false;
    for (const organization of organizations) {
      let after = null;
      const cursors = new Set();
      let pageCount = 0;
      while (true) {
        if (posts.length >= MAX_POSTS) { truncated = true; break; }
        if (pageCount >= MAX_PAGES) { truncated = true; break; }
        const pageData = await graphQL(SCHEDULED_POSTS_QUERY, {
          organizationId: organization.id,
          first: PAGE_SIZE,
          after
        });
        const connection = pageData?.posts;
        if (!connection || !Array.isArray(connection.edges) || typeof connection.pageInfo?.hasNextPage !== "boolean") {
          throw oauthError("BufferSchemaError", "Buffer retornou paginação de posts incompleta.");
        }
        pageCount++;
        for (const edge of connection.edges) {
          const post = edge?.node;
          if (!post || typeof post.id !== "string" || typeof post.text !== "string" ||
              typeof post.dueAt !== "string" || !Number.isFinite(Date.parse(post.dueAt)) ||
              typeof post.channel?.name !== "string" || typeof post.channel?.service !== "string") continue;
          posts.push({
            id: post.id,
            text: post.text,
            dueAt: post.dueAt,
            channel: { id: typeof post.channel.id === "string" ? post.channel.id : null, name: post.channel.name, service: post.channel.service }
          });
          if (posts.length >= MAX_POSTS) { truncated = true; break; }
        }
        if (posts.length >= MAX_POSTS || !connection.pageInfo.hasNextPage) break;
        const next = connection.pageInfo.endCursor;
        if (typeof next !== "string" || !next || cursors.has(next) || next === after) {
          throw oauthError("BufferPaginationError", "Buffer retornou um cursor de paginação inválido.");
        }
        cursors.add(next);
        after = next;
      }
      if (truncated) break;
    }
    posts.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.id.localeCompare(b.id));
    return { posts, truncated };
  }

  return { channels, createPost, scheduledPosts };
}
