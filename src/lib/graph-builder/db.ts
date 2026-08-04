import pg from 'pg';
import { graphBuilderConfig } from './config.js';

const { Pool } = pg;

let pool: pg.Pool | null = null;

export const STAGING_TABLE = graphBuilderConfig.stagingTable;
export const GRAPH_BUILDER_TABLE = 'orgs';
export const IPNFT_STAGING_TABLE = 'graph_builder_ipnft_staging';
export const IPNFT_TABLE = 'graph_builder_ipnft';
export const IPNFTS_TABLE = 'ipnfts';

export interface GraphBuilderStagingRow {
  id?: number;
  type: string;
  name: string | null;
  timestamp: Date;
  enrichedDataHash: string | null;
  processedOrgData: Record<string, unknown>;
  jsonld: Record<string, unknown> | null;
  sourceTokenId: string | null;
}

export interface GraphBuilderOrgRow {
  id?: number;
  orgId: string;
  name: string;
  type: string;
  topics: string[];
  chains: string[];
  wallets: string[];
  mergedOrgData: Record<string, unknown>;
  sourceCount: number;
  jsonld: Record<string, unknown> | null;
  timestamp: Date;
}

export interface GraphBuilderIpnftAgreement {
  type: string | null;
  url: string | null;
  contentHash: string | null;
  mimeType: string | null;
}

export interface GraphBuilderIpnftData {
  apiId: string | null;
  ipnftName: string | null;
  displayName: string | null;
  symbol: string | null;
  description: string | null;
  topic: string | null;
  organization: string | null;
  orgId: string | null;
  /** Lab shortname when this IP-NFT is represented by a Molecule Lab. */
  labId: string | null;
  chainId: string | null;
  chainName: string | null;
  tokenUri: string | null;
  externalUrl: string | null;
  image: string | null;
  trlValue: number | null;
  trlRationale: string | null;
  fundingAmount: string | null;
  fundingCurrency: string | null;
  owner: string | null;
  researchLeadName: string | null;
  researchLeadEmail: string | null;
  createdAt: string | null;
  mintedAt: string | null;
  agreements: GraphBuilderIpnftAgreement[] | null;
  labsSearchPrompt: string | null;
  labsProjectsQuery: string | null;
  rpcIsPoi: string | null;
  rpcOwner: string | null;
  rpcSymbol: string | null;
  rpcTokenUri: string | null;
  enrichedDataHash: string | null;
  processedIpnftData: Record<string, unknown> | null;
}

export interface GraphBuilderIpnftStagingRow extends Omit<GraphBuilderIpnftData, 'displayName'> {
  id?: number;
  type: string;
  name: string | null;
  timestamp: Date;
  sourceTokenId: string | null;
  jsonld: Record<string, unknown> | null;
}

export interface GraphBuilderIpnftRow extends Omit<GraphBuilderIpnftData, 'displayName'> {
  id?: number;
  ipnftId: string;
  name: string;
  type: string;
  sourceTokenId: string | null;
  jsonld: Record<string, unknown> | null;
  timestamp: Date;
}

export interface IpnftBuilderTestRow {
  ipnftId: string;
  type: string;
  ipnftName: string | null;
  symbol: string | null;
  description: string | null;
  topic: string | null;
  organization: string | null;
  orgId: string | null;
  /** Lab shortname when this IP-NFT is represented by a Molecule Lab. */
  labId: string | null;
  chainName: string | null;
  tokenUri: string | null;
  externalUrl: string | null;
  image: string | null;
  trlValue: number | null;
  trlRationale: string | null;
  fundingAmount: string | null;
  fundingCurrency: string | null;
  owner: string | null;
  researchLeadName: string | null;
  researchLeadEmail: string | null;
  createdAt: string | null;
  mintedAt: string | null;
  agreements: GraphBuilderIpnftAgreement[] | null;
  labsSearchPrompt: string | null;
  isPoi: string | null;
  rpcOwner: string | null;
  rpcSymbol: string | null;
  rpcTokenUri: string | null;
  enrichedDataHash: string | null;
  timestamp: Date;
}

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool({ connectionString: graphBuilderConfig.postgresUrl });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

export async function ensureStagingTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${STAGING_TABLE} (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'organization',
      name TEXT,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      enriched_data_hash TEXT,
      processed_org_data JSONB NOT NULL,
      jsonld JSONB,
      source_token_id TEXT
    )
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${STAGING_TABLE}_name ON ${STAGING_TABLE} (name)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${STAGING_TABLE}_source_token ON ${STAGING_TABLE} (source_token_id)
  `);
}

export async function truncateStaging(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE ${STAGING_TABLE} RESTART IDENTITY`);
}

