import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

//No config file and no node: only the reads below are answered
vi.mock("./getConfig.js", () => ({
  default: () => ({ neurai_url: "http://127.0.0.1:9/rpc", neurai_username: "test", neurai_password: "test" }),
}));
vi.mock("./blockchain.js", async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    default: {
      ...original.default,
      getBestBlockHash: vi.fn(),
      getBlock: vi.fn(),
      getBlockHash: vi.fn(),
      getBlockHeaderByHeight: vi.fn(),
      getTransaction: vi.fn(),
      getSpentInfo: vi.fn(async () => null),
      getMempoolInfo: vi.fn(async () => ({ size: 0, bytes: 0 })),
      getRawMempoolVerbose: vi.fn(async () => ({})),
      validateAddress: vi.fn(),
      getAddressMempool: vi.fn(async () => []),
      getAddressBalances: vi.fn(async () => []),
      getAddressDeltas: vi.fn(async () => []),
      getAddressDeltasBetween: vi.fn(),
      getAddressUTXOs: vi.fn(async () => []),
      getAssetData: vi.fn(),
      getAssetListing: vi.fn(async () => null),
      listAssetsVerbose: vi.fn(async () => ({})),
      getAddressesByAsset: vi.fn(),
      listAssetNames: vi.fn(),
    },
  };
});

import blockchain from "./blockchain.js";
import {
  BadRequestError,
  getAddressHistory,
  getAddressSummary,
  getAddressUtxos,
  getAssetDetail,
  getAssetHolders,
  getMempool,
  getMempoolSize,
  getTip,
  getTransactionDetail,
} from "./explorer.js";

/*
  The chain the mocked node follows. The explorer asks for the tip at most
  every 3 s: a new block moves the (fake) clock past that.
*/
const chain = { hash: "tip-1", height: 10 };
function newBlock() {
  chain.height++;
  chain.hash = "tip-" + chain.height;
  vi.setSystemTime(Date.now() + 4000);
}
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  blockchain.getBestBlockHash.mockImplementation(async () => chain.hash);
  blockchain.getBlock.mockImplementation(async (hash) => ({ hash, height: Number(hash.split("-")[1]), time: 1, tx: [] }));
  blockchain.getBlockHash.mockImplementation(async (height) => "tip-" + height);
  blockchain.validateAddress.mockImplementation(async (text) => text.startsWith("t"));
});

//What getAddressesByAsset throws for the node's string answers, and what the
//RPC library rejects with when wallet-services refuses a read
const notAValidAssetName = () => new Error("_Not a valid asset name");
const noAssetIndex = () =>
  new Error("_This rpc call is not functional unless -assetindex is enabled. To enable, please run the wallet with -assetindex, this will require a reindex to occur");
const serviceBusy = () => ({ status: 503, statusText: "Service Unavailable", error: { error: "node busy" } });

function asset(name) {
  return { name, amount: 1000, units: 0, reissuable: 1, has_ipfs: 0 };
}

beforeEach(() => {
  blockchain.getAssetData.mockImplementation(async (name) => asset(name));
  blockchain.listAssetNames.mockImplementation(async () => []);
});

describe("isInvalidAssetName", () => {
  it("matches only the node's answer for a name that cannot exist", () => {
    expect(blockchain.isInvalidAssetName(notAValidAssetName())).toBe(true);
    expect(blockchain.isInvalidAssetName(noAssetIndex())).toBe(false);
    expect(blockchain.isInvalidAssetName(serviceBusy())).toBe(false);
    expect(blockchain.isInvalidAssetName("_Not a valid asset name")).toBe(false);
  });
});

