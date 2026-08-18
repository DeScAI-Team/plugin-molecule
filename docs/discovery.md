# Discovery Pipeline

The discovery pipeline collects, enriches, and archives data about Molecule IP-NFTs. It is the first stage of the overall workflow and feeds the graph-builder with normalized org and IP-NFT candidates.

## What it does

1. **Lists all IP-NFTs** from the Molecule GraphQL API.
2. **Fetches on-chain proof data** for each token via RPC calls to the IP-NFT contract.
3. **Extracts IPFS URIs** from the on-chain `tokenURI` values.
4. **Enriches metadata** by fetching IPFS content, then querying the Molecule API and merging in any API fields that are missing or null in the IPFS metadata. If IPFS fails entirely, it falls back to the Molecule API.
5. **Merges everything** into a local `discoveries` table in Postgres.
6. **Builds a Merkle tree** over the archived rows and uploads a snapshot to Cloudflare D1.
7. **Records a `discovery` event** in the `events` table for audit/tracing.

## Entry points

### `scripts/discover.mjs`

The main orchestrator. It runs `sync()` from the discovery pipeline, builds a Merkle tree from the resulting rows, uploads the snapshot to D1, and logs the event.

### `src/lib/discovery/pipeline.ts`

Exposes the higher-level pipeline functions:

- `sync()` — the primary incremental sync. Compares on-chain + content hashes to decide which tokens are new, changed, or unchanged. Only changed/new rows are re-enriched and merged.
- `discoverTokenIds()` — seeds the `discoveries` table with token IDs from the API only.
- `fetchOnChainData()` — refreshes `rpc_data` and `on_chain_hash` for all known token IDs.
- `extractIpfsUris()` — extracts `ipfs_uri` from existing `rpc_data`.
- `enrich()` — re-enriches all rows. For rows with an IPFS URI it fetches IPFS metadata, then queries the Molecule API and merges in missing/null API fields. If IPFS fails, it falls back to the API.
- `runAll()` — runs the four stages above in sequence.
- `recordDiscoveryEvent()` — writes the `discovery` event to the `events` table.
- `recordGenericEvent()` — helper for custom events.

### `src/lib/discovery/db.ts`

Database layer. Manages two Postgres pools:

- **Discovery pool** (`DISCOVERY_POSTGRES_URL`) — owns the `discoveries` and `discoveries_staging` tables.
- **Events pool** (`EVENTS_DB`) — owns the `events` table used for audit logging and graph-builder versioning.

Key functions:

- `getPool()` / `closePool()` — discovery connection lifecycle.
- `getEventsPool()` / `closeEventsPool()` — events connection lifecycle.
- `ensureMainTable()` / `ensureStagingTable()` — idempotent DDL.
- `insertStagingRows()` — upserts rows into staging with `COALESCE` merges.
- `bulkMergeFromStaging()` — merges staging into the main `discoveries` table.
- `getRowsForGraphBuild()` — returns rows that have `enriched_metadata` for the graph-builder stage.
- `insertEvent()` — writes a row into `events`.

Table shape (`discoveries`):

| Column | Purpose |
|--------|---------|
| `token_id` | IP-NFT token ID (primary key) |
| `symbol` | Token symbol from chain |
| `rpc_data` | Raw on-chain proof JSON |
| `on_chain_hash` | SHA-256 hash of `rpc_data` |
| `ipfs_uri` | Extracted `ipfs://` URI |
| `enriched_metadata` | Merged IPFS/API metadata. IPFS is the primary source; API fields are added only when missing or null in the IPFS record. |
| `content_hash` | SHA-256 hash of `enriched_metadata` |
| `created_at` / `updated_at` | Row timestamps |

### `src/lib/discovery/api.ts`

GraphQL client for the Molecule API.

- `MoleculeAPIClient` — paginates through `ipnfts` with built-in rate limiting (150 ms between requests).
- `loadIPNFTs()` — fetches all IP-NFTs.
- `getIpnftById()` — fetches a single IP-NFT by ID. Used both as an IPFS fallback and as a supplement to merge missing fields into successful IPFS metadata.

### `src/lib/discovery/rpc.ts`

On-chain data fetcher. Builds `eth_call` payloads against the IP-NFT contract and decodes the ABI responses.

- `fetchOnChainForId()` — returns owner, tokenURI, symbol, isPoi, reservations, and getApproved for a token ID.
- Tries `IPNFT_RPC_URL` first, then `IPNFT_RPC_FALLBACK_URL` on 429/timeout, with exponential backoff via `withRetry()`.
- Individual query functions: `queryOwnerOf`, `queryTokenURI`, `querySymbol`, `queryIsPoi`, `queryReservations`, `queryGetApproved`.

### `src/lib/discovery/ipfs.ts`

IPFS metadata fetcher.

- `parseIpfsCid()` — normalizes `ipfs://` and gateway URLs to a CID.
- `enrichIpfs()` — tries all configured IPFS gateways first with a 2 s timeout, then retries with a 5 s timeout, returning the first successful response.

### `src/lib/discovery/crypto.ts`

Hashing utilities used for change detection and Merkle proofs.