export async function ensureGraphBuilderTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_name = 'graph_builder' AND table_schema = current_schema()
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_name = '${GRAPH_BUILDER_TABLE}' AND table_schema = current_schema()
      ) THEN
        ALTER TABLE graph_builder RENAME TO ${GRAPH_BUILDER_TABLE};
      END IF;
    END $$
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${GRAPH_BUILDER_TABLE} (
      id SERIAL PRIMARY KEY,
      org_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      topics JSONB NOT NULL DEFAULT '[]',
      chains JSONB NOT NULL DEFAULT '[]',
      wallets JSONB NOT NULL DEFAULT '[]',
      merged_org_data JSONB NOT NULL,
      source_count INTEGER NOT NULL,
      jsonld JSONB,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${GRAPH_BUILDER_TABLE}_name ON ${GRAPH_BUILDER_TABLE} (name)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${GRAPH_BUILDER_TABLE}_org_id ON ${GRAPH_BUILDER_TABLE} (org_id)
  `);
}

export async function truncateGraphBuilder(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE ${GRAPH_BUILDER_TABLE} RESTART IDENTITY`);
}

export async function insertGraphBuilderRows(
  client: pg.PoolClient,
  rows: GraphBuilderOrgRow[]
): Promise<void> {
  if (rows.length === 0) return;

  const values: unknown[] = [];
  const placeholders: string[] = [];

  rows.forEach((row, i) => {
    const base = i * 9;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9})`
    );
    values.push(
      row.orgId,
      row.name,
      row.type,
      JSON.stringify(row.topics),
      JSON.stringify(row.chains),
      JSON.stringify(row.wallets),
      JSON.stringify(row.mergedOrgData),
      row.sourceCount,
      row.jsonld ? JSON.stringify(row.jsonld) : null
    );
  });

  await client.query(
    `INSERT INTO ${GRAPH_BUILDER_TABLE}
       (org_id, name, type, topics, chains, wallets, merged_org_data, source_count, jsonld)
     VALUES ${placeholders.join(', ')}
     ON CONFLICT (org_id) DO UPDATE SET
       name = EXCLUDED.name,
       type = EXCLUDED.type,
       topics = EXCLUDED.topics,
       chains = EXCLUDED.chains,
       wallets = EXCLUDED.wallets,
       merged_org_data = EXCLUDED.merged_org_data,
       source_count = EXCLUDED.source_count,
       jsonld = COALESCE(EXCLUDED.jsonld, ${GRAPH_BUILDER_TABLE}.jsonld),
       timestamp = NOW()`,
    values
  );
}

export async function countGraphBuilderRows(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM ${GRAPH_BUILDER_TABLE}`
  );
  return Number(rows[0]?.count ?? 0);
}