describe("getAssetDetail: parts that could not be read", () => {
  it("a restricted asset has no owner token: nothing is reported missing", async () => {
    blockchain.getAddressesByAsset.mockImplementation(async (name) => {
      if (name === "$SECURE!") throw notAValidAssetName();
      return { NholderAddress: 1000 };
    });
    const detail = await getAssetDetail("$SECURE");
    expect(detail.owner).toBe(null);
    expect(detail.holderCount).toBe(1);
    expect(detail.unavailable).toEqual([]);
  });

  it("a node without -assetindex: the owner and the holders are reported missing", async () => {
    blockchain.getAddressesByAsset.mockImplementation(async () => {
      throw noAssetIndex();
    });
    const detail = await getAssetDetail("NOINDEX");
    expect(detail.owner).toBe(null);
    expect(detail.holderCount).toBe(null);
    expect(detail.unavailable).toEqual(expect.arrayContaining(["owner", "holders"]));
  });

  it("a refused owner read is reported, not taken for a missing owner token", async () => {
    blockchain.getAddressesByAsset.mockImplementation(async (name) => {
      if (name === "BUSY!") throw serviceBusy();
      return { NholderAddress: 1000 };
    });
    const detail = await getAssetDetail("BUSY");
    expect(detail.owner).toBe(null);
    expect(detail.unavailable).toEqual(["owner"]);
  });

  it("a refused list is null and named, not an empty list", async () => {
    blockchain.getAddressesByAsset.mockImplementation(async (name) => (name === "SILVER!" ? { NownerAddress: 1 } : { NholderAddress: 5 }));
    blockchain.listAssetNames.mockImplementation(async (pattern) => {
      if (pattern === "SILVER/*") throw serviceBusy();
      return [];
    });
    const detail = await getAssetDetail("SILVER");
    expect(detail.owner).toEqual({ address: "NownerAddress", amount: expect.anything() });
    expect(detail.subAssets).toBe(null);
    expect(detail.uniques).toEqual([]);
    expect(detail.unavailable).toEqual(["subAssets"]);
  });
});

function transaction(txid, blockhash) {
  return {
    txid,
    hash: txid,
    size: 200,
    vsize: 200,
    vin: [{ txid: "aa".repeat(32), vout: 0, value: 2, address: "tFrom" }],
    vout: [{ n: 0, value: 1, scriptPubKey: { type: "pubkeyhash", address: "tTo" } }],
    ...(blockhash ? { blockhash, height: chain.height, blocktime: 1 } : {}),
  };
}

describe("transactions are read again only when they can have changed", () => {
  it("an unconfirmed transaction is kept until the next block", async () => {
    const txid = "01".repeat(32);
    blockchain.getRawMempoolVerbose.mockImplementation(async () => ({ [txid]: { time: 1, size: 200, fee: 0.001 } }));
    blockchain.getTransaction.mockImplementation(async (id) => transaction(id));
    blockchain.getTransaction.mockClear();

    expect((await getMempool({ limit: 10 })).items.map((item) => item.txid)).toEqual([txid]);
    //Past the mempool list's 5 s, same block
    vi.setSystemTime(Date.now() + 6000);
    await getMempool({ limit: 10 });
    expect(blockchain.getTransaction).toHaveBeenCalledTimes(1);

    newBlock();
    await getMempool({ limit: 10 });
    expect(blockchain.getTransaction).toHaveBeenCalledTimes(2);
  });

  it("a confirmed transaction is read once, whatever the blocks after it", async () => {
    const txid = "02".repeat(32);
    blockchain.getTransaction.mockImplementation(async (id) => transaction(id, "tip-" + chain.height));
    blockchain.getTransaction.mockClear();
    await getTransactionDetail(txid);
    newBlock();
    const detail = await getTransactionDetail(txid);
    expect(detail.pending).toBe(false);
    expect(blockchain.getTransaction).toHaveBeenCalledTimes(1);
  });
});

describe("a change the live events announce is in the next answer", () => {
  const txid = "03".repeat(32);
  const waiting = { [txid]: { time: 1, size: 200, fee: 0.001 } };
  const listed = async () => (await getMempool({ limit: 10 })).items.map((item) => item.txid);

  beforeEach(async () => {
    blockchain.getTransaction.mockImplementation(async (id) => transaction(id));
    blockchain.getRawMempoolVerbose.mockImplementation(async () => ({}));
    blockchain.getMempoolInfo.mockImplementation(async () => ({ size: 0, bytes: 0 }));
    await getMempoolSize();
  });

  it("a transaction that enters the mempool", async () => {
    expect(await listed()).toEqual([]);
    blockchain.getRawMempoolVerbose.mockImplementation(async () => waiting);
    blockchain.getMempoolInfo.mockImplementation(async () => ({ size: 1, bytes: 200 }));
    expect(await getMempoolSize()).toEqual({ size: 1, bytes: 200 });
    expect(await listed()).toEqual([txid]);
  });

  it("a block that takes it out", async () => {
    blockchain.getRawMempoolVerbose.mockImplementation(async () => waiting);
    blockchain.getMempoolInfo.mockImplementation(async () => ({ size: 1, bytes: 200 }));
    await getMempoolSize();
    expect(await listed()).toEqual([txid]);

    blockchain.getRawMempoolVerbose.mockImplementation(async () => ({}));
    newBlock();
    //live.js reads the tip before it tells the pages
    expect((await getTip()).hash).toBe(chain.hash);
    expect(await listed()).toEqual([]);
  });

  it("an unchanged mempool keeps what was read", async () => {
    await listed();
    blockchain.getRawMempoolVerbose.mockClear();
    await getMempoolSize();
    await listed();
    expect(blockchain.getRawMempoolVerbose).not.toHaveBeenCalled();
  });
});

