// Contexto operacional real para o Gemini.
//
// Sem isto o Gemini é só uma caixinha de texto genérica: ele não sabe nada
// da operação e responde "não tenho acesso à sua conta". Aqui a Warka lê os
// dados reais (somente leitura) e injeta no prompt: data atual, canais do
// Buffer e a fila de publicações agendadas. Nenhuma escrita acontece aqui;
// agendar/publicar continua exigindo confirmação explícita do operador.

const TIMEZONE = "America/Sao_Paulo";

function formatLocal(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return String(iso || "");
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIMEZONE,
    weekday: "short", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false
  }).format(date).replaceAll(",", "");
}

function firstLine(text, limit = 140) {
  const line = String(text || "").split("\n")[0].trim();
  return line.length > limit ? line.slice(0, limit) + "…" : line;
}

export async function buildOperationalContext({ buffer, clock = () => Date.now() } = {}) {
  const lines = [
    `Data e hora atuais: ${formatLocal(new Date(clock()).toISOString())} (${TIMEZONE}).`
  ];

  if (!buffer || typeof buffer.scheduledPosts !== "function") {
    lines.push("Buffer: integração indisponível nesta instância; sem dados da fila.");
    return lines.join("\n");
  }

  try {
    const { channels } = await buffer.channels();
    if (Array.isArray(channels) && channels.length) {
      lines.push("Canais conectados no Buffer: " +
        channels.map(channel => `${channel.name} (${channel.service})`).join(", ") + ".");
    } else {
      lines.push("Canais conectados no Buffer: nenhum.");
    }
  } catch {
    lines.push("Canais do Buffer: não foi possível consultar agora.");
  }

  try {
    const { posts, truncated } = await buffer.scheduledPosts();
    if (!posts.length) {
      lines.push("Fila do Buffer: nenhuma publicação agendada no momento.");
    } else {
      lines.push(`Fila do Buffer: ${posts.length} publicação(ões) agendada(s)` +
        (truncated ? " (lista parcial, há mais itens)" : "") + ":");
      for (const post of posts.slice(0, 60)) {
        lines.push(`- ${formatLocal(post.dueAt)} · ${post.channel?.name || "?"} (${post.channel?.service || "?"}) · “${firstLine(post.text)}”`);
      }
      if (posts.length > 60) lines.push(`- … e mais ${posts.length - 60} item(ns).`);
    }
  } catch {
    lines.push("Fila do Buffer: não foi possível consultar agora (erro de leitura).");
  }

  return lines.join("\n");
}

export function wrapPromptWithContext(prompt, context) {
  return [
    "Você é a Warka, assistente de operações da A.RISE (estratégia, organização, planejamento, análise e execução).",
    "Responda em português brasileiro, direto e prático.",
    "Use SOMENTE os dados reais da operação abaixo para responder sobre agendamentos, canais e fila. Nunca diga que não tem acesso à conta: os dados já foram consultados pela Warka e estão aqui.",
    "Se a resposta não estiver nos dados, diga claramente que não consta nos dados consultados. Nunca invente datas, posts ou métricas.",
    "Você não executa ações: agendar, publicar, apagar ou transferir exige confirmação explícita do operador na interface. Se pedirem uma ação, explique o passo exato na Warka e o que será feito após a confirmação.",
    "",
    "=== DADOS REAIS DA OPERAÇÃO (consultados agora) ===",
    context,
    "=== FIM DOS DADOS ===",
    "",
    "Solicitação do operador:",
    prompt
  ].join("\n");
}
