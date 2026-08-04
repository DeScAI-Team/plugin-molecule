import { and, desc, eq } from 'drizzle-orm';
import type { MoleculeDb } from './client.js';
import {
  moleculeCrawlRuns,
  moleculeDataroomFiles,
  moleculeIpnfts,
  moleculeOrganizations,
  orgGraphEntries,
} from '../schema.js';
import type { Organization } from '../types/molecule.js';
import type { IPNFTRecord } from '../types/molecule.js';

export interface CrawlStats {
  orgsSeen: number;
  orgsNew: number;
  ipnftsSeen: number;
  ipnftsNew: number;
  filesSeen: number;
  filesNew: number;
  filesDownloaded: number;
  filesSkipped: number;
  errors: string[];
}

export function emptyCrawlStats(): CrawlStats {
  return {
    orgsSeen: 0,
    orgsNew: 0,
    ipnftsSeen: 0,
    ipnftsNew: 0,
    filesSeen: 0,
    filesNew: 0,
    filesDownloaded: 0,
    filesSkipped: 0,
    errors: [],
  };
}

function stableJson(value: unknown): string {
  return deepStableJson(value);
}

function deepStableJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => deepStableJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${deepStableJson((value as Record<string, unknown>)[key])}`)
    .join(',')}}`;
}

function normalizeCompareValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  return value;
}

function meaningfulChanged(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
  keys: string[]
): boolean {
  for (const key of keys) {
    if (stableJson(normalizeCompareValue(prev[key])) !== stableJson(normalizeCompareValue(next[key]))) {
      return true;
    }
  }
  return false;
}

type RecordResult = { id: string; revision: number; isNew: boolean };

const ORG_MEANINGFUL = ['name', 'type', 'ipnftCount', 'topics', 'chainIds', 'ownerAddresses'];

export function orgLogicalKey(name: string): string {
  return `org:${name}`;
}

export function ipnftLogicalKey(moleculeId: string): string {
  return `ipnft:${moleculeId}`;
}

export function fileLogicalKey(ipnftId: string, filePath: string): string {
  return `file:${ipnftId}:${filePath}`;
}

export function orgGraphLogicalKey(orgId: string): string {
  return `org-graph:${orgId}`;
}

export async function startCrawlRun(db: MoleculeDb) {
  const [row] = await db
    .insert(moleculeCrawlRuns)
    .values({ startedAt: new Date(), status: 'running', stats: {} })
    .returning();
  return row;
}

export async function finishCrawlRun(
  db: MoleculeDb,
  runId: string,
  status: 'completed' | 'failed',
  stats: CrawlStats,
  error?: string
) {
  await db
    .update(moleculeCrawlRuns)
    .set({
      finishedAt: new Date(),
      status,
      stats: stats as unknown as Record<string, unknown>,
      error: error ?? null,
    })
    .where(eq(moleculeCrawlRuns.id, runId));
}

export async function getLastSuccessfulCrawlFinishedAt(db: MoleculeDb): Promise<Date | null> {
  const [row] = await db
    .select()
    .from(moleculeCrawlRuns)
    .where(eq(moleculeCrawlRuns.status, 'completed'))
    .orderBy(desc(moleculeCrawlRuns.finishedAt))
    .limit(1);
  return row?.finishedAt ?? null;
}

export async function getLastOrgGraphBuildAt(db: MoleculeDb): Promise<Date | null> {
  const rows = await db
    .select({ lastSeenAt: orgGraphEntries.lastSeenAt })
    .from(orgGraphEntries)
    .where(eq(orgGraphEntries.isLatest, true))
    .orderBy(desc(orgGraphEntries.lastSeenAt))
    .limit(1);
  return rows[0]?.lastSeenAt ?? null;
}

type VersionedTable =
  | typeof moleculeOrganizations
  | typeof moleculeIpnfts
  | typeof moleculeDataroomFiles
  | typeof orgGraphEntries;

