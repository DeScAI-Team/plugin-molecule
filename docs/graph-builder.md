# Graph Builder Pipeline

The graph-builder takes enriched discovery data (and Molecule Labs / dataroom APIs), normalizes it into local Postgres tables, and publishes Knowledge Assets (KAs) to the OriginTrail DKG.

## What it does

1. **Reads discovery rows** that have `enriched_metadata`.
2. **Builds org KAs** via `scripts/graph-builder.mjs`.
3. **Builds lab + IP-NFT KAs** via `scripts/build-ipnfts-and-labs.mjs` (labs sit between orgs and IP-NFTs when a lab exists).
4. **Builds file KAs** via `scripts/add-files.mjs` from Molecule dataroom files (named by file path; content hash as literal; `lab_ipnft` edges for lab IP-NFTs).
5. **Records `ka_published` / `ka_updated` events** in the `events` table so future runs can skip unchanged data.

## Target graph shape

```text
ipnft → lab → org     (when a Molecule Lab exists for that IP-NFT)
ipnft → org           (standalone IP-NFT with no lab)
file → ipnft / lab    (dataroom file provenance edges)
```

Edge direction follows the child→parent convention used in the actual quads (`ipnft → organization`, `ipnft → lab`, `file → ipnft`, `file → lab`).

## Entry points / run order

Builders now write to **working memory only**. Promotion to verifiable memory happens in a separate, snapshot-based dedup step.

```bash
cd plugin-molecule
node scripts/discover.mjs                 # populate discoveries
node scripts/graph-builder.mjs            # orgs table + org KAs (WM only)
node scripts/build-ipnfts-and-labs.mjs    # ipnfts + labs tables + KAs (WM only)
node scripts/add-files.mjs                # files table + file KAs (WM only)
node scripts/promote-wm-to-vm.mjs         # promote/discard/update against VM snapshot
```

`MoleculePipelineService` runs all five steps in order.

### `scripts/graph-builder.mjs`

Orgs only. Reads `discoveries`, merges orgs, writes the `orgs` table, publishes `org-<orgId>` KAs.

### `scripts/build-ipnfts-and-labs.mjs`

Merged orchestrator that replaced the old `labs.mjs` + `add-ipnfts.mjs` pair (those had a chicken-and-egg dependency).

Phase order:

```text
1. Bootstrap ipnfts from discoveries (org_id set, lab_id null)
2. Discover/process labs from Labs API; resolve ipnft_name from ipnfts; write labs
3. Re-link ipnfts: when a lab exists, set lab_id and clear org_id
4. Publish lab KAs, then IP-NFT KAs
```

Linking rules for IP-NFTs:

- Lab-linked: emit `ipnft → lab` only (`org_id` is null so `buildRowQuads` skips the org edge).
- Standalone: emit `ipnft → organization`.

### `scripts/add-files.mjs`

See [files.md](./files.md). Fetches dataroom files for every lab, content-hashes them as literals, writes `files` keyed by file name, publishes `file-<file_path>` KAs.

## Lib files

### `src/lib/graph-builder/db.ts`

Database layer for the graph-builder pool (`GRAPH_BUILDER_POSTGRES_URL`). Manages:

- `orgs` — org table used as the DKG publishing source.
- `ipnfts` — IP-NFT table (`lab_id` nullable; when set, `org_id` is cleared).
- Staging helpers for incremental builds.

Key functions:

- `getPool()` / `closePool()` — connection lifecycle.
- `ensureGraphBuilderTable()` / `insertGraphBuilderRows()` — orgs rebuild helpers.
- `ensureIpnftBuilderTestTable()` / `insertIpnftBuilderTestRows()` — IP-NFT rebuild helpers (includes `lab_id`).

### `src/lib/discovery/labs.ts`

Labs discovery + table + publish:

- `discoverLabs` / `processLabs` / `resolveIpnftAnchors`
- `ensureLabsTable` / `insertLabs`
- `publishLabs` — `lab-<shortname>` KAs with edges to org (+ optional ipnft_name)
- Exports `LABS_NAMESPACE` / `LABS_PREDICATE` for reuse by IP-NFT and file publishers

### `src/lib/graph-builder/files.ts`

Dataroom files pipeline (see [files.md](./files.md)):

