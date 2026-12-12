const GRAPHQL_ENDPOINT = "https://api.buffer.com";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_WINDOW_MS = 30 * 24 * 60 * 60 * 1_000;

const ORGANIZATIONS_QUERY = `query WarkaBufferAnalyticsOrganizations {
  account { organizations { id } }
}`;

const CHANNELS_QUERY = `query WarkaBufferAnalyticsChannels($organizationId: OrganizationId!) {
  channels(input: { organizationId: $organizationId }) { id }
}`;

const AGGREGATED_METRICS_QUERY = `query WarkaBufferAggregatedPostMetrics($input: AggregatedPostMetricsInput!) {
  aggregatedPostMetrics(input: $input) {
    metrics { type value unit }
    metricsUpdatedAt
  }
}`;

function analyticsError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

function parseDate(value) {
  // Require a complete ISO timestamp with an explicit timezone; reject ambiguous local times
  // and Date.parse's permissive normalization of impossible calendar dates.
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , , , offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day ||
      Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59 ||
      (offsetHourText !== undefined && (Number(offsetHourText) > 23 || Number(offsetMinuteText) > 59))) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function validatePeriod({ startDateTime, endDateTime }, now) {
  const end = endDateTime === undefined ? now : parseDate(endDateTime);
  const start = startDateTime === undefined
    ? (Number.isFinite(end) ? end - MAX_WINDOW_MS : now - MAX_WINDOW_MS)
    : parseDate(startDateTime);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || end > now || end - start > MAX_WINDOW_MS) {
    throw analyticsError("BufferAnalyticsInvalidInputError", "Período inválido.");
  }
  return {
    startDateTime: new Date(start).toISOString(),
    endDateTime: new Date(end).toISOString()
  };
}

function validId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

function validMetrics(data) {
  const result = data?.aggregatedPostMetrics;
  if (!result || !Array.isArray(result.metrics) ||
      (result.metricsUpdatedAt !== null && parseDate(result.metricsUpdatedAt) === null) ||
      result.metrics.some(metric => !metric || typeof metric.type !== "string" ||
        !metric.type || typeof metric.unit !== "string" || !metric.unit ||
        typeof metric.value !== "number" || !Number.isFinite(metric.value))) {
    throw analyticsError("BufferAnalyticsSchemaError", "Resposta de métricas inválida.");
  }
  return { metrics: result.metrics, metricsUpdatedAt: result.metricsUpdatedAt };
}

export function createBufferAnalytics({
  env = process.env,
  fetchImpl = globalThis.fetch,
  clock = () => Date.now(),
  timeoutMs = REQUEST_TIMEOUT_MS
} = {}) {
  async function graphQL(apiKey, query, variables) {
    let response;
    try {
      response = await fetchImpl(GRAPHQL_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      throw analyticsError("BufferAnalyticsUpstreamError", "Buffer indisponível.");
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw analyticsError("BufferAnalyticsUpstreamError", "Buffer indisponível.");
    }
    if (!response.ok) {
      throw analyticsError(response.status === 401 || response.status === 403
        ? "BufferAnalyticsAccessError" : "BufferAnalyticsUpstreamError", "Buffer recusou ou não concluiu a consulta.");
    }
    if (Array.isArray(payload?.errors) && payload.errors.length) {
      const codes = payload.errors.map(item => item?.extensions?.code).filter(code => typeof code === "string");
      if (codes.some(code => ["UNAUTHENTICATED", "UNAUTHORIZED", "FORBIDDEN"].includes(code))) {
        throw analyticsError("BufferAnalyticsAccessError", "Buffer recusou ou não concluiu a consulta.");
      }
      throw analyticsError("BufferAnalyticsUpstreamError", "Buffer recusou ou não concluiu a consulta.");
    }
    return payload?.data;
  }

  async function getMetrics({ organizationId, channelId, startDateTime, endDateTime } = {}) {
    const apiKey = typeof env.BUFFER_PERSONAL_API_KEY === "string" ? env.BUFFER_PERSONAL_API_KEY.trim() : "";
    if (!apiKey) throw analyticsError("BufferAnalyticsNotConfiguredError", "Analytics Buffer não configurado.");
    if (!validId(organizationId) || !validId(channelId)) {
      throw analyticsError("BufferAnalyticsInvalidInputError", "Organização e canal são obrigatórios.");
    }
    const period = validatePeriod({ startDateTime, endDateTime }, clock());

    // Validate both IDs against the personal key's own account before asking for metrics.
    // OAuth app tokens are intentionally never used here: they cannot obtain insightsRead.
    const organizationsData = await graphQL(apiKey, ORGANIZATIONS_QUERY, {});
    const organizations = organizationsData?.account?.organizations;
    if (!Array.isArray(organizations) || organizations.some(item => !item || typeof item.id !== "string")) {
      throw analyticsError("BufferAnalyticsSchemaError", "Resposta de organizações inválida.");
    }
    if (!organizations.some(item => item.id === organizationId)) {
      throw analyticsError("BufferAnalyticsChannelNotFoundError", "Organização ou canal indisponível.");
    }
    const channelsData = await graphQL(apiKey, CHANNELS_QUERY, { organizationId });
    const channels = channelsData?.channels;
    if (!Array.isArray(channels) || channels.some(item => !item || typeof item.id !== "string")) {
      throw analyticsError("BufferAnalyticsSchemaError", "Resposta de canais inválida.");
    }
    if (!channels.some(item => item.id === channelId)) {
      throw analyticsError("BufferAnalyticsChannelNotFoundError", "Organização ou canal indisponível.");
    }

    const data = await graphQL(apiKey, AGGREGATED_METRICS_QUERY, {
      input: {
        organizationId,
        startDateTime: period.startDateTime,
        endDateTime: period.endDateTime,
        channelIds: [channelId]
      }
    });
    const { metrics, metricsUpdatedAt } = validMetrics(data);
    return { organizationId, channelId, period, metrics, metricsUpdatedAt };
  }

  // Sem chamada ao Buffer: só diz se a chave pessoal existe no servidor,
  // pra interface explicar o passo que falta antes de qualquer consulta.
  function status() {
    const apiKey = typeof env.BUFFER_PERSONAL_API_KEY === "string" ? env.BUFFER_PERSONAL_API_KEY.trim() : "";
    return { configured: Boolean(apiKey), experimental: true };
  }

  return { getMetrics, status };
}

export const _bufferAnalyticsConstants = Object.freeze({ GRAPHQL_ENDPOINT, REQUEST_TIMEOUT_MS, MAX_WINDOW_MS });
