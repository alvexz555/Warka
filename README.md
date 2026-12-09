# Warka · A.RISE Operations

Interface visual inicial do Warka, com identidade A.RISE invertida: fundo branco, vermelho como destaque e preto na tipografia.

## Preview local
Abra `index.html diretamente no navegador. Não há etapa de build nem dependências para esta primeira camada visual.

## Seções
- Visão geral e estado dos serviços
- Conteúdo
- Estúdio de edição (preparação para FFmpeg)
- Automações (preparação para n8n)
- Analytics (Metricool)
- Integrações (Metricool MCP, n8n, Gemini API e novos MCPs)
- Configurações e diretrizes de segurança

## Estado técnico
Esta entrega é somente a camada visual navegável. Os estados de conexão são intencionalmente apresentados como pendentes/demonstração. Não há backend, login funcional, conexão MCP, chamadas Gemini, n8n ou FFmpeg nesta etapa.

## Próximas etapas
1. Implementar backend e autenticação administrativa.
2. Conectar Metricool por um servidor MCP próprio.
3. Configurar n8n como orquestrador.
4. Adicionar Gemini Developer API com chave no servidor.
5. Integrar processamento FFmpeg.
6. Adicionar dados reais, logs e controles de aprovação.

Nunca coloque chaves ou tokens em arquivos do frontend.
