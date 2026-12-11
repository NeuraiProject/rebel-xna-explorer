/*
  Small in-memory caches for the explorer API.

  Values are stored as promises, so requests that arrive while the node is
  still answering share one RPC call instead of each making their own.
  A rejected promise is dropped, so the next caller asks again.
*/

/**
 * @param {{ttl?: number, max?: number}} [options] ttl in ms (0 = until evicted), max entries
 */
export function createCache({ ttl = 0, max = 1000 } = {}) {
  /** @type {Map<string, {value: Promise<any>, expires: number, tag: string | undefined}>} */
  const entries = new Map();

  /**
   * @param {string} key
   * @param {() => any} load
   * @param {number} lifetime ms, 0 = until evicted
   * @param {string | undefined} tag
   */
  function read(key, load, lifetime, tag) {
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && hit.tag === tag && (hit.expires === 0 || hit.expires > now)) {
      //Least recently used goes first: move the hit to the end
      entries.delete(key);
      entries.set(key, hit);
      return hit.value;
    }
    const value = Promise.resolve().then(load);
    const entry = { value, expires: lifetime ? now + lifetime : 0, tag };
    entries.delete(key);
    entries.set(key, entry);
    value.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    while (entries.size > max) {
      entries.delete(entries.keys().next().value);
    }
    return value;
  }

  return {
    /**
     * @template T
     * @param {string} key
     * @param {() => Promise<T> | T} load
     * @param {number} [entryTtl] overrides the cache's ttl for this entry
     * @returns {Promise<T>}
     */
    get(key, load, entryTtl) {
      return read(key, load, entryTtl === undefined ? ttl : entryTtl, undefined);
    },
    /**
     * For a value that belongs to one state of the chain: the entry is used
     * while it is asked for with the same tag (the tip hash), and the first
     * call with another tag loads it again in its place. A key keeps one
     * value, not one per block.
     * @template T
     * @param {string} key
     * @param {string} tag
     * @param {() => Promise<T> | T} load
     * @returns {Promise<T>}
     */
    current(key, tag, load) {
      return read(key, load, ttl, tag);
    },
    /** @param {string} key */
    delete(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
  };
}

/**
 * A copy of a string from a parsed RPC answer, for anything kept in memory.
 * The parser's strings keep the whole answer alive: the bare txids of one
 * address's history held 178 MB of a 21 MB answer; copied, they need 11 MB.
 * @param {unknown} text
 * @returns {string}
 */
export function ownString(text) {
  return JSON.parse(JSON.stringify(String(text)));
}

/**
 * Like Promise.all over items.map(fn), with at most `limit` calls at a time,
 * so a page of fifty transactions does not open fifty RPC connections.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function mapLimit(items, limit, fn) {
  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
  await Promise.all(workers);
  return results;
}
