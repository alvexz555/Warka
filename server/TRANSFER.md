# Transferência Metricool → Buffer (fallback)

Pipeline que lê a fila agendada do Metricool e recria os posts no Buffer
quando o Metricool está bloqueado (ex.: limite de conta 20/20), para as
postagens continuarem constantes. Implementado em
`server/metricool-buffer-transfer.js`, reutilizando a leitura existente
(`fetchScheduledPosts`, somente leitura) e a escrita existente do Buffer
(`createPost` com idempotência, `uploadMedia`).

## Rota

`POST /api/transfer/metricool-buffer` (admin Bearer + proteção de escrita
JSON/origem, mesmo padrão das rotas Buffer).

Corpo:

```json
{
  "blog_id": "8261900",
  "start": "2026-12-09",
  "end": "2026-12-31",
  "timezone": "America/Sao_Paulo",
  "mode": "dry-run",
  "force": false,
  "confirmed": true,
  "channelMap": { "instagram": { "organizationId": "org-1", "channelId": "ch-ig" } }
}
```

- `mode` omitido = `dry-run`: só relata o plano (`would_transfer`,
  `pending_manual`, `skipped`), sem nenhuma escrita no Buffer.
- `mode: "execute"` exige `confirmed: true` (confirmação humana explícita).
  Sem confirmação, a rota responde `400 confirmation_required` antes de
  qualquer chamada externa.
- `channelMap` é opcional. Sem ele, o canal Buffer é resolvido quando existe
  exatamente um canal do serviço correspondente; ambiguidade ou ausência
  vira `pending_manual` (`channel_mapping_ambiguous` /
  `channel_mapping_required`), nunca um chute.
- Nada é apagado ou editado no Metricool. A transferência só lê.

## Critério de fallback (explícito)

A transferência é considerada **disparada** quando:

1. pelo menos um provedor de um post no período falhou com erro de
   limite/bloqueio — status `ERROR`/`FAILED` e texto de
   `detailedStatus`/`error` casando com limite/quota/bloqueio (inclui a
   mensagem real observada `You have reached your Metricool account limit.`
   e `20/20`); nesse caso os posts futuros `PENDING` do período são
   tratados como fila em risco e também entram no plano; ou
2. o operador força com `force: true` após confirmação humana.

Erro desconhecido **não** conta como bloqueio. Sem disparo, `execute` não
escreve nada (itens voltam `skipped/fallback_not_triggered`); o dry-run
continua disponível para inspeção.

Elegibilidade por provedor: `PENDING` futuro agenda no Buffer no mesmo
horário (`customScheduled`, convertido do fuso do post para UTC);
`PENDING` vencido ou erro de limite já vencido entra na fila do Buffer
(`addToQueue`). `PUBLISHED` e rascunhos são ignorados (`skipped`).

## Idempotência e resultado indeterminado

Cada escrita usa chave determinística
`mbt_<sha256(brandId, sourceId, network, dueAt, text)>`, gravada pelo store
de intenções existente do Buffer. Reexecutar a transferência retorna o post
já criado em vez de duplicar. Se o Buffer responder de forma indeterminada
(timeout/5xx/sem confirmação verificável), o item volta `indeterminate`, o
lote para (`batch_stopped_after_indeterminate` nos seguintes) e **nada é
tentado de novo automaticamente** — reconciliar no Buffer antes de qualquer
nova execução.

## Mídia

O fluxo atual do Buffer aceita um único asset (imagem JPG/PNG até 10 MB ou
vídeo MP4 até 50 MB) e só o anexa em contas Instagram `profile`/`business`
(Reel para vídeo, post para imagem). O pipeline nunca publica sem a mídia
original silenciosamente:

- A rota injeta o resolver seguro de `server/metricool-media-resolver.js`:
  baixa somente de `https://static.metricool.com` (host exato, sem
  subdomínios, credenciais ou porta não-padrão), revalida cada redirect
  contra a mesma allowlist (máx. 3), com timeout total de 60s, limite de
  tamanho por tipo (imagem 10 MB, vídeo 50 MB) imposto por `Content-Length`
  e durante a leitura em streaming, content-type compatível com a extensão
  (`application/octet-stream` só é aceito porque os bytes ainda passam pela
  validação de magic bytes de `validateBufferMedia`) e filename sanitizado.
  Falha de download vira `pending_manual` com motivo fixo (`media_*`, ex.:
  `media_host_not_allowed`, `media_too_large`, `media_timeout`), sem vazar
  URL nem texto upstream — nunca publica sem a mídia. O dry-run não baixa
  nada; só relata `would_transfer`. O asset enviado é cacheado por post de
  origem e organização, compartilhado entre requests do processo (FIFO,
  máx. 1000), para reexecução não baixar nem subir de novo.
