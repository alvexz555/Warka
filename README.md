# Warka · A.RISE Operations

Warka é a central de operações da A.RISE. O projeto reúne integrações de publicação, métricas e recursos de apoio à operação de conteúdo em uma interface própria, com serviços sensíveis executados no backend.

## Visão geral

| Integração | Responsabilidade | Estado documentado |
|---|---|---|
| Metricool | Conexão MCP via OAuth, consulta de marcas, ferramentas e posts agendados | Implementação no backend; depende de credenciais e autorização da conta |
| Buffer | Conexão OAuth, leitura de canais e posts agendados, criação manual de posts | Implementação no backend; validação real com a conta Buffer ainda necessária |
| Gemini | Geração de texto por meio da Gemini Developer API | Adaptador stateless no backend; depende de chave e configuração |
| n8n | Orquestração de automações | Integração futura/separada; não declarar como conectada até configurar e validar |
| FFmpeg | Processamento de mídia | Ferramenta externa/separada; não declarar como conectada até configurar e validar |

Metricool e Buffer são integrações independentes. Conectar uma não conecta automaticamente a outra. A presença de código ou de uma tela de integração também não significa que as credenciais externas já estejam configuradas.

## Arquitetura e execução

- Frontend estático: arquivos `index.html`, `warka.css` e scripts `warka-*.js`.
- Backend Node.js: `server/index.js` e módulos em `server/`.
- Runtime: Node.js 20 ou superior.
- Testes: `npm test`, usando o executor nativo `node --test`.
- Inicialização local: `npm install` e `npm start`.
- Desenvolvimento: `npm run dev`.

O frontend pode ser hospedado separadamente. As integrações OAuth e chamadas que usam segredos precisam passar pelo backend HTTPS; não coloque chaves de API, client secrets ou tokens no JavaScript do navegador.

## Gemini Developer API

O backend inclui um adaptador server-side para a Gemini Developer API.

### Configuração

