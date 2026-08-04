import pg from 'pg';
import { discoveryConfig, MAIN_TABLE, STAGING_TABLE } from '../../config.js';
import { hashEvent } from '../events/hash.js';
import { EVENT_HASH_METADATA_KEY } from '../events/types.js';
import type { StagingRow } from './types.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let eventsPool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool({ connectionString: discoveryConfig.postgresUrl });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export function getEventsPool(): pg.Pool {
  if (!eventsPool) {
    eventsPool = new Pool({ connectionString: discoveryConfig.eventsPostgresUrl });
  }
  return eventsPool;
}

export async function closeEventsPool(): Promise<void> {
  if (eventsPool) {
    await eventsPool.end();
    eventsPool = null;
  }
}

const TABLE_COLUMNS = `
  id SERIAL PRIMARY KEY,
  token_id TEXT NOT NULL UNIQUE,
  symbol TEXT,
  rpc_data JSONB,
  on_chain_hash TEXT,
  ipfs_uri TEXT,
  enriched_metadata JSONB,
  content_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
`;

export async function ensureMainTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${MAIN_TABLE} (${TABLE_COLUMNS})
  `);
  await client.query(`
    ALTER TABLE ${MAIN_TABLE} ADD COLUMN IF NOT EXISTS symbol TEXT
  `);
  await client.query(`
    ALTER TABLE ${MAIN_TABLE} ADD COLUMN IF NOT EXISTS on_chain_hash TEXT
  `);
  await client.query(`
    ALTER TABLE ${MAIN_TABLE} ADD COLUMN IF NOT EXISTS content_hash TEXT
  `);
}

export async function ensureStagingTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${STAGING_TABLE} (
      token_id TEXT NOT NULL PRIMARY KEY,
      symbol TEXT,
      rpc_data JSONB,
      on_chain_hash TEXT,
      ipfs_uri TEXT,
      enriched_metadata JSONB,
      content_hash TEXT
    )
  `);
  await client.query(`
    ALTER TABLE ${STAGING_TABLE} ADD COLUMN IF NOT EXISTS on_chain_hash TEXT
  `);
  await client.query(`
    ALTER TABLE ${STAGING_TABLE} ADD COLUMN IF NOT EXISTS content_hash TEXT
  `);
}

export async function truncateStaging(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE ${STAGING_TABLE}`);
}

export async function withTransaction<T>(
  client: pg.PoolClient,
  fn: () => Promise<T>
): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

export async function insertStagingRows(
  client: pg.PoolClient,
  rows: StagingRow[]
): Promise<void> {
  if (rows.length === 0) return;

  const values: unknown[] = [];
  const placeholders: string[] = [];

  rows.forEach((row, i) => {
    const base = i * 7;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`
    );
    values.push(
      row.token_id,
      row.symbol ?? null,
      row.rpc_data ? JSON.stringify(row.rpc_data) : null,
      row.on_chain_hash ?? null,
      row.ipfs_uri ?? null,
      row.enriched_metadata ? JSON.stringify(row.enriched_metadata) : null,
      row.content_hash ?? null
    );
  });

  await client.query(
    `INSERT INTO ${STAGING_TABLE} (token_id, symbol, rpc_data, on_chain_hash, ipfs_uri, enriched_metadata, content_hash)
     VALUES ${placeholders.join(', ')}
     ON CONFLICT (token_id) DO UPDATE SET
       symbol = COALESCE(EXCLUDED.symbol, ${STAGING_TABLE}.symbol),
       rpc_data = COALESCE(EXCLUDED.rpc_data, ${STAGING_TABLE}.rpc_data),
       on_chain_hash = COALESCE(EXCLUDED.on_chain_hash, ${STAGING_TABLE}.on_chain_hash),
       ipfs_uri = COALESCE(EXCLUDED.ipfs_uri, ${STAGING_TABLE}.ipfs_uri),
       enriched_metadata = COALESCE(EXCLUDED.enriched_metadata, ${STAGING_TABLE}.enriched_metadata),
       content_hash = COALESCE(EXCLUDED.content_hash, ${STAGING_TABLE}.content_hash)`,
    values
  );
}

export async function bulkMergeFromStaging(client: pg.PoolClient): Promise<number> {
  const result = await client.query(`
    INSERT INTO ${MAIN_TABLE} (token_id, symbol, rpc_data, on_chain_hash, ipfs_uri, enriched_metadata, content_hash, updated_at)
    SELECT token_id, symbol, rpc_data, on_chain_hash, ipfs_uri, enriched_metadata, content_hash, NOW()
    FROM ${STAGING_TABLE}
    ON CONFLICT (token_id) DO UPDATE SET
      symbol = COALESCE(EXCLUDED.symbol, ${MAIN_TABLE}.symbol),
      rpc_data = COALESCE(EXCLUDED.rpc_data, ${MAIN_TABLE}.rpc_data),
      on_chain_hash = COALESCE(EXCLUDED.on_chain_hash, ${MAIN_TABLE}.on_chain_hash),
      ipfs_uri = COALESCE(EXCLUDED.ipfs_uri, ${MAIN_TABLE}.ipfs_uri),
      enriched_metadata = COALESCE(EXCLUDED.enriched_metadata, ${MAIN_TABLE}.enriched_metadata),
      content_hash = COALESCE(EXCLUDED.content_hash, ${MAIN_TABLE}.content_hash),
      updated_at = NOW()
  `);
  return result.rowCount ?? 0;
}

