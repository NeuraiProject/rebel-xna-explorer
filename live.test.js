import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";
import { createLive } from "./live.js";

function fakeRequest(ip = "1.1.1.1") {
  const req = new EventEmitter();
  req.ip = ip;
  req.socket = { setNoDelay: vi.fn(), setTimeout: vi.fn() };
  return req;
}

function fakeResponse() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.chunks = [];
  res.body = undefined;
  res.writableEnded = false;
  res.destroyed = false;
  res.status = (code) => ((res.statusCode = code), res);
  res.set = (name, value) => {
    if (typeof name === "object") Object.assign(res.headers, name);
    else res.headers[name] = value;
    return res;
  };
  res.send = (body) => ((res.body = body), (res.writableEnded = true), res);
  res.flushHeaders = vi.fn();
  res.write = (text) => res.chunks.push(text);
  res.end = () => (res.writableEnded = true);
  return res;
}

//The events a response carries, parsed back from the stream
function events(res) {
  return res.chunks
    .join("")
    .split("\n\n")
    .filter((block) => block.startsWith("event: "))
    .map((block) => {
      const [eventLine, dataLine] = block.split("\n");
      return { event: eventLine.slice(7), data: JSON.parse(dataLine.slice(6)) };
    });
}

describe("live events", () => {
  let chain;
  let pool;
  let readTip;
  let readMempool;
  let live;

  beforeEach(() => {
    vi.useFakeTimers();
    chain = { hash: "aa", height: 10, time: 1000 };
    pool = { size: 0, bytes: 0 };
    readTip = vi.fn(async () => ({ ...chain }));
    readMempool = vi.fn(async () => ({ ...pool }));
    live = createLive({ readTip, readMempool, tipEveryMs: 1000, mempoolEveryMs: 5000, heartbeatMs: 25000, log: () => {} });
  });

  afterEach(() => {
    live.stop();
    vi.useRealTimers();
  });

  async function connect(ip) {
    const req = fakeRequest(ip);
    const res = fakeResponse();
    await live.handler(req, res);
    return { req, res };
  }

  it("answers as an uncompressed event stream that proxies do not buffer", async () => {
    const { req, res } = await connect();
    expect(res.statusCode).toBe(200);
    expect(res.headers["Content-Type"]).toBe("text/event-stream; charset=utf-8");
    expect(res.headers["Cache-Control"]).toBe("no-cache, no-transform");
    expect(res.headers["X-Accel-Buffering"]).toBe("no");
    expect(res.flushHeaders).toHaveBeenCalled();
    expect(req.socket.setNoDelay).toHaveBeenCalledWith(true);
    expect(res.chunks[0]).toBe("retry: 5000\n\n");
  });

  it("greets a page with the tip and the mempool", async () => {
    pool = { size: 3, bytes: 900 };
    const { res } = await connect();
    expect(events(res)).toEqual([
      { event: "hello", data: { tip: { hash: "aa", height: 10, time: 1000 }, mempool: { size: 3, bytes: 900 } } },
    ]);
  });

  it("tells every page about a new block once", async () => {
    const one = await connect("1.1.1.1");
    const two = await connect("2.2.2.2");
    await vi.advanceTimersByTimeAsync(3000);
    expect(events(one.res).map((e) => e.event)).toEqual(["hello"]);

    chain = { hash: "bb", height: 11, time: 1060 };
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(3000);
    for (const { res } of [one, two]) {
      expect(events(res).slice(1)).toEqual([{ event: "block", data: { hash: "bb", height: 11, time: 1060 } }]);
    }
  });

  it("tells pages when the mempool changes, at the mempool pace", async () => {
    const { res } = await connect();
    pool = { size: 1, bytes: 250 };
    await vi.advanceTimersByTimeAsync(4000);
    expect(events(res).map((e) => e.event)).toEqual(["hello"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(events(res).slice(1)).toEqual([{ event: "mempool", data: { size: 1, bytes: 250 } }]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(events(res)).toHaveLength(2);
  });

  it("reads the node only while some page listens", async () => {
    await vi.advanceTimersByTimeAsync(10000);
    expect(readTip).not.toHaveBeenCalled();

    const { req } = await connect();
    expect(readTip).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(readTip).toHaveBeenCalledTimes(4);

    req.emit("close");
    await vi.advanceTimersByTimeAsync(10000);
    expect(readTip).toHaveBeenCalledTimes(4);
    expect(live.stats().clients).toBe(0);
  });

  it("reads afresh for the first page after a quiet spell, and not for later ones", async () => {
    const first = await connect();
    first.req.emit("close");
    chain = { hash: "cc", height: 12, time: 1100 };

    const { res } = await connect();
    expect(readTip).toHaveBeenCalledTimes(2);
    expect(events(res)[0].data.tip.hash).toBe("cc");

    await connect("3.3.3.3");
    expect(readTip).toHaveBeenCalledTimes(2);
  });

  it("sends nothing to a page before its hello", async () => {
    const one = await connect("1.1.1.1");
    one.req.emit("close");
    //The fresh read for the second page finds a new block: that is its hello, not an event
    chain = { hash: "dd", height: 13, time: 1200 };
    const { res } = await connect("2.2.2.2");
    expect(events(res).map((e) => e.event)).toEqual(["hello"]);
  });

  it("keeps quiet connections open with a comment", async () => {
    const { res } = await connect();
    await vi.advanceTimersByTimeAsync(25000);
    expect(res.chunks.filter((chunk) => chunk === ": ping\n\n")).toHaveLength(1);
  });

  it("refuses connections over the limits", async () => {
    live.stop();
    live = createLive({ readTip, readMempool, maxClients: 3, maxPerIp: 2, log: () => {} });
    await connect("1.1.1.1");
    await connect("1.1.1.1");
    const third = await connect("1.1.1.1");
    expect(third.res.statusCode).toBe(503);
    expect(third.res.headers["Retry-After"]).toBe("60");

    await connect("2.2.2.2");
    const fourth = await connect("3.3.3.3");
    expect(fourth.res.statusCode).toBe(503);
    expect(live.stats().clients).toBe(3);
  });

  it("frees the slot of a page that leaves", async () => {
    live.stop();
    live = createLive({ readTip, readMempool, maxPerIp: 1, log: () => {} });
    const one = await connect("1.1.1.1");
    one.req.emit("close");
    const again = await connect("1.1.1.1");
    expect(again.res.statusCode).toBe(200);
  });

  it("keeps watching while the node fails, and says so once", async () => {
    const log = vi.fn();
    live.stop();
    live = createLive({ readTip, readMempool, tipEveryMs: 1000, log });
    const { res } = await connect();

    readTip.mockRejectedValue(new Error("down"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(log).toHaveBeenCalledTimes(1);
    expect(events(res)).toHaveLength(1);

    readTip.mockImplementation(async () => ({ hash: "ee", height: 14, time: 1300 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(events(res).slice(1)).toEqual([{ event: "block", data: { hash: "ee", height: 14, time: 1300 } }]);
  });

  it("greets with null when the node cannot be read, and sends the tip once it can", async () => {
    readTip.mockRejectedValueOnce(new Error("down"));
    const { res } = await connect();
    expect(events(res)[0].data.tip).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(events(res)[1]).toEqual({ event: "block", data: { hash: "aa", height: 10, time: 1000 } });
  });

  it("stops writing to a page that went away", async () => {
    const { res } = await connect();
    res.destroyed = true;
    chain = { hash: "ff", height: 15, time: 1400 };
    await vi.advanceTimersByTimeAsync(1000);
    expect(events(res)).toHaveLength(1);
  });
});
