# Rebel Explorer

<p align="center">
  <img src="images/image.png" alt="Rebel Explorer home page: the chain as a row of blocks, network stats, latest blocks and transactions" />
</p>

A block explorer for the Neurai (XNA) blockchain, styled after the Neurai web
wallet. It works on phones and desktops, in light and dark mode.

- **Home**: the chain drawn as a row of glass blocks, the way mempool.space
  does it: the next block in green (what waits in the mempool) and the latest
  mined blocks in orange, each with its fee rate, size and transactions, and a
  liquid that rises with one bubble per transaction. A rainbow edge marks a
  block where an asset was created, a purple one a block where coins entered
  or left a privacy pool. New blocks slide in without reloading. On a phone
  the five latest mined blocks sit side by side and you swipe through them. Below it, network stats
  (coins mined so far, block time, hashrate, difficulty, throughput and, on
  mainnet, the XNA price) and the latest blocks and transactions.
- **Blocks**: every block, page by page, and each block with its reward,
  fees, transactions and links to the previous and next block (← and → work too).
- **Transactions**: status, kind (payment, asset issue, asset transfer,
  DePIN, coinbase, privacy pool deposit, withdrawal or private transfer…), fee and fee rate, and the flow from inputs to outputs, with
  the share of each output, change back to the sender, burns, IPFS memos and
  where each output was spent.
- **Addresses**: balance, pending amounts, assets held, activity filtered by
  XNA or assets, balance over time, unspent outputs and a QR code.
- **Assets**: every asset with its type, supply and holders, and each asset
  with its owner, holders, issuance and sub-assets.
- **Mempool**: transactions waiting for a block.

## Before you install
- You need to have Node.js and Git installed.

- You can run the Explorer and use an online Neurai RPC service such as
   * https://rpc-main.neurai.org click on mainnet or testnet to find the endpoints.

- The idea is that you run your own Neurai node.
The node needs to be fully indexed and your neurai.conf must include
    * txindex=1
    * addressindex=1
    * assetindex=1
    * timestampindex=1
    * spentindex=1

- If the explorer talks to the node through an RPC service such as
  neurai-wallet-services, the service must allow these methods: `getbestblockhash`, `getblock`, `getblockhash`,
  `getblockheader`, `getblockchaininfo`, `getchaintxstats`, `getnetworkhashps`,
  `getmempoolinfo`, `getrawmempool`, `getmempoolentry`, `getrawtransaction`,
  `getspentinfo`, `validateaddress`, `getaddressbalance`, `getaddressdeltas`,
  `getaddressutxos`, `getaddressmempool`, `getassetdata`, `listassets` and
  `listaddressesbyasset`. The public whitelist of neurai-wallet-services
  allows all of them; `gettxoutsetinfo`, for the coins in circulation, is
  optional (without it the home page uses the emission schedule).

## How to install
Clone the git repo

Run `npm install`

Run `npm run build`

## How to start

Run `npm start`
### Configuration

The first time you try to start the Explorer, a config.json file will be created.
Update the config.json file with your information and restart restart the node.js app
```
{
    "baseCurrency": "XNA",
    "neurai_password": "anonymous",
    "neurai_username": "anonymous",
    "neurai_url": "https://rpc-main.neurai.org/rpc",
    "httpPort": 8888,
    "headline": "Neurai mainnet",
    "theme": "dark",
    "ipfs_gateway": "https://gateway.pinata.cloud/ipfs/",
    "price_lookup_enabled": true
}
```

- `theme` (`light` or `dark`) is the default until a visitor picks one with
  the toggle; their choice is remembered in the browser.
- `ipfs_gateway` opens IPFS files and memos of assets.
- `price_lookup_enabled`: on mainnet the server asks CoinGecko for the XNA
  price once a minute. Set it to `false` to turn that off. Testnet never shows
  a price.
- `headline` is kept for compatibility; the network label in the header comes
  from the node.

Config is only read once at startup, so you need to restart the app if you change config.

