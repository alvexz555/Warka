import { callMetricoolTool, requiredToolArguments } from "./metricool-tools.js";

const MAX_MCP_CALLS_PER_REQUEST = 1;
const MAX_BRANDS = 100;
const MAX_MCP_TEXT_LENGTH = 64_000;
const MAX_BRAND_ID_LENGTH = 64;
const MAX_BRAND_NAME_LENGTH = 160;
const DOCUMENTED_BRAND_FIELDS = new Set(["id", "label", "userId", "networks", "timezone"]);
const READ_TOOL_DECLARATIONS = Object.freeze([
  {
    type: "function",
    name: "metricool_get_brands",
    description: "Read the connected Metricool account's brands. This lookup is read-only.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  }
]);

function plainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function safeFailure(code, tool) {
  const error = new Error("A consulta de leitura Metricool falhou ou foi recusada.");
  error.name = "GeminiToolExecutionError";
  error.status = 502;
  error.code = code;
  error.toolName = tool;
  return error;
}

// Public Metricool MCP documentation describes get_brands as a list of records
// containing id, label, userId, networks and timezone. Only id + label (renamed
// to name) cross the Gemini boundary; all other documented fields are discarded.
// Unknown keys/shapes fail closed. No live account/API response is used here.
function minimizeBrandsResult(result) {
  if (!plainObject(result) || !Array.isArray(result.content) || result.content.length !== 1 ||
      !plainObject(result.content[0]) || result.content[0].type !== "text" ||
      typeof result.content[0].text !== "string" || result.content[0].text.length > MAX_MCP_TEXT_LENGTH) {
    throw safeFailure("invalid_brand_result", "get_brands");
  }

  let records;
  try {
    records = JSON.parse(result.content[0].text);
  } catch {
    throw safeFailure("invalid_brand_result", "get_brands");
  }
  if (!Array.isArray(records) || records.length > MAX_BRANDS) {
    throw safeFailure("invalid_brand_result", "get_brands");
  }

  const minimized = [];
  for (const record of records) {
    if (!plainObject(record) || Object.keys(record).some(key => !DOCUMENTED_BRAND_FIELDS.has(key)) ||
        !Object.hasOwn(record, "id") || !Object.hasOwn(record, "label")) {
      throw safeFailure("invalid_brand_result", "get_brands");
    }
    const id = record.id;
    const name = record.label;
    const validId = (Number.isSafeInteger(id) && id > 0) ||
      (typeof id === "string" && id.length > 0 && id.length <= MAX_BRAND_ID_LENGTH && /^[1-9]\d*$/.test(id));
    if (!validId || typeof name !== "string" || !name.trim() || name.length > MAX_BRAND_NAME_LENGTH ||
        /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)) {
      throw safeFailure("invalid_brand_result", "get_brands");
    }
    minimized.push({ id, name: name.trim() });
  }

  // Guard the exact value subsequently serialized for Gemini as a second bound.
  if (JSON.stringify(minimized).length > 24_000) {
    throw safeFailure("invalid_brand_result", "get_brands");
  }
  return minimized;
}

export function createGeminiMetricoolTools({ getClient }) {
  return {
    declarations: READ_TOOL_DECLARATIONS,
    createRequestTools() {
      let clientPromise;
      let toolsPromise;
      let brandResult;
      let mcpCalls = 0;
      const getClientOnce = () => clientPromise ||= Promise.resolve().then(getClient);
      const getToolsOnce = async () => {
        if (!toolsPromise) toolsPromise = getClientOnce().then(async client => {
          const discovery = await client.listTools();
          return { client, tools: Array.isArray(discovery?.tools) ? discovery.tools : [] };
        });
        return toolsPromise;
      };
      const loadBrands = async () => {
        if (brandResult) return brandResult;
        const { client, tools } = await getToolsOnce();
        const tool = tools.find(candidate => candidate?.name === "get_brands");
        const schema = tool?.inputSchema;
        if (!tool || schema?.type !== "object" || !plainObject(schema.properties) ||
            Object.keys(schema.properties).length || requiredToolArguments(tool).length) {
          throw safeFailure("readonly_tool_unavailable", "get_brands");
        }
        if (mcpCalls >= MAX_MCP_CALLS_PER_REQUEST) {
          throw safeFailure("tool_limit_exceeded", "get_brands");
        }
        mcpCalls += 1;
        try {
          const rawResult = await callMetricoolTool(client, tool, {});
          brandResult = minimizeBrandsResult(rawResult);
          return brandResult;
        } catch (error) {
          if (error?.name === "GeminiToolExecutionError") throw error;
          throw safeFailure("metricool_tool_failed", "get_brands");
        }
      };
      return {
        execute: async (name, args) => {
          if (name !== "metricool_get_brands") {
            throw safeFailure("unsupported_tool", typeof name === "string" ? name : null);
          }
          if (!plainObject(args) || Reflect.ownKeys(args).length !== 0) {
            throw safeFailure("invalid_tool_arguments", name);
          }
          return loadBrands();
        }
      };
    }
  };
}
