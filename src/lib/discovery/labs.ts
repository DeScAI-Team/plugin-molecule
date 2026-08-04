import type pg from 'pg';
import type { MoleculeAPIClient } from './api.js';
import { orgId } from '../process/orgs.js';
import { graphBuilderConfig } from '../../config.js';
import { publishTable, type PublishResult } from '../graph-builder/dkg-publish.js';
import { IPNFTS_TABLE } from '../graph-builder/db.js';

export const LABS_TABLE = 'labs';

/** Ontology namespace / predicate for lab Knowledge Assets. */
export const LABS_NAMESPACE = 'https://descai.org/ontology/lab';
export const LABS_PREDICATE = 'https://descai.org/ontology/lab';
export const LABS_PREDICATE_BASE = 'https://descai.org/ontology/';

/** Known orphan / test labs with no real IP-NFT org linkage. */
export const IGNORED_LAB_SHORTNAMES = new Set([
  'on-chain-labs',
  'project-testing-123',
  'mol-test-jlk',
  'wizard',
  'decentralized-science',
  'kisspeptin-10',
  'universe000001',
  'mol-lab',
  'intermolecular-interactions',
  'feline-superiority-lab',
]);

export interface LabIpnftRef {
  id?: string | null;
  name?: string | null;
  organization?: string | null;
}

export interface LabRef {
  oclId: string;
  shortname: string | null;
  name: string | null;
  description?: string | null;
  image?: string | null;
  externalUrl?: string | null;
  labAccountAddress?: string | null;
  labNftTokenId?: string | null;
  ipnftId?: string | null;
  ipnft?: LabIpnftRef | null;
  trlValue?: string | null;
  trlRationale?: string | null;
  isVerified?: boolean | null;
  mintedAt?: string | null;
}

export interface LabRow {
  labId: string;
  name: string | null;
  shortname: string;
  oclId: string;
  labNftTokenId: string | null;
  labAccountAddress: string | null;
  ipnftId: string | null;
  /** Anchor used by the ipnfts table / KA (`ipnft_name` slug). */
  ipnftName: string | null;
  organization: string;
  orgId: string;
  description: string | null;
  image: string | null;
  externalUrl: string | null;
  trlValue: string | null;
  trlRationale: string | null;
  isVerified: boolean | null;
  mintedAt: string | null;
  labData: LabRef;
  timestamp: Date;
}

interface LabsPageInfo {
  hasNextPage: boolean;
}

interface LabsResult {
  nodes: LabRef[];
  totalCount: number;
  pageInfo: LabsPageInfo;
}

const LABS_QUERY = `
query LabsPage($page: Int!, $perPage: Int!) {
  labs(page: $page, perPage: $perPage) {
    nodes {
      oclId
      shortname
      name
      description
      image
      externalUrl
      labAccountAddress
      labNftTokenId
      ipnftId
      ipnft { id name organization }
      trlValue
      trlRationale
      isVerified
      mintedAt
    }
    totalCount
    pageInfo { hasNextPage }
  }
}
`;

const PER_PAGE = 10;

/** Paginate Labs API (0-indexed pages) until hasNextPage is false. */
export async function discoverLabs(client: MoleculeAPIClient): Promise<LabRef[]> {
  const all: LabRef[] = [];
  let page = 0;

  while (true) {
    const data = await client.query<{ labs: LabsResult }>(LABS_QUERY, {
      page,
      perPage: PER_PAGE,
    });
    const nodes = data.labs?.nodes ?? [];
    all.push(...nodes);
    if (!data.labs?.pageInfo?.hasNextPage) break;
    page += 1;
  }

  return all;
}

/**
 * Filter ignored/test labs, drop labs without an org on the linked IP-NFT,
 * and map to graph-builder-style rows anchored by shortname with org_id.
 */
export function processLabs(labs: LabRef[]): LabRow[] {
  const rows: LabRow[] = [];
  const now = new Date();

  for (const lab of labs) {
    const shortname = lab.shortname?.trim() ?? '';
    if (!shortname) continue;
    if (IGNORED_LAB_SHORTNAMES.has(shortname)) continue;

    const organization = lab.ipnft?.organization?.trim() ?? '';
    if (!organization) continue;

    rows.push({
      labId: shortname,
      name: lab.name?.trim() || null,
      shortname,
      oclId: lab.oclId,
      labNftTokenId: lab.labNftTokenId ?? null,
      labAccountAddress: lab.labAccountAddress ?? null,
      ipnftId: lab.ipnftId ?? lab.ipnft?.id ?? null,
      ipnftName: null,
      organization,
      orgId: orgId(organization),
      description: lab.description?.trim() || null,
      image: lab.image ?? null,
      externalUrl: lab.externalUrl ?? null,
      trlValue: lab.trlValue ?? null,
      trlRationale: lab.trlRationale ?? null,
      isVerified: lab.isVerified ?? null,
      mintedAt: lab.mintedAt ?? null,
      labData: lab,
      timestamp: now,
    });
  }

  return rows;
}

/**
 * Fill `ipnftName` from the existing `ipnfts` table so lab→ipnft URI edges
 * target the same anchors used by IP-NFT knowledge assets.
 */