### Behind Nginx

Beyond a plain `proxy_pass`, the explorer needs the visitor's address:

```nginx
location / {
    proxy_pass http://127.0.0.1:8888;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
}
```

The server allows 50 live connections (`/api/events`) per visitor address and
takes that address from `X-Forwarded-For`. Without the header every visitor
seems to come from Nginx: from the 51st open tab on, pages are refused the
live connection and poll instead. Nginx also passes on an `X-Forwarded-For`
the browser sent itself, so a visitor could claim any address; `$remote_addr`
replaces it. If a CDN such as Cloudflare sits in front of Nginx,
`$remote_addr` is the CDN's: take the visitor's address from the CDN first
with the `real_ip` module (`set_real_ip_from` with the CDN's ranges,
`real_ip_header CF-Connecting-IP`).

The live connection needs nothing else. The server sends
`X-Accel-Buffering: no`, so Nginx passes each event on at once, even with gzip
on for `text/event-stream`. A comment every 25 s keeps the connection within
the default `proxy_read_timeout` of 60 s; do not set it below 30 s. Every
visible tab holds one connection, which Nginx counts twice (visitor and
explorer): with the default `worker_connections` (768 or 1024) a worker
serves a few hundred visitors at once. Raise it, and `worker_rlimit_nofile`,
for more.

## URL scheme

The explorer uses path-based URLs. Every route is served by the SPA, so
deep-links can be shared and bookmarked.

| Path                  | Shows                                        | Example                                                               |
|-----------------------|----------------------------------------------|-----------------------------------------------------------------------|
| `/`                   | Home — latest block, stats, blocks and txs   | `/`                                                                   |
| `/blocks`             | Every block, 25 per page                     | `/blocks?before=1573300`                                              |
| `/block/:height`      | Block by height                              | `/block/1573322`                                                      |
| `/blockhash/:hash`    | Block by hash                                | `/blockhash/0000000000000abc…`                                        |
| `/tx/:txid`           | Transaction details                          | `/tx/6eae2ec2f5d896a8f39e6005c19ac6abf39268edfc320a8de9deebdcc57260c0`|
| `/address/:address`   | Address balance, UTXOs and history           | `/address/NihAfZynHrTtYPH8ZSUEhLSCVMstLSV5qN`                         |
| `/assets`             | Paginated list of assets                     | `/assets`                                                             |
| `/asset/:name`        | Asset detail and holders                     | `/asset/SWAP`                                                         |
| `/mempool`            | Transactions waiting for a block             | `/mempool`                                                            |

Notes:
- The search bar accepts a block height, block hash, transaction id, address
  or asset name (in any case); it routes to the matching URL automatically.
- In-app links to a block prefer `/block/:height` when the height is known
  and fall back to `/blockhash/:hash` otherwise.
- Asset names are URL-encoded, so names containing `/` or `#` work.
- Pages keep their state in the query string, so it survives a reload and can
  be shared: `?page=` on lists, `?filter=xna|assets` on an address,
  `?q=`, `?type=` and `?sort=newest` on the assets page.
- `/tx/:txid?from=:address` highlights that address in the transaction. The
  activity of an address links to its transactions this way.

## API

The pages read their data from these endpoints. Amounts are decimal strings
(`"1234.5"`), never numbers, so no digit is lost.

