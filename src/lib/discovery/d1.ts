import { discoveryConfig } from '../../config.js';
import type { ExportableRow } from './db.js';

export interface D1UploadResult {
  tableName: string;
  rowsUploaded: number;
  success: boolean;
  error?: string;
}

interface D1QueryResponse {
  success: boolean;
  errors?: Array<{ message: string; code?: number }>;
  messages?: Array<{ message: string; code?: number }>;
  result?: Array<{
    success?: boolean;
    results?: unknown[];
    meta?: { rows_read?: number; rows_written?: number };
    error?: string;
  }>;
}

export function buildSnapshotTableName(root: string): string {
  const d = new Date();
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = String(d.getUTCHours()).padStart(2, '0');
  const minute = String(d.getUTCMinutes()).padStart(2, '0');
  const second = String(d.getUTCSeconds()).padStart(2, '0');
  return `Discovery-${year}-${month}-${day}-${hour}${minute}${second}-${root.slice(0, 16)}`;
}

export function buildCreateTableSql(tableName: string): string {
  return `CREATE TABLE "${tableName}" (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_id TEXT NOT NULL,
  symbol TEXT,
  rpc_data TEXT,
  on_chain_hash TEXT,
  ipfs_uri TEXT,
  enriched_metadata TEXT,
  content_hash TEXT
);`;
}

export function buildInsertSql(rows: ExportableRow[], tableName: string, offset: number): string {
  const columns = [
    'token_id',
    'symbol',
    'rpc_data',
    'on_chain_hash',
    'ipfs_uri',
    'enriched_metadata',
    'content_hash',
  ];

  const values = rows
    .map((row) => {
      const vals = columns.map((col) => {
        const raw = row[col as keyof ExportableRow];
        return sqlLiteral(raw);
      });
      return `(${vals.join(', ')})`;
    })
    .join(', ');

  return `INSERT INTO "${tableName}" (${columns.join(', ')}) VALUES ${values};`;
}

function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  return `'${String(str).replace(/'/g, "''")}'`;
}

async function d1Query(sql: string): Promise<D1QueryResponse> {
  const accountId = discoveryConfig.cloudflareAccountId;
  const databaseId = discoveryConfig.d1DatabaseId;
  const token = discoveryConfig.cloudflareApiToken;
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sql }),
  });

  return (await res.json()) as D1QueryResponse;
}

export async function uploadDiscoveriesToD1(
  rows: ExportableRow[],
  root: string
): Promise<D1UploadResult> {
  const accountId = discoveryConfig.cloudflareAccountId;
  const token = discoveryConfig.cloudflareApiToken;

  if (!accountId || !token) {
    return {
      tableName: buildSnapshotTableName(root),
      rowsUploaded: 0,
      success: false,
      error: 'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required',
    };
  }

  const tableName = buildSnapshotTableName(root);

  try {
    const createSql = buildCreateTableSql(tableName);
    const createRes = await d1Query(createSql);
    if (!createRes.success || createRes.result?.some((r) => r.success === false)) {
      const errors = collectErrors(createRes);
      throw new Error(`D1 create table failed: ${errors || 'unknown'}`);
    }

    const batchSize = 5;
    let inserted = 0;
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize);
      const insertSql = buildInsertSql(batch, tableName, i);
      const insertRes = await d1Query(insertSql);
      if (!insertRes.success || insertRes.result?.some((r) => r.success === false)) {
        const errors = collectErrors(insertRes);
        throw new Error(`D1 insert batch ${i} failed: ${errors || 'unknown'}`);
      }
      inserted += batch.length;
    }

    return { tableName, rowsUploaded: inserted, success: true };
  } catch (e) {
    return {
      tableName,
      rowsUploaded: 0,
      success: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

function collectErrors(res: D1QueryResponse): string {
  const parts: string[] = [];
  if (res.errors?.length) {
    parts.push(...res.errors.map((e) => e.message));
  }
  if (res.result?.length) {
    for (const r of res.result) {
      if (r.error) parts.push(r.error);
    }
  }
  return parts.join('; ') || 'unknown';
}