async function recordVersionedRow(
  db: MoleculeDb,
  table: VersionedTable,
  logicalKey: string,
  meaningful: Record<string, unknown>,
  meaningfulKeys: string[],
  buildInsert: (revision: number, crawlRunId: string) => Record<string, unknown>,
  crawlRunId: string
): Promise<RecordResult> {
  const [latest] = await db
    .select()
    .from(table)
    .where(and(eq(table.logicalKey, logicalKey), eq(table.isLatest, true)))
    .limit(1);

  if (!latest) {
    const [inserted] = await db
      .insert(table)
      .values(buildInsert(1, crawlRunId) as never)
      .returning();
    return { id: inserted.id, revision: inserted.revision, isNew: true };
  }

  const prev: Record<string, unknown> = {};
  for (const key of meaningfulKeys) {
    prev[key] = (latest as Record<string, unknown>)[key];
  }

  if (!meaningfulChanged(prev, meaningful, meaningfulKeys)) {
    await db
      .update(table)
      .set({ lastSeenAt: new Date(), crawlRunId })
      .where(eq(table.id, latest.id));
    return { id: latest.id, revision: latest.revision, isNew: false };
  }

  await db.update(table).set({ isLatest: false }).where(eq(table.id, latest.id));

  const nextRevision = latest.revision + 1;
  const [inserted] = await db
    .insert(table)
    .values(buildInsert(nextRevision, crawlRunId) as never)
    .returning();
  return { id: inserted.id, revision: inserted.revision, isNew: true };
}

export async function recordOrganization(
  db: MoleculeDb,
  org: Organization,
  crawlRunId: string,
  ipnftCount: number
): Promise<RecordResult> {
  const logicalKey = orgLogicalKey(org.name);
  const meaningful = {
    name: org.name,
    type: org.type,
    ipnftCount,
    topics: org.topics,
    chainIds: org.chains,
    ownerAddresses: org.ownerAddresses,
  };

  return recordVersionedRow(
    db,
    moleculeOrganizations,
    logicalKey,
    meaningful,
    ORG_MEANINGFUL,
    (revision, runId) => ({
      logicalKey,
      revision,
      isLatest: true,
      name: org.name,
      type: org.type,
      ipnftCount,
      topics: org.topics,
      chainIds: org.chains,
      ownerAddresses: org.ownerAddresses,
      crawlRunId: runId,
      lastSeenAt: new Date(),
    }),
    crawlRunId
  );
}

const IPNFT_MEANINGFUL = [
  'name',
  'symbol',
  'description',
  'topic',
  'organizationName',
  'chainId',
  'trlValue',
  'trlRationale',
  'fundingAmount',
  'fundingCurrency',
  'owner',
  'researchLead',
  'createdAt',
  'mintedAt',
];

export async function recordIpnft(
  db: MoleculeDb,
  orgName: string,
  ipnft: IPNFTRecord,
  crawlRunId: string
): Promise<RecordResult> {
  const logicalKey = ipnftLogicalKey(ipnft.id);
  const meaningful = {
    name: ipnft.name,
    symbol: ipnft.symbol,
    description: ipnft.description,
    topic: ipnft.topic,
    organizationName: orgName,
    chainId: ipnft.chainId,
    trlValue: ipnft.trl.value,
    trlRationale: ipnft.trl.rationale,
    fundingAmount: ipnft.funding.amount,
    fundingCurrency: ipnft.funding.currency,
    owner: ipnft.owner,
    researchLead: ipnft.researchLead,
    createdAt: ipnft.createdAt,
    mintedAt: ipnft.mintedAt,
  };

  return recordVersionedRow(
    db,
    moleculeIpnfts,
    logicalKey,
    meaningful,
    IPNFT_MEANINGFUL,
    (revision, runId) => ({
      logicalKey,
      revision,
      isLatest: true,
      moleculeId: ipnft.id,
      organizationLogicalKey: orgLogicalKey(orgName),
      organizationName: orgName,
      name: ipnft.name,
      symbol: ipnft.symbol,
      description: ipnft.description,
      topic: ipnft.topic,
      chainId: ipnft.chainId,
      trlValue: ipnft.trl.value,
      trlRationale: ipnft.trl.rationale,
      fundingAmount: ipnft.funding.amount,
      fundingCurrency: ipnft.funding.currency,
      owner: ipnft.owner,
      researchLead: ipnft.researchLead,
      createdAt: ipnft.createdAt ? new Date(ipnft.createdAt) : null,
      mintedAt: ipnft.mintedAt ? new Date(ipnft.mintedAt) : null,
      crawlRunId: runId,
      lastSeenAt: new Date(),
    }),
    crawlRunId
  );
}

