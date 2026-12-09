# Warka · A.RISE Operations

## Metricool MCP backend

Backend Node 20+ que conecta ao endpoint oficial https://ai.metricool.com/mcp por MCP sobre HTTP. A chave é enviada apenas pelo backend no cabeçalho X-Mc-Auth.

### Configuração
1. Copie .env.example para .env.
2. Defina METRICOOL_API_KEY e um valor forte para WARKA_ADMIN_TOKEN.
3. Execute npm install e npm start.
4. Hospede o backend Node com HTTPS e encaminhe /api para ele. GitHub Pages hospeda somente a interface estática.
5. Defina WARKA_ALLOWED_ORIGIN com a origem exata do frontend se estiver em outro domínio.\n6. Na página Integrações, informe o endereço do backend e o token administrativo e teste.

A chave da API fica em Configurações da conta > API. A documentação Metricool informa que a API programática está disponível nos planos Advanced e Custom. O MCP também oferece OAuth e funciona em todos os planos; o fluxo OAuth remoto ainda precisa ser implementado caso a conta não tenha acesso à chave.

### Endpoints
- GET /api/health
- GET /api/metricool/status: testa o MCP e lista ferramentas
- GET /api/metricool/brands: carrega marcas
- POST /api/metricool/call: executa uma ferramenta anunciada pelo servidor

Rotas Metricool exigem Authorization: Bearer <WARKA_ADMIN_TOKEN>. Segredos ficam no ambiente do servidor, nunca no frontend. Use HTTPS. O token administrativo é uma proteção inicial, não substitui o login multiusuário planejado. A conexão e descoberta estão preparadas; agendamento/publicação pela interface ainda não foi ativado e a aprovação humana continuará obrigatória.

n8n, Gemini Developer API e FFmpeg poderão entrar como adaptadores independentes.