export async function ensureIpnftStagingTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${IPNFT_STAGING_TABLE} (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'ipnft',
      name TEXT,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      api_id TEXT,
      ipnft_name TEXT,
      symbol TEXT,
      description TEXT,
      topic TEXT,
      organization TEXT,
      org_id TEXT,
      chain_id TEXT,
      chain_name TEXT,
      token_uri TEXT,
      external_url TEXT,
      image TEXT,
      trl_value INTEGER,
      trl_rationale TEXT,
      funding_amount TEXT,
      funding_currency TEXT,
      owner TEXT,
      research_lead_name TEXT,
      research_lead_email TEXT,
      created_at TEXT,
      minted_at TEXT,
      agreements JSONB,
      labs_search_prompt TEXT,
      labs_projects_query TEXT,
      rpc_is_poi TEXT,
      rpc_owner TEXT,
      rpc_symbol TEXT,
      rpc_token_uri TEXT,
      enriched_data_hash TEXT,
      processed_ipnft_data JSONB NOT NULL,
      jsonld JSONB,
      source_token_id TEXT
    )
  `);

  await client.query(`
    ALTER TABLE ${IPNFT_STAGING_TABLE}
      ADD COLUMN IF NOT EXISTS api_id TEXT,
      ADD COLUMN IF NOT EXISTS ipnft_name TEXT,
      ADD COLUMN IF NOT EXISTS symbol TEXT,
      ADD COLUMN IF NOT EXISTS description TEXT,
      ADD COLUMN IF NOT EXISTS topic TEXT,
      ADD COLUMN IF NOT EXISTS organization TEXT,
      ADD COLUMN IF NOT EXISTS org_id TEXT,
      ADD COLUMN IF NOT EXISTS chain_id TEXT,
      ADD COLUMN IF NOT EXISTS chain_name TEXT,
      ADD COLUMN IF NOT EXISTS token_uri TEXT,
      ADD COLUMN IF NOT EXISTS external_url TEXT,
      ADD COLUMN IF NOT EXISTS image TEXT,
      ADD COLUMN IF NOT EXISTS trl_value INTEGER,
      ADD COLUMN IF NOT EXISTS trl_rationale TEXT,
      ADD COLUMN IF NOT EXISTS funding_amount TEXT,
      ADD COLUMN IF NOT EXISTS funding_currency TEXT,
      ADD COLUMN IF NOT EXISTS owner TEXT,
      ADD COLUMN IF NOT EXISTS research_lead_name TEXT,
      ADD COLUMN IF NOT EXISTS research_lead_email TEXT,
      ADD COLUMN IF NOT EXISTS created_at TEXT,
      ADD COLUMN IF NOT EXISTS minted_at TEXT,
      ADD COLUMN IF NOT EXISTS agreements JSONB,
      ADD COLUMN IF NOT EXISTS labs_search_prompt TEXT,
      ADD COLUMN IF NOT EXISTS labs_projects_query TEXT,
      ADD COLUMN IF NOT EXISTS rpc_is_poi TEXT,
      ADD COLUMN IF NOT EXISTS rpc_owner TEXT,
      ADD COLUMN IF NOT EXISTS rpc_symbol TEXT,
      ADD COLUMN IF NOT EXISTS rpc_token_uri TEXT
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_STAGING_TABLE}_name ON ${IPNFT_STAGING_TABLE} (name)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_STAGING_TABLE}_source_token ON ${IPNFT_STAGING_TABLE} (source_token_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_STAGING_TABLE}_org_id ON ${IPNFT_STAGING_TABLE} (org_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_STAGING_TABLE}_api_id ON ${IPNFT_STAGING_TABLE} (api_id)
  `);
}

export async function truncateIpnftStaging(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE ${IPNFT_STAGING_TABLE} RESTART IDENTITY`);
}

export async function insertIpnftStagingRows(
  client: pg.PoolClient,
  rows: GraphBuilderIpnftStagingRow[]
): Promise<void> {
  if (rows.length === 0) return;

  const columns = [
    'type',
    'name',
    'timestamp',
    'api_id',
    'ipnft_name',
    'symbol',
    'description',
    'topic',
    'organization',
    'org_id',
    'chain_id',
    'chain_name',
    'token_uri',
    'external_url',
    'image',
    'trl_value',
    'trl_rationale',
    'funding_amount',
    'funding_currency',
    'owner',
    'research_lead_name',
    'research_lead_email',
    'created_at',
    'minted_at',
    'agreements',
    'labs_search_prompt',
    'labs_projects_query',
    'rpc_is_poi',
    'rpc_owner',
    'rpc_symbol',
    'rpc_token_uri',
    'enriched_data_hash',
    'processed_ipnft_data',
    'jsonld',
    'source_token_id',
  ];
  const colCount = columns.length;

  const values: unknown[] = [];
  const placeholders: string[] = [];

  rows.forEach((row, i) => {
    const base = i * colCount;
    const nums: string[] = [];
    for (let j = 0; j < colCount; j++) {
      nums.push(`$${base + j + 1}`);
    }
    placeholders.push(`(${nums.join(', ')})`);
    values.push(
      row.type,
      row.name ?? null,
      row.timestamp.toISOString(),
      row.apiId ?? null,
      row.ipnftName ?? null,
      row.symbol ?? null,
      row.description ?? null,
      row.topic ?? null,
      row.organization ?? null,
      row.orgId ?? null,
      row.chainId ?? null,
      row.chainName ?? null,
      row.tokenUri ?? null,
      row.externalUrl ?? null,
      row.image ?? null,
      row.trlValue ?? null,
      row.trlRationale ?? null,
      row.fundingAmount ?? null,
      row.fundingCurrency ?? null,
      row.owner ?? null,
      row.researchLeadName ?? null,
      row.researchLeadEmail ?? null,
      row.createdAt ?? null,
      row.mintedAt ?? null,
      row.agreements ? JSON.stringify(row.agreements) : null,
      row.labsSearchPrompt ?? null,
      row.labsProjectsQuery ?? null,
      row.rpcIsPoi ?? null,
      row.rpcOwner ?? null,
      row.rpcSymbol ?? null,
      row.rpcTokenUri ?? null,
      row.enrichedDataHash ?? null,
      JSON.stringify(row.processedIpnftData),
      row.jsonld ? JSON.stringify(row.jsonld) : null,
      row.sourceTokenId ?? null
    );
  });

  await client.query(
    `INSERT INTO ${IPNFT_STAGING_TABLE}
       (${columns.join(', ')})
     VALUES ${placeholders.join(', ')}`,
    values
  );
}

