import { findScheduledPostsTool, requiredToolArguments, validateScheduledPostsQuery } from "./metricool-tools.js";

export function createScheduledPostsToolError(message, toolArguments = null) {
  const error = new Error(message);
  error.name = "MetricoolToolExecutionError";
  error.toolName = "get_scheduled_posts";
  error.toolArguments = toolArguments;
  return error;
}

export async function fetchScheduledPosts(client, args, callTool) {
  const { tools = [] } = await client.listTools();
  const tool = findScheduledPostsTool(tools);
  if (!tool) {
    throw createScheduledPostsToolError(
      "O Metricool MCP não anunciou get_scheduled_posts com o schema esperado.",
      { expectedArguments: ["blog_id", "start", "end", "timezone", "extendedRange"] }
    );
  }
  const missing = requiredToolArguments(tool).filter(name => !Object.hasOwn(args, name));
  if (missing.length) {
    throw createScheduledPostsToolError(
      "A ferramenta get_scheduled_posts exige argumentos adicionais não fornecidos.",
      { missingRequiredArguments: missing }
    );
  }
  const toolArguments = { ...args, timezone: encodeURIComponent(args.timezone) };
  const result = await callTool(client, tool, toolArguments);
  const failureText = Array.isArray(result?.content)
    ? result.content
      .filter(part => part?.type === "text" && typeof part.text === "string")
      .map(part => part.text)
      .find(text => /Failed to get scheduled posts/i.test(text))
    : null;
  if (failureText) throw createScheduledPostsToolError(failureText, toolArguments);

  return { ok: true, tool: tool.name, result };
}

export function registerScheduledPostsRoute({ app, requireAdmin, withMetricool, callTool }) {
  app.get("/api/metricool/scheduled-posts", requireAdmin, (req, res) => {
    const { value, error } = validateScheduledPostsQuery(req.query || {});
    if (error) return res.status(400).json({ error });
    return withMetricool(req, res, client => fetchScheduledPosts(client, value, callTool));
  });
}