- Fetch → download → SHA-256 → `files` table → `publishFiles()`
- Local bytes under `plugin-molecule/files/`; never publish temporary download URLs

### `src/lib/process/orgs.ts` / `src/lib/process/ipnfts.ts`

Extraction helpers for org candidates and flat IP-NFT graph-builder rows (`labId` included, resolved later by the orchestrator).

### `src/lib/graph-builder/merge.ts`

Deduplicates org candidates that share the same `orgId`.

### `src/lib/graph-builder/quads.ts`

N-Quads builder. Converts a Postgres table row into RDF-style quads for DKG publishing.

- `buildRowQuads(row, anchorColumn, namespace, predicateBase, platform?, links?)` — non-anchor columns become literals; configured `links` become URI edges (null/empty link columns are skipped).
- Used by orgs, labs, and IP-NFTs. Files use a thin custom wrapper (`buildFileQuads`) so one file can emit multiple ipnft/lab edges.

### `src/lib/graph-builder/versioning.ts`

Hash-based versioning and event tracking. Prevents unnecessary DKG writes when data has not meaningfully changed.

- `hashQuads()` — deterministic SHA-256 of the quad set, excluding volatile predicates.
- `writeWorkingMemory()` — hash-first create/update in working memory only.
- `promoteOrDiscard()` — compares a WM KA to the VM snapshot and promotes, updates, or discards it.
- `recordKaEvent()` — writes `ka_published` / `ka_updated` / `ka_discarded` with the quad hash and UAL.

### `src/lib/graph-builder/dkg-publish.ts`

DKG daemon API client and table-agnostic publisher.

- `DaemonApiClient` — low-level primitives: publish / update / status / discard / `promoteToVm` / `updateVm` / `waitForUal` against the local DKG HTTP API. `promoteToVm` retries transient chain-RPC errors (429 / getBlock) with exponential backoff.
- `publishTable()` — loops over table rows, builds quads, decides create/update/skip, records events to WM only.
- `publishOrgs()` — convenience wrapper for the configured `orgs` table.
- WM publishes that return `201` without a UAL are treated as success; `writeWorkingMemory` then polls `getStatus` (via `waitForUal`) until `ual`/`reservedUal` appears or the wait timeout expires.

#### Promotion recovery (`KaIdAlreadyMinted`)

If the DKG daemon loses on-chain provenance for a KA, a subsequent `vm/publish` can return `KaIdAlreadyMinted` even though the daemon still reports the KA as `swm-shared`. `DaemonApiClient.promoteToVm` and `DaemonApiClient.updateVm` detect this response, recover the existing UAL from the daemon status, and return it to the caller. The plugin records the event with the daemon’s actual status and the recovered UAL, so future runs with unchanged data skip the row instead of retrying the mint.

A warning is printed for every recovery so the daemon state remains visible:

```
[DKG] KA "<name>" already minted on-chain (KaIdAlreadyMinted); daemon reports <status>. Recorded UAL <ual> and will skip on future runs.
```

This does not fix the daemon’s internal SWM/VM bookkeeping; it only stops the plugin from burning gas on duplicate mint attempts.

KA names: `org-<orgId>`, `lab-<shortname>`, `ipnft-<ipnft_name>`, `file-<file_path>`.

### `src/lib/graph-builder/index.ts`

Barrel export for the public API and types (including files helpers).

## Configuration

Graph-builder config lives in `src/config.ts` and is loaded from `.env`:

| Variable | Default | Purpose |
|----------|---------|---------|
| `GRAPH_BUILDER_POSTGRES_URL` | `postgresql://postgres:postgres@localhost:5432/graph-builder` | Org/IP-NFT/labs/files tables DB |
| `GRAPH_BUILDER_STAGING_TABLE` | `graph_builder_staging` | Staging table used by older org builders |
| `GRAPH_BUILDER_DKG_API_URL` | `http://127.0.0.1:9200` | DKG daemon API |
| `GRAPH_BUILDER_DKG_AUTH_TOKEN_PATH` | `~/.dkg/auth.token` | Auth token file |
| `GRAPH_BUILDER_DKG_CONTEXT_GRAPH_ID` | `did:dkg:agent:0x138f4c7f2b5f8afd15d9c16aa24aee859cd88a03` | Target context graph; usually overridden in `.env` |
| `GRAPH_BUILDER_DKG_UAL_WAIT_MS` | `30000` | Max time to poll for a UAL after WM-only create/update |
| `GRAPH_BUILDER_DKG_UAL_POLL_INTERVAL_MS` | `500` | Initial UAL poll interval (doubles each attempt, capped at 5s) |
| `CURATION_PROMOTE_CONCURRENCY` | `4` | Max concurrent WM -> VM promotion/discard calls |
| `SNAPSHOT_AGENT_ADDRESS` | `''` | Default agent address for working-memory snapshot queries |
| `GRAPH_BUILDER_ORGS_TABLE` | `orgs` | Source table for org KAs |
| `GRAPH_BUILDER_ORGS_ANCHOR_COLUMN` | `org_id` | Column used as KA subject |
| `GRAPH_BUILDER_ORGS_NAMESPACE` | `https://descai.org/ontology/org` | Subject URI namespace |
| `GRAPH_BUILDER_ORGS_PREDICATE_BASE` | `https://descai.org/ontology/` | Predicate prefix for org literals |
| `GRAPH_BUILDER_ORGS_PLATFORM_ANCHOR` | `molecule` | Platform link anchor emitted on every org KA |
| `GRAPH_BUILDER_ORGS_PLATFORM_PREDICATE` | `https://descai.org/ontology/platform` | Platform predicate for org KAs |
| `GRAPH_BUILDER_IPNFTS_TABLE` | `ipnfts` | Source table for IP-NFT KAs |
| `GRAPH_BUILDER_IPNFTS_ANCHOR_COLUMN` | `ipnft_name` | Column used as IP-NFT KA subject |
| `GRAPH_BUILDER_IPNFTS_NAMESPACE` | `https://descai.org/ontology/ipnft` | IP-NFT subject URI namespace |
| `GRAPH_BUILDER_IPNFTS_PREDICATE_BASE` | `https://descai.org/ontology/` | Predicate prefix for IP-NFT literals |
| `GRAPH_BUILDER_IPNFTS_ORG_LINK_COLUMN` | `org_id` | Column used for IP-NFT→org URI edges |
| `GRAPH_BUILDER_IPNFTS_ORG_LINK_PREDICATE` | `https://descai.org/ontology/organization` | Predicate for IP-NFT→org edges |
| `GRAPH_BUILDER_IPNFTS_ORG_LINK_NAMESPACE` | `https://descai.org/ontology/org` | Target namespace for IP-NFT→org edges |
| `MOLECULE_PIPELINE_INTERVAL_MS` | `86400000` | Interval for `MoleculePipelineService` scheduled runs (ms) |

Labs and files use fixed namespaces in code:

- Labs: `https://descai.org/ontology/lab`
- Files: `https://descai.org/ontology/file`

The builder scripts are WM-only; VM promotion is handled by `scripts/promote-wm-to-vm.mjs`:

```bash
node scripts/graph-builder.mjs              # working memory only
node scripts/build-ipnfts-and-labs.mjs      # working memory only
node scripts/add-files.mjs                  # working memory only
node scripts/promote-wm-to-vm.mjs          # snapshot-based dedup + VM promotion
```

## Hashing and cost guard

`publishTable` / `publishFiles` compute a **stable hash** of the quads before talking to DKG. Volatile columns (`timestamp`, etc.) are excluded.

Flow per row (WM-only):

1. Build quads from the row.
2. Compute `quadsHash` ignoring volatile predicates.
3. Look up the last published hash from `events`.
4. If the hashes match, mark `unchanged` and skip.
5. Otherwise create or update in **working memory** and record an event.

After the builders run, `scripts/promote-wm-to-vm.mjs` builds WM and VM snapshots, hashes each KA, and decides:

- **VM missing** → promote (share + vm/publish).
- **VM hash differs** → update VM (pull-from + write + finalize + share + vm/publish).
- **VM hash matches** → discard the WM draft (duplicate).

A weekly run with no new data makes **zero DKG calls** and spends **zero gas**.

## Related docs

- [Files pipeline](./files.md) — dataroom download, hashing, and file KAs
- [Discovery](./discovery.md) — how `discoveries` is populated
- [README](./README.md) — architecture overview