export async function ensureIpnftTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${IPNFT_TABLE} (
      id SERIAL PRIMARY KEY,
      ipnft_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      api_id TEXT,
      ipnft_name TEXT,
      symbol TEXT,
      description TEXT,
      topic TEXT,
      organization TEXT,
      org_id TEXT,
      chain_id TEXT,
      chain_name TEXT,
      token_uri TEXT,
      external_url TEXT,
      image TEXT,
      trl_value INTEGER,
      trl_rationale TEXT,
      funding_amount TEXT,
      funding_currency TEXT,
      owner TEXT,
      research_lead_name TEXT,
      research_lead_email TEXT,
      created_at TEXT,
      minted_at TEXT,
      agreements JSONB,
      labs_search_prompt TEXT,
      labs_projects_query TEXT,
      rpc_is_poi TEXT,
      rpc_owner TEXT,
      rpc_symbol TEXT,
      rpc_token_uri TEXT,
      enriched_data_hash TEXT,
      ipnft_data JSONB NOT NULL,
      source_token_id TEXT,
      jsonld JSONB,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await client.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = '${IPNFT_TABLE}' AND column_name = 'processed_ipnft_data'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = '${IPNFT_TABLE}' AND column_name = 'ipnft_data'
      ) THEN
        ALTER TABLE ${IPNFT_TABLE} RENAME COLUMN processed_ipnft_data TO ipnft_data;
      END IF;
    END $$
  `);

  await client.query(`
    ALTER TABLE ${IPNFT_TABLE}
      ADD COLUMN IF NOT EXISTS api_id TEXT,
      ADD COLUMN IF NOT EXISTS ipnft_name TEXT,
      ADD COLUMN IF NOT EXISTS symbol TEXT,
      ADD COLUMN IF NOT EXISTS description TEXT,
      ADD COLUMN IF NOT EXISTS topic TEXT,
      ADD COLUMN IF NOT EXISTS organization TEXT,
      ADD COLUMN IF NOT EXISTS org_id TEXT,
      ADD COLUMN IF NOT EXISTS chain_id TEXT,
      ADD COLUMN IF NOT EXISTS chain_name TEXT,
      ADD COLUMN IF NOT EXISTS token_uri TEXT,
      ADD COLUMN IF NOT EXISTS external_url TEXT,
      ADD COLUMN IF NOT EXISTS image TEXT,
      ADD COLUMN IF NOT EXISTS trl_value INTEGER,
      ADD COLUMN IF NOT EXISTS trl_rationale TEXT,
      ADD COLUMN IF NOT EXISTS funding_amount TEXT,
      ADD COLUMN IF NOT EXISTS funding_currency TEXT,
      ADD COLUMN IF NOT EXISTS owner TEXT,
      ADD COLUMN IF NOT EXISTS research_lead_name TEXT,
      ADD COLUMN IF NOT EXISTS research_lead_email TEXT,
      ADD COLUMN IF NOT EXISTS created_at TEXT,
      ADD COLUMN IF NOT EXISTS minted_at TEXT,
      ADD COLUMN IF NOT EXISTS agreements JSONB,
      ADD COLUMN IF NOT EXISTS labs_search_prompt TEXT,
      ADD COLUMN IF NOT EXISTS labs_projects_query TEXT,
      ADD COLUMN IF NOT EXISTS rpc_is_poi TEXT,
      ADD COLUMN IF NOT EXISTS rpc_owner TEXT,
      ADD COLUMN IF NOT EXISTS rpc_symbol TEXT,
      ADD COLUMN IF NOT EXISTS rpc_token_uri TEXT
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_TABLE}_name ON ${IPNFT_TABLE} (name)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_TABLE}_ipnft_id ON ${IPNFT_TABLE} (ipnft_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_TABLE}_org_id ON ${IPNFT_TABLE} (org_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${IPNFT_TABLE}_api_id ON ${IPNFT_TABLE} (api_id)
  `);
}

export async function truncateIpnftTable(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE ${IPNFT_TABLE} RESTART IDENTITY`);
}

