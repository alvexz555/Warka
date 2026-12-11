# Buffer backend

A integração Buffer é separada do Metricool. A leitura e a escrita usam somente a API oficial GraphQL Buffer em `https://api.buffer.com`; a suíte local substitui `fetch` e não publica nem agenda conteúdo real. A escrita fica disponível em `POST /api/buffer/posts`, protegida por autenticação administrativa e proteção contra CSRF.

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
- `GET /api/buffer/analytics?organizationId=<id>&channelId=<id>[&startDateTime=<ISO-8601>&endDateTime=<ISO-8601>]` → `{ organizationId, channelId, period:{ startDateTime, endDateTime }, metrics:[{ type, value, unit }], metricsUpdatedAt }`. `organizationId` e `channelId` são obrigatórios; as datas são opcionais e, sem valores informados, abrangem os 30 dias anteriores até o momento atual. Se apenas `endDateTime` for enviado, o início será 30 dias antes; se apenas `startDateTime` for enviado, o fim será agora. Os horários devem incluir fuso; o fim não pode estar no futuro e o intervalo não pode exceder 30×24 horas. Cada requisição consulta um canal. `metricsUpdatedAt` pode ser `null`; um valor de métrica `0` pode significar que a rede não o informou, e os dados podem atrasar devido à atualização diária do Buffer. Antes de agregar, o servidor confirma que a organização e o canal pertencem à conta da chave pessoal. A rota OAuth existente `/api/buffer/channels` pode fornecer opções de canal, mas a consulta de analytics usa somente a chave pessoal. Parâmetros desconhecidos ou repetidos são rejeitados. Os erros usam apenas códigos fixos (`not_configured`, `invalid_analytics_input`, `channel_unavailable`, `buffer_access_denied`, `buffer_unavailable`, `buffer_response_invalid`), sem texto do upstream ou credenciais.
- `POST /api/buffer/posts` recebe `{ organizationId, channelId, text, mode, dueAt?, schedulingType }`:
  - `mode`: `addToQueue` sem `dueAt`, ou `customScheduled` com `dueAt` estritamente UTC ISO 8601 e no futuro.
  - `schedulingType`: `automatic` ou `notification`; o servidor valida compatibilidade usando serviço/tipo do canal lidos do Buffer, não dados enviados pelo cliente. Perfis Instagram e grupos Facebook aceitam somente `notification`; canais Instagram não classificados como perfil, TikTok e YouTube aceitam ambos; demais serviços aceitam somente `automatic`.
  - sucesso → `{ post:{ id, text, dueAt } }` (HTTP 201).
  - `401/403` de API/GraphQL, canais fora da organização e combinações incompatíveis falham sem invocar a mutation. A mensagem de erro do Buffer e os detalhes upstream nunca são refletidos ao cliente.

A criação usa a mutation documentada `createPost(input:$input)` com fragments `PostActionSuccess { post { id text dueAt } }` e `MutationError { message }`. O código faz exatamente uma chamada de mutation por requisição e não tenta novamente automaticamente. Timeout, falha de conexão após envio, resposta 5xx ou confirmação inválida são reportados como `write_result_indeterminate`; o chamador deve verificar os posts antes de qualquer nova tentativa, pois Buffer pode ter aceitado a operação.

## Intenção de fallback Metricool → Buffer (desconectada)

`server/metricool-buffer-intent.js` oferece uma máquina de estados interna que usa `read()` e `update(mutator)` do armazenamento Buffer existente. A atualização ocorre sob `SELECT ... FOR UPDATE` no Postgres ou lock exclusivo de arquivo + substituição atômica no fallback local; não é uma tabela ou endpoint separado. O conteúdo permitido é reduzido a campos de criação Buffer, congelado por normalização e identificado com SHA-256 canônico. Repetir a mesma identidade e conteúdo é idempotente; reutilizá-la com payload/origem diferente falha.

Estados principais: `metricool_pending` → `metricool_published` (terminal), `metricool_rejected_before_send` (somente elegível após consentimento explícito), ou `reconciliation_required` para timeout/rede/resultado ambíguo. A autorização exige a frase tipada `PUBLICAR NO BUFFER <intentId> <12 primeiros caracteres do hash>`, e cria uma única reivindicação de envio por tentativa. IDs de tentativa ficam reservados no histórico e a sequência é monotônica também após conciliação; callbacks de uma tentativa antiga não podem concluir uma reivindicação nova. A reivindicação **não** devolve o payload a um adaptador. `accepted` no Buffer requer ID do post e vira `buffer_accepted` (aceitação/agendamento, não prova de publicação final); rejeição pré-envio é registrada sem retry; timeout/rede trava o estado em conciliação. Para sair da pausa é necessária resolução humana tipada e referência de verificação; uma resolução `no_publication_verified` exige novo consentimento e nova reivindicação. Crash depois da reivindicação mantém a intenção bloqueada, sem lease/reenvio automático.

**Não integrado nem ativo:** o serviço não é importado por rotas/servidor, não expõe endpoint, e não chama Metricool/Buffer. `evidenceRef` e `no_publication_verified` são afirmações do chamador/revisor, não evidência autenticada nem prova que o provedor não aceitou a operação. O challenge tipado vincula confirmação ao conteúdo, mas não comprova que quem o digitou é uma pessoa humana autorizada. Portanto, nunca usar um erro/timeout ou `confirmed` do cliente como comprovação de falha. O lock de arquivo pode ficar órfão após crash; recuperação/limpeza automática de locks órfãos não está implementada. Não há política nem rotina de retenção/expurgo definida para histórico e registros. PostgreSQL real e concorrência entre workers não foram testados nesta validação. A integração futura exige origem confiável para resultados, API de conciliação auditável, PostgreSQL durável compartilhado entre workers, `WARKA_ENCRYPTION_KEY` estável, backups/retention e revisão de segurança. O arquivo criptografado de desenvolvimento só coordena processos no mesmo filesystem persistente; não deve substituir Postgres em produção.

Os testes dessa máquina usam o store criptografado em arquivo temporário e não fazem requests, upload, criação de post ou agendamento real.

## Consulta, limites e segurança

Posts agendados são consultados por organização, com cursor Relay (`first: 50`, `after`), máximo de 20 páginas por organização e 1.000 posts por requisição. `truncated:true` sinaliza limite interno; resultados são ordenados por `dueAt` ascendente. O token é renovado pouco antes de expirar; refresh tokens Buffer são de uso único, portanto a rotação completa é gravada antes da chamada GraphQL e serializada sob lock de linha no Postgres.

Tokens cifrados ficam somente no storage servidor. O frontend nunca fornece nem recebe token Buffer. O backend busca novamente a organização e os canais antes de cada mutation para impedir criação em canal de outra organização e validar permissões/capacidades atuais. Erros upstream, conteúdo de posts do upstream e detalhes de GraphQL não são incluídos em respostas de erro.

## Testes e validação

`node --test test/server-buffer.test.js test/server-buffer-write.test.js` usa armazenamento em memória e `fetch` simulado, sem conexão autenticada real. Cobertura inclui canais multi-organização, validação de input/data/compatibilidade, proteção de rota, criação simulada, e timeout indeterminado sem retry. A integração real continua pendente de validação com a conta Buffer e os scopes habilitados.