- `hashObject()` — deterministic SHA-256 of a JSON object with sorted keys.
- `hashOnChainData()` — hashes `rpc_data`.
- `hashContent()` — hashes `enriched_metadata`.
- `compositeHash()` — combines token ID, on-chain hash, and content hash into one value.
- `buildMerkleTree()` — builds a binary Merkle tree from sorted hex leaves.

### `src/lib/discovery/retry.ts`

Shared retry/batch helpers.

- `withRetry()` — exponential backoff retry wrapper.
- `mapInBatches()` — processes an array in chunks of N with `Promise.all` inside each chunk.

### `src/lib/discovery/d1.ts`

Cloudflare D1 upload logic. Creates a timestamped snapshot table, batches inserts, and uploads the full `discoveries` table to D1.

- `uploadDiscoveriesToD1()` — main entry point.
- `buildSnapshotTableName()` — generates `Discovery-YYYY-MM-DD-HHMMSS-<root>`.
- `buildCreateTableSql()` / `buildInsertSql()` — SQL builders for D1 SQLite.

### `src/lib/discovery/types.ts`

TypeScript interfaces: `RawIPNFT`, `IPNFTOnChainProof`, `EnrichedMetadata`, `StagingRow`, etc.

### `src/lib/discovery/index.ts`

Barrel export that re-exports the public API and types for consumers.

## Configuration

Discovery config lives in `src/config.ts` and is loaded from `.env`:

| Variable | Default | Purpose |
|----------|---------|---------|
| `MOLECULE_API_KEY` | (required) | Molecule GraphQL API key |
| `DISCOVERY_POSTGRES_URL` | `postgresql://postgres:postgres@localhost:5432/molecule` | Main discovery DB |
| `EVENTS_DB` | same as above | Events/audit DB |
| `IPNFT_RPC_URL` | `https://ethereum-rpc.publicnode.com` | Primary EVM RPC endpoint |
| `IPNFT_RPC_FALLBACK_URL` | `https://1rpc.io/eth` | Fallback EVM RPC used on 429 / timeout |
| `IPFS_GATEWAYS` | `https://ipfs.io/ipfs/,https://gateway.pinata.cloud/ipfs/` | Comma-separated gateway base URLs; must include the `/ipfs/` path so the CID can be appended directly |
| `DISCOVERY_BATCH_SIZE` | `10` | Parallel batch size |
| `DISCOVERY_RPC_TIMEOUT_MS` | `10000` | RPC timeout |
| `DISCOVERY_IPFS_TIMEOUT_MS` | `2000` | First IPFS attempt timeout |
| `DISCOVERY_IPFS_RETRY_TIMEOUT_MS` | `5000` | Retry IPFS timeout |
| `DISCOVERY_RETRY_COUNT` | `1` | Retry attempts |
| `DISCOVERY_RETRY_BASE_MS` | `1000` | Retry base delay |
| `DISCOVERY_RETRY_MAX_MS` | `30000` | Retry cap |
| `CLOUDFLARE_ACCOUNT_ID` | (optional) | D1 upload |
| `CLOUDFLARE_API_TOKEN` | (optional) | D1 upload |
| `D1_DATABASE_ID` | (optional) | D1 upload |

## How the sync decides what to reprocess

`sync()` in `pipeline.ts` hashes the on-chain proof for each token and compares it to the previous `on_chain_hash`. If it matches, the token is skipped. If it changed, the token is re-enriched (IPFS + API supplement/fallback) and the new `content_hash` is stored. This avoids expensive IPFS/API calls for tokens that have not moved on-chain.

> **Note:** `sync()` only triggers on `on_chain_hash` changes. If the on-chain data is unchanged but the metadata enrichment result changes (for example, because the API returned richer fields or an IPFS gateway became available), `sync()` will not re-process the token. Use the standalone `enrich()` pass to refresh metadata without waiting for an on-chain change.

## Metadata merge strategy

`enrichToken()` in `pipeline.ts` no longer chooses exclusively between IPFS and API. Instead:

1. It fetches the IPFS metadata first (if an `ipfs_uri` exists).
2. If IPFS succeeds, it still calls the Molecule API for the same token.
3. It merges API fields into the IPFS record only when the IPFS record is missing or null for that field.
4. The resulting `source` is `ipfs+api`. If IPFS fails, the source falls back to `api-fallback` (or `api` when there is no `ipfs_uri`).

The merge uses an explicit allowlist of API fields that the pipeline is already recording. Fields returned by the API that are not in this allowlist are not added, so the `enriched_metadata` schema stays stable and downstream consumers keep working without changes.

Current merged fields include: `id`, `name`, `symbol`, `description`, `image`, `externalUrl`, `topic`, `trlValue`, `trlRationale`, `fundingAmountValue`, `fundingAmountCurrency`, `createdAt`, `mintedAt`, `chainId`, `tokenUri`, `organization`, `originalOwner`, `owner`, `researchLead`, and `agreements`.

IPFS-only fields such as `properties`, `schema_version`, `terms_signature`, and `external_url` are preserved when they exist.

## Events table

Discovery writes a single `discovery` event per run with metadata:

- `root`: the Merkle root of all archived rows
- `subject`: `discoveries`
- `metadata.d1_table`: snapshot table name in D1
- `metadata.rows`: number of rows uploaded
- `metadata.sync`: counts of new/changed/unchanged/merged rows
