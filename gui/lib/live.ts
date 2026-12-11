/**
 * One connection per tab to /api/events, shared by every part of the page that
 * wants to know about a new block or a change of the mempool.
 *
 * The connection is open only while the tab is visible and something listens.
 * Each "hello" (on connect, and again after a reconnect) is compared with what
 * the tab last knew, so a block that came while the tab was hidden or offline
 * still reaches the page. While the status is not "open" or "connecting",
 * pages fall back to polling.
 */

export type LiveEvent = "block" | "mempool";
/** idle: closed on purpose; connecting: waiting for hello; down: pages should poll */
export type LiveStatus = "idle" | "connecting" | "open" | "down";

export interface EventSourceLike {
  readyState: number;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

export interface Live {
  subscribe(listener: (event: LiveEvent) => void): () => void;
  onStatus(listener: () => void): () => void;
  status(): LiveStatus;
}

export interface LiveOptions {
  url?: string;
  /** null when the browser has no EventSource */
  open: (url: string) => EventSourceLike | null;
  visible: () => boolean;
  onVisibility: (listener: () => void) => void;
  /** No hello by then (a proxy holding the stream back): pages poll meanwhile */
  helloTimeoutMs?: number;
  /** The last listener may be about to be replaced, as when the page changes */
  lingerMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
}

const CLOSED = 2;

function parse(data: unknown): any {
  try {
    return JSON.parse(String(data));
  } catch {
    return null;
  }
}

function tipOf(value: any): string | null {
  return value && value.hash ? String(value.hash) : null;
}

function mempoolOf(value: any): string | null {
  return value ? value.size + ":" + value.bytes : null;
}

export function createLive(options: LiveOptions): Live {
  const {
    url = "/api/events",
    open,
    visible,
    onVisibility,
    helloTimeoutMs = 10000,
    lingerMs = 2000,
    retryMinMs = 5000,
    retryMaxMs = 300000,
  } = options;
  const listeners = new Set<(event: LiveEvent) => void>();
  const watchers = new Set<() => void>();
  let source: EventSourceLike | null = null;
  let current: LiveStatus = "idle";
  //What the tab knows; null until the first hello
  let greeted = false;
  let tip: string | null = null;
  let mempool: string | null = null;
  let helloTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let lingerTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelay = retryMinMs;

  function setStatus(next: LiveStatus) {
    if (next === current) return;
    current = next;
    for (const watcher of [...watchers]) watcher();
  }

  function emit(event: LiveEvent) {
    for (const listener of [...listeners]) listener(event);
  }

  function clearTimer(timer: ReturnType<typeof setTimeout> | null) {
    if (timer) clearTimeout(timer);
    return null;
  }

  function update() {
    const wanted = listeners.size > 0 && visible();
    if (!wanted) {
      close("idle");
    } else if (!source && !retryTimer) {
      connect();
    }
  }

  function close(next: LiveStatus) {
    helloTimer = clearTimer(helloTimer);
    retryTimer = clearTimer(retryTimer);
    if (source) source.close();
    source = null;
    setStatus(next);
  }

  function connect() {
    const next = open(url);
    if (!next) {
      setStatus("down");
      return;
    }
    source = next;
    setStatus("connecting");
    helloTimer = setTimeout(() => {
      helloTimer = null;
      if (source === next && current === "connecting") setStatus("down");
    }, helloTimeoutMs);

    next.addEventListener("hello", (event) => {
      if (source !== next) return;
      const data = parse(event.data);
      if (!data) return;
      helloTimer = clearTimer(helloTimer);
      retryDelay = retryMinMs;
      const nextTip = tipOf(data.tip);
      const nextMempool = mempoolOf(data.mempool);
      const changed = greeted ? { block: nextTip !== tip, mempool: nextMempool !== mempool } : { block: false, mempool: false };
      greeted = true;
      tip = nextTip;
      mempool = nextMempool;
      setStatus("open");
      if (changed.block) emit("block");
      if (changed.mempool) emit("mempool");
    });

    next.addEventListener("block", (event) => {
      if (source !== next) return;
      const hash = tipOf(parse(event.data));
      if (hash && hash !== tip) {
        tip = hash;
        emit("block");
      }
    });

    next.addEventListener("mempool", (event) => {
      if (source !== next) return;
      const signature = mempoolOf(parse(event.data));
      if (signature && signature !== mempool) {
        mempool = signature;
        emit("mempool");
      }
    });

    next.addEventListener("error", () => {
      if (source !== next) return;
      helloTimer = clearTimer(helloTimer);
      setStatus("down");
      //The browser reconnects by itself after a dropped connection; it gives up
      //on an answer that is not a stream (an older server, too many connections)
      if (next.readyState === CLOSED) {
        next.close();
        source = null;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          update();
        }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, retryMaxMs);
      }
    });
  }

  onVisibility(update);

  return {
    subscribe(listener) {
      listeners.add(listener);
      lingerTimer = clearTimer(lingerTimer);
      update();
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        lingerTimer = clearTimer(lingerTimer);
        lingerTimer = setTimeout(() => {
          lingerTimer = null;
          update();
        }, lingerMs);
      };
    },
    onStatus(watcher) {
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
      };
    },
    status: () => current,
  };
}

let shared: Live | null = null;

/** The tab's connection, made on first use */
export function getLive(): Live {
  if (!shared) {
    shared = createLive({
      open: (url) => (typeof EventSource === "undefined" ? null : new EventSource(url)),
      visible: () => typeof document === "undefined" || document.visibilityState !== "hidden",
      onVisibility: (listener) => {
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", listener);
      },
    });
  }
  return shared;
}

/**
 * A page that listens may wait for events instead of polling: the connection
 * is open, about to be, or closed while the tab is hidden (a hello on return
 * says what changed meanwhile)
 */
export function liveCovers(status: LiveStatus): boolean {
  return status !== "down";
}