export type FileRecordInput = {
  ipnftId: string;
  organizationName: string;
  ipnftName: string | null;
  ipnftSymbol: string | null;
  dataRoomAlias: string | null;
  path: string;
  apiVersion: number;
  contentType: string;
  accessLevel: string;
  description: string | null;
  tags: string[];
  categories: string[];
  downloadUrl: string;
  contentHash: string | null;
  storagePath: string | null;
  fileSizeBytes: number | null;
  downloadError: string | null;
};

const FILE_MEANINGFUL = [
  'path',
  'apiVersion',
  'contentType',
  'accessLevel',
  'description',
  'tags',
  'categories',
  'dataRoomAlias',
  'contentHash',
  'storagePath',
];

export async function getLatestDataroomFile(db: MoleculeDb, logicalKey: string) {
  const [row] = await db
    .select()
    .from(moleculeDataroomFiles)
    .where(and(eq(moleculeDataroomFiles.logicalKey, logicalKey), eq(moleculeDataroomFiles.isLatest, true)))
    .limit(1);
  return row ?? null;
}

export async function updateFileBenign(
  db: MoleculeDb,
  rowId: string,
  crawlRunId: string,
  downloadUrl: string,
  extras?: { storagePath?: string; downloadedAt?: Date; downloadError?: string | null }
) {
  await db
    .update(moleculeDataroomFiles)
    .set({
      downloadUrl,
      lastSeenAt: new Date(),
      crawlRunId,
      ...(extras?.storagePath !== undefined ? { storagePath: extras.storagePath } : {}),
      ...(extras?.downloadedAt !== undefined ? { downloadedAt: extras.downloadedAt } : {}),
      ...(extras?.downloadError !== undefined ? { downloadError: extras.downloadError } : {}),
    })
    .where(eq(moleculeDataroomFiles.id, rowId)  );
}

const ORG_GRAPH_MEANINGFUL = ['entityType', 'name', 'orgId', 'content', 'ka'];

export type OrgGraphEntryInput = {
  orgId: string;
  name: string;
  content: Record<string, unknown>;
  ka: Record<string, unknown>;
};

export async function getLatestOrgGraphEntry(db: MoleculeDb, logicalKey: string) {
  const [row] = await db
    .select()
    .from(orgGraphEntries)
    .where(and(eq(orgGraphEntries.logicalKey, logicalKey), eq(orgGraphEntries.isLatest, true)))
    .limit(1);
  return row ?? null;
}

export async function getAllOrgGraphEntries(db: MoleculeDb) {
  return db
    .select()
    .from(orgGraphEntries)
    .where(eq(orgGraphEntries.isLatest, true))
    .orderBy(orgGraphEntries.name);
}

export async function recordOrgGraphEntry(
  db: MoleculeDb,
  input: OrgGraphEntryInput,
  crawlRunId: string
): Promise<RecordResult> {
  const logicalKey = orgGraphLogicalKey(input.orgId);
  const meaningful = {
    entityType: 'org',
    name: input.name,
    orgId: input.orgId,
    content: input.content,
    ka: input.ka,
  };

  const latest = await getLatestOrgGraphEntry(db, logicalKey);

  return recordVersionedRow(
    db,
    orgGraphEntries,
    logicalKey,
    meaningful,
    ORG_GRAPH_MEANINGFUL,
    (revision, runId) => ({
      logicalKey,
      revision,
      isLatest: true,
      entityType: 'org',
      name: input.name,
      orgId: input.orgId,
      content: input.content,
      ka: input.ka,
      dkgUri: latest?.dkgUri ?? null,
      arweaveTxid: latest?.arweaveTxid ?? null,
      crawlRunId: runId,
      lastSeenAt: new Date(),
    }),
    crawlRunId
  );
}