export async function bulkCopyIpnftStagingToReal(client: pg.PoolClient): Promise<number> {
  const result = await client.query(`
    INSERT INTO ${IPNFT_TABLE} (
      ipnft_id, name, type, api_id, ipnft_name, symbol, description, topic,
      organization, org_id, chain_id, chain_name, token_uri, external_url, image,
      trl_value, trl_rationale, funding_amount, funding_currency, owner,
      research_lead_name, research_lead_email, created_at, minted_at, agreements,
      labs_search_prompt, labs_projects_query, rpc_is_poi, rpc_owner, rpc_symbol,
      rpc_token_uri, enriched_data_hash, ipnft_data, source_token_id, jsonld, timestamp
    )
    SELECT
      source_token_id, name, type, api_id, ipnft_name, symbol, description, topic,
      organization, org_id, chain_id, chain_name, token_uri, external_url, image,
      trl_value, trl_rationale, funding_amount, funding_currency, owner,
      research_lead_name, research_lead_email, created_at, minted_at, agreements,
      labs_search_prompt, labs_projects_query, rpc_is_poi, rpc_owner, rpc_symbol,
      rpc_token_uri, enriched_data_hash, processed_ipnft_data, source_token_id, jsonld, NOW()
    FROM ${IPNFT_STAGING_TABLE}
    ON CONFLICT (ipnft_id) DO UPDATE SET
      name = EXCLUDED.name,
      type = EXCLUDED.type,
      api_id = EXCLUDED.api_id,
      ipnft_name = EXCLUDED.ipnft_name,
      symbol = EXCLUDED.symbol,
      description = EXCLUDED.description,
      topic = EXCLUDED.topic,
      organization = EXCLUDED.organization,
      org_id = EXCLUDED.org_id,
      chain_id = EXCLUDED.chain_id,
      chain_name = EXCLUDED.chain_name,
      token_uri = EXCLUDED.token_uri,
      external_url = EXCLUDED.external_url,
      image = EXCLUDED.image,
      trl_value = EXCLUDED.trl_value,
      trl_rationale = EXCLUDED.trl_rationale,
      funding_amount = EXCLUDED.funding_amount,
      funding_currency = EXCLUDED.funding_currency,
      owner = EXCLUDED.owner,
      research_lead_name = EXCLUDED.research_lead_name,
      research_lead_email = EXCLUDED.research_lead_email,
      created_at = EXCLUDED.created_at,
      minted_at = EXCLUDED.minted_at,
      agreements = EXCLUDED.agreements,
      labs_search_prompt = EXCLUDED.labs_search_prompt,
      labs_projects_query = EXCLUDED.labs_projects_query,
      rpc_is_poi = EXCLUDED.rpc_is_poi,
      rpc_owner = EXCLUDED.rpc_owner,
      rpc_symbol = EXCLUDED.rpc_symbol,
      rpc_token_uri = EXCLUDED.rpc_token_uri,
      enriched_data_hash = EXCLUDED.enriched_data_hash,
      ipnft_data = EXCLUDED.ipnft_data,
      source_token_id = EXCLUDED.source_token_id,
      jsonld = COALESCE(EXCLUDED.jsonld, ${IPNFT_TABLE}.jsonld),
      timestamp = NOW()
  `);
  return result.rowCount ?? 0;
}

export async function countIpnftStagingRows(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM ${IPNFT_STAGING_TABLE}`
  );
  return Number(rows[0]?.count ?? 0);
}

export async function countIpnftRows(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM ${IPNFT_TABLE}`
  );
  return Number(rows[0]?.count ?? 0);
}

export async function insertStagingRows(
  client: pg.PoolClient,
  rows: GraphBuilderStagingRow[]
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
      row.type,
      row.name ?? null,
      row.timestamp.toISOString(),
      row.enrichedDataHash ?? null,
      JSON.stringify(row.processedOrgData),
      row.jsonld ? JSON.stringify(row.jsonld) : null,
      row.sourceTokenId ?? null
    );
  });

  await client.query(
    `INSERT INTO ${STAGING_TABLE}
       (type, name, timestamp, enriched_data_hash, processed_org_data, jsonld, source_token_id)
     VALUES ${placeholders.join(', ')}`,
    values
  );
}

