# @descai/plugin-molecule

ElizaOS plugin for the DeScAI Molecule IP-NFT pipeline. Discovers IP-NFTs from the Molecule GraphQL API and on-chain RPC, enriches metadata from IPFS, and publishes organizations, labs, IP-NFTs, and dataroom files as Knowledge Assets to the OriginTrail DKG.

> **Status:** The Cloudflare D1 archive integration is currently **not working**. Discovery completes locally and writes to Postgres, but the D1 table upload step fails with an account authorization error. This does not block the DKG publishing pipeline.

## What it does

The plugin runs four ordered pipeline stages:

1. **Discovery** — list all IP-NFTs from Molecule, fetch on-chain proofs, extract IPFS URIs, and merge IPFS + API metadata into a local `discoveries` table. Also builds a Merkle tree and attempts to upload a snapshot to Cloudflare D1 (currently failing; see note above).
2. **Graph Builder (orgs)** — extract and merge organizations from discovery metadata, build the `orgs` table, and publish org KAs.
3. **Labs + IP-NFTs** — discover Molecule Labs, link them to IP-NFTs, build the `labs` and `ipnfts` tables, and publish lab + IP-NFT KAs.
4. **Files** — fetch dataroom files for every lab, download and content-hash them, build the `files` table, and publish file KAs with provenance edges.

All KA publishing is hash-first: unchanged assets are skipped, so a run with no new data makes zero DKG calls.

## Quick start

### 1. Configure environment

Copy `.env.example` to `.env` and fill in the required values:

```bash
cp .env.example .env
```

Required variables:

- `MOLECULE_API_KEY` — Molecule GraphQL API key
- `DISCOVERY_POSTGRES_URL` — Postgres database for `discoveries` and `events`
- `GRAPH_BUILDER_POSTGRES_URL` — Postgres database for `orgs`, `labs`, `ipnfts`, `files`
- `EVENTS_DB` — Postgres database for DKG versioning events
- `GRAPH_BUILDER_DKG_CONTEXT_GRAPH_ID` — DKG context graph ID

Optional: `IPNFT_RPC_URL`, `IPFS_GATEWAYS`, `MOLECULE_PIPELINE_INTERVAL_MS`, `MOLECULE_NODE_PATH`, `MOLECULE_SCRIPTS_DIR`.

### 2. Build the plugin

```bash
npm install
npm run build
```

### 3. Run the pipeline manually

```bash
node scripts/discover.mjs
node scripts/graph-builder.mjs
node scripts/build-ipnfts-and-labs.mjs
node scripts/add-files.mjs
```

By default the graph-builder scripts publish to **validated memory + working memory**. Pass `--wm-only` to publish to working memory only, or set `GRAPH_BUILDER_DKG_PUBLISH_VM=false` in `.env`.

### 4. Run as an ElizaOS scheduled service

The plugin is registered with ElizaOS through the `descai-agent` project. When the agent starts, `MoleculePipelineService` runs the full pipeline immediately and then on a 24-hour interval (configurable via `MOLECULE_PIPELINE_INTERVAL_MS`).

## Documentation

Detailed docs for each pipeline stage live in `docs/`:

- [`docs/README.md`](./docs/README.md) — high-level architecture and run order
- [`docs/discovery.md`](./docs/discovery.md) — discovery pipeline
- [`docs/graph-builder.md`](./docs/graph-builder.md) — orgs, labs, IP-NFTs, and DKG publishing
- [`docs/files.md`](./docs/files.md) — dataroom files pipeline

## Environment variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `MOLECULE_API_KEY` | yes | Molecule GraphQL API key |
| `DISCOVERY_POSTGRES_URL` | yes | Postgres database for `discoveries` and `events` |
| `EVENTS_DB` | yes | Postgres database for DKG versioning events |
| `GRAPH_BUILDER_POSTGRES_URL` | yes | Postgres database for `orgs`, `labs`, `ipnfts`, `files` |
| `GRAPH_BUILDER_DKG_CONTEXT_GRAPH_ID` | yes | DKG context graph ID |
| `IPNFT_RPC_URL` | no | EVM RPC endpoint (default: publicnode Ethereum) |
| `IPFS_GATEWAYS` | no | Comma-separated gateway URLs (default: `https://ipfs.io/ipfs/,https://gateway.pinata.cloud/ipfs/`) |
| `MOLECULE_PIPELINE_INTERVAL_MS` | no | Scheduled pipeline interval (default: 24 hours) |
| `MOLECULE_NODE_PATH` | no | Node binary used by the pipeline service (default: `node`) |
| `MOLECULE_SCRIPTS_DIR` | no | Override the pipeline scripts directory |

See `src/config.ts` and the docs for the full configuration table.

## NPM scripts

| Script | Purpose |
|--------|---------|
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run type-check` | Run TypeScript without emitting |
| `npm run build-graph` | Run `scripts/build-ipnfts-and-labs.mjs` |
| `npm run add-files` | Run `scripts/add-files.mjs` |
| `npm run test` | Run the events hash tests |

## Known issues

- **Cloudflare D1 upload fails.** Discovery currently tries to upload a Merkle snapshot to Cloudflare D1, but the account/token in use is not authorized. The rest of the pipeline continues normally. To fix it, set valid `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `D1_DATABASE_ID` in `.env`, or disable the D1 upload step in `scripts/discover.mjs` if it is not needed.
