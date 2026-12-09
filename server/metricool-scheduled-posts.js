import { findScheduledPostsTool, requiredToolArguments, scheduledPostsDateRange, validateScheduledPostsQuery } from "./metricool-tools.js";

export function createScheduledPostsToolError(message, toolArguments = null, toolName = "getScheduledPosts") {
  const error = new Error(message);
  error.name = "MetricoolToolExecutionError";
  error.toolName = toolName;
  error.toolArguments = toolArguments;
  return error;
}

export async function fetchScheduledPosts(client, args, callTool) {
  const { tools = [] } = await client.listTools();
  const tool = findScheduledPostsTool(tools);
  if (!tool) {
    throw createScheduledPostsToolError(
      "O Metricool MCP não anunciou getScheduledPosts nem o fallback get_scheduled_posts com schema compatível.",
      { expectedArguments: ["brandId", "fromDate", "toDate", "timezone", "extendedRange"] }
    );
  }
  const { fromDate, toDate } = scheduledPostsDateRange(args.start, args.end, args.timezone);
  const current = tool.name === "getScheduledPosts";
  const legacyBlogId = Number(args.brandId);
  if (!current && !Number.isSafeInteger(legacyBlogId)) {
    throw createScheduledPostsToolError(
      "O identificador da marca não pode ser representado com segurança pelo schema legado.",
      { brandId: args.brandId }, tool.name
    );
  }
  const toolArguments = current
    ? { brandId: String(args.brandId), fromDate, toDate, timezone: args.timezone }
    : { blog_id: legacyBlogId, start: args.start, end: args.end, timezone: encodeURIComponent(args.timezone), extendedRange: Boolean(args.extendedRange) };
  if (current && (args.extendedRange || requiredToolArguments(tool).includes("extendedRange"))) toolArguments.extendedRange = Boolean(args.extendedRange);

  const missing = requiredToolArguments(tool).filter(name => !Object.hasOwn(toolArguments, name));
  if (missing.length) {
    throw createScheduledPostsToolError(
      `A ferramenta ${tool.name} exige argumentos adicionais não fornecidos.`,
      { missingRequiredArguments: missing }, tool.name
    );
  }
  const result = await callTool(client, tool, toolArguments);
  const failureText = Array.isArray(result?.content)
    ? result.content
      .filter(part => part?.type === "text" && typeof part.text === "string")
      .map(part => part.text)
      .find(text => /Failed to get scheduled posts/i.test(text))
    : null;
  if (failureText) throw createScheduledPostsToolError(failureText, toolArguments, tool.name);

  return { ok: true, tool: tool.name, result };
}

export function registerScheduledPostsRoute({ app, requireAdmin, withMetricool, callTool }) {
  app.get("/api/metricool/scheduled-posts", requireAdmin, (req, res) => {
    const { value, error } = validateScheduledPostsQuery(req.query || {});
    if (error) return res.status(400).json({ error });
    return withMetricool(req, res, client => fetchScheduledPosts(client, value, callTool));
  });
}