export async function resolveIpnftAnchors(
  client: pg.PoolClient,
  rows: LabRow[]
): Promise<LabRow[]> {
  const ids = [...new Set(rows.map((r) => r.ipnftId).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return rows;

  const { rows: ipnftRows } = await client.query<{ ipnft_id: string; ipnft_name: string | null }>(
    `SELECT ipnft_id, ipnft_name FROM "${IPNFTS_TABLE}" WHERE ipnft_id = ANY($1)`,
    [ids]
  );

  const byId = new Map(ipnftRows.map((r) => [r.ipnft_id, r.ipnft_name]));
  return rows.map((row) => ({
    ...row,
    ipnftName: row.ipnftId ? (byId.get(row.ipnftId) ?? null) : null,
  }));
}

export async function ensureLabsTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${LABS_TABLE} (
      lab_id TEXT NOT NULL PRIMARY KEY,
      name TEXT,
      shortname TEXT NOT NULL,
      ocl_id TEXT NOT NULL,
      lab_nft_token_id TEXT,
      lab_account_address TEXT,
      ipnft_id TEXT,
      ipnft_name TEXT,
      organization TEXT NOT NULL,
      org_id TEXT NOT NULL,
      description TEXT,
      image TEXT,
      external_url TEXT,
      trl_value TEXT,
      trl_rationale TEXT,
      is_verified BOOLEAN,
      minted_at TEXT,
      lab_data JSONB NOT NULL,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await client.query(`
    ALTER TABLE ${LABS_TABLE} ADD COLUMN IF NOT EXISTS ipnft_name TEXT
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${LABS_TABLE}_org_id ON ${LABS_TABLE} (org_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${LABS_TABLE}_ipnft_id ON ${LABS_TABLE} (ipnft_id)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${LABS_TABLE}_ipnft_name ON ${LABS_TABLE} (ipnft_name)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${LABS_TABLE}_shortname ON ${LABS_TABLE} (shortname)
  `);
}

export async function truncateLabsTable(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE ${LABS_TABLE}`);
}

export async function insertLabs(client: pg.PoolClient, rows: LabRow[]): Promise<number> {
  if (rows.length === 0) return 0;

  const columns = [
    'lab_id',
    'name',
    'shortname',
    'ocl_id',
    'lab_nft_token_id',
    'lab_account_address',
    'ipnft_id',
    'ipnft_name',
    'organization',
    'org_id',
    'description',
    'image',
    'external_url',
    'trl_value',
    'trl_rationale',
    'is_verified',
    'minted_at',
    'lab_data',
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
      row.labId,
      row.name,
      row.shortname,
      row.oclId,
      row.labNftTokenId,
      row.labAccountAddress,
      row.ipnftId,
      row.ipnftName,
      row.organization,
      row.orgId,
      row.description,
      row.image,
      row.externalUrl,
      row.trlValue,
      row.trlRationale,
      row.isVerified,
      row.mintedAt,
      JSON.stringify(row.labData),
      row.timestamp.toISOString()
    );
  });

  const result = await client.query(
    `INSERT INTO ${LABS_TABLE} (${columns.join(', ')})
     VALUES ${placeholders.join(', ')}
     ON CONFLICT (lab_id) DO UPDATE SET
       name = EXCLUDED.name,
       shortname = EXCLUDED.shortname,
       ocl_id = EXCLUDED.ocl_id,
       lab_nft_token_id = EXCLUDED.lab_nft_token_id,
       lab_account_address = EXCLUDED.lab_account_address,
       ipnft_id = EXCLUDED.ipnft_id,
       ipnft_name = EXCLUDED.ipnft_name,
       organization = EXCLUDED.organization,
       org_id = EXCLUDED.org_id,
       description = EXCLUDED.description,
       image = EXCLUDED.image,
       external_url = EXCLUDED.external_url,
       trl_value = EXCLUDED.trl_value,
       trl_rationale = EXCLUDED.trl_rationale,
       is_verified = EXCLUDED.is_verified,
       minted_at = EXCLUDED.minted_at,
       lab_data = EXCLUDED.lab_data,
       timestamp = NOW()`,
    values
  );

  return result.rowCount ?? 0;
}

/** Publish each labs row as its own KA via the DKG daemon API. */
export async function publishLabs(options?: {
  contextGraphId?: string;
  eventsClient?: pg.PoolClient;
  alsoPublishVm?: boolean;
}): Promise<PublishResult[]> {
  return publishTable({
    table: LABS_TABLE,
    anchorColumn: 'shortname',
    namespace: LABS_NAMESPACE,
    predicateBase: LABS_PREDICATE_BASE,
    contextGraphId: options?.contextGraphId ?? graphBuilderConfig.dkgContextGraphId,
    alsoPublishVm: options?.alsoPublishVm,
    namePrefix: 'lab',
    platformAnchor: graphBuilderConfig.orgsPlatformAnchor,
    platformPredicate: graphBuilderConfig.orgsPlatformPredicate,
    links: [
      {
        column: 'org_id',
        predicate: 'https://descai.org/ontology/organization',
        targetNamespace: graphBuilderConfig.orgsNamespace,
      },
      {
        column: 'ipnft_name',
        predicate: 'https://descai.org/ontology/ipnft',
        targetNamespace: graphBuilderConfig.ipnftsNamespace,
      },
    ],
    volatileColumns: ['timestamp', 'lab_data'],
    eventsClient: options?.eventsClient,
  });
}
