import { createHash } from "node:crypto";

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function namedError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

export function validateIntentId(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{16,128}$/.test(value);
}

/**
 * Persist a write claim before any upstream work, run it without holding the store lock,
 * then persist its outcome. Any crash or persistence failure leaves a fail-closed claim.
 */
export async function runIdempotentBufferWrite({ store, intentId, payload, execute, clock = () => Date.now() }) {
  if (!validateIntentId(intentId)) {
    throw namedError("BufferInvalidInputError", "Identificador de intenção inválido.");
  }
  let serialized;
  try { serialized = canonical(payload); } catch { serialized = undefined; }
  if (typeof serialized !== "string") throw namedError("BufferInvalidInputError", "Dados da intenção inválidos.");
  const fingerprint = createHash("sha256").update(serialized, "utf8").digest("hex");
  let prior;
  await store.update(state => {
    state.intents ||= {};
    prior = state.intents[intentId] || null;
    if (!prior) state.intents[intentId] = { fingerprint, status: "in_progress", created_at: clock() };
  });

  if (prior) {
    if (prior.fingerprint !== fingerprint) {
      throw namedError("BufferIntentConflictError", "Este identificador já foi usado para outra solicitação.");
    }
    if (prior.status === "completed") return prior.result;
    if (prior.status === "indeterminate" || prior.status === "in_progress") {
      throw namedError("BufferWriteIndeterminateError", "O resultado desta intenção permanece indeterminado; reconcilie-a com segurança antes de qualquer nova ação.");
    }
    throw namedError("BufferIntentAlreadyUsedError", "Esta intenção já foi encerrada e não pode ser executada novamente.");
  }

  let result;
  let failure;
  try {
    result = await execute();
  } catch (error) {
    failure = error;
  }

  const status = failure
    ? (failure.name === "BufferWriteIndeterminateError" ? "indeterminate" : "rejected")
    : "completed";
  try {
    await store.update(state => {
      state.intents ||= {};
      const record = state.intents[intentId];
      // A claim must remain present and match; never overwrite an unexpected record.
      if (!record || record.fingerprint !== fingerprint || record.status !== "in_progress") {
        throw namedError("BufferWriteIndeterminateError", "Não foi possível persistir o resultado da intenção Buffer.");
      }
      if (status === "completed") {
        record.status = status;
        record.result = result;
        record.finished_at = clock();
      } else {
        record.status = status;
        record.error_name = failure.name;
        record.finished_at = clock();
      }
    });
  } catch {
    throw namedError("BufferWriteIndeterminateError", "A operação foi iniciada, mas o resultado não pôde ser salvo com segurança; reconcilie antes de qualquer nova ação.");
  }
  if (failure) throw failure;
  return result;
}
