export class BufferFallbackIntentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BufferFallbackIntentError";
    this.code = code;
  }
}

export function fail(code, message) {
  throw new BufferFallbackIntentError(code, message);
}