| Endpoint                                   | Returns                                                         |
|--------------------------------------------|-----------------------------------------------------------------|
| `GET /api/stats`                           | Height, coins mined, difficulty, hashrate, block time, tx rate, mempool, price |
| `GET /api/chain?count=`                    | The next block and the latest mined ones: fees, tx mix, whether an asset was created or a privacy pool used |
| `GET /api/blocks?count=&before=`           | Summaries of the latest blocks, or of those below `before`      |
| `GET /api/blocks/:heightOrHash`            | One block with reward, fees and neighbours                      |
| `GET /api/blocks/:heightOrHash/txs?page=`  | The block's transactions, summarized, 25 per page               |
| `GET /api/transactions/:txid`              | One transaction: kind, fee, inputs, outputs, spending           |
| `GET /api/recent`                          | The newest pending and confirmed transactions                   |
| `GET /api/mempool?limit=`                  | Mempool size and its newest transactions                        |
| `GET /api/addresses/:address`              | Balance, received, sent, assets, pending amounts, activity span |
| `GET /api/addresses/:address/history`      | Activity per transaction (`page`, `size`, `filter`) and chart   |
| `GET /api/addresses/:address/utxos`        | Unspent outputs, paged                                          |
| `GET /api/assets?page=&q=&type=&sort=`     | Assets with supply and holder count, and counts per type        |
| `GET /api/assets/:name`                    | One asset: supply, owner, issuance, sub-assets                  |
| `GET /api/assets/:name/holders?page=`      | Holders, largest first, with their share of the supply          |
| `GET /api/price`                           | XNA price in USD (mainnet only, else `null`)                    |
| `GET /api/events`                          | Server-Sent Events: `hello`, then `block` and `mempool` changes |
| `GET /gettype/:value`                      | What a search term is: block, transaction, address or asset     |
| `GET /gui-settings`                        | Settings the GUI needs: theme, network, IPFS gateway, version   |

The supply on the home page comes from the node when its RPC allows
`gettxoutsetinfo` ("Coins in circulation", the UTXO set): the server asks it in
the background once per new block, one call at a time, and pages never wait for
it. Public RPC proxies refuse that method because it scans the whole UTXO set;
then the explorer stops asking for an hour and shows "Coins mined" from the
emission schedule in `shared/emission.js` (ported from `GetBlockSubsidy` in the
node), checked against the newest block's coinbase and left out if they disagree.
The Docker stack below enables `gettxoutsetinfo` on its own proxy.

Errors answer `{"error": "…"}` with status 400 (bad input), 404 (not found)
or 500. The server caches what it asks the node, so many visitors polling
the home page cost one walk of the chain per new block. An address's history
is read whole on its first visit and then only block by block, so an address
with a hundred thousand transactions answers in milliseconds afterwards.

