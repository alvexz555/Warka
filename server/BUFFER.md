# Buffer backend (somente leitura)

A integração Buffer é independente do Metricool e não altera nem publica conteúdo. Este backend solicita exclusivamente `account:read posts:read offline_access`, persiste a autorização no servidor e envia somente queries GraphQL de leitura para `https://api.buffer.com`.

## Configuração

Registre no Buffer um OAuth client **confidencial** (Settings → API) e cadastre o redirect URI HTTPS exato. Configure no ambiente do servidor:

- `BUFFER_CLIENT_ID` — ID público do client.
- `BUFFER_CLIENT_SECRET` — segredo confidencial; nunca enviar ao browser nem incluir no repositório.
- `BUFFER_REDIRECT_URI` — URI HTTPS registrada, normalmente `https://<origem-publica>/api/buffer/callback`.
- `WARKA_ENCRYPTION_KEY` — segredo de pelo menos 32 bytes para cifrar tokens e estado OAuth com AES-256-GCM.
- `DATABASE_URL` — obrigatório em produção para armazenamento durável e concorrência entre múltiplos workers. Cria/usa a tabela `warka_buffer_oauth_state`.

Somente fora de produção, sem `DATABASE_URL`, o backend persiste em `BUFFER_TOKEN_STORE_PATH` ou, por omissão, `${DATA_DIR || ./data}/buffer-oauth.enc`. O arquivo é cifrado, escrito atomicamente e com permissões `0600`; em hospedagem com disco efêmero, monte um disco persistente ou configure Postgres antes de conectar a conta. Perder/trocar a chave de cifragem impede recuperar a conexão.

O servidor deve ter `WARKA_ADMIN_TOKEN` configurado: status, connect e scheduled passam pelo middleware administrativo já usado pelo backend. O callback Buffer é público por necessidade do OAuth, mas exige `state` aleatório, de uso único e validade de 10 minutos; o verifier PKCE fica apenas no armazenamento servidor.

## Rotas e contrato

Todas as rotas privadas enviam `Cache-Control: no-store` e aceitam o Bearer administrativo do backend.

- `GET /api/buffer/status` → `{ connected, configured, expiresAt, scopes }`. Enquanto incompleto: `{ connected:false, configured:false, missing:[...] }`. Nenhuma resposta contém access/refresh token ou client secret.
- `POST /api/buffer/connect` → `{ url }`. A URL usa Authorization Code, client confidencial, PKCE `S256`, `state` e apenas `account:read posts:read offline_access`.
- `GET /api/buffer/callback` → valida e consome o `code`/`state` uma vez, troca por tokens e responde com redirect 303 para uma página estática sem query. Nunca ecoa `code`, `state`, parâmetros de erro, tokens ou mensagens da API; após sucesso, o frontend pode consultar `/status`.
- `GET /api/buffer/scheduled` → `{ posts:[{ id, text, dueAt, channel:{ name, service } }], truncated }`. As datas vêm de `Post.dueAt` e são retornadas como ISO string da API.

Falhas em API/GraphQL retornam códigos genéricos (`buffer_unavailable`, `buffer_query_failed`, `scope_denied`, etc.), sem refletir corpo upstream, query, segredo ou token. `401/403` de API indicam reautorização/escopo; resposta GraphQL inválida e cursor inválido são tratados explicitamente.

## Consulta e limites

A API oficial exige `PostsInput.organizationId`; a implementação lê `account.organizations`, consulta cada organização, filtra por `PostsFiltersInput.status: [scheduled]` e omite itens sem `dueAt` válido. A validação com uma conta real ainda é necessária.

A consulta usa cursor Relay (`first: 50`, `after`) em ordem de páginas, com máximo de 20 páginas por organização e 1.000 posts no total por requisição. `truncated:true` sinaliza que o limite interno foi atingido. Resultados são ordenados por `dueAt` ascendente. O token é renovado pouco antes de expirar; como refresh tokens Buffer são de uso único, a rotação completa é gravada antes da chamada GraphQL e serializada sob lock de linha no Postgres.

## Segurança / escopo

Não há mutations, publicação, edição, deleção, desconexão ou endpoint para alterar posts. Os únicos campos de post lidos são `id`, `text`, `dueAt` e `channel { name service }`. Os tokens cifrados ficam só no storage servidor; `status` apresenta apenas expiração e nomes de scopes. Em produção com mais de um processo, use Postgres: o fallback em arquivo protege dados em repouso, mas sua serialização é local ao processo.

## Testes

`node --test test/server-buffer.test.js` roda a suíte unitária com respostas de rede simuladas. Os testes cobrem PKCE/state/replay, armazenamento cifrado, status sem segredos, paginação, refresh token de uso único, rotas protegidas e callback sem vazamento.