export async function countStagingRows(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM ${STAGING_TABLE}`
  );
  return Number(rows[0]?.count ?? 0);
}

function isNonEmptyString(value: string | null | undefined): value is string {
  return value !== null && value !== undefined && value.trim() !== '';
}

function pickNonEmpty(
  rows: GraphBuilderIpnftRow[],
  getter: (row: GraphBuilderIpnftRow) => string | null | undefined
): string | null {
  for (const row of rows) {
    const value = getter(row);
    if (isNonEmptyString(value)) return value;
  }
  return null;
}

function pickNumber(
  rows: GraphBuilderIpnftRow[],
  getter: (row: GraphBuilderIpnftRow) => number | null | undefined
): number | null {
  for (const row of rows) {
    const value = getter(row);
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

function mergeAgreements(rows: GraphBuilderIpnftRow[]): GraphBuilderIpnftAgreement[] | null {
  const all = rows.flatMap((r) => r.agreements ?? []);
  if (all.length === 0) return null;
  const seen = new Set<string>();
  const merged: GraphBuilderIpnftAgreement[] = [];
  for (const a of all) {
    const key = [a.type ?? '', a.url ?? '', a.contentHash ?? ''].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(a);
  }
  return merged;
}

function shortenFundingAmount(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return trimmed;

  const isNegative = trimmed.startsWith('-');
  const digits = isNegative ? trimmed.slice(1) : trimmed;
  const big = BigInt(digits);
  const quotient = big / 100n;
  const remainder = big % 100n;

  let result = quotient.toString();
  const remainderStr = remainder.toString().padStart(2, '0');
  const fractional = remainderStr.replace(/0+$/, '');

  if (fractional.length > 0) {
    result += '.' + fractional;
  }

  return isNegative ? '-' + result : result;
}

function mergeSymbol(apiSymbol: string | null, rpcSymbol: string | null): string | null {
  if (!apiSymbol || apiSymbol === 'IPNFT' || apiSymbol === 'ETH') return rpcSymbol ?? null;
  return apiSymbol;
}

function mergeTokenUri(apiTokenUri: string | null, rpcTokenUri: string | null): string | null {
  return isNonEmptyString(apiTokenUri) ? apiTokenUri : rpcTokenUri ?? null;
}

export function mergeIpnftRows(rows: GraphBuilderIpnftRow[]): IpnftBuilderTestRow | null {
  if (rows.length === 0) return null;
  const sorted = [...rows].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  const latest = sorted[0];

  const apiSymbol = pickNonEmpty(sorted, (r) => r.symbol);
  const rpcSymbol = pickNonEmpty(sorted, (r) => r.rpcSymbol);
  const symbol = mergeSymbol(apiSymbol, rpcSymbol);

  const apiTokenUri = pickNonEmpty(sorted, (r) => r.tokenUri);
  const rpcTokenUri = pickNonEmpty(sorted, (r) => r.rpcTokenUri);
  const tokenUri = mergeTokenUri(apiTokenUri, rpcTokenUri);

  const rawFundingAmount = pickNonEmpty(sorted, (r) => r.fundingAmount);

  return {
    ipnftId: latest.ipnftId,
    type: latest.type,
    ipnftName: pickNonEmpty(sorted, (r) => r.ipnftName),
    symbol,
    description: pickNonEmpty(sorted, (r) => r.description),
    topic: pickNonEmpty(sorted, (r) => r.topic),
    organization: pickNonEmpty(sorted, (r) => r.organization),
    orgId: pickNonEmpty(sorted, (r) => r.orgId),
    labId: null,
    chainName: pickNonEmpty(sorted, (r) => r.chainName),
    tokenUri,
    externalUrl: pickNonEmpty(sorted, (r) => r.externalUrl),
    image: pickNonEmpty(sorted, (r) => r.image),
    trlValue: pickNumber(sorted, (r) => r.trlValue),
    trlRationale: pickNonEmpty(sorted, (r) => r.trlRationale),
    fundingAmount: shortenFundingAmount(rawFundingAmount),
    fundingCurrency: pickNonEmpty(sorted, (r) => r.fundingCurrency),
    owner: pickNonEmpty(sorted, (r) => r.owner),
    researchLeadName: pickNonEmpty(sorted, (r) => r.researchLeadName),
    researchLeadEmail: pickNonEmpty(sorted, (r) => r.researchLeadEmail),
    createdAt: pickNonEmpty(sorted, (r) => r.createdAt),
    mintedAt: pickNonEmpty(sorted, (r) => r.mintedAt),
    agreements: mergeAgreements(sorted),
    labsSearchPrompt: pickNonEmpty(sorted, (r) => r.labsSearchPrompt),
    isPoi: pickNonEmpty(sorted, (r) => r.rpcIsPoi),
    rpcOwner: pickNonEmpty(sorted, (r) => r.rpcOwner),
    rpcSymbol,
    rpcTokenUri,
    enrichedDataHash: latest.enrichedDataHash,
    timestamp: new Date(),
  };
}

export async function ensureIpnftBuilderTestTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_name = 'ipnft-builder-test' AND table_schema = current_schema()
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_name = '${IPNFTS_TABLE}' AND table_schema = current_schema()
      ) THEN
        ALTER TABLE "ipnft-builder-test" RENAME TO ${IPNFTS_TABLE};
      END IF;
    END $$
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS "${IPNFTS_TABLE}" (
      ipnft_id TEXT NOT NULL PRIMARY KEY,
      type TEXT NOT NULL,
      ipnft_name TEXT,
      symbol TEXT,
      description TEXT,
      topic TEXT,
      organization TEXT,
      org_id TEXT,
      lab_id TEXT,
      chain_name TEXT,
      token_uri TEXT,
      external_url TEXT,
      image TEXT,
      trl_value INTEGER,
      trl_rationale TEXT,
      funding_amount TEXT,
      funding_currency TEXT,
      owner TEXT,
      research_lead_name TEXT,
      research_lead_email TEXT,
      created_at TEXT,
      minted_at TEXT,
      agreements JSONB,
      labs_search_prompt TEXT,
      is_poi TEXT,
      rpc_owner TEXT,
      rpc_symbol TEXT,
      rpc_token_uri TEXT,
      enriched_data_hash TEXT,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await client.query(`
    ALTER TABLE "${IPNFTS_TABLE}" DROP COLUMN IF EXISTS name
  `);

  await client.query(`
    ALTER TABLE "${IPNFTS_TABLE}" ADD COLUMN IF NOT EXISTS lab_id TEXT
  `);

  const safeIndexPrefix = IPNFTS_TABLE.replace(/-/g, '_');
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${safeIndexPrefix}_symbol ON "${IPNFTS_TABLE}" (symbol)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${safeIndexPrefix}_ipnft_id ON "${IPNFTS_TABLE}" (ipnft_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${safeIndexPrefix}_org_id ON "${IPNFTS_TABLE}" (org_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${safeIndexPrefix}_lab_id ON "${IPNFTS_TABLE}" (lab_id)
  `);
}

