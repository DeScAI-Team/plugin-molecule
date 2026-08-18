# Graph Snapshot API

A lightweight read-only HTTP server that queries the local DKG daemon and returns a neatly-folded JSON snapshot of the current context graph. This is the building block for the curation loop: callers can concatenate the `organizations`, `labs`, and `ipnfts` arrays, sort by `publishedAt`, and produce a newest-first queue without doing any SPARQL themselves.

## Run

```bash
cd plugin-molecule
npm run build
npm run snapshot-api
```

The server binds `127.0.0.1:9210` by default. Override with `SNAPSHOT_API_HOST` / `SNAPSHOT_API_PORT`.

## Endpoints

### `GET /health`

```json
{ "ok": true }
```

### `GET /snapshot`

Query parameters:

| Param | Default | Description |
|---|---|---|
| `contextGraphId` | `GRAPH_BUILDER_DKG_CONTEXT_GRAPH_ID` | DKG context graph to read. |
| `view` | `verifiable-memory` | Memory layer: `working-memory`/`wm`, `shared-working-memory`/`swm`, `verifiable-memory`/`vm`. |
| `types` | `org,lab,ipnft` | Comma list of entity types to include: `org`, `lab`, `ipnft`, `file`, or `all`. |
| `includeFiles` | `false` | Convenience flag to include/exclude file entities (overrides `types` when explicit). |
| `includeUals` | `true` | Enrich each entity with `ual` and `lifecycleStatus` via daemon status lookups. |
| `includeTriples` | `false` | Return every `?s ?p ?o` triple in the selected view. |
| `agentAddress` | `SNAPSHOT_AGENT_ADDRESS` | Required for `working-memory` queries. |

## Response shape

```json
{
  "snapshotId": "uuid",
  "capturedAt": "2026-08-17T21:00:00.000Z",
  "contextGraphId": "0x.../molecule-descai",
  "view": "verifiable-memory",
  "counts": {
    "organizations": 12,
    "labs": 8,
    "ipnfts": 40,
    "files": 0,
    "edges": 61,
    "unknown": 0
  },
  "organizations": [
    {
      "kaType": "Organization",
      "kaName": "org-vita-dao",
      "subject": "https://descai.org/ontology/org/vita-dao",
      "ual": "did:dkg:...",
      "name": "VitaDAO",
      "publishedAt": "2026-08-04T12:00:00.000Z",
      "lifecycleStatus": "published",
      "properties": {
        "name": "VitaDAO",
        "type": "DAO",
        "timestamp": "2026-08-04T12:00:00.000Z"
      }
    }
  ],
  "labs": [...],
  "ipnfts": [...],
  "files": [],
  "edges": [
    {
      "from": "https://descai.org/ontology/ipnft/Example",
      "predicate": "https://descai.org/ontology/lab",
      "predicateName": "lab",
      "to": "https://descai.org/ontology/lab/example-lab"
    }
  ]
}
```

When `includeTriples=true` and `includeFiles=false`, the `triples` array excludes file triples and the grouped `files` array is empty.

## Snapshot-based promotion helpers

`src/lib/graph-snapshot/build-snapshot.ts` exports helpers used by the WM -> VM promoter:

- `hashEntityTriples(entity, allTriples, predicateBase, volatileColumns)` — recompute the same content hash the local publisher uses, but from a snapshot view. This lets the promoter compare a WM KA to a VM KA by content rather than by UAL.
- `getTriplesForSubject(triples, subject)` — extract all triples for a single KA from the global `triples` array.
- `allEntities(snapshot)` — flatten the grouped arrays into one iterable for comparison loops.

See `scripts/promote-wm-to-vm.mjs` for the full two-phase flow: builders write to WM, the promoter reads WM + VM snapshots, hashes each KA, and promotes, updates, or discards based on the VM comparison.

## Configuration

Env vars (all optional, defaults in `src/config.ts`):

- `GRAPH_BUILDER_DKG_API_URL` — daemon HTTP API (default `http://127.0.0.1:9200`).
- `GRAPH_BUILDER_DKG_AUTH_TOKEN_PATH` — bearer token file (default `~/.dkg/auth.token`).
- `GRAPH_BUILDER_DKG_CONTEXT_GRAPH_ID` — default context graph.
- `SNAPSHOT_API_HOST` / `SNAPSHOT_API_PORT` — server bind address.
- `SNAPSHOT_AGENT_ADDRESS` — default agent address for `working-memory` queries.

## Implementation

Isolated under `src/lib/graph-snapshot`:

- `types.ts` — snapshot + request option types.
- `dkg-client.ts` — read-only DKG daemon client (`/api/query`, status lookup).
- `build-snapshot.ts` — SPARQL generation, folding bindings into entities/edges, optional UAL enrichment.
- `server.ts` — `node:http` server.
- `index.ts` — public exports.

Entry script: `scripts/graph-snapshot-server.mjs`. No ElizaOS services or actions are added in this pass.
