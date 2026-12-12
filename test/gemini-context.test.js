import test from "node:test";
import assert from "node:assert/strict";
import { buildOperationalContext, wrapPromptWithContext } from "../server/gemini-context.js";

const clock = () => Date.parse("2026-12-12T12:41:00.000Z");

test("contexto traz canais e fila real do Buffer com datas locais", async () => {
  const buffer = {
    async channels() {
      return { channels: [{ name: "alvex.rise", service: "instagram" }] };
    },
    async scheduledPosts() {
      return {
        truncated: false,
        posts: [
          { id: "1", text: "O RICOCHETE PODE VIRAR A PARTIDA.\nlegenda longa",
            dueAt: "2026-12-16T21:00:00.000Z",
            channel: { name: "alvex.rise", service: "instagram" } },
          { id: "2", text: "PRECISÃO SOB PRESSÃO.",
            dueAt: "2027-01-01T21:00:00.000Z",
            channel: { name: "alvex.rise", service: "instagram" } }
        ]
      };
    }
  };
  const context = await buildOperationalContext({ buffer, clock });
  assert.match(context, /Canais conectados no Buffer: alvex\.rise \(instagram\)/);
  assert.match(context, /Fila do Buffer: 2 publicação\(ões\) agendada\(s\)/);
  assert.match(context, /16\/12\/2026 18:00 · alvex\.rise \(instagram\) · “O RICOCHETE PODE VIRAR A PARTIDA\.”/);
  assert.match(context, /01\/01\/2027 18:00/);
  assert.doesNotMatch(context, /legenda longa/);
});

test("falha de leitura vira aviso honesto, nunca quebra a geração", async () => {
  const buffer = {
    async channels() { throw new Error("boom"); },
    async scheduledPosts() { throw new Error("boom"); }
  };
  const context = await buildOperationalContext({ buffer, clock });
  assert.match(context, /não foi possível consultar agora/);
});

test("prompt envolvido proíbe inventar e dispensa o 'não tenho acesso'", () => {
  const wrapped = wrapPromptWithContext("Que dias temos postagens no Buffer?", "Fila do Buffer: vazia.");
  assert.match(wrapped, /Nunca diga que não tem acesso à conta/);
  assert.match(wrapped, /Nunca invente datas, posts ou métricas/);
  assert.match(wrapped, /confirmação explícita do operador/);
  assert.match(wrapped, /Que dias temos postagens no Buffer\?/);
});