export async function truncateIpnftBuilderTestTable(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE "${IPNFTS_TABLE}" RESTART IDENTITY`);
}

export async function insertIpnftBuilderTestRows(
  client: pg.PoolClient,
  rows: IpnftBuilderTestRow[]
): Promise<void> {
  if (rows.length === 0) return;

  const columns = [
    'ipnft_id',
    'type',
    'ipnft_name',
    'symbol',
    'description',
    'topic',
    'organization',
    'org_id',
    'lab_id',
    'chain_name',
    'token_uri',
    'external_url',
    'image',
    'trl_value',
    'trl_rationale',
    'funding_amount',
    'funding_currency',
    'owner',
    'research_lead_name',
    'research_lead_email',
    'created_at',
    'minted_at',
    'agreements',
    'labs_search_prompt',
    'is_poi',
    'rpc_owner',
    'rpc_symbol',
    'rpc_token_uri',
    'enriched_data_hash',
    'timestamp',
  ];
  const colCount = columns.length;

  const values: unknown[] = [];
  const placeholders: string[] = [];

  rows.forEach((row, i) => {
    const base = i * colCount;
    const nums: string[] = [];
    for (let j = 0; j < colCount; j++) {
      nums.push(`$${base + j + 1}`);
    }
    placeholders.push(`(${nums.join(', ')})`);
    values.push(
      row.ipnftId,
      row.type,
      row.ipnftName ?? null,
      row.symbol ?? null,
      row.description ?? null,
      row.topic ?? null,
      row.organization ?? null,
      row.orgId ?? null,
      row.labId ?? null,
      row.chainName ?? null,
      row.tokenUri ?? null,
      row.externalUrl ?? null,
      row.image ?? null,
      row.trlValue ?? null,
      row.trlRationale ?? null,
      row.fundingAmount ?? null,
      row.fundingCurrency ?? null,
      row.owner ?? null,
      row.researchLeadName ?? null,
      row.researchLeadEmail ?? null,
      row.createdAt ?? null,
      row.mintedAt ?? null,
      row.agreements ? JSON.stringify(row.agreements) : null,
      row.labsSearchPrompt ?? null,
      row.isPoi ?? null,
      row.rpcOwner ?? null,
      row.rpcSymbol ?? null,
      row.rpcTokenUri ?? null,
      row.enrichedDataHash ?? null,
      row.timestamp.toISOString()
    );
  });

  await client.query(
    `INSERT INTO "${IPNFTS_TABLE}" (${columns.join(', ')})
     VALUES ${placeholders.join(', ')}
     ON CONFLICT (ipnft_id) DO UPDATE SET
       type = EXCLUDED.type,
       ipnft_name = EXCLUDED.ipnft_name,
       symbol = EXCLUDED.symbol,
       description = EXCLUDED.description,
       topic = EXCLUDED.topic,
       organization = EXCLUDED.organization,
       org_id = EXCLUDED.org_id,
       lab_id = EXCLUDED.lab_id,
       chain_name = EXCLUDED.chain_name,
       token_uri = EXCLUDED.token_uri,
       external_url = EXCLUDED.external_url,
       image = EXCLUDED.image,
       trl_value = EXCLUDED.trl_value,
       trl_rationale = EXCLUDED.trl_rationale,
       funding_amount = EXCLUDED.funding_amount,
       funding_currency = EXCLUDED.funding_currency,
       owner = EXCLUDED.owner,
       research_lead_name = EXCLUDED.research_lead_name,
       research_lead_email = EXCLUDED.research_lead_email,
       created_at = EXCLUDED.created_at,
       minted_at = EXCLUDED.minted_at,
       agreements = EXCLUDED.agreements,
       labs_search_prompt = EXCLUDED.labs_search_prompt,
       is_poi = EXCLUDED.is_poi,
       rpc_owner = EXCLUDED.rpc_owner,
       rpc_symbol = EXCLUDED.rpc_symbol,
       rpc_token_uri = EXCLUDED.rpc_token_uri,
       enriched_data_hash = EXCLUDED.enriched_data_hash,
       timestamp = NOW()`,
    values
  );
}

export async function buildIpnftBuilderTest(client: pg.PoolClient): Promise<number> {
  await ensureIpnftBuilderTestTable(client);
  await truncateIpnftBuilderTestTable(client);

  const { rows } = await client.query<GraphBuilderIpnftRow>(`
    SELECT
      ipnft_id AS "ipnftId",
      name,
      type,
      ipnft_name AS "ipnftName",
      symbol,
      description,
      topic,
      organization,
      org_id AS "orgId",
      chain_name AS "chainName",
      token_uri AS "tokenUri",
      external_url AS "externalUrl",
      image,
      trl_value AS "trlValue",
      trl_rationale AS "trlRationale",
      funding_amount AS "fundingAmount",
      funding_currency AS "fundingCurrency",
      owner,
      research_lead_name AS "researchLeadName",
      research_lead_email AS "researchLeadEmail",
      created_at AS "createdAt",
      minted_at AS "mintedAt",
      agreements,
      labs_search_prompt AS "labsSearchPrompt",
      rpc_is_poi AS "rpcIsPoi",
      rpc_owner AS "rpcOwner",
      rpc_symbol AS "rpcSymbol",
      rpc_token_uri AS "rpcTokenUri",
      enriched_data_hash AS "enrichedDataHash",
      timestamp
    FROM ${IPNFT_TABLE}
    ORDER BY ipnft_id, timestamp DESC
  `);

  const groups = new Map<string, GraphBuilderIpnftRow[]>();
  for (const row of rows) {
    const group = groups.get(row.ipnftId) ?? [];
    group.push(row);
    groups.set(row.ipnftId, group);
  }

  const mergedRows: IpnftBuilderTestRow[] = [];
  for (const group of groups.values()) {
    const merged = mergeIpnftRows(group);
    if (merged) mergedRows.push(merged);
  }

  await insertIpnftBuilderTestRows(client, mergedRows);
  return mergedRows.length;
}

export async function countIpnftBuilderTestRows(client: pg.PoolClient): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM "${IPNFTS_TABLE}"`
  );
  return Number(rows[0]?.count ?? 0);
}