export async function recordOrgGraphPublishResult(
  db: MoleculeDb,
  logicalKey: string,
  dkgUri: string,
  arweaveTxid: string | null,
  crawlRunId: string
): Promise<RecordResult> {
  const latest = await getLatestOrgGraphEntry(db, logicalKey);
  if (!latest) {
    throw new Error(`No org graph entry for ${logicalKey}`);
  }

  if (latest.dkgUri === dkgUri && (latest.arweaveTxid ?? null) === (arweaveTxid ?? null)) {
    await db
      .update(orgGraphEntries)
      .set({ lastSeenAt: new Date(), crawlRunId })
      .where(eq(orgGraphEntries.id, latest.id));
    return { id: latest.id, revision: latest.revision, isNew: false };
  }

  await db.update(orgGraphEntries).set({ isLatest: false }).where(eq(orgGraphEntries.id, latest.id));

  const nextRevision = latest.revision + 1;
  const [inserted] = await db
    .insert(orgGraphEntries)
    .values({
      logicalKey: latest.logicalKey,
      revision: nextRevision,
      isLatest: true,
      entityType: latest.entityType,
      name: latest.name,
      orgId: latest.orgId,
      content: latest.content,
      ka: latest.ka,
      dkgUri,
      arweaveTxid,
      crawlRunId,
      lastSeenAt: new Date(),
    })
    .returning();

  return { id: inserted.id, revision: inserted.revision, isNew: true };
}

export async function recordDataroomFile(
  db: MoleculeDb,
  input: FileRecordInput,
  crawlRunId: string
): Promise<RecordResult> {
  const logicalKey = fileLogicalKey(input.ipnftId, input.path);
  const meaningful = {
    path: input.path,
    apiVersion: input.apiVersion,
    contentType: input.contentType,
    accessLevel: input.accessLevel,
    description: input.description,
    tags: input.tags,
    categories: input.categories,
    dataRoomAlias: input.dataRoomAlias,
    contentHash: input.contentHash,
    storagePath: input.storagePath,
  };

  const latest = await getLatestDataroomFile(db, logicalKey);
  if (
    latest?.contentHash &&
    input.contentHash &&
    latest.contentHash === input.contentHash
  ) {
    await updateFileBenign(db, latest.id, crawlRunId, input.downloadUrl, {
      storagePath: input.storagePath ?? latest.storagePath ?? undefined,
      downloadedAt: input.storagePath ? new Date() : undefined,
      downloadError: input.downloadError,
    });
    return { id: latest.id, revision: latest.revision, isNew: false };
  }

  return recordVersionedRow(
    db,
    moleculeDataroomFiles,
    logicalKey,
    meaningful,
    FILE_MEANINGFUL,
    (revision, runId) => ({
      logicalKey,
      revision,
      isLatest: true,
      ipnftLogicalKey: ipnftLogicalKey(input.ipnftId),
      organizationName: input.organizationName,
      ipnftName: input.ipnftName,
      ipnftSymbol: input.ipnftSymbol,
      dataRoomAlias: input.dataRoomAlias,
      path: input.path,
      apiVersion: input.apiVersion,
      contentType: input.contentType,
      accessLevel: input.accessLevel,
      description: input.description,
      tags: input.tags,
      categories: input.categories,
      contentHash: input.contentHash,
      storagePath: input.storagePath,
      fileSizeBytes: input.fileSizeBytes,
      downloadUrl: input.downloadUrl,
      downloadError: input.downloadError,
      downloadedAt: input.storagePath ? new Date() : null,
      crawlRunId: runId,
      lastSeenAt: new Date(),
    }),
    crawlRunId
  );
}
