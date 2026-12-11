/*
  The confirmed history of each address, kept in memory and brought up to
  date block by block.

  The first read of an address asks the node for its whole history, every
  asset at once. After that a new block costs only the deltas of the new
  heights, so an address with a hundred thousand transactions answers in
  milliseconds instead of reading and parsing tens of megabytes again.

  Those later reads go asset by asset: getaddressdeltas honours start and end
  only for a named asset. With every asset ("*" or "") the node starts at the
  address's first row, whatever start says, and stops at the first row past
  end, so the rows of the assets sorted after that one go missing.

  What keeps it right:
  - A range is read with chainInfo and used only if the node's block at its
    end is the tip it was read for. Otherwise the history stays where it was
    and the next request catches up.
  - Before a history is extended, the block it was complete through must
    still be in the chain. After a reorganization the address is read again.
  - The whole read may come from a cache a block behind the node
    (wallet-services clears its cache when it notices a new tip), so it is
    trusted only up to `settled` blocks below the tip; the rest is read by
    range like any later block.
  - An asset not seen before is read from height 1, and merged where its
    rows fall below what was already known: the list of assets comes from
    getaddressbalance, which may also be a block behind.
  - An address that has held more than `maxAssets` assets would need that
    many reads per block: it is read whole once per block instead.
*/
import { mapLimit, ownString } from "./cache.js";
import { rawSatoshis } from "./shared/amount.js";

/**
 * @typedef {{txid: string, height: number, index: number, assets: Map<string, bigint>}} HistoryRow
 *   One transaction: the address's net change per asset (XNA included)
 * @typedef {{rows: HistoryRow[], height: number, hash: string | null, assets: Set<string>, whole: boolean, weight: number}} History
 *   rows newest first, complete through the block `hash` at `height`. Never
 *   changed once made: a new block makes a new History.
 * @typedef {{assetName?: string, satoshis: unknown, txid: string, blockindex?: number, height: number}} Delta
 */

/**
 * @param {object} options
 * @param {(address: string) => Promise<Delta[]>} options.readAll every asset, the whole history
 * @param {(address: string, asset: string, start: number, end: number) => Promise<{deltas: Delta[], hash: string}>} options.readRange
 *   one asset's deltas from start to end, both included, and the hash of the node's block at end
 * @param {(address: string, tip: {height: number, hash: string}) => Promise<string[]>} options.listAssets
 *   every asset the address has had
 * @param {(height: number) => Promise<string>} options.blockHash the node's block at height, now
 * @param {number} [options.settled] blocks below the tip that a whole read is trusted with
 * @param {number} [options.maxAssets] above this, an address is read whole once per block
 * @param {number} [options.maxRows] rows kept for all addresses together (~270 B each)
 * @param {number} [options.maxAddresses]
 * @param {number} [options.concurrency] range reads at a time
 */
