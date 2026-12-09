export function extractMcpError(result) {
  if (!result?.isError) return null;
  const messages = Array.isArray(result.content)
    ? result.content.filter(part => part?.type === "text").map(part => part.text).filter(Boolean)
    : [];
  return messages.join("\n").slice(0, 2000) || "O servidor Metricool MCP marcou a operação como falha sem fornecer detalhes.";
}

export function findBrandsTool(tools = []) {
  const matches = tools.filter(tool => /brand|marca/i.test(tool.name + " " + (tool.description || "")));
  return matches.find(tool => /^(get|list)[_-]?brands?$/i.test(tool.name))
    || matches.find(tool => /get[_-]?brands|list[_-]?brands/i.test(tool.name))
    || matches[0]
    || null;
}

export function requiredToolArguments(tool) {
  const schema = tool?.inputSchema || { type: "object", properties: {} };
  return Array.isArray(schema.required) ? schema.required : [];
}
