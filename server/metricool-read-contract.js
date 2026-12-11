import { isCalendarDate, isTimeZone } from "./metricool-date-utils.js";

// Scheduled-post discovery accepts only locally reviewed read contracts.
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
  const rootKeys = new Set(["type", "required", "properties", "additionalProperties"]);
  if (schema?.type !== "object" || !properties || typeof properties !== "object" || Array.isArray(properties)) return false;
  if (Object.keys(schema).some(key => !rootKeys.has(key)) ||
      (Object.hasOwn(schema, "additionalProperties") && schema.additionalProperties !== false)) return false;
  const expectedNames = [...Object.keys(fields), ...(optionalBooleanField ? [optionalBooleanField] : [])];
  if (Object.keys(properties).some(name => !expectedNames.includes(name))) return false;
  for (const [name, type] of Object.entries(fields)) {
    const property = properties[name];
    if (!property || typeof property !== "object" || property.type !== type) return false;
    const allowedPropertyKeys = name === "blog_id" ? new Set(["type", "minimum"]) : new Set(["type"]);
    if (Object.keys(property).some(key => !allowedPropertyKeys.has(key))) return false;
    if (name === "blog_id" && property.minimum !== undefined && property.minimum !== 1) return false;
  }
  if (optionalBooleanField && properties[optionalBooleanField]) {
    const property = properties[optionalBooleanField];
    if (property.type !== "boolean" || Object.keys(property).some(key => key !== "type")) return false;
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (required.some(name => !Object.hasOwn(fields, name)) ||
      !Object.keys(fields).every(name => required.includes(name))) return false;
  if (optionalBooleanField && required.includes(optionalBooleanField)) return false;
  return true;
}

export function findScheduledPostsTool(tools = []) {
  // These exact input contracts are the only scheduled-post forms Warka accepts.
  // Similar names, extra fields, widened schemas, and unreviewed variants fail closed.
  return tools.find(tool => tool?.name === "getScheduledPosts" &&
    !isSuspiciousReadDescription(tool.description) &&
    hasCompatibleSchema(tool, CURRENT_SCHEDULED_FIELDS, "extendedRange")) ||
    tools.find(tool => tool?.name === "get_scheduled_posts" &&
      !isSuspiciousReadDescription(tool.description) &&
      hasCompatibleSchema(tool, LEGACY_SCHEDULED_FIELDS, "extendedRange")) || null;
}

function isSuspiciousReadDescription(description) {
  if (typeof description !== "string") return false;
  return /\b(?:creat|publish|send|upload|delet|remov|updat|modif|edit|cancel|chang|writ|mutat)\w*\b|\b(?:schedule|post)(?:s|d|ing)?\s+(?:a|an|the|new|content|to)\b/i.test(description);
}

function isZeroArgumentBrandsTool(tool) {
  const schema = tool?.inputSchema;
  const allowedRootKeys = new Set(["type", "properties", "required", "additionalProperties"]);
  return tool?.name === "get_brands" && schema?.type === "object" &&
    Object.keys(schema).every(key => allowedRootKeys.has(key)) &&
    schema?.properties && typeof schema.properties === "object" &&
    !Array.isArray(schema.properties) && Object.keys(schema.properties).length === 0 &&
    (!Object.hasOwn(schema, "required") || (Array.isArray(schema.required) && schema.required.length === 0)) &&
    (!Object.hasOwn(schema, "additionalProperties") || schema.additionalProperties === false) &&
    !isSuspiciousReadDescription(tool.description);
}

function knownReadToolSchema(tool) {
  if (!tool || isSuspiciousReadDescription(tool.description)) return false;
  if (isZeroArgumentBrandsTool(tool)) return true;
  return Boolean(findScheduledPostsTool([tool]));
}

function invalidToolCall(message, status, code) {
  const error = new Error(message);
  error.name = "MetricoolToolExecutionError";
  error.status = status;
  error.code = code;
  throw error;
}

function validateKnownReadArguments(tool, args) {
  if (!knownReadToolSchema(tool)) {
    invalidToolCall(
      `A ferramenta Metricool "${tool?.name || "(sem nome)"}" não corresponde a um schema de leitura estritamente revisado; execução bloqueada.`,
      503, "METRICOOL_READ_SCHEMA_UNSUPPORTED"
    );
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    invalidToolCall("Argumentos de leitura Metricool inválidos.", 400, "METRICOOL_READ_ARGUMENTS_INVALID");
  }
  if (tool.name === "get_brands") {
    if (Object.keys(args).length !== 0) {
      invalidToolCall("get_brands só pode ser chamado sem argumentos nesta integração.", 400, "METRICOOL_READ_ARGUMENTS_INVALID");
    }
    return;
  }

  const current = tool.name === "getScheduledPosts";
  const required = current
    ? ["brandId", "fromDate", "toDate", "timezone"]
    : ["blog_id", "start", "end", "timezone"];
  const allowed = [...required, "extendedRange"];
  if (Object.keys(args).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(args, key))) {
    invalidToolCall("Argumentos não correspondem ao contrato estrito da consulta de agendamentos.", 400, "METRICOOL_READ_ARGUMENTS_INVALID");
  }
  if (Object.hasOwn(args, "extendedRange") && typeof args.extendedRange !== "boolean") {
    invalidToolCall("extendedRange deve ser booleano.", 400, "METRICOOL_READ_ARGUMENTS_INVALID");
  }
  const validDate = value => typeof value === "string" && isCalendarDate(value);
  const validTimestamp = value => typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value));
  const validZone = value => {
    if (typeof value !== "string") return false;
    const decoded = value.includes("%") ? (() => { try { return decodeURIComponent(value); } catch { return ""; } })() : value;
    return isTimeZone(decoded);
  };
  if (current) {
    if (typeof args.brandId !== "string" || !/^[1-9]\d*$/.test(args.brandId) ||
        !validTimestamp(args.fromDate) || !validTimestamp(args.toDate) ||
        Date.parse(args.fromDate) > Date.parse(args.toDate) || !validZone(args.timezone)) {
      invalidToolCall("brandId, intervalo ISO com fuso e timezone devem ser válidos.", 400, "METRICOOL_READ_ARGUMENTS_INVALID");
    }
  } else if (!Number.isSafeInteger(args.blog_id) || args.blog_id <= 0 ||
      !validDate(args.start) || !validDate(args.end) || args.start > args.end || !validZone(args.timezone)) {
    invalidToolCall("blog_id, datas e timezone devem ser válidos para a consulta legada.", 400, "METRICOOL_READ_ARGUMENTS_INVALID");
  }
}

export function assertMetricoolReadOnlyToolCall(tool, args) {
  validateKnownReadArguments(tool, args);
}

