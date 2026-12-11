import * as React from "react";
import { getLive, liveCovers, type LiveEvent } from "../lib/live";

export interface ApiError {
  message: string;
  status: number;
  body: any;
}

/** A title that says whose side the problem is on */
export function errorTitle(error: ApiError, fallback: string): string {
  if (error.status === 0) return "The explorer server could not be reached";
  if (error.status === 404 && error.body && error.body.error === "Unknown API endpoint") return "The server needs a restart";
  return fallback;
}

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { signal, headers: { Accept: "application/json" } });
  } catch (e: any) {
    if (e && e.name === "AbortError") throw e;
    throw { message: "The explorer server could not be reached.", status: 0, body: null } as ApiError;
  }
  let body: any = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    let message = (body && body.error) || response.statusText || "Request failed";
    //The page asks for something the running server does not have: the server
    //was started before the code it runs from was updated
    if (response.status === 404 && body && body.error === "Unknown API endpoint") {
      message = "The explorer server is older than this page and does not know " + url.split("?")[0] + ". Restart it (npm start).";
    }
    throw { message, status: response.status, body } as ApiError;
  }
  return body as T;
}

export interface ApiState<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
}

/**
 * What makes the data out of date, told by the server as it happens.
 * mempool: true reloads on every change; a number waits at least that many ms
 * after the last load, so a busy mempool does not reload the page nonstop.
 */
export interface LiveOptions {
  block?: boolean;
  mempool?: boolean | number;
}

function hidden() {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * Data from the API. While a refresh runs the previous data stays on screen,
 * so a refresh never blanks the page. A null url waits.
 *
 * `live` reloads when the server says a block came or the mempool changed;
 * `refreshMs` polls, and with `live` only while the server cannot tell (the
 * connection is down). A hidden tab loads nothing, and catches up on return.
 */
export function useApi<T>(url: string | null, options: { refreshMs?: number; live?: LiveOptions } = {}): ApiState<T> {
  const { refreshMs } = options;
  const onBlock = !!(options.live && options.live.block);
  const mempool = options.live && options.live.mempool;
  const mempoolGap = typeof mempool === "number" ? mempool : mempool ? 0 : -1;
  const [state, setState] = React.useState<{ url: string | null; data: T | null; error: ApiError | null; loading: boolean }>({
    url,
    data: null,
    error: null,
    loading: !!url,
  });
  const [nonce, setNonce] = React.useState(0);

  //Data of another url is never shown, even for the one render before the effect
  if (state.url !== url) {
    setState({ url, data: null, error: null, loading: !!url });
  }

  React.useEffect(() => {
    if (!url) return;
    const live = onBlock || mempoolGap >= 0 ? getLive() : null;
    let cancelled = false;
    let controller: AbortController | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let mempoolTimer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    //Asked again while a load ran: one more load when it ends
    let again = false;
    let lastLoad = 0;

    const polling = () => !!refreshMs && !(live && liveCovers(live.status()));

    //A hidden tab does not poll; it catches up when shown
    function schedule() {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      if (cancelled || running || !polling() || hidden()) return;
      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (!hidden()) load();
      }, Math.max(0, lastLoad + (refreshMs as number) - Date.now()));
    }

    async function load() {
      if (cancelled) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      again = false;
      lastLoad = Date.now();
      if (mempoolTimer) clearTimeout(mempoolTimer);
      mempoolTimer = null;
      controller = new AbortController();
      try {
        const data = await getJson<T>(url as string, controller.signal);
        if (!cancelled) setState({ url, data, error: null, loading: false });
      } catch (e: any) {
        if (!cancelled && !(e && e.name === "AbortError")) {
          //A failed refresh keeps what was already shown
          setState((previous) => ({ url, data: previous.url === url ? previous.data : null, error: e as ApiError, loading: false }));
        }
      }
      running = false;
      if (cancelled) return;
      if (again) load();
      else schedule();
    }

    function onEvent(event: LiveEvent) {
      if (event === "block" && onBlock) {
        load();
      } else if (event === "mempool" && mempoolGap >= 0) {
        const wait = lastLoad + mempoolGap - Date.now();
        if (wait <= 0 || running) load();
        else if (!mempoolTimer) {
          mempoolTimer = setTimeout(() => {
            mempoolTimer = null;
            load();
          }, wait);
        }
      }
    }

    load();
    const unsubscribe = live ? live.subscribe(onEvent) : null;
    const unwatch = live ? live.onStatus(schedule) : null;
    const watchVisibility = !!refreshMs && typeof document !== "undefined";
    if (watchVisibility) document.addEventListener("visibilitychange", schedule);
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (mempoolTimer) clearTimeout(mempoolTimer);
      if (controller) controller.abort();
      if (unsubscribe) unsubscribe();
      if (unwatch) unwatch();
      if (watchVisibility) document.removeEventListener("visibilitychange", schedule);
    };
  }, [url, refreshMs, nonce, onBlock, mempoolGap]);

  const reload = React.useCallback(() => setNonce((n) => n + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}
