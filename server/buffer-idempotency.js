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
export async function runIdempotentBufferWrite({ store, intentId, payload, execute, verifyCompleted = null, clock = () => Date.now() }) {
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

  if (prior?.status === "completed" && typeof verifyCompleted === "function") {
    // A completed intent only suppresses a re-run while its post still
    // exists. If the operator deleted the post from the Buffer queue (e.g.
    // to recreate it after reconnecting a channel), the same deterministic
    // intent must be allowed to create it again instead of returning the
    // stale result forever. Verification failure fails closed: never create
    // when existence cannot be proven either way.
    let exists;
    try {
      exists = await verifyCompleted(prior.result);
    } catch {
      throw namedError("BufferQueueVerificationError",
        "Não foi possível verificar se o post anterior ainda existe na fila do Buffer; nada foi criado.");
    }
    if (!exists) {
      let reclaimed = false;
      await store.update(state => {
        state.intents ||= {};
        const record = state.intents[intentId];
        if (record?.status === "completed" &&
            record.result?.post?.id === prior.result?.post?.id) {
          state.intents[intentId] = { fingerprint, status: "in_progress", created_at: clock() };
          reclaimed = true;
        }
      });
      if (!reclaimed) {
        throw namedError("BufferWriteIndeterminateError",
          "O estado desta intenção mudou durante a verificação; reconcilie antes de qualquer nova ação.");
      }
      prior = null;
    }
  }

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
