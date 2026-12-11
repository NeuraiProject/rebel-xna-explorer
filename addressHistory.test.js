import { describe, expect, it } from "vitest";
import { createAddressHistory } from "./addressHistory.js";

const ADDRESS = "tAddress";

/**
 * A node with an address index, as getaddressdeltas answers: a whole read of
 * every asset, or one asset between two heights (both included) with the hash
 * of the block at the end.
 */
function createNode() {
  const hashes = ["genesis"];
  let deltas = [];
  let serial = 0;
  const calls = { readAll: 0, ranges: [] };
  //Blocks the whole read and the asset list lag behind the tip, as a cache can
  const lag = { readAll: 0, listAssets: 0 };
  const top = () => hashes.length - 1;

  const node = {
    calls,
    lag,
    tip: () => ({ height: top(), hash: hashes[top()] }),
    /** One block with these transactions: {txid, deltas: [[address, asset, satoshis]]} */
    mine(...txs) {
      const height = hashes.length;
      hashes.push(`block${height}-${++serial}`);
      txs.forEach((tx, index) => {
        for (const [address, assetName, satoshis] of tx.deltas) {
          deltas.push({ address, assetName, satoshis, txid: tx.txid, height, blockindex: index + 1, index: 0 });
        }
      });
      return node;
    },
    mineEmpty(count) {
      for (let i = 0; i < count; i++) node.mine();
      return node;
    },
    /** Drops the last blocks: a reorganization mines others in their place */
    unmine(count) {
      hashes.length -= count;
      deltas = deltas.filter((delta) => delta.height <= top());
      return node;
    },
    /** The history built from scratch, to compare with */
    expected(address) {
      const byTx = new Map();
      for (const delta of deltas.filter((d) => d.address === address)) {
        const row = byTx.get(delta.txid) || { txid: delta.txid, height: delta.height, index: delta.blockindex, assets: {} };
        row.assets[delta.assetName] = (row.assets[delta.assetName] || 0n) + BigInt(delta.satoshis);
        byTx.set(delta.txid, row);
      }
      return [...byTx.values()]
        .sort((a, b) => b.height - a.height || b.index - a.index)
        .map(({ txid, height, assets }) => ({ txid, height, assets }));
    },
    reads: {
      readAll: async (address) => {
        calls.readAll++;
        return deltas.filter((d) => d.address === address && d.height <= top() - lag.readAll);
      },
      readRange: async (address, asset, start, end) => {
        calls.ranges.push([asset, start, end]);
        if (start <= 0 || end < start || end > top()) throw new Error("Start or end is outside chain range");
        return {
          deltas: deltas.filter((d) => d.address === address && d.assetName === asset && d.height >= start && d.height <= end),
          hash: hashes[end],
        };
      },
      listAssets: async (address) => [
        ...new Set(deltas.filter((d) => d.address === address && d.height <= top() - lag.listAssets).map((d) => d.assetName)),
      ],
      blockHash: async (height) => hashes[height],
    },
  };
  return node;
}

function rowsOf(history) {
  return history.rows.map((row) => ({ txid: row.txid, height: row.height, assets: Object.fromEntries(row.assets) }));
}

const byAsset = (a, b) => a[0].localeCompare(b[0]);

/** A chain with three transactions of ADDRESS, the last two near the tip */
function startedNode() {
  return createNode()
    .mineEmpty(5)
    .mine({ txid: "a", deltas: [[ADDRESS, "XNA", 100]] })
    .mineEmpty(5)
    .mine({ txid: "b", deltas: [[ADDRESS, "XNA", -40], [ADDRESS, "GOLD", 5]] })
    .mine({ txid: "c", deltas: [[ADDRESS, "XNA", 7]], }, { txid: "other", deltas: [["tOther", "XNA", 1]] });
}

