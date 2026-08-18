# Molecule Plugin Documentation

This folder documents the data pipelines in the `@descai/plugin-molecule` package:

- [Discovery Pipeline](./discovery.md) — ingests IP-NFT data from Molecule and archives it.
- [Graph Builder Pipeline](./graph-builder.md) — orgs, labs, IP-NFTs → DKG Knowledge Assets.
- [Files Pipeline](./files.md) — dataroom files → file-name KAs with content-hash literals.
- [Graph Snapshot API](./graph-snapshot.md) — read-only HTTP snapshot of the DKG context graph (building block for the curation loop).

## High-level architecture

```mermaid
flowchart LR
    MoleculeAPI[Molecule GraphQL API]
    EVMRPC[EVM RPC]
    IPFS[IPFS Gateways]

    subgraph Discovery[Discovery]
        API[src/lib/discovery/api.ts]
        RPC[src/lib/discovery/rpc.ts]
        IPFS_LIB[src/lib/discovery/ipfs.ts]
        PIPELINE[src/lib/discovery/pipeline.ts]
        DB[src/lib/discovery/db.ts]
        CRYPTO[src/lib/discovery/crypto.ts]
        D1[src/lib/discovery/d1.ts]
    end

    MoleculeAPI --> API --> PIPELINE
    EVMRPC --> RPC --> PIPELINE
    IPFS --> IPFS_LIB --> PIPELINE
    PIPELINE --> Discoveries[(discoveries)]
    PIPELINE --> CRYPTO --> D1Store[(Cloudflare D1)]
    Discoveries --> Events[(events)]

    subgraph GraphBuilder[Graph Builder]
        ORGS[process/orgs.ts]
        IPNFTS[process/ipnfts.ts]
        LABS[discovery/labs.ts]
        FILES[graph-builder/files.ts]
        GB_DB[graph-builder/db.ts]
        QUADS[graph-builder/quads.ts]
        VERSION[graph-builder/versioning.ts]
        PUBLISH[graph-builder/dkg-publish.ts]
        DKG[DKG Daemon]
    end

    Discoveries --> ORGS --> GB_DB
    Discoveries --> IPNFTS --> GB_DB
    MoleculeAPI --> LABS --> GB_DB
    MoleculeAPI --> FILES
    GB_DB --> OrgsTable[(orgs)]
    GB_DB --> LabsTable[(labs)]
    GB_DB --> IpnftsTable[(ipnfts)]
    FILES --> FilesTable[(files)]
    OrgsTable --> QUADS
    LabsTable --> QUADS
    IpnftsTable --> QUADS
    FilesTable --> QUADS
    QUADS --> VERSION --> PUBLISH --> DKG
    PUBLISH --> Events
```

## Graph hierarchy

Edge direction follows the child→parent convention used in the actual quads:

```text
ipnft → lab → org     (lab-linked projects)
ipnft → org           (standalone IP-NFTs)
file → ipnft / lab    (dataroom provenance)
```

## Running the pipelines

### 1. Discovery

```bash
cd plugin-molecule
node scripts/discover.mjs
```

Populates the `discoveries` table and uploads a snapshot to D1.

### 2. Orgs

```bash
node scripts/graph-builder.mjs
```

Builds the `orgs` table and publishes/updates org KAs to **working memory only**. Version-aware: unchanged orgs are skipped. VM promotion runs separately via `scripts/promote-wm-to-vm.mjs`.

### 3. Labs + IP-NFTs

```bash
node scripts/build-ipnfts-and-labs.mjs
# or: npm run build-graph
```

Single merged orchestrator (replaces the old separate `labs.mjs` / `add-ipnfts.mjs` scripts). Publishes lab and IP-NFT KAs to **working memory only**; VM promotion runs separately via `scripts/promote-wm-to-vm.mjs`:

1. Bootstrap `ipnfts` from discoveries.
2. Fetch labs, resolve `ipnft_name`, write `labs`.
3. Re-link IP-NFTs (`lab_id` set / `org_id` cleared when a lab exists).
4. Publish lab KAs, then IP-NFT KAs.

