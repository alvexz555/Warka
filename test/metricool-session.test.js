import test from "node:test";
import assert from "node:assert/strict";
import { createMetricoolSessionManager } from "../server/metricool-session.js";

test("reuses a healthy MCP session instead of reconnecting per operation", async () => {
  let connects = 0;
  let pings = 0;
  const session = {
    client: { async ping() { pings += 1; }, async close() {} },
    transport: { async close() {} }
  };
  const manager = createMetricoolSessionManager({
    connect: async () => { connects += 1; return session; }
  });

  assert.equal(await manager.get(), session);
  assert.equal(await manager.get(), session);
  assert.equal(connects, 1);
  assert.equal(pings, 1);
  assert.equal(manager.status().connected, true);
});

test("reconnects after a stale MCP session stops responding", async () => {
  let connects = 0;
  let healthy = true;
  const sessions = [];
  const manager = createMetricoolSessionManager({
    connect: async () => {
      connects += 1;
      const current = {
        client: { async ping() { if (!healthy) throw new Error("session expired"); }, async close() {} },
        transport: { async close() {} }
      };
      sessions.push(current);
      return current;
    }
  });

  const first = await manager.get();
  healthy = false;
  const second = await manager.get();
  assert.notEqual(second, first);
  assert.equal(connects, 2);
  assert.equal(manager.status().connected, true);
});

test("shares concurrent connection attempts and applies bounded retry backoff", async () => {
  let connects = 0;
  let now = 10_000;
  let release;
  const manager = createMetricoolSessionManager({
    now: () => now,
    baseRetryMs: 500,
    maxRetryMs: 2_000,
    connect: async () => {
      connects += 1;
      if (connects === 1) throw new Error("temporary outage");
      await new Promise(resolve => { release = resolve; });
      return {
        client: { async ping() {}, async close() {} },
        transport: { async close() {} }
      };
    }
  });

  await assert.rejects(manager.get(), /temporary outage/);
  await assert.rejects(manager.get(), error => error.code === "METRICOOL_RETRY_BACKOFF");
  now += 500;
  const first = manager.get();
  const second = manager.get();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(connects, 2);
  release();
  assert.equal(await first, await second);
});

test("reset closes the reusable session and clears connection state", async () => {
  let closed = 0;
  const manager = createMetricoolSessionManager({
    connect: async () => ({
      client: { async ping() {}, async close() { closed += 1; } },
      transport: { async close() { closed += 1; } }
    })
  });
  await manager.get();
  await manager.reset();
  assert.equal(closed, 2);
  assert.equal(manager.status().connected, false);
});

test("concurrent requests share one stale-session check and one reconnect", async () => {
  let connects = 0;
  let pings = 0;
  let firstHealthy = true;
  const manager = createMetricoolSessionManager({
    connect: async () => {
      connects += 1;
      const generation = connects;
      return {
        client: { async ping() {
          pings += 1;
          if (generation === 1 && !firstHealthy) throw new Error("expired");
          await new Promise(resolve => setImmediate(resolve));
        }, async close() {} },
        transport: { async close() {} }
      };
    }
  });
  await manager.get();
  firstHealthy = false;
  const [a, b, c] = await Promise.all([manager.get(), manager.get(), manager.get()]);
  assert.equal(connects, 2);
  assert.equal(a, b);
  assert.equal(b, c);
  assert.equal(pings, 1); // The three calls share the check of the old session.
  await manager.get();
  assert.equal(pings, 2); // A subsequent call checks the new session.
});
