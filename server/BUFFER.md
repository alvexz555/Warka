# Buffer backend

A integração Buffer é separada do Metricool. As rotas de leitura usam a API oficial GraphQL Buffer em `https://api.buffer.com`; a suíte local substitui `fetch` e não publica nem agenda conteúdo real. **A criação de posts está atualmente bloqueada fail-closed**: `POST /api/buffer/posts` responde `503 {"error":"approval_proof_unavailable"}` antes de qualquer mutation, mesmo com `confirmed: true` e `Idempotency-Key`. Não há prova de aprovação humana verificável conectada a essa rota. `POST /api/buffer/assets` continua sendo uma operação de upload separada quando Buffer estiver configurado; não cria nem agenda posts e não deve ser confundida com um fluxo aprovado de publicação.

## Configuração

Registre no Buffer um OAuth client **confidencial** (Settings → API) e cadastre o redirect URI HTTPS exato. Configure no ambiente do servidor:

- `BUFFER_CLIENT_ID` — ID público do client.
- `BUFFER_CLIENT_SECRET` — segredo confidencial; nunca enviar ao browser nem incluir no repositório.
- `BUFFER_REDIRECT_URI` — URI HTTPS registrada, normalmente `https://<origem-publica>/api/buffer/callback`.
- `WARKA_ENCRYPTION_KEY` — segredo de pelo menos 32 bytes para cifrar tokens e estado OAuth com AES-256-GCM.
- `DATABASE_URL` — obrigatório em produção para armazenamento durável e concorrência entre múltiplos workers. Cria/usa a tabela `warka_buffer_oauth_state`.
- `WARKA_ADMIN_TOKEN` — necessário para todas as rotas privadas.
- `WARKA_ALLOWED_ORIGIN` — origem HTTPS permitida para chamadas browser e verificações de origem em POST.
- `BUFFER_PERSONAL_API_KEY` — opcional; chave pessoal Buffer mantida apenas no servidor, com acesso `insightsRead`. Necessária para métricas: OAuth App Clients não podem conceder esse scope. Não solicite nem coloque a chave no frontend, em URL ou em logs. Sem ela, a rota de analytics responde `503 {"error":"not_configured"}`; o restante da integração OAuth continua funcionando.

Somente fora de produção, sem `DATABASE_URL`, o backend persiste em `BUFFER_TOKEN_STORE_PATH` ou, por omissão, `${DATA_DIR || ./data}/buffer-oauth.enc`. O arquivo é cifrado, escrito atomicamente e com permissões `0600`; em hospedagem com disco efêmero, monte um disco persistente ou configure Postgres antes de conectar a conta. Perder/trocar a chave de cifragem impede recuperar a conexão.

O OAuth pede e valida todos os scopes `account:read posts:read posts:write offline_access`; reconecte a conta para conceder os escopos se uma autorização antiga não os tiver. O callback é público por necessidade do OAuth, mas exige `state` aleatório, de uso único e validade de 10 minutos; o verifier PKCE fica apenas no armazenamento servidor.

## Rotas e contratos

Rotas privadas usam Bearer administrativo, enviam `Cache-Control: no-store` e não aceitam autenticação por cookie. POSTs exigem `application/json`; quando houver `Origin`, ele precisa corresponder exatamente à origem de `WARKA_ALLOWED_ORIGIN`. `Sec-Fetch-Site: cross-site` é rejeitado. A autenticação explícita via header, JSON (que força preflight cross-origin) e validação de origem são as proteções CSRF para as operações de escrita.

- `GET /api/buffer/status` → `{ connected, configured, expiresAt, scopes }`. Nenhuma resposta contém access/refresh token ou client secret.
- `POST /api/buffer/connect` → `{ url }`. Usa Authorization Code, client confidencial, PKCE `S256` e os scopes acima.
- `GET /api/buffer/callback` → valida e consome `code`/`state` uma vez, troca tokens e responde com redirect 303 para uma página estática sem query.
- `GET /api/buffer/channels` → `{ channels:[{ id, name, displayName, service, type, hasActiveMemberDevice, organizationId }] }`. O backend agrega canais consultando cada organização retornada por `account.organizations`; `organizationId` vem da consulta escopada, nunca do browser.
- `GET /api/buffer/scheduled` → `{ posts:[{ id, text, dueAt, channel:{ name, service } }], truncated }`.
- `GET /api/buffer/analytics?organizationId=<id>&channelId=<id>[&startDateTime=<ISO-8601>&endDateTime=<ISO-8601>]` → `{ organizationId, channelId, period:{ startDateTime, endDateTime }, metrics:[{ type, value, unit }], metricsUpdatedAt }`. `organizationId` e `channelId` são obrigatórios; as datas são opcionais e, sem valores informados, abrangem os 30 dias anteriores até o momento atual. Se apenas `endDateTime` for enviado, o início será 30 dias antes; se apenas `startDateTime` for enviado, o fim será agora. Os horários devem incluir fuso; o fim não pode estar no fut