export function createAddressHistory({
  readAll,
  readRange,
  listAssets,
  blockHash,
  settled = 10,
  maxAssets = 64,
  maxRows = 500000,
  maxAddresses = 2000,
  concurrency = 4,
}) {
  /** @type {Map<string, History>} least recently used first */
  const entries = new Map();
  let rowCount = 0;
  /** @type {Map<string, Promise<History>>} by address and tip hash */
  const jobs = new Map();
  /** @type {Map<string, string>} one copy of each asset name */
  const names = new Map();

  function assetName(name) {
    const text = name ? String(name) : "XNA";
    let own = names.get(text);
    if (own === undefined) {
      own = ownString(text);
      names.set(own, own);
    }
    return own;
  }

  /** @param {Delta[]} deltas @returns {HistoryRow[]} newest first */
  function group(deltas) {
    /** @type {Map<string, HistoryRow>} */
    const byTx = new Map();
    for (const delta of deltas) {
      const txid = ownString(delta.txid);
      let row = byTx.get(txid);
      if (!row) {
        row = { txid, height: Number(delta.height), index: Number(delta.blockindex) || 0, assets: new Map() };
        byTx.set(txid, row);
      }
      const name = assetName(delta.assetName);
      row.assets.set(name, (row.assets.get(name) || 0n) + rawSatoshis(delta.satoshis));
      if ((Number(delta.blockindex) || 0) > row.index) row.index = Number(delta.blockindex);
    }
    return sortRows([...byTx.values()]);
  }

  /** @param {Delta[]} deltas */
  function assetsIn(deltas) {
    return new Set(deltas.map((delta) => assetName(delta.assetName)));
  }

  /** @returns {History} */
  function makeHistory(rows, height, hash, assets, whole = false) {
    return { rows, height, hash, assets, whole, weight: rows.length + 1 };
  }

  /** @param {History} known */
  async function stillInChain(known, tip) {
    //Same height as the tip and not its block (an equal hash never gets here)
    if (known.height >= tip.height) return false;
    return (await blockHash(known.height)) === known.hash;
  }

  /**
   * Rows of later blocks go on top. Rows at known heights only come from an
   * asset seen for the first time: they join their transaction's row, or
   * take their place among the others.
   * @param {HistoryRow[]} rows @param {HistoryRow[]} fresh @param {number} height
   */
  function merge(rows, fresh, height) {
    const above = fresh.filter((row) => row.height > height);
    const below = fresh.filter((row) => row.height <= height);
    if (below.length === 0) return above.concat(rows);
    const extra = new Map(below.map((row) => [row.txid, row]));
    const merged = rows.map((row) => {
      const add = extra.get(row.txid);
      if (!add) return row;
      extra.delete(row.txid);
      const assets = new Map(row.assets);
      for (const [name, amount] of add.assets) assets.set(name, (assets.get(name) || 0n) + amount);
      return { ...row, index: Math.max(row.index, add.index), assets };
    });
    return above.concat(sortRows(merged.concat([...extra.values()])));
  }

  /**
   * The blocks after `base` up to the tip, asset by asset. `base` again if
   * the node's chain no longer ends at the tip, null if the address has too
   * many assets to read one by one.
   * @param {string} address @param {History} base
   * @returns {Promise<History | null>}
   */
  async function extend(address, base, tip) {
    if (base.height >= tip.height) return base;
    const wanted = new Set(base.assets);
    for (const name of await listAssets(address, tip)) wanted.add(assetName(name));
    if (wanted.size > maxAssets) return null;
    const reads = await mapLimit([...wanted], concurrency, (name) =>
      readRange(address, name, base.assets.has(name) ? base.height + 1 : 1, tip.height)
    );
    if (reads.some((read) => read.hash !== tip.hash)) return base;
    const fresh = group(reads.flatMap((read) => read.deltas || []));
    return makeHistory(merge(base.rows, fresh, base.height), tip.height, tip.hash, wanted);
  }

  /** @param {string} address @returns {Promise<History>} */
  async function build(address, tip) {
    const height = Math.max(0, tip.height - settled);
    const [deltas, hash] = await Promise.all([
      readAll(address),
      height === tip.height ? tip.hash : height > 0 ? blockHash(height) : null,
    ]);
    const all = deltas || [];
    const assets = assetsIn(all);
    if (assets.size <= maxAssets) {
      const base = makeHistory(group(all.filter((delta) => Number(delta.height) <= height)), height, hash, assets);
      const extended = await extend(address, base, tip);
      if (extended) return extended;
    }
    const rows = group(all.filter((delta) => Number(delta.height) <= tip.height));
    return makeHistory(rows, tip.height, tip.hash, assets, true);
  }

  /** @param {string} address @param {History | undefined} known */
  async function refresh(address, known, tip) {
    if (known && !known.whole && (await stillInChain(known, tip))) {
      const extended = await extend(address, known, tip);
      if (extended) return extended;
    }
    return build(address, tip);
  }

  /** @param {string} address @param {History} history */
  function store(address, history) {
    const old = entries.get(address);
    if (old) {
      entries.delete(address);
      rowCount -= old.weight;
    }
    entries.set(address, history);
    rowCount += history.weight;
    for (const [key, entry] of entries) {
      if (rowCount <= maxRows && entries.size <= maxAddresses) break;
      if (key === address) continue;
      entries.delete(key);
      rowCount -= entry.weight;
    }
  }

  return {
    /**
     * The address's history through the tip (or a later block, when another
     * request already got there).
     * @param {string} address
     * @param {{height: number, hash: string}} tip
     * @returns {Promise<History>}
     */
    get(address, tip) {
      const known = entries.get(address);
      if (known && (known.hash === tip.hash || known.height > tip.height)) {
        entries.delete(address);
        entries.set(address, known);
        return Promise.resolve(known);
      }
      const key = address + "@" + tip.hash;
      let job = jobs.get(key);
      if (!job) {
        job = refresh(address, known, tip).then((history) => {
          //Another request may have stored a later block meanwhile
          const stored = entries.get(address);
          if (!stored || stored === known || stored.height <= history.height) store(address, history);
          return history;
        });
        jobs.set(key, job);
        const done = () => jobs.delete(key);
        job.then(done, done);
      }
      return job;
    },
    stats() {
      return { addresses: entries.size, rows: rowCount };
    },
  };
}

/** @param {HistoryRow[]} rows */
function sortRows(rows) {
  return rows.sort((a, b) => b.height - a.height || b.index - a.index);
}
