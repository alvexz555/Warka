import { createHash } from "node:crypto";
import { fail } from "./metricool-buffer-intent-errors.js";

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);
  fail("invalid_payload", "O conteúdo da intenção não é JSON válido.");
}

export function digest(value) {
  return createHash("sha256").update(canonical(value), "utf8").digest("hex");
}

export function normalizePayload(raw) {
  if (!isRecord(raw)) fail("invalid_payload", "Payload Buffer inválido.");
  const allowed = new Set(["organizationId", "channelId", "text", "mode", "dueAt", "schedulingType", "asset"]);
  if (Object.keys(raw).some(key => !allowed.has(key))) fail("invalid_payload", "Payload Buffer contém campos não permitidos.");
  const id = value => typeof value === "string" && value.trim().length > 0 && value.length <= 256;
  if (!id(raw.organizationId) || !id(raw.channelId) || typeof raw.text !== "string" ||
      !raw.text.trim() || raw.text.length > 10_000 ||
      !["addToQueue", "customScheduled"].includes(raw.mode) ||
      !["automatic", "notification"].includes(raw.schedulingType)) {
    fail("invalid_payload", "Payload Buffer incompleto ou inválido.");
  }
  const payload = {
    organizationId: raw.organizationId.trim(),
    channelId: raw.channelId.trim(),
    text: raw.text,
    mode: raw.mode,
    schedulingType: raw.schedulingType
  };
  if (raw.mode === "addToQueue") {
    if (Object.hasOwn(raw, "dueAt")) fail("invalid_payload", "Fila automática não aceita dueAt.");
  } else {
    if (typeof raw.dueAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw.dueAt) ||
        !Number.isFinite(Date.parse(raw.dueAt)) || new Date(Date.parse(raw.dueAt)).toISOString().slice(0, 19) !== raw.dueAt.slice(0, 19)) {
      fail("invalid_payload", "Horário programado inválido.");
    }
    payload.dueAt = raw.dueAt;
  }
  if (Object.hasOwn(raw, "asset")) {
    const asset = raw.asset;
    if (!isRecord(asset) || Object.keys(asset).some(key => !["id", "kind"].includes(key)) ||
        typeof asset.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(asset.id) ||
        !["image", "video"].includes(asset.kind)) {
      fail("invalid_payload", "Identidade da mídia Buffer inválida.");
    }
    payload.asset = { id: asset.id, kind: asset.kind };
  }
  return payload;
}