1. Crie uma chave no [Google AI Studio](https://aistudio.google.com/apikey).
2. Configure `GEMINI_API_KEY` no ambiente do backend. Nunca coloque a chave no frontend, no GitHub ou em uma requisição do navegador.
3. Opcionalmente, configure `GEMINI_MODEL`. O valor padrão definido no backend é `gemini-3.8-flash`.
4. Reinicie ou faça redeploy do backend após configurar as variáveis.
5. Em Warka > Integrações, use **Verificar Gemini** e, quando o backend confirmar a configuração, envie uma solicitação de texto. O resultado aparece na própria tela para revisão; não há envio automático ao Metricool ou Buffer.

### Endpoints

- `GET /api/gemini/status`: informa se a chave está configurada e qual modelo está selecionado. Retorna `200` também quando não há chave, com `ok: false` e `configured: false` para a interface explicar a configuração pendente.
- `POST /api/gemini/generate`: recebe `{"prompt":"..."}` e retorna o texto gerado (máximo de 12.000 caracteres).

Ambos exigem `Authorization: Bearer <WARKA_ADMIN_TOKEN>`. As solicitações usam a Interactions API com `store: false`. O adaptador é stateless: cada solicitação é independente até que o Warka Core implemente seu próprio gerenciador de contexto e memória persistente. Erros detalhados do provedor não são repassados ao navegador nem registrados nos logs.

## Metricool MCP OAuth

O backend conecta-se ao endpoint oficial Metricool MCP `https://ai.metricool.com/mcp` usando OAuth Authorization Code com PKCE. A integração não usa API key do Metricool nem o header `X-Mc-Auth`.

### O que está implementado

- Endpoint de início OAuth que descobre o servidor de autorização MCP e redireciona para o Metricool.
- Callback OAuth com validação de state de uso único e troca PKCE pelo MCP TypeScript SDK.
- Armazenamento criptografado em repouso para registro OAuth e tokens (AES-256-GCM), usando PostgreSQL quando `DATABASE_URL` está configurada e arquivo local criptografado em desenvolvimento.
- Renovação de tokens pelo MCP SDK.
- Endpoints autenticados para status, descoberta de marcas e chamadas de ferramentas.
- Endpoint local de desconexão. Para revogação completa, remova também Warka dos aplicativos autorizados no Metricool.

### Implantação

A conclusão do OAuth não pode ser feita somente pelo GitHub Pages. Hospede o backend Node em um serviço público HTTPS com volume persistente.

1. Use Node.js 20 ou superior.
2. Copie `.env.example` para `.env`.
3. Configure `WARKA_PUBLIC_URL` com a origem HTTPS do backend, sem barra final.
4. Configure `WARKA_FRONTEND_URL` com a URL completa do frontend Warka.
5. Configure `WARKA_ALLOWED_ORIGIN` com a origem exata do frontend, sem caminho. Para o site de projeto no GitHub Pages, normalmente é `https://alvexz555.github.io`.
6. Gere `WARKA_ENCRYPTION_KEY` com `openssl rand -hex 32`. Mantenha-a estável entre reinicializações e backups. Perdê-la torna o armazenamento OAuth criptografado ilegível.
7. Configure `DATABASE_URL` com uma conexão PostgreSQL durável. O backend cria automaticamente a tabela `warka_oauth_state`. Esse é o modo recomendado para Render, pois o filesystem do web service gratuito é efêmero.
8. Configure um valor longo e aleatório em `WARKA_ADMIN_TOKEN`.
9. Para desenvolvimento local sem PostgreSQL, deixe `DATABASE_URL` vazio. O fallback em arquivo criptografado grava em `DATA_DIR` (padrão: `./data`).
10. Instale, teste e inicie: `npm install`, `npm test`, `npm start`.
11. Alternativamente, construa e execute a imagem Docker com volume persistente:

    ```sh
    docker build -t warka-backend .
    docker run -d --name warka-backend --restart unless-stopped -p 8787:8787 --env-file .env -v warka-data:/app/data warka-backend
    ```

12. Em Warka > Integrações, informe a URL do backend e o token administrativo. Depois, clique em **Conectar Metricool**, entre na conta e aprove o acesso.

Callback OAuth:

```
<WARKA_PUBLIC_URL>/api/metricool/oauth/callback
```

O backend envia essa URI durante o registro dinâmico do cliente OAuth. O servidor MCP/de autorização precisa oferecer o fluxo OAuth padrão e registro dinâmico de cliente.

### Endpoints

- `GET /api/health`
- `POST /api/metricool/oauth/start` (admin)
- `GET /api/metricool/oauth/callback` (protegido por state OAuth)
- `POST /api/metricool/oauth/disconnect` (admin)
- `GET /api/metricool/status` (admin)
- `GET /api/metricool/brands` (admin)
- `POST /api/metricool/call` (admin)

## Buffer

A integração Buffer é separada do Metricool e usa a API oficial GraphQL em `https://api.buffer.com`. O backend possui fluxo OAuth, leitura de canais e posts agendados, além de criação de posts por ação explícita do usuário.

### Funcionalidades implementadas no código

- Conexão OAuth com client confidencial, PKCE S256 e validação de state de uso único.
- Armazenamento server-side criptografado de tokens e estado OAuth.
- Consulta de canais das organizações autorizadas.
- Consulta paginada de posts agendados.
- Criação de post em fila ou com horário personalizado.
- Validação de organização, canal, tipo de agendamento e data.
- Proteção administrativa, validação de origem/CSRF e chave de idempotência para escrita.
- Renovação controlada de tokens e tratamento de resultado indeterminado para evitar repetição automática de uma publicação.

A implementação de escrita não publica conteúdo automaticamente por conta própria: a criação ocorre quando uma ação explícita chama o endpoint protegido. A aprovação humana continua fazendo parte do fluxo operacional.

### Configuração do Buffer

Registre um OAuth client **confidencial** em Buffer (Settings → API) e cadastre o redirect URI HTTPS exato. Configure no ambiente do backend:

- `BUFFER_CLIENT_ID`: ID do client.
- `BUFFER_CLIENT_SECRET`: segredo confidencial. Nunca enviar ao navegador ou incluir no repositório.
- `BUFFER_REDIRECT_URI`: callback HTTPS registrado, normalmente `https://<origem-publica>/api/buffer/callback`.
- `WARKA_ENCRYPTION_KEY`: chave estável de pelo menos 32 bytes para criptografia AES-256-GCM.
- `DATABASE_URL`: PostgreSQL durável recomendado/necessário em produção para persistência e coordenação entre workers.
- `WARKA_ADMIN_TOKEN`: token administrativo exigido pelas rotas privadas.
- `WARKA_ALLOWED_ORIGIN`: origem HTTPS permitida para chamadas do navegador e validação de origem.

Em desenvolvimento, sem `DATABASE_URL`, o fallback criptografado usa `BUFFER_TOKEN_STORE_PATH` ou `${DATA_DIR || ./data}/buffer-oauth.enc`. Em hospedagem com disco efêmero, configure PostgreSQL ou volume persistente antes de conectar a conta. Mantenha a chave de criptografia estável; perdê-la impede recuperar a conexão.

O OAuth solicita os scopes `account:read posts:read posts:write offline_access`. Se uma autorização anterior não concedeu todos os scopes, reconecte a conta. O callback é público por necessidade do OAuth, mas exige state aleatório de uso único, válido por 10 minutos; o verifier PKCE permanece no servidor.

### Endpoints Buffer

- `GET /api/buffer/status` (admin)
- `POST /api/buffer/connect` (admin)
- `GET /api/buffer/callback` (callback OAuth)
- `GET /api/buffer/channels` (admin)
- `GET /api/buffer/scheduled` (admin)
- `POST /api/buffer/posts` (admin; exige `Idempotency-Key`)

Rotas privadas exigem `Authorization: Bearer <WARKA_ADMIN_TOKEN>`. POSTs de escrita exigem JSON e passam pelas verificações de origem/CSRF. O frontend não recebe tokens OAuth nem o client secret.

A criação aceita dois modos:

- `addToQueue`: adiciona à fila, sem enviar `dueAt`.
- `customScheduled`: agenda para uma data futura em ISO 8601 UTC.

O campo `schedulingType` pode ser `automatic` ou `notification`; a compatibilidade é validada no backend usando os dados atuais do canal. Se uma chamada de escrita terminar com resultado indeterminado, verifique os posts no Buffer antes de tentar novamente. O backend não repete automaticamente a mutation.

A documentação técnica detalhada, incluindo contratos, limites de paginação, regras por canal e cenários de falha, está em [server/BUFFER.md](server/BUFFER.md).

### Validação e limites conhecidos

A suíte local usa `fetch` simulado e não publica nem agenda conteúdo real. Execute `npm test` para rodar os testes automatizados do backend. A integração real ainda precisa ser validada com uma conta Buffer autorizada, client OAuth configurado e scopes concedidos.

## Transferência Metricool → Buffer (fallback)

`POST /api/transfer/metricool-buffer` (admin) lê a fila agendada do Metricool e recria os posts no Buffer quando há bloqueio/limite no Metricool, sem apagar nada da origem e sem duplicar (chave de idempotência determinística por post). O padrão é `dry-run` (só relata o plano); `execute` exige `confirmed: true`. A mídia é baixada por resolver seguro com allowlist estrita (`https://static.metricool.com`, redirects revalidados, limites de tamanho/timeout, magic bytes); falha de download e itens que o fluxo Buffer atual não representa fielmente (TikTok/YouTube/Facebook, Instagram sem mídia) voltam `pending_manual` com motivo, nunca publicados degradados ou sem mídia. O workflow n8n importável em [docs/n8n/](docs/n8n/README.md) orquestra a checagem periódica com dry-run e confirmação humana antes do execute. Perfil Instagram no Buffer agenda só por notificação e sem áudio em alta. Fluxo completo, critério de fallback e pendências de validação real em [server/TRANSFER.md](server/TRANSFER.md).

## Segurança e operação

- Use HTTPS no frontend e no backend.
- Mantenha chaves, tokens administrativos, client secrets e tokens OAuth no gerenciador de segredos do provedor de hospedagem.
- Nunca envie segredos ao frontend ou os versione no Git.
- Restrinja o backend à origem do frontend configurada em `WARKA_ALLOWED_ORIGIN`.
- Use PostgreSQL durável em produção para os armazenamentos OAuth.
- Não compartilhe o token administrativo. O frontend o mantém apenas na sessão atual do navegador.
- As rotas administrativas exigem Bearer token; não use autenticação baseada em cookies.
- O callback OAuth valida state de uso único antes de trocar códigos de autorização.
- A aprovação humana deve permanecer antes de ações de publicação.

## CI e testes

O GitHub Actions executa a suíte de testes do backend em pushes e pull requests para a branch `warka-dev`. Para executar localmente:

```sh
npm install
npm test
```

Os testes de integração substituem chamadas externas por respostas simuladas. Um teste verde confirma os cenários cobertos localmente, mas não comprova autenticação real com Metricool ou Buffer.

## Integrações separadas ou futuras

O workflow n8n em `docs/n8n/` é importável e vem inativo; só é considerado conectado depois de importado, com credencial/variáveis configuradas e fluxo de aprovação validado. FFmpeg permanece serviço/adaptador separado, não conectado.