Open pages do not poll: each tab keeps one connection to `/api/events`, and a
page reloads what it shows when a block comes or the mempool changes (busy
pages at most as often as they used to poll). The server watches the tip and
the mempool only while some page listens, a couple of calls every few
seconds in all, however many visitors there are. A tab closes the connection
while hidden and catches up when shown. Where the stream cannot get through,
pages poll as before. Hidden tabs hold no connection, so the six connections
per host that browsers allow over HTTP/1.1 are rarely reached. For Nginx, see
[Behind Nginx](#behind-nginx).

## Do changes

- `npm run dev` starts Vite on http://localhost:5173 with hot reload. It sends
  API calls to the server, which must run at the same time (`npm start`), on
  port 8888 or on the one in `EXPLORER_PORT`.
- `npm run build` writes the GUI to `dist/`, which `npm start` serves.
- `npm run typecheck` checks the TypeScript of the GUI.
- `npm test` runs the unit tests (Vitest).

Where things are:

| Path                 | What                                                                 |
|----------------------|----------------------------------------------------------------------|
| `server.js`          | Express routes                                                       |
| `explorer.js`        | What each page needs, assembled and cached from the node's RPC       |
| `addressHistory.js`  | Each address's history in memory, brought up to date block by block |
| `live.js`            | `/api/events`: tells open pages about new blocks and mempool changes |
| `blockchain.js`      | Calls to the node                                                    |
| `shared/`            | Code used by server and GUI: exact amounts, asset and address kinds, reading transactions |
| `gui/pages/`         | One component per page                                               |
| `gui/components/`    | Cards, list rows, hashes, amounts, charts, icons                     |
| `gui/styles/`        | Tailwind and DaisyUI theme                                           |

### Look and feel

The explorer shares its look with the Neurai web wallet:
`gui/styles/tailwind.css` (the DaisyUI themes) and `gui/styles/primitives.css`
(the `.neurai-*` classes) are copies of the wallet's files. Change them in the
wallet first, then copy them here. Two deliberate differences are explained
at the top of `tailwind.css`. Everything specific to the explorer lives in
`gui/styles/explorer.css`.

## Run with Docker

The `docker/` folder contains a full `docker-compose.yml` that launches three
services wired together on an internal network (on testnet; for mainnet see
[Mainnet](#mainnet)):

| Service      | Container                     | Description                                                  |
|--------------|-------------------------------|--------------------------------------------------------------|
| `neuraid`    | `neurai-testnet-node`         | Full Neurai node (testnet by default) with all indexes on    |
| `wallet-services` | `neurai-testnet-wallet-services` | HTTP RPC API (neurai-wallet-services) in front of `neuraid` |
| `explorer`   | `neurai-testnet-explorer`     | This web explorer, talking to wallet-services (not the node) |

Flow: browser → `explorer:8888` → `wallet-services:19999` → `neuraid:19101`.

What each image is built from:

- `explorer`: this checkout (build context is the repo root), so local
  changes are what runs. Dependencies come from `package-lock.json` (`npm ci`).
- `neuraid`: the latest commit of branch `NODE_BRANCH` (default
  `DePIN-Test`) of NeuraiProject/Neurai, or `NODE_SOURCE_COMMIT` when set.
- `wallet-services`: the latest commit of branch `WALLET_SERVICES_BRANCH`
  (default `main`) of NeuraiProject/neurai-wallet-services, or
  `WALLET_SERVICES_SOURCE_COMMIT` (a full, 40-character lowercase commit)
  when set. Its local Dockerfile fetches and verifies that commit during the
  build and records it in `/app/.source-revision`. Git is kept out of the
  runtime image; dependency installation and the entrypoint follow the
  upstream Dockerfile. If upstream changes its runtime or dependencies, this
  Dockerfile needs the same update.

Both follow their branch: each build downloads the branch head from the
GitHub API (`api.github.com`, a few hundred bytes) and builds exactly that
commit. Docker keeps the cached image while the head is unchanged, so
`docker compose up -d --build` rebuilds a service only after a new commit on
its branch (for the node, a full build, dependencies included). To pin one
instead, set `NODE_SOURCE_COMMIT` or `WALLET_SERVICES_SOURCE_COMMIT` in
`docker/.env`.

All Compose build contexts are local folders. This also works with KudeCP's
Compose validation: select `docker/docker-compose.yml` and enter the values
from `docker/.env.example` in the app's variables. The source commit is a
build argument, rather than a variable in a remote context URL.

### Requirements
- Docker and Docker Compose v2 (`docker compose`).
- Enough disk space for the Neurai data directory (stored in the
  `neurai_data_20261105` named volume).

### Start

From the project root:

```bash
cd docker
cp .env.example .env   # then set NODE_RPC_PASSWORD and EXPLORER_RPC_KEY
docker compose up -d --build
```

The first build takes a while because `neuraid` is compiled from source
(branch `DePIN-Test`). Subsequent rebuilds reuse Docker layer cache.

Once the `neuraid` healthcheck passes, wallet-services and the explorer will
start automatically.

- Explorer UI: http://127.0.0.1:8888 (host loopback only: Docker bypasses
  host firewalls such as ufw, so serve it through a reverse proxy on the host,
  e.g. Nginx (see [Behind Nginx](#behind-nginx)), or publish it as
  `"8888:8888"` on purpose)
- RPC API:     http://127.0.0.1:19999/rpc (host loopback only; it only
  forwards whitelisted methods). The explorer reaches it over the Docker
  network. To offer it as a public RPC, publish it as `"19999:19999"`: other
  clients get the per-IP limits and the public whitelist.
- Node P2P:    port `19100` (testnet), on the host loopback only, and the
  node accepts no inbound peers (`NODE_LISTEN=0`): enough for an explorer.
  A miner or a node others connect to needs `NODE_LISTEN=1` and
  `NODE_P2P_BIND=0.0.0.0` in `docker/.env`, then `docker compose up -d`.
- Node RPC:    http://127.0.0.1:19101 (host loopback only; wallet-services
  reaches the node over the Docker network). Do not publish it on `0.0.0.0`: Docker
  bypasses host firewalls such as ufw, and this is the node's full RPC.

### Configuration via environment variables

All three services are configured through environment variables declared in
`docker/docker-compose.yml`. The entrypoints generate the right
`neurai.conf` / `config.json` at container startup, so there is no need to
edit the images.

**Explorer** (`explorer` service):

| Variable                         | Default                         |
|----------------------------------|---------------------------------|
| `EXPLORER_BASE_CURRENCY`         | `XNA`                           |
| `EXPLORER_NEURAI_URL`            | `http://wallet-services:19999/rpc` |
| `EXPLORER_NEURAI_USERNAME`       | `explorer`                      |
| `EXPLORER_NEURAI_PASSWORD`       | `EXPLORER_RPC_KEY` from `.env`  |
| `EXPLORER_HTTP_PORT`             | `8888`                          |
| `EXPLORER_HEADLINE`              | `Neurai Testnet`                |
| `EXPLORER_THEME`                 | `light`                         |
| `EXPLORER_IPFS_GATEWAY`          | `https://ipfs.io/ipfs/`         |
| `EXPLORER_PRICE_LOOKUP_ENABLED`  | `false`                         |

**Node** (`neuraid` service): `NEURAI_TESTNET`, `NEURAI_RPC_USER`,
`NEURAI_RPC_PASSWORD`, `NEURAI_RPC_PORT`, index flags (`NEURAI_TXINDEX`,
`NEURAI_ASSETINDEX`, `NEURAI_ADDRESSINDEX`, …), and `NEURAI_DATADIR`.

**RPC API** (`wallet-services` service): neurai-wallet-services runs with only
its HTTP API (`PROXY_WSS_ENABLED=false`): no WebSocket push, auth token or ZMQ.
`NEURAI_NETWORK` and `NEURAI_EXPECTED_GENESIS` pin the chain (a node whose
block 0 has another hash is never used); `NEURAI_NODE_URL`, `NEURAI_RPC_USER`
and `NEURAI_RPC_PASSWORD` reach the node. `PROXY_HTTP_CLIENTS` makes the
explorer a trusted client, recognised by `EXPLORER_RPC_KEY`, which the explorer
sends as its RPC password: it is not held to the per-IP request limit and may
call `gettxoutsetinfo` (the coins in circulation on the home page), which the
public whitelist leaves out because it scans the whole UTXO set. The answer is
cached per block, so the node runs that scan at most once per block. Every
other variable is described in the neurai-wallet-services README.

**Shared values** (`docker/.env`, see `docker/.env.example`): `NODE_RPC_USER`
and `NODE_RPC_PASSWORD` (used by both the node and wallet-services),
`EXPLORER_RPC_KEY`, the node's P2P (`NODE_LISTEN`, `NODE_P2P_BIND`), and the
sources: `NODE_BRANCH` and `NODE_SOURCE_COMMIT`,
`WALLET_SERVICES_BRANCH` and `WALLET_SERVICES_SOURCE_COMMIT` (an empty commit
follows the branch).

The node's build stage extracts dependency archives with
`TAR_OPTIONS=--no-same-owner`. Source files keep the builder's ownership instead
of the archive author's UID/GID, which may be outside rootless Docker's user
mapping (for example, protobuf 2.6.1 uses UID 109965). This also applies to the
Berkeley DB installer; the final runtime image does not inherit this setting.

**Updating to the testnet of 2026-11-05**: the testnet restarted from a new
genesis (`000000c710413a4265a996d30c86043aedef6a563900f1bc43fea61d5b2dc77d`) and
requires protocol 70031, so nodes built from earlier commits are refused by its
peers. The node also refuses to start on the previous chain's data, so the chain
now lives in a new volume, `neurai_data_20261105`, and syncs from scratch. If
your `.env` sets `NODE_SOURCE_COMMIT` or `WALLET_SERVICES_SOURCE_COMMIT`, update
them to the values in `.env.example` (wallet-services must pin the new genesis
too), then run `docker compose up -d --build`. Once the node is synced, the old
volume can be removed with `docker volume rm docker_neurai_data` (Compose names
it after the folder, `docker`, unless you set a project name).

**Updating from the rpc-proxy stack**: the `rpc-proxy` service is gone, and its
container still holds port 19999 until removed. Add `EXPLORER_RPC_KEY`, update
`NODE_SOURCE_COMMIT` in your `.env` (a value there overrides the new default;
`PROXY_SOURCE_COMMIT` is no longer used) and run
`docker compose up -d --build --remove-orphans` once.

### Mainnet

`docker/docker-compose.mainnet.yml` runs the same three services on mainnet,
with the node built from `DePIN-Test`. That branch keeps every rule of its fork
off on mainnet (`MAINNET_FORK_HEIGHT` is the largest height), so it follows the
running chain. It also flushes the node's state at most once per chain state on
asset-list reads and `gettxoutsetinfo`, where v1.0.x flushes on every call, so
wallet-services needs no limit on those reads
(`PROXY_FLUSHING_READS_PER_SECOND: "0"`).

```bash
cd docker
cp .env.example .env   # if not done yet; then set the MAINNET_* values
docker compose -f docker-compose.mainnet.yml up -d --build
```

It is a Compose project of its own (`neurai-explorer-mainnet`), with its own
containers (`neurai-mainnet-*`), volume (`neurai_mainnet_data`), network and
host ports, and it reads only the `MAINNET_*` variables of `docker/.env`, so it
runs next to the testnet stack. Name the file in every command
(`docker compose -f docker-compose.mainnet.yml logs -f explorer`, `… down`):
without `-f`, Compose acts on the testnet stack. In KudeCP, select
`docker/docker-compose.mainnet.yml`.

|             | Testnet                 | Mainnet                 |
|-------------|-------------------------|-------------------------|
| Explorer UI | `127.0.0.1:8888`        | `127.0.0.1:8889`        |
| RPC API     | `127.0.0.1:19999/rpc`   | `127.0.0.1:19998/rpc`   |
| Node P2P    | `19100`                 | `19000`                 |
| Node RPC    | `127.0.0.1:19101`       | `127.0.0.1:19001`       |

Behind Nginx, `proxy_pass` to `http://127.0.0.1:8889` (see
[Behind Nginx](#behind-nginx)). The mainnet explorer shows the XNA price and
starts in the dark theme.

With `MAINNET_NODE_SOURCE_COMMIT` empty, a later `up -d --build` builds
whatever `DePIN-Test` holds by then. On mainnet, pin a commit you have checked
and move it on purpose. The first sync, with every index on, takes a long time
and much more disk than testnet; the explorer works meanwhile, up to the height
the node has reached. The node gets 5 minutes to write its databases out when
it stops (`stop_grace_period`), instead of Docker's 10 seconds.

If `NEURAI_NODE_URL` points at a mainnet node on v1.0.x instead of the one
built here, remove `PROXY_FLUSHING_READS_PER_SECOND` so wallet-services applies
its default limit on the reads that make that node flush its state.

### Common operations

```bash
# Follow logs for a single service
docker compose logs -f explorer

# Restart only the explorer after changing env vars
docker compose up -d --no-deps --build explorer

# Stop everything (keeps the chain data volume)
docker compose down

# Stop everything and WIPE the chain data (full re-sync afterwards)
docker compose down -v
```

### Data persistence

The chain data lives in the `neurai_data_20261105` named volume, so restarts and
`docker compose down` preserve it. Use `docker compose down -v` only if you
want to wipe it and re-sync from scratch.

## License

Released under the [MIT License](LICENSE).
