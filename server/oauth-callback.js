// The MCP SDK expects the authorization code itself, not the full callback query.
export async function finishMetricoolAuthorization(transport, code) {
  if (typeof code !== "string" || !code.trim()) {
    throw new TypeError("Código OAuth inválido ou ausente.");
  }
  await transport.finishAuth(code);
}
