import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLive, liveCovers, type EventSourceLike, type LiveEvent } from "./live";

class FakeSource implements EventSourceLike {
  readyState = 0;
  closed = false;
  listeners = new Map<string, ((event: { data?: unknown }) => void)[]>();
  constructor(public url: string) {}
  addEventListener(type: string, listener: (event: { data?: unknown }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) || []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  send(type: string, data?: unknown) {
    if (type !== "error") this.readyState = 1;
    for (const listener of this.listeners.get(type) || []) listener({ data: data === undefined ? undefined : JSON.stringify(data) });
  }
}

const hello = (hash: string, size = 0, bytes = 0) => ({ tip: { hash, height: 1, time: 1 }, mempool: { size, bytes } });

describe("live connection of a tab", () => {
  let sources: FakeSource[];
  let visible: boolean;
  let onVisible: () => void;
  let available: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    sources = [];
    visible = true;
    available = true;
  });
  afterEach(() => vi.useRealTimers());

  function make() {
    const live = createLive({
      open: (url) => {
        if (!available) return null;
        const source = new FakeSource(url);
        sources.push(source);
        return source;
      },
      visible: () => visible,
      onVisibility: (listener) => (onVisible = listener),
    });
    const seen: LiveEvent[] = [];
    return { live, seen, listen: () => live.subscribe((event) => seen.push(event)) };
  }
  const last = () => sources[sources.length - 1];

  it("opens one connection for every listener, and only when something listens", () => {
    const { live } = make();
    expect(sources).toHaveLength(0);
    live.subscribe(() => {});
    live.subscribe(() => {});
    expect(sources).toHaveLength(1);
    expect(last().url).toBe("/api/events");
    expect(live.status()).toBe("connecting");
  });

  it("takes the first hello as what the page already shows", () => {
    const { live, seen, listen } = make();
    listen();
    last().send("hello", hello("aa", 2, 500));
    expect(live.status()).toBe("open");
    expect(seen).toEqual([]);
  });

  it("passes on a new block and a mempool change, but not a repeat", () => {
    const { seen, listen } = make();
    listen();
    last().send("hello", hello("aa"));
    last().send("block", { hash: "bb", height: 2 });
    last().send("block", { hash: "bb", height: 2 });
    last().send("mempool", { size: 1, bytes: 300 });
    last().send("mempool", { size: 1, bytes: 300 });
    expect(seen).toEqual(["block", "mempool"]);
  });

  it("closes while the tab is hidden, and on return reports what changed meanwhile", () => {
    const { live, seen, listen } = make();
    listen();
    const first = last();
    first.send("hello", hello("aa", 0, 0));

    visible = false;
    onVisible();
    expect(first.closed).toBe(true);
    expect(live.status()).toBe("idle");

    visible = true;
    onVisible();
    expect(sources).toHaveLength(2);
    last().send("hello", hello("bb", 0, 0));
    expect(seen).toEqual(["block"]);
  });

  it("says nothing after a reconnect when nothing changed", () => {
    const { seen, listen } = make();
    listen();
    last().send("hello", hello("aa", 1, 100));
    last().send("error");
    last().send("hello", hello("aa", 1, 100));
    expect(seen).toEqual([]);
  });

  it("lets pages poll while the connection is down, or when no hello comes", () => {
    const { live, listen } = make();
    listen();
    expect(liveCovers(live.status())).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(live.status()).toBe("down");
    expect(liveCovers(live.status())).toBe(false);

    last().send("hello", hello("aa"));
    expect(live.status()).toBe("open");
    last().send("error");
    expect(live.status()).toBe("down");

    //Closed for a hidden tab: nothing to poll for, the hello on return catches up
    visible = false;
    onVisible();
    expect(live.status()).toBe("idle");
    expect(liveCovers(live.status())).toBe(true);
  });

  it("tries again later, slower each time, when the server refuses the stream", () => {
    const { live, listen } = make();
    listen();
    last().readyState = 2;
    last().send("error");
    expect(live.status()).toBe("down");
    vi.advanceTimersByTime(4999);
    expect(sources).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sources).toHaveLength(2);

    last().readyState = 2;
    last().send("error");
    vi.advanceTimersByTime(5000);
    expect(sources).toHaveLength(2);
    vi.advanceTimersByTime(5000);
    expect(sources).toHaveLength(3);
  });

  it("keeps the connection across a change of page, and closes it when nothing listens", () => {
    const { live, listen } = make();
    const stop = listen();
    stop();
    vi.advanceTimersByTime(1000);
    listen();
    vi.advanceTimersByTime(5000);
    expect(sources).toHaveLength(1);
    expect(last().closed).toBe(false);

    const { live: other, listen: listenOther } = make();
    listenOther()();
    vi.advanceTimersByTime(2000);
    expect(last().closed).toBe(true);
    expect(other.status()).toBe("idle");
    expect(live.status()).toBe("connecting");
  });

  it("tells watchers when the status changes", () => {
    const { live, listen } = make();
    const watcher = vi.fn();
    live.onStatus(watcher);
    listen();
    last().send("hello", hello("aa"));
    expect(watcher).toHaveBeenCalledTimes(2);
  });

  it("leaves pages polling in a browser without EventSource", () => {
    available = false;
    const { live, listen } = make();
    listen();
    expect(live.status()).toBe("down");
  });

  it("ignores a connection it already closed", () => {
    const { seen, listen } = make();
    listen();
    const first = last();
    first.send("hello", hello("aa"));
    visible = false;
    onVisible();
    first.send("block", { hash: "zz" });
    expect(seen).toEqual([]);
  });
});