- Mais de uma mídia, formato fora de JPG/PNG/MP4, ou mídia em canal de
  texto: `pending_manual` com motivo.
- Instagram sem mídia: `pending_manual/instagram_requires_media`.

## Primeira transferência real (2026-12-11, noite)

Validado com as contas reais, pelo painel de transferência nas Integrações
(publicado nos PRs #36/#37; pipeline no ar desde #32/#34/#35):

- Júnior conectou token administrativo, Gemini, Metricool e Buffer.
- Dry-run real: **53 itens** na janela — **27 transferíveis**, **12
  pendentes manuais** (nenhum canal Buffer correspondente), **14
  rascunhos ignorados** e **fallback disparado** pelo limite do Metricool.
- A execução agendou os posts de Instagram no Buffer (ex.: 16, 17 e 18/12
  às 18:00), em modo `notification` (canal ainda do tipo perfil).
- Logo depois, listar os agendamentos retornou HTTP 502: era limite
  transitório do Buffer após a rajada de chamadas, não defeito de
  configuração nem dos posts agendados. Corrigido nos PRs #38/#39 com
  retry com backoff **só em leitura idempotente** e erro específico
  `buffer_rate_limited` (HTTP 429) se persistir. Escritas continuam de
  tentativa única.
- **Idempotência verifica a fila real**: a chave determinística só suprime
  uma reexecução enquanto a cópia anterior ainda está agendada no Buffer.
  Dry-run e execute leem a fila antes de planejar — cópia presente vira
  `skipped/already_in_buffer_queue`, cópia excluída pelo operador volta a
  ser transferível e é recriada sob a mesma intent (inclusive com
  `schedulingType` novo, ex. `notification` → `automatic` após reconectar
  o canal). Leitura da fila que falha ou vem truncada falha fechado:
  `pending_manual/buffer_queue_unavailable`, nada é criado. Post cujo
  horário já passou conta como existente (pode já ter publicado).

## Limites conhecidos

- **Instagram `profile` no Buffer é `notification` only**: o Buffer avisa
  para publicar manualmente no horário, não publica sozinho, e exige
  dispositivo ativo (`notification_requires_active_device` sem ele).
  Canal Instagram conectado **via Facebook** (conta Business/Creator
  vinculada a uma Página com controle total) agenda em modo
  `automatic` no código atual — é o plano aprovado: reconectar pelo
  Facebook, desativar "Enable Notifications by default" no canal, limpar
  os 27 posts em modo notificação e transferir de novo. Os vídeos já
  estão no formato aceito (MP4 vertical 720×1280, 12–15s), sem recursos
  incompatíveis com publicação automática.
- **Áudio em alta**: no canal perfil, o Buffer não anexa áudio da
  biblioteca do Instagram e o Reel que depende dele continua precisando
  do caminho manual/Business Suite. A conexão via Facebook é o caminho
  para música da biblioteca nos Reels agendados pelo Buffer.
- TikTok, YouTube, Facebook, Pinterest e Google Business exigem assets
  e/ou metadados que o `createPost` atual não envia: voltam
  `pending_manual/channel_flow_unsupported` em vez de tentar e falhar.
- Canais de texto (Threads, Twitter/X, Bluesky, Mastodon, LinkedIn,
  Substack) só transferem posts sem mídia.
- `firstCommentText` do Metricool não tem equivalente no fluxo Buffer
  atual e não é transferido.
- Horário local ambíguo/inexistente em transição de DST resolve para o
  instante da conversão iterativa de offset; conferir no dry-run.

## Validação com contas reais — estado

Feito em 2026-12-11: Metricool e Buffer reais conectados, dry-run real
conferido, execução real agendando posts de Instagram no Buffer e leitura
da fila agendada (após a correção do limite transitório, #38/#39).

Ainda falta:

1. Reconectar o Instagram no Buffer **pelo Facebook** (conta já é Creator;
   confirmar Página vinculada e controle total), desativar "Enable
   Notifications by default", limpar os 27 posts em modo notificação e
   transferir de novo, confirmando que nascem em modo `automatic` e com
   música da biblioteca disponível.
2. Resolver os **12 pendentes manuais** sem canal Buffer correspondente
   (conectar os canais que faltam ou tratar um a um).
3. Reexecução na conta real para provar a não-duplicação de ponta a ponta
   (a idempotência já é coberta por testes simulados).
4. n8n **não** é o caminho atual: pago recusado e self-hosted gratuito
   (Render + Neon) parado por OOM nos 512 MB, sem custo. A orquestração
   periódica é o warko chamando Warka + Gemini, sempre com confirmação
   humana antes de executar. O workflow de `docs/n8n/` fica como
   referência futura.

Testes: `node --test test/metricool-buffer-transfer.test.js
test/metricool-media-resolver.test.js test/n8n-workflow.test.js` (fetch e
Buffer simulados; nenhuma conta real é chamada).
