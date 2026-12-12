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

## Limites conhecidos

- **Instagram `profile` no Buffer é `notification` only**: o Buffer avisa
  para publicar manualmente no horário, não publica sozinho, e exige
  dispositivo ativo (`notification_requires_active_device` sem ele).
- **Sem áudio em alta**: o Buffer não anexa áudio da biblioteca do
  Instagram. Reel que depende de áudio em alta continua precisando do
  caminho manual/Business Suite.
- TikTok, YouTube, Facebook, Pinterest e Google Business exigem assets
  e/ou metadados que o `createPost` atual não envia: voltam
  `pending_manual/channel_flow_unsupported` em vez de tentar e falhar.
- Canais de texto (Threads, Twitter/X, Bluesky, Mastodon, LinkedIn,
  Substack) só transferem posts sem mídia.
- `firstCommentText` do Metricool não tem equivalente no fluxo Buffer
  atual e não é transferido.
- Horário local ambíguo/inexistente em transição de DST resolve para o
  instante da conversão iterativa de offset; conferir no dry-run.

## O que falta validar com contas reais

1. Conectar Metricool e Buffer reais e rodar **dry-run** no período da fila
   atual, conferindo normalização, mapeamento de canais e horários.
2. Validar o `mediaResolver` já implementado contra um post real: confirmar
   que a mídia real vem de `static.metricool.com` (se vier de outro host ou
   redirect externo, o item cai em `pending_manual` fail-closed) e o upload
   real de um Reel.
3. Executar **um** post de teste confirmado e reconciliar no Buffer,
   incluindo reexecução para provar a não-duplicação na conta real.
4. Confirmar comportamento do agendamento `notification` do Instagram no
   aparelho e os scopes OAuth (`assets:write` incluso).
5. Importar o workflow n8n de `docs/n8n/` (inativo por padrão), configurar
   credencial/variáveis e validar nós e o fluxo de aprovação na importação.
   O disparo periódico nunca executa sem confirmação humana.

Testes: `node --test test/metricool-buffer-transfer.test.js
test/metricool-media-resolver.test.js test/n8n-workflow.test.js` (fetch e
Buffer simulados; nenhuma conta real é chamada).