export async function getAllTokenIds(client: pg.PoolClient): Promise<string[]> {
  const { rows } = await client.query<{ token_id: string }>(
    `SELECT token_id FROM ${MAIN_TABLE} ORDER BY token_id`
  );
  return rows.map((r) => r.token_id);
}

export interface DiscoveryRow {
  token_id: string;
  symbol: string | null;
  on_chain_hash: string | null;
  content_hash: string | null;
  rpc_data: unknown;
  ipfs_uri: string | null;
  enriched_metadata: unknown;
}

export async function getAllRows(client: pg.PoolClient): Promise<DiscoveryRow[]> {
  const { rows } = await client.query<DiscoveryRow>(
    `SELECT token_id, symbol, on_chain_hash, content_hash, rpc_data, ipfs_uri, enriched_metadata FROM ${MAIN_TABLE} ORDER BY token_id`
  );
  return rows;
}

export interface GraphBuildSourceRow {
  token_id: string;
  content_hash: string | null;
  enriched_metadata: unknown;
  rpc_data: unknown;
}

export async function getRowsForGraphBuild(client: pg.PoolClient): Promise<GraphBuildSourceRow[]> {
  const { rows } = await client.query<GraphBuildSourceRow>(`
    SELECT token_id, content_hash, enriched_metadata, rpc_data
    FROM ${MAIN_TABLE}
    WHERE enriched_metadata IS NOT NULL
    ORDER BY token_id
  `);
  return rows;
}

export async function getRowsForIpfsExtraction(
  client: pg.PoolClient
): Promise<Array<{ token_id: string; rpc_data: unknown }>> {
  const { rows } = await client.query<{ token_id: string; rpc_data: unknown }>(
    `SELECT token_id, rpc_data FROM ${MAIN_TABLE} WHERE rpc_data IS NOT NULL ORDER BY token_id`
  );
  return rows;
}

export async function getRowsForEnrichment(
  client: pg.PoolClient
): Promise<Array<{ token_id: string; ipfs_uri: string | null }>> {
  const { rows } = await client.query<{ token_id: string; ipfs_uri: string | null }>(
    `SELECT token_id, ipfs_uri FROM ${MAIN_TABLE} ORDER BY token_id`
  );
  return rows;
}

export async function countMainRows(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM ${MAIN_TABLE}`
  );
  return Number(rows[0]?.count ?? 0);
}

export interface EventInsert {
  type: string;
  root?: string | null;
  subject?: string | null;
  metadata?: unknown;
  eventHash?: string | null;
}

export async function ensureEventsTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS events (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL,
      root TEXT,
      subject TEXT,
      metadata JSONB NOT NULL DEFAULT '{}',
      event_hash TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await client.query(`
    DO $$
    BEGIN
      -- Drop columns from the old rigid schema
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'row_count'
      ) THEN
        ALTER TABLE events DROP COLUMN row_count;
      END IF;

      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'table_name'
      ) THEN
        ALTER TABLE events DROP COLUMN table_name;
      END IF;

      -- Add generic columns if missing
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'root'
      ) THEN
        ALTER TABLE events ADD COLUMN root TEXT;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'subject'
      ) THEN
        ALTER TABLE events ADD COLUMN subject TEXT;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'metadata'
      ) THEN
        ALTER TABLE events ADD COLUMN metadata JSONB NOT NULL DEFAULT '{}';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'event_hash'
      ) THEN
        ALTER TABLE events ADD COLUMN event_hash TEXT;
      END IF;
    END $$;
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_events_root ON events (root);
    CREATE INDEX IF NOT EXISTS idx_events_subject ON events (subject);
    CREATE INDEX IF NOT EXISTS idx_events_type ON events (type);
    CREATE INDEX IF NOT EXISTS idx_events_type_created_at ON events (type, created_at);
    CREATE INDEX IF NOT EXISTS idx_events_event_hash ON events (event_hash);
  `);

  // Migrate old payload column into the new generic columns
  await client.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'payload'
      ) THEN
        UPDATE events
        SET root = payload->>'root',
            subject = payload->>'table',
            metadata = jsonb_build_object(
              'd1_table', payload->>'d1_table',
              'rows', (payload->>'rows')::int,
              'sync', payload->'sync'
            )
        WHERE payload IS NOT NULL;

        ALTER TABLE events DROP COLUMN payload;
      END IF;
    END $$;
  `);
}

export interface EventRow {
  id: number;
  type: string;
  root: string | null;
  subject: string | null;
  metadata: unknown;
  event_hash: string | null;
  created_at: string;
}

export async function insertEvent(
  client: pg.PoolClient,
  event: EventInsert
): Promise<number> {
  const metadata = (event.metadata ?? {}) as Record<string, unknown>;
  const eventHash =
    event.eventHash ??
    hashEvent({
      type: event.type,
      root: event.root ?? null,
      subject: event.subject ?? null,
      metadata,
    });

  const metadataWithHash = {
    ...metadata,
    [EVENT_HASH_METADATA_KEY]: eventHash,
  };

  const { rows } = await client.query<{ id: number }>(
    `INSERT INTO events (type, root, subject, metadata, event_hash)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [
      event.type,
      event.root ?? null,
      event.subject ?? null,
      JSON.stringify(metadataWithHash),
      eventHash,
    ]
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('Failed to insert event');
  return id;
}

export interface ExportableRow extends DiscoveryRow {
  // full DiscoveryRow already contains all fields needed for D1 export
}

export async function getAllRowsForExport(client: pg.PoolClient): Promise<ExportableRow[]> {
  return getAllRows(client) as Promise<ExportableRow[]>;
}
