// These exact tool names are documented as read-only by Metricool. Any new,
// renamed, or unknown tool must remain confirmation-gated until independently reviewed.
export const METRICOOL_READ_ONLY_TOOLS = Object.freeze(["get_brands", "getScheduledPosts", "get_scheduled_posts"]);
const metricoolReadOnlyToolNames = new Set(METRICOOL_READ_ONLY_TOOLS);

export function isMetricoolReadOnlyTool(name) {
  return typeof name === "string" && metricoolReadOnlyToolNames.has(name);
}

export function assertMetricoolToolConfirmation({ name, confirmed, confirmedToolName }) {
  if (isMetricoolReadOnlyTool(name)) return;
  // Generic MCP writes have no reviewed, provider-specific payload schema or
  // verifier-backed human approval proof. A shared admin token and matching tool
  // name are authorization/routing data, not evidence of a human approval.
  const error = new Error(`Aprovação verificável indisponível para executar a ferramenta Metricool "${name}".`);
  error.name = "MetricoolToolConfirmationRequiredError";
  error.status = 503;
  error.code = "METRICOOL_APPROVAL_PROOF_UNAVAILABLE";
  throw error;
}

export function extractMcpError(result) {
  if (!result?.isError) return null;
  const messages = Array.isArray(result.content)
    ? result.content.filter(part => part?.type === "text").map(part => part.text).filter(Boolean)
    : [];
  return messages.join("\n").slice(0, 2000) || "O servidor Metricool MCP marcou a operação como falha sem fornecer detalhes.";
}

export async function callMetricoolTool(client, tool, args = {}) {
  const result = await client.callTool({ name: tool.name, arguments: args });
  const detail = extractMcpError(result);
  if (detail) {
    const error = new Error(detail);
    error.name = "MetricoolToolExecutionError";
    error.toolName = tool.name;
    error.toolArguments = args;
    throw error;
  }
  return result;
}

export function findBrandsTool(tools = []) {
  const matches = tools.filter(tool => /brand|marca/i.test(tool.name + " " + (tool.description || "")));
  return matches.find(tool => /^(get|list|retrieve|fetch)[_-]?(account[_-]?)?brands?$/i.test(tool.name))
    || matches.find(tool => /\b(list|retrieve|fetch|return)\b.{0,50}\bbrands?\b/i.test(tool.description || ""))
    || null;
}

export function requiredToolArguments(tool) {
  const schema = tool?.inputSchema || { type: "object", properties: {} };
  return Array.isArray(schema.required) ? schema.required : [];
}

export function hasOAuthCredentials(tokens) {
  return Boolean(
    tokens && typeof tokens === "object" &&
    (tokens.access_token || tokens.refresh_token)
  );
}

// Scheduled-post discovery is intentionally limited to the documented read-only
// API and its known legacy equivalent. Never choose a similarly named writer.
const CURRENT_SCHEDULED_FIELDS = {
  brandId: "string",
  fromDate: "string",
  toDate: "string",
  timezone: "string"
};
const LEGACY_SCHEDULED_FIELDS = {
  blog_id: "integer",
  start: "string",
  end: "string",
  timezone: "string"
};

function hasCompatibleSchema(tool, fields, optionalBooleanField) {
  const schema = tool?.inputSchema;
  const properties = schema?.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return false;
  if (!Object.entries(fields).every(([name, type]) => properties[name]?.type === type)) return false;
  if (optionalBooleanField && properties[optionalBooleanField] && properties[optionalBooleanField].type !== "boolean") return false;
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.keys(fields).every(name => required.includes(name));
}

export function findScheduledPostsTool(tools = []) {
  // Prefer the current documented camelCase name if both are advertised.
  return tools.find(tool => tool?.name === "getScheduledPosts" &&
    hasCompatibleSchema(tool, CURRENT_SCHEDULED_FIELDS, "extendedRange")) ||
    tools.find(tool => tool?.name === "get_scheduled_posts" &&
      hasCompatibleSchema(tool, LEGACY_SCHEDULED_FIELDS, "extendedRange")) || null;
}

const QUERY_FIELDS = new Set(["blog_id", "start", "end", "timezone", "extendedRange"]);