describe("createAddressHistory", () => {
  it("reads an address whole once, and the blocks near the tip by range", async () => {
    const node = startedNode();
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    const result = await history.get(ADDRESS, node.tip());
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
    expect(node.calls.readAll).toBe(1);
    //Trusted up to 13 - 3 = 10, each asset read from 11
    expect(node.calls.ranges.sort(byAsset)).toEqual([["GOLD", 11, 13], ["XNA", 11, 13]]);
    expect(result).toMatchObject({ height: 13, hash: node.tip().hash, whole: false });
  });

  it("a new block costs one range per asset, from the next height", async () => {
    const node = startedNode();
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    await history.get(ADDRESS, node.tip());
    node.calls.ranges.length = 0;

    node.mine({ txid: "d", deltas: [[ADDRESS, "XNA", 1]] });
    const result = await history.get(ADDRESS, node.tip());
    expect(node.calls.readAll).toBe(1);
    expect(node.calls.ranges.sort(byAsset)).toEqual([["GOLD", 14, 14], ["XNA", 14, 14]]);
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
    expect(result.rows[0].txid).toBe("d");
  });

  it("the same tip reads nothing, and requests at once share one read", async () => {
    const node = startedNode();
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    const [first, second] = await Promise.all([history.get(ADDRESS, node.tip()), history.get(ADDRESS, node.tip())]);
    expect(first).toBe(second);
    expect(node.calls.readAll).toBe(1);
    const ranges = node.calls.ranges.length;
    expect(await history.get(ADDRESS, node.tip())).toBe(first);
    expect(node.calls.ranges.length).toBe(ranges);
  });

  it("after a reorganization the address is read again", async () => {
    const node = startedNode();
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    await history.get(ADDRESS, node.tip());

    node.unmine(2).mine({ txid: "e", deltas: [[ADDRESS, "XNA", 3]] }).mineEmpty(2);
    const result = await history.get(ADDRESS, node.tip());
    expect(node.calls.readAll).toBe(2);
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
    expect(result.rows.map((row) => row.txid)).toEqual(["e", "a"]);
  });

  it("when the chain moves during a read it keeps what it knew, and catches up next", async () => {
    const node = startedNode();
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    const known = await history.get(ADDRESS, node.tip());

    node.mine({ txid: "x", deltas: [[ADDRESS, "XNA", 9]] });
    const replacedTip = node.tip();
    node.unmine(1).mine({ txid: "y", deltas: [[ADDRESS, "XNA", 8]] });

    expect(await history.get(ADDRESS, replacedTip)).toBe(known);
    const result = await history.get(ADDRESS, node.tip());
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
    expect(result.rows[0].txid).toBe("y");
    expect(node.calls.readAll).toBe(1);
  });

  it("an asset first seen in a new block is read from height 1", async () => {
    const node = startedNode();
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    await history.get(ADDRESS, node.tip());
    node.calls.ranges.length = 0;

    node.mine({ txid: "f", deltas: [[ADDRESS, "COPPER", 50]] });
    const result = await history.get(ADDRESS, node.tip());
    expect(node.calls.ranges.sort(byAsset)).toEqual([["COPPER", 1, 14], ["GOLD", 14, 14], ["XNA", 14, 14]]);
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
  });

  it("an asset missing from a late asset list is merged into its rows later", async () => {
    const node = startedNode();
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    await history.get(ADDRESS, node.tip());

    node.lag.listAssets = 1;
    node.mine(
      { txid: "s", deltas: [[ADDRESS, "XNA", -10], [ADDRESS, "SILVER", 3]] },
      { txid: "t", deltas: [[ADDRESS, "SILVER", 2]] }
    );
    const missed = await history.get(ADDRESS, node.tip());
    expect(rowsOf(missed)).not.toEqual(node.expected(ADDRESS));

    node.lag.listAssets = 0;
    node.mineEmpty(1);
    const result = await history.get(ADDRESS, node.tip());
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
    expect(result.rows.slice(0, 2).map((row) => row.txid)).toEqual(["t", "s"]);
    expect(node.calls.readAll).toBe(1);
  });

  it("a whole read a block behind is completed by the ranges", async () => {
    const node = startedNode();
    node.lag.readAll = 1;
    const history = createAddressHistory({ ...node.reads, settled: 3 });
    const result = await history.get(ADDRESS, node.tip());
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
  });

  it("a chain shorter than the settled blocks is read by range from height 1", async () => {
    const node = createNode().mine({ txid: "g", deltas: [[ADDRESS, "XNA", 5]] }).mineEmpty(1);
    const history = createAddressHistory({ ...node.reads, settled: 10 });
    const result = await history.get(ADDRESS, node.tip());
    expect(node.calls.ranges).toEqual([["XNA", 1, 2]]);
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));

    node.mine({ txid: "h", deltas: [[ADDRESS, "XNA", -1]] });
    expect(rowsOf(await history.get(ADDRESS, node.tip()))).toEqual(node.expected(ADDRESS));
  });

  it("an address with more assets than maxAssets is read whole once per block", async () => {
    const node = startedNode().mine({ txid: "i", deltas: [[ADDRESS, "IRON", 1]] });
    const history = createAddressHistory({ ...node.reads, settled: 3, maxAssets: 2 });
    const result = await history.get(ADDRESS, node.tip());
    expect(result.whole).toBe(true);
    expect(rowsOf(result)).toEqual(node.expected(ADDRESS));
    expect(node.calls.ranges).toEqual([]);

    await history.get(ADDRESS, node.tip());
    expect(node.calls.readAll).toBe(1);
    node.mine({ txid: "j", deltas: [[ADDRESS, "XNA", 2]] });
    expect(rowsOf(await history.get(ADDRESS, node.tip()))).toEqual(node.expected(ADDRESS));
    expect(node.calls.readAll).toBe(2);
    expect(node.calls.ranges).toEqual([]);
  });

  it("keeps the rows of all addresses under maxRows, dropping the least recently used", async () => {
    const node = createNode();
    for (const address of ["tOne", "tTwo", "tThree"]) {
      node.mine({ txid: address + "1", deltas: [[address, "XNA", 1]] }, { txid: address + "2", deltas: [[address, "XNA", 2]] });
    }
    //Two rows each, weighing 3: two addresses fit
    const history = createAddressHistory({ ...node.reads, settled: 0, maxRows: 6 });
    for (const address of ["tOne", "tTwo", "tThree"]) await history.get(address, node.tip());
    expect(history.stats()).toEqual({ addresses: 2, rows: 6 });
    expect(node.calls.readAll).toBe(3);

    await history.get("tTwo", node.tip());
    expect(node.calls.readAll).toBe(3);
    //tOne was dropped; reading it again drops tThree, now the least recently used
    await history.get("tOne", node.tip());
    expect(node.calls.readAll).toBe(4);
    await history.get("tTwo", node.tip());
    expect(node.calls.readAll).toBe(4);
    await history.get("tThree", node.tip());
    expect(node.calls.readAll).toBe(5);
  });
});
