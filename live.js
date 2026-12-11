/**
 * Server-Sent Events: open pages hear about a new block or a change of the
 * mempool, instead of asking for everything again every few seconds.
 *
 * The server watches the chain tip and the mempool only while some page
 * listens. A page gets "hello" with both when it connects, and then "block"
 * or "mempool" when either changes. A comment every heartbeatMs keeps proxies
 * from closing a quiet connection.
 */

function tipOf(value) {
  if (!value || !value.hash) return null;
  return {
    hash: String(value.hash),
    height: Number(value.height),
    time: value.time === undefined || value.time === null ? null : Number(value.time),
  };
}

function mempoolOf(value) {
  if (!value) return null;
  return { size: Number(value.size) || 0, bytes: Number(value.bytes) || 0 };
}

const same = {
  tip: (a, b) => a.hash === b.hash,
  mempool: (a, b) => a.size === b.size && a.bytes === b.bytes,
};
const eventName = { tip: "block", mempool: "mempool" };

export function createLive({
  readTip,
  readMempool,
  tipEveryMs = 1500,
  mempoolEveryMs = 5000,
  heartbeatMs = 25000,
  retryMs = 5000,
  maxClients = 5000,
  maxPerIp = 50,
  log = (...args) => console.log(...args),
}) {
  const readers = { tip: readTip, mempool: readMempool };
  const every = { tip: tipEveryMs, mempool: mempoolEveryMs };
  const parse = { tip: tipOf, mempool: mempoolOf };
  const state = { tip: null, mempool: null };
  const timers = { tip: null, mempool: null };
  const running = { tip: null, mempool: null };
  const failing = { tip: false, mempool: false };
  const clients = new Set();
  const perIp = new Map();
  let heartbeat = null;
  let sent = 0;

  function write(client, text) {
    if (client.res.writableEnded || client.res.destroyed) return false;
    client.res.write(text);
    return true;
  }

  function emit(client, event, data) {
    if (write(client, "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n")) sent++;
  }

  function broadcast(event, data) {
    for (const client of clients) {
      if (client.ready) emit(client, event, data);
    }
  }

  //One read at a time per kind; a page that connects meanwhile waits for it
  function check(kind) {
    if (!running[kind]) {
      if (timers[kind]) clearTimeout(timers[kind]);
      timers[kind] = null;
      running[kind] = read(kind).finally(() => {
        running[kind] = null;
        plan(kind);
      });
    }
    return running[kind];
  }

  async function read(kind) {
    let value;
    try {
      value = parse[kind](await readers[kind]());
    } catch (e) {
      //Said once, not every second while the node is away
      if (!failing[kind]) log("live: could not read the " + kind + ": " + ((e && e.message) || e));
      failing[kind] = true;
      return;
    }
    failing[kind] = false;
    if (!value) return;
    const old = state[kind];
    state[kind] = value;
    if (!old || !same[kind](old, value)) broadcast(eventName[kind], value);
  }

  function plan(kind) {
    if (clients.size === 0 || timers[kind] || running[kind]) return;
    timers[kind] = setTimeout(() => {
      timers[kind] = null;
      check(kind);
    }, every[kind]);
  }

  function start() {
    heartbeat = setInterval(() => {
      for (const client of clients) {
        if (client.ready) write(client, ": ping\n\n");
      }
    }, heartbeatMs);
  }

  function idle() {
    for (const kind of ["tip", "mempool"]) {
      if (timers[kind]) clearTimeout(timers[kind]);
      timers[kind] = null;
    }
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  }

  function remove(client) {
    if (!clients.delete(client)) return;
    const count = (perIp.get(client.ip) || 1) - 1;
    if (count > 0) perIp.set(client.ip, count);
    else perIp.delete(client.ip);
    if (clients.size === 0) idle();
  }

  async function handler(req, res) {
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || "";
    if (clients.size >= maxClients || (perIp.get(ip) || 0) >= maxPerIp) {
      res.status(503).set("Retry-After", "60").send({ error: "Too many live connections" });
      return;
    }

    //no-transform keeps compression() away: a gzip stream would hold events back
    res.status(200).set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    if (req.socket) {
      req.socket.setNoDelay(true);
      req.socket.setTimeout(0);
    }

    const client = { res, ip, ready: false };
    //Nobody was listening: what is known may be minutes old
    const wasIdle = clients.size === 0;
    clients.add(client);
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    req.on("close", () => remove(client));
    res.on("error", () => remove(client));
    if (wasIdle) start();

    write(client, "retry: " + retryMs + "\n\n");
    await Promise.all(
      ["tip", "mempool"].map((kind) => (wasIdle || !state[kind] ? check(kind) : running[kind]))
    );
    if (!clients.has(client)) return;
    client.ready = true;
    emit(client, "hello", { tip: state.tip, mempool: state.mempool });
  }

  return {
    handler,
    stats: () => ({
      clients: clients.size,
      addresses: perIp.size,
      events: sent,
      tip: state.tip,
      mempool: state.mempool,
    }),
    stop() {
      for (const client of [...clients]) {
        remove(client);
        client.res.end();
      }
      idle();
    },
  };
}
