// These names are only candidates: the server still requires a reviewed local
// schema/argument contract before a read call can reach the MCP provider.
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

export { assertMetricoolReadOnlyToolCall, findScheduledPostsTool } from "./metricool-read-contract.js";
export { scheduledPostsDateRange, validateScheduledPostsQuery } from "./metricool-date-utils.js";
