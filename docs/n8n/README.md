# n8n — Warka: fallback Metricool → Buffer

> **Referência futura — não é o caminho atual (2026-12-11).** O n8n pago
> foi recusado e o self-hosted gratuito (Render + Neon) estourou a memória
> da instância free de 512 MB (OOM) e foi parado sem custo. A orquestração
> periódica atual é o warko chamando a Warka + Gemini, e a transferência é
> operada pelo painel nas Integrações da Warka (Simular → conferir →
> Executar), já validada com contas reais. Este workflow fica guardado
> para o caso de um dia existir um n8n viável; as instruções abaixo valem
> para esse cenário.

Workflow importável: [`warka-metricool-buffer-fallback.workflow.json`](warka-metricool-buffer-fallback.workflow.json)

Ele orquestra, **com confirmação humana**, a rota da Warka
`POST /api/transfer/metricool-buffer`. O n8n nunca executa a transferência
sozinho: ele faz health check, roda **dry-run**, resume o plano e só chama
**execute** (`confirmed: true`) depois de aprovação explícita. Sem fallback
disparado, termina registrando “sem bloqueio” sem chamar execute.

## Como importar

1. No n8n: **Workflows → ⋮ → Import from File** e selecione o JSON.
2. Ajuste o nó **Config** (abaixo) e crie a credencial (abaixo).
3. Rode uma vez manualmente (**Execute Workflow**) e confira o resultado do
   dry-run antes de ativar.
4. Só então ative o workflow (**Active**). Ele vem desativado de propósito.

## Credencial (Header Auth)

Nos nós **Dry-run** e **Execute**, crie/selecione uma credencial do tipo
**Header Auth** chamada `Warka Admin (Header Auth)`:

- **Name:** `Authorization`
- **Value:** `Bearer <WARKA_ADMIN_TOKEN>`

O token é o mesmo `WARKA_ADMIN_TOKEN` configurado no backend (Render).
Ele **não** vai no JSON do workflow, nem no nó Config — só na credencial
do n8n. Não compartilhe export do workflow com credencial embutida.

## Variáveis a ajustar (nó Config)

| Variável | O que é |
| --- | --- |
| `WARKA_BASE_URL` | URL pública do backend, sem barra final. Ex.: `https://warka-3zu8.onrender.com` |
| `BLOG_ID` | `blog_id`/brandId da conta Metricool (string) |
| `TIMEZONE` | `America/Sao_Paulo` (padrão) |
| `FORCE` | Fica `false`: execute só escreve se o fallback disparar. Não ligue aqui. |
| `DAYS_BACK` / `DAYS_FORWARD` | Janela analisada (padrão: −3 a +21 dias), calculada a cada execução |

Agendamento: **diário às 08:00** no timezone do workflow
(`America/Sao_Paulo`, em *Settings*). Para rodar a cada 6h, edite o
Schedule Trigger para intervalo de 6 horas — sabendo que cada disparo com
fallback deixa uma execução aguardando aprovação.

## Fluxo de confirmação humana

1. Schedule → Config → `GET /api/health` → IF health ok.
2. `POST` **dry-run** → nó **Resumir dry-run** conta `would_transfer`,
   `pending_manual` e `skipped` e monta a mensagem do plano.
3. Se `fallback.triggered` e `would_transfer > 0`, a execução **pausa** no
   nó **Wait** (resume via webhook). Caso contrário, registra “sem bloqueio”
   e termina.
4. Para aprovar: abra a execução aguardando no n8n, copie a **resume URL**
   do nó Wait e acesse-a com `?approved=true` no final. Qualquer outro valor
   (ou `approved=false`) encerra como cancelado, sem escrever nada.
5. Só então o nó **Execute** chama a rota com `mode: "execute"` e
   `confirmed: true`, e o resultado final é registrado na execução.

Limitações desse padrão (o mais simples, sem canal de notificação):

- **Não há aviso automático** de que uma execução está aguardando. Se quiser,
  adicione um nó de notificação (ex.: e-mail/Telegram) entre
  “Precisa de ação?” e o Wait, incluindo a mensagem do plano e
  `{{ $execution.resumeUrl }}?approved=true` — sem inventar canal/segredo aqui.
- A **resume URL funciona como segredo**: quem tiver o link aprova. Não a
  publique nem a mande para terceiros.
- A execução fica aguardando até alguém responder; retenção/expiração
  dependem da configuração do seu n8n.

## Erros e retry

- Health, dry-run e execute têm saída de erro própria que registra a etapa e
  para o fluxo.
- **Execute não tem retry automático** (de propósito): erro/timeout pode ser
  indeterminado. Confira na Warka/Buffer o que foi criado antes de qualquer
  nova tentativa manual. A idempotência é responsabilidade da Warka.

## O que validar na importação

Versões de nós usadas (forma comum/documentada; confira se o seu n8n as
aceita ou oferece upgrade ao importar):

- Schedule Trigger `1.2`, Code `2`, HTTP Request `4.2`, IF `2.2`, Wait `1.1`,
  Sticky Note `1`.
- **Wait/webhook:** confirme que o resume via webhook está habilitado e que a
  resume URL aparece na tela da execução; teste com `approved=false` primeiro
  (deve cancelar sem escrever) e só depois um ciclo real aprovado.
- **Health:** o IF aceita `{ ok: true }` ou `{ status: "ok" | "healthy" }`.
  Se o `/api/health` responder outro formato, ajuste a condição do nó
  “Health ok?”.
- **Credencial:** o JSON referencia `Warka Admin (Header Auth)` sem id —
  selecione/crie a credencial nos dois nós HTTP após importar.
- **Timezone:** confirme `America/Sao_Paulo` em *Settings* do workflow para o
  disparo das 08:00 ser no horário certo.
- Backend no Render (plano free) pode estar “dormindo”: o primeiro health
  pode demorar/falhar; o workflow registra o erro e não tenta transferir.

## Limites conhecidos

- **Instagram perfil é notification only** no Buffer: o post entra
  agendado como notificação e **não publica sozinho** — precisa da ação
  no app. Canal conectado via Facebook agenda em modo Automatic no código
  atual da Warka (reconexão planejada em 2026-12-11).
- **Áudio em alta**: no canal perfil, nada aqui anexa áudio da biblioteca;
  a conexão via Facebook é o caminho para música da biblioteca nos Reels.
- **Mídia `pending_manual`**: itens cuja mídia não pôde ser resolvida não são
  transferidos automaticamente (nunca viram post só de texto); eles aparecem
  no resumo para ação manual.
- Este workflow só cobre o fallback Metricool → Buffer. Criar/programar
  postagens novas (ex.: via Gemini na Warka) é outro fluxo e também depende
  de confirmação humana antes de publicar/agendar.