export function validateScheduledPostsQuery(query = {}) {
  const unknown = Object.keys(query).filter(key => !QUERY_FIELDS.has(key));
  if (unknown.length) return { error: `Parâmetro(s) não reconhecido(s): ${unknown.join(", ")}.` };

  const scalar = name => typeof query[name] === "string" && query[name].trim() ? query[name].trim() : null;
  const brandId = scalar("blog_id");
  const start = scalar("start");
  const end = scalar("end");
  const timezone = scalar("timezone");
  if (!brandId || !/^\d+$/.test(brandId) || !/[1-9]/.test(brandId)) {
    return { error: "blog_id é obrigatório e deve ser um identificador positivo." };
  }
  if (!start || !isCalendarDate(start)) return { error: "start deve ser uma data válida no formato YYYY-MM-DD." };
  if (!end || !isCalendarDate(end)) return { error: "end deve ser uma data válida no formato YYYY-MM-DD." };
  if (start > end) return { error: "start não pode ser posterior a end." };
  if (!timezone || timezone.length > 64 || !isTimeZone(timezone)) {
    return { error: "timezone deve ser um identificador IANA válido, por exemplo America/Sao_Paulo." };
  }

  let extendedRange = false;
  if (Object.hasOwn(query, "extendedRange")) {
    if (query.extendedRange === "true") extendedRange = true;
    else if (query.extendedRange !== "false") return { error: "extendedRange deve ser true ou false." };
  }
  return { value: { brandId, start, end, timezone, extendedRange } };
}

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isTimeZone(value) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const nextLocalDate = date => {
  const next = new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000);
  return `${String(next.getUTCFullYear()).padStart(4, "0")}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
};

function utcTimestamp(year, month, day, hour, minute, second, millisecond) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millisecond);
  return date.getTime();
}

// Find the first instant whose local calendar date is the requested date.
// This also handles midnight DST gaps/overlaps (including historical zones),
// unlike assuming that every local day starts at UTC midnight plus an offset.
function startOfLocalDate(date, timeZone) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23"
  });
  const localDate = timestamp => {
    const parts = Object.fromEntries(format.formatToParts(new Date(timestamp))
      .filter(part => part.type !== "literal").map(part => [part.type, part.value]));
    return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
  };
  const utcMidnight = Date.parse(`${date}T00:00:00.000Z`);
  let low = utcMidnight - 48 * 60 * 60 * 1000;
  let high = utcMidnight + 48 * 60 * 60 * 1000;
  if (localDate(low) >= date || localDate(high) < date) {
    throw new RangeError(`Não foi possível localizar o início do dia ${date} em ${timeZone}.`);
  }
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (localDate(middle) >= date) high = middle;
    else low = middle;
  }
  if (localDate(high) !== date) {
    throw new RangeError(`A data ${date} não existe no fuso ${timeZone}.`);
  }
  return high;
}

function isoWithLocalOffset(timestamp, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    fractionalSecondDigits: 3, hourCycle: "h23"
  });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(timestamp))
    .filter(part => part.type !== "literal").map(part => [part.type, part.value]));
  const localAsUtc = utcTimestamp(Number(parts.year), Number(parts.month), Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second), Number(parts.fractionalSecond));
  const offsetSeconds = Math.round((localAsUtc - timestamp) / 1000);
  const sign = offsetSeconds >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetSeconds);
  const hours = String(Math.floor(absolute / 3600)).padStart(2, "0");
  const minutes = String(Math.floor((absolute % 3600) / 60)).padStart(2, "0");
  const seconds = absolute % 60;
  const offset = `${sign}${hours}:${minutes}${seconds ? `:${String(seconds).padStart(2, "0")}` : ""}`;
  return `${String(parts.year).padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}${offset}`;
}

export function scheduledPostsDateRange(start, end, timeZone) {
  const from = startOfLocalDate(start, timeZone);
  const to = startOfLocalDate(nextLocalDate(end), timeZone) - 1;
  return { fromDate: isoWithLocalOffset(from, timeZone), toDate: isoWithLocalOffset(to, timeZone) };
}
