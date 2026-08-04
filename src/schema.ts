import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const moleculeSchema = pgSchema('molecule');

export const moleculeCrawlRuns = moleculeSchema.table('molecule_crawl_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  status: text('status').notNull(),
  stats: jsonb('stats').$type<Record<string, unknown>>(),
  error: text('error'),
});

export const moleculeOrganizations = moleculeSchema.table(
  'molecule_organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    logicalKey: text('logical_key').notNull(),
    revision: integer('revision').notNull(),
    isLatest: boolean('is_latest').notNull().default(true),
    name: text('name').notNull(),
    type: text('type').notNull(),
    ipnftCount: integer('ipnft_count').notNull(),
    topics: jsonb('topics').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    chainIds: jsonb('chain_ids').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    ownerAddresses: jsonb('owner_addresses').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    source: text('source').notNull().default('molecule-api'),
    crawlRunId: uuid('crawl_run_id').references(() => moleculeCrawlRuns.id),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).default(sql`now()`).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).default(sql`now()`).notNull(),
  },
  (table) => [uniqueIndex('molecule_orgs_logical_revision').on(table.logicalKey, table.revision)]
);

export const moleculeIpnfts = moleculeSchema.table(
  'molecule_ipnfts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    logicalKey: text('logical_key').notNull(),
    revision: integer('revision').notNull(),
    isLatest: boolean('is_latest').notNull().default(true),
    moleculeId: text('molecule_id').notNull(),
    organizationLogicalKey: text('organization_logical_key').notNull(),
    organizationName: text('organization_name').notNull(),
    name: text('name'),
    symbol: text('symbol'),
    description: text('description'),
    topic: text('topic'),
    chainId: text('chain_id'),
    trlValue: integer('trl_value'),
    trlRationale: text('trl_rationale'),
    fundingAmount: text('funding_amount'),
    fundingCurrency: text('funding_currency'),
    owner: text('owner'),
    researchLead: jsonb('research_lead').$type<{ name: string | null; email: string | null } | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }),
    mintedAt: timestamp('minted_at', { withTimezone: true }),
    source: text('source').notNull().default('molecule-api'),
    crawlRunId: uuid('crawl_run_id').references(() => moleculeCrawlRuns.id),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).default(sql`now()`).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).default(sql`now()`).notNull(),
  },
  (table) => [uniqueIndex('molecule_ipnfts_logical_revision').on(table.logicalKey, table.revision)]
);

export const orgGraphEntries = moleculeSchema.table(
  'org_graph_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    logicalKey: text('logical_key').notNull(),
    revision: integer('revision').notNull(),
    isLatest: boolean('is_latest').notNull().default(true),
    entityType: text('entity_type').notNull().default('org'),
    name: text('name').notNull(),
    orgId: text('org_id').notNull(),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    ka: jsonb('ka').$type<Record<string, unknown>>().notNull(),
    dkgUri: text('dkg_uri'),
    arweaveTxid: text('arweave_txid'),
    crawlRunId: uuid('crawl_run_id').references(() => moleculeCrawlRuns.id),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).default(sql`now()`).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).default(sql`now()`).notNull(),
  },
  (table) => [uniqueIndex('org_graph_entries_logical_revision').on(table.logicalKey, table.revision)]
);

export const moleculeDataroomFiles = moleculeSchema.table(
  'molecule_dataroom_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    logicalKey: text('logical_key').notNull(),
    revision: integer('revision').notNull(),
    isLatest: boolean('is_latest').notNull().default(true),
    ipnftLogicalKey: text('ipnft_logical_key').notNull(),
    organizationName: text('organization_name').notNull(),
    ipnftName: text('ipnft_name'),
    ipnftSymbol: text('ipnft_symbol'),
    dataRoomAlias: text('data_room_alias'),
    path: text('path').notNull(),
    apiVersion: integer('api_version').notNull(),
    contentType: text('content_type').notNull(),
    accessLevel: text('access_level').notNull(),
    description: text('description'),
    tags: jsonb('tags').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    categories: jsonb('categories').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    contentHash: text('content_hash'),
    storagePath: text('storage_path'),
    fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }),
    downloadUrl: text('download_url'),
    downloadError: text('download_error'),
    source: text('source').notNull().default('molecule-api'),
    crawlRunId: uuid('crawl_run_id').references(() => moleculeCrawlRuns.id),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).default(sql`now()`).notNull(),
    downloadedAt: timestamp('downloaded_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).default(sql`now()`).notNull(),
  },
  (table) => [uniqueIndex('molecule_files_logical_revision').on(table.logicalKey, table.revision)]
);

export const moleculeSchemaExport = {
  moleculeCrawlRuns,
  moleculeOrganizations,
  moleculeIpnfts,
  orgGraphEntries,
  moleculeDataroomFiles,
};
