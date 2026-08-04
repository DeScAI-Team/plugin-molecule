# Files Pipeline (Dataroom → DKG)

The files pipeline pulls Molecule dataroom file metadata for every lab (and linked IP-NFT), downloads the bytes locally, content-hashes them, stores records in a `files` table, and publishes each unique file name as a Knowledge Asset with provenance edges back to its sources.

## What it does

1. **Reads** `labs` (+ optional `ipnfts` join for anchors) from the graph-builder DB.
2. **Calls** Molecule `labWithDataRoomAndFiles(shortname)` for each lab.
3. **Downloads** every file from the temporary dataroom `downloadUrl`.
4. **Writes bytes** under `plugin-molecule/files/<sha256>/<basename>` (local cache only — never in the KA).
5. **SHA-256 hashes** file content — stored as a **literal** on the KA (not the identity).
6. **Dedupes** by dataroom file name (`file_path`) into one row / one KA.
7. **Writes** the `files` table (no temporary download URLs, no local disk paths).
8. **Publishes** `file-<file_path>` KAs with literal metadata + URI edges.
9. **Records** `files-discovery` and `ka_published` / `ka_updated` events.

## Run order

```bash
cd plugin-molecule
node scripts/discover.mjs
node scripts/graph-builder.mjs          # VM+WM by default
node scripts/build-ipnfts-and-labs.mjs  # VM+WM by default
node scripts/add-files.mjs              # VM+WM by default
# or: npm run add-files
```

`add-files.mjs` requires the `labs` table (and preferably `ipnfts`) to already exist.

By default all scripts publish to **validated memory + working memory**. To publish to working memory only, set `GRAPH_BUILDER_DKG_PUBLISH_VM=false` in `.env` or pass `--wm-only`:

```bash
node scripts/add-files.mjs --wm-only
```

## Entry point

### `scripts/add-files.mjs`

Thin orchestrator:

```text
labs (+ ipnfts for anchors)
      |
      v
loadFileSources()
      |
      v
processFiles()  — labWithDataRoomAndFiles, download, hash, dedupe by file name
      |
      v
ensure/truncate/insert files table
      |
      v
publishFiles()  — hash-first create/update/skip via DKG daemon API
```

For continuous operation, `MoleculePipelineService` runs this script (and the other three pipeline scripts) on a schedule. See [README.md](./README.md).

## Lib file

### `src/lib/graph-builder/files.ts`

All file-specific logic lives here:

| Function | Role |
|----------|------|
| `fetchDataRoomFiles(client, labShortname)` | GraphQL `labWithDataRoomAndFiles` fetch |
| `downloadAndHash(url)` | Download bytes → write under `files/` → return SHA-256 |
| `processFiles(client, sources)` | Fan-out fetch+hash+dedupe across labs |
| `ensureFilesTable` / `truncateFilesTable` / `insertFiles` | Postgres DDL + insert |
| `buildFileQuads(row)` | Literals + URI edges (lab_ipnft / ipnft / lab) |
| `publishFiles(options)` | Versioned DKG publish (reuses `publishOrUpdateRow`) |
| `loadFileSources(client)` | Read lab rows joined with ipnfts |
| `toFilePathAnchor(path)` | Sanitize dataroom path → KA file name |

## `files` table

```sql
CREATE TABLE files (
  file_path TEXT NOT NULL PRIMARY KEY,  -- KA anchor (dataroom file name)
  path TEXT,                           -- original dataroom path (literal)
  file_hash TEXT,                      -- content SHA-256 (literal)
  content_type TEXT,
  access_level TEXT,
  is_public BOOLEAN,
  description TEXT,
  tags JSONB,
  categories JSONB,
  version INTEGER,
  source_ipnft_ids JSONB,              -- token IDs (table metadata)
  source_ipnft_names JSONB,            -- standalone IP-NFT edges
  source_lab_ids JSONB,                -- standalone lab edges
  source_lab_ipnft_pairs JSONB,        -- [{labId, ipnftName}] → lab_ipnft edges
  timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
)
```

Notes:

- **No `download_url` column** — Molecule download links are temporary and must not enter the graph.
- **No local disk path** — `plugin-molecule/files/` is cache only; never written to the table or KA.
- `is_public` is derived from `accessLevel === 'PUBLIC'` as labeled by the dataroom API.

## KA shape

- **Namespace**: `https://descai.org/ontology/file`
- **Predicate base**: `https://descai.org/ontology/`
- **KA name**: `file-<file_path>` (e.g. `file-vita-fast-whitepaper.pdf`)
- **Anchor**: dataroom file name (`file_path`), not the content hash

### Literals

`file_hash`, `path`, `content_type`, `access_level`, `is_public`, `description`, `tags`, `categories`, `version`

### URI edges

```text
# Lab-represented IP-NFT (one edge, not overlapping lab + ipnft):
file-<name>  --lab_ipnft-->  lab/<shortname>

# Standalone IP-NFT (no lab):
file-<name>  --ipnft-->  ipnft/<ipnft_name>

# Standalone lab (no IP-NFT):
file-<name>  --lab---->  lab/<shortname>
```

Predicate for the combined edge: `https://descai.org/ontology/lab_ipnft`.

## Graph relationship

```mermaid
flowchart LR
    Ipnft[ipnft] --> Lab[lab]
    Lab --> Org[org]
    IpnftStandalone[ipnft without lab] --> Org
    FileLabIpnft[file] -->|"lab_ipnft"| Lab
    FileStandalone[file] -->|ipnft| IpnftStandalone
```

Files from lab-represented IP-NFTs emit a single `lab_ipnft` edge to the lab (avoids stacking separate lab + ipnft edges on top of each other).

## Design choices

- **File name as identity** — KA subjects match the dataroom file name people recognize.
- **Content hash as literal** — still available for provenance / integrity checks.
- **`lab_ipnft` edge** — collapses the overlapping lab+ipnft edges for files that belong to lab IP-NFTs.
- **Local disk cache** — useful for inspection/reprocessing; not part of the published graph.
- **Reuse versioning** — same hash-first create/update/skip + `events` audit trail as orgs/labs/IP-NFTs.

## Related docs

- [Graph Builder](./graph-builder.md) — orgs, IP-NFTs, labs, and shared publish primitives
- [README](./README.md) — high-level pipeline overview and script table
