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

// Deliberately match the documented read-only operation by exact name and schema;
// do not infer a similarly described mutating tool.
const SCHEDULED_POST_ARGUMENTS = ["blog_id", "start", "end", "timezone", "extendedRange"];

export function findScheduledPostsTool(tools = []) {
  return tools.find(tool => {
    if (tool?.name !== "get_scheduled_posts") return false;
    const properties = tool?.inputSchema?.properties;
    return Boolean(properties && typeof properties === "object" &&
      SCHEDULED_POST_ARGUMENTS.every(name => Object.hasOwn(properties, name)));
  }) || null;
}

export function validateScheduledPostsQuery(query = {}) {
  const allowed = new Set([...SCHEDULED_POST_ARGUMENTS]);
  const keys = Object.keys(query);
  const unknown = keys.filter(key => !allowed.has(key));
  if (unknown.length) return { error: `Parâmetro(s) não reconhecido(s): ${unknown.join(", ")}.` };

  const scalar = name => {
    const value = query[name];
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  const blogIdText = scalar("blog_id");
  const blogId = blogIdText && /^\d+$/.test(blogIdText) ? Number(blogIdText) : NaN;
  const start = scalar("start");
  const end = scalar("end");
  const timezone = scalar("timezone");
  if (!Number.isSafeInteger(blogId) || blogId <= 0) {
    return { error: "blog_id é obrigatório e deve ser um inteiro positivo seguro." };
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
  return { value: { blog_id: blogId, start, end, timezone, extendedRange } };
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