describe("assets", () => {
  beforeEach(() => {
    blockchain.getAssetData.mockImplementation(async (name) => asset(name));
    blockchain.listAssetNames.mockImplementation(async () => []);
  });

  it("an asset page reads its own listing, and its holder pages read nothing more", async () => {
    blockchain.getAddressesByAsset.mockImplementation(async () => ({ tHolder: 5 }));
    blockchain.getAssetListing.mockImplementation(async (name) => ({ name, block_height: 7, blockhash: null }));
    for (const fn of [blockchain.getAssetData, blockchain.getAssetListing, blockchain.listAssetNames, blockchain.listAssetsVerbose]) {
      fn.mockClear();
    }

    const detail = await getAssetDetail("GOLD");
    expect(detail.height).toBe(7);
    await getAssetHolders("GOLD", { page: 1 });
    await getAssetHolders("GOLD", { page: 2 });
    expect(blockchain.listAssetsVerbose).not.toHaveBeenCalled();
    expect(blockchain.getAssetData).toHaveBeenCalledTimes(1);
    expect(blockchain.getAssetListing).toHaveBeenCalledTimes(1);
    expect(blockchain.listAssetNames).toHaveBeenCalledTimes(2);

    newBlock();
    await getAssetDetail("GOLD");
    expect(blockchain.getAssetData).toHaveBeenCalledTimes(2);
  });

  it("holders past the node's 50000 per call are read page by page", async () => {
    const first = Object.fromEntries(Array.from({ length: 50000 }, (_, i) => ["tHolder" + i, 1]));
    blockchain.getAddressesByAsset.mockImplementation(async (name, count, start) => {
      if (name !== "CROWD") return {};
      if (start === 0) return first;
      if (start === 50000) return { tLast1: 3, tLast2: 2 };
      return {};
    });
    const holders = await getAssetHolders("CROWD", { page: 1, size: 2 });
    expect(holders.total).toBe(50002);
    expect(holders.items.map((item) => item.address)).toEqual(["tLast1", "tLast2"]);
  });
});

describe("addresses", () => {
  it("a text is validated once", async () => {
    blockchain.validateAddress.mockClear();
    await getAddressUtxos("tOnce", { page: 1 });
    await getAddressUtxos("tOnce", { page: 1 });
    expect(blockchain.validateAddress).toHaveBeenCalledTimes(1);
  });

  it("a failed validation is an error, not an invalid address, and is asked again", async () => {
    blockchain.validateAddress.mockImplementation(async () => {
      throw new Error("rate limit exceeded");
    });
    const failure = await getAddressUtxos("tBusy", { page: 1 }).catch((e) => e);
    expect(failure).not.toBeInstanceOf(BadRequestError);
    expect(failure.message).toBe("rate limit exceeded");

    blockchain.validateAddress.mockImplementation(async (text) => text.startsWith("t"));
    await expect(getAddressUtxos("tBusy", { page: 1 })).resolves.toMatchObject({ total: 0 });
    await expect(getAddressUtxos("Nope", { page: 1 })).rejects.toThrow(BadRequestError);
  });

  it("the summary, history and chart of one page share one mempool read", async () => {
    blockchain.getAddressMempool.mockClear();
    await Promise.all([
      getAddressSummary("tPage"),
      getAddressHistory("tPage", { page: 1 }),
      getAddressHistory("tPage", { page: 1, size: 1 }),
    ]);
    expect(blockchain.getAddressMempool).toHaveBeenCalledTimes(1);
  });
});
