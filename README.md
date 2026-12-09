# Warka · A.RISE Operations

## Gemini Developer API

The backend includes a server-side adapter for the official Gemini Interactions API.

### Configuration

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Add `GEMINI_API_KEY` to the backend environment (Render environment variables). Never put the key in frontend code, GitHub, or a browser request.
3. Optionally set `GEMINI_MODEL`; the default is `gemini-3.8-flash`.
4. Redeploy the backend after setting the variables.

### Protected endpoints

- `GET /api/gemini/status` reports whether the key is configured and which model is selected.
- `POST /api/gemini/generate` accepts `{"prompt":"..."}` and returns generated text.

Both endpoints require `Authorization: Bearer <WARKA_ADMIN_TOKEN>`. Generation requests use the Interactions API with `store: false`; Warka will own persistent context and memory rather than storing prompts in Gemini. The initial adapter is stateless: each request is independent until Warka Core adds its own context manager.

## Metricool MCP OAuth

The Warka backend connects to the official Metricool MCP endpoint `https://ai.metricool.com/mcp` using the OAuth authorization-code flow with PKCE. It does **not** use the Metricool API key or the `X-Mc-Auth` header. This is the correct route for Metricool Free accounts.

### What is implemented

- OAuth start endpoint that discovers the MCP authorization server and redirects the user to Metricool.
- OAuth callback with one-time state validation and PKCE code exchange through the MCP TypeScript SDK.
- Encrypted-at-rest storage for OAuth client registration and tokens (AES-256-GCM), using PostgreSQL when `DATABASE_URL` is configured and an encrypted local file for development.
- Token refresh through the MCP SDK.
- Authenticated status, brand discovery and tool-call endpoints.
- Local disconnect endpoint. For a full revocation, also remove Warka from the authorized apps in Metricool.

### Deployment requirements

This integration cannot complete OAuth from GitHub Pages alone. Deploy the Node backend on a public HTTPS host with a persistent writable volume.

1. Use Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set `WARKA_PUBLIC_URL` to the backend HTTPS origin, without a trailing slash.
4. Set `WARKA_FRONTEND_URL` to the full Warka frontend URL.
5. Set `WARKA_ALLOWED_ORIGIN` to the exact frontend origin (origin only, no path). For the GitHub Pages project site this is normally `https://alvexz555.github.io`.
6. Generate `WARKA_ENCRYPTION_KEY` with `openssl rand -hex 32`. Keep it stable across restarts and backups. Losing it makes the encrypted OAuth store unreadable.
7. Set `DATABASE_URL` to a durable PostgreSQL connection string. The backend creates its `warka_oauth_state` table automatically and stores one AES-256-GCM encrypted envelope. This is the recommended mode for Render because its free web-service filesystem is ephemeral.
8. Set a long random `WARKA_ADMIN_TOKEN`.
9. For local development without PostgreSQL, leave `DATABASE_URL` empty. The encrypted file fallback writes to `DATA_DIR` (default `./data`).
10. Install and start: `npm install`, `npm test`, `npm start`.
11. Or build and run the included Docker image with a persistent data volume:

    ```sh
    docker build -t warka-backend .
    docker run -d --name warka-backend --restart unless-stopped -p 8787:8787 --env-file .env -v warka-data:/app/data warka-backend
    ```

12. In Warka > Integrações, enter the backend URL and admin token, then click **Conectar Metricool**. Sign in to Metricool and approve access in the browser.

The exact OAuth callback URL is:

```
<WARKA_PUBLIC_URL>/api/metricool/oauth/callback
```

The backend sends this redirect URI during OAuth dynamic client registration. The MCP server/authorization server must support the standard OAuth flow and dynamic client registration for the connection to complete.

### Endpoints

- `GET /api/health`
- `POST /api/metricool/oauth/start` (admin)
- `GET /api/metricool/oauth/callback` (OAuth state protected)
- `POST /api/metricool/oauth/disconnect` (admin)
- `GET /api/metricool/status` (admin)
- `GET /api/metricool/brands` (admin)
- `POST /api/metricool/call` (admin)

Admin endpoints require `Authorization: Bearer <WARKA_ADMIN_TOKEN>`. Never place Metricool OAuth tokens or the encryption key in frontend code. The frontend stores only the Warka admin token in the current browser session.

### Security and operational notes

- Use HTTPS for both frontend and backend.
- Keep the encryption key and admin token in the hosting provider's secret manager.
- Use PostgreSQL and one backend instance for this single-admin deployment. OAuth records are encrypted before they reach PostgreSQL. The local encrypted file fallback is for development only, not Render Free.
- Restrict backend access to the Warka frontend origin.
- The OAuth callback validates a one-time random state before exchanging the authorization code.
- The app does not publish content automatically. Human approval remains required before publishing.
- GitHub Actions runs the backend test suite on pushes and pull requests to `warka-dev`.
- The Metricool Free plan's limits continue to apply after connecting MCP.

### Other services

n8n and FFmpeg remain separate adapters and are not represented as connected until their own credentials and services are configured.