### 4. Files

```bash
node scripts/add-files.mjs
# or: npm run add-files
```

Fetches dataroom files for every lab, downloads bytes to `plugin-molecule/files/` (cache only), stores rows keyed by file name with content-hash literals, and publishes file KAs to **working memory only**. Temporary download URLs and local disk paths are never stored in the graph. Lab-represented IP-NFTs get a single `lab_ipnft` edge. See [files.md](./files.md). VM promotion runs separately via `scripts/promote-wm-to-vm.mjs`.

## Scheduled pipeline service

For agents that need the full pipeline to run continuously, `src/services/MoleculePipelineService.ts` provides an ElizaOS-compatible service (`serviceType: 'molecule-pipeline'`) that runs the five scripts in order — discovery, orgs, labs/IP-NFTs, files, and the WM -> VM promoter — so builders write to working memory and the promoter handles verifiable memory dedup. It runs an initial pass on startup, then schedules subsequent runs every `MOLECULE_PIPELINE_INTERVAL_MS` (default `86400000`, i.e. 24 hours).

The service is not registered in the plugin's `services` array by default; import it from the services barrel (`src/services/index.ts` for source builds, `dist/services/index.js` for published builds) and register it when wiring the agent. Note that the current `package.json` does not expose a `./services` export, so consuming code may need a relative import or a package export update.

```typescript
import { MoleculePipelineService } from '@descai/plugin-molecule/dist/services/index.js';

runtime.registerService(MoleculePipelineService as never);
```

Each script is spawned as a child process with its own environment, so the same `.env` configuration used by the standalone scripts applies automatically.

## Key design principles

- **Hash-based change detection** — discovery and graph-builder use SHA-256 hashes to avoid reprocessing unchanged data.
- **Stable KA identities** — `org-<orgId>`, `lab-<shortname>`, `ipnft-<ipnft_name>`, `file-<file_path>` keep the same UAL across updates.
- **Cost guard** — compare a stable hash of generated quads against the `events` table before making DKG calls.
- **WM UAL recovery** — WM-only publishes may return `201` without a UAL; the shared publisher polls the DKG status API until `ual`/`reservedUal` is available (or times out).
- **Table-agnostic publishing** — `publishTable()` covers orgs/labs/IP-NFTs; files use the same versioning primitives with multi-valued edges.
- **Audit logging** — discovery and KA publish/update operations write to the `events` table.

## Configuration

All configuration is centralized in `src/config.ts` and overridden through environment variables in `.env`. See the Configuration sections in [discovery.md](./discovery.md) and [graph-builder.md](./graph-builder.md). Promotion concurrency is `CURATION_PROMOTE_CONCURRENCY` (default `4`). UAL recovery wait/poll intervals are `GRAPH_BUILDER_DKG_UAL_WAIT_MS` and `GRAPH_BUILDER_DKG_UAL_POLL_INTERVAL_MS`.

## Common scripts

| Script | Purpose |
|--------|---------|
| `scripts/discover.mjs` | Run discovery + D1 upload + event logging |
| `scripts/graph-builder.mjs` | Build `orgs` table and publish/update org KAs |
| `scripts/build-ipnfts-and-labs.mjs` | Build `ipnfts` + `labs`, re-link, publish both |
| `scripts/add-files.mjs` | Fetch dataroom files, hash, publish file KAs to WM |
| `scripts/promote-wm-to-vm.mjs` | Snapshot-based dedup + promotion of WM KAs to VM |
| `backfill-ka-events.mjs` (repo root) | Seed the `events` table with current hashes without touching DKG |

## Backfilling events

If you already have KAs on DKG but the `events` table is empty, the publishers will not know the hashes and will try to update everything. Run the backfill script first:

```bash
cd /mnt/provenant_data/DeScAi-v2
node backfill-ka-events.mjs
```

This computes the stable hash for each org row and inserts a `ka_published` event. Subsequent runs correctly skip unchanged assets.
