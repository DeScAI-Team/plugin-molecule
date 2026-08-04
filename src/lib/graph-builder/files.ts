import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { MoleculeAPIClient } from '../discovery/api.js';
import { graphBuilderConfig } from '../../config.js';
import { getPool } from './db.js';
import { buildRowQuads, type DkgQuad } from './quads.js';
import {
  DaemonApiClient,
  type PublishResult,
} from './dkg-publish.js';
import {
  getLatestPublishedHash,
  hashQuads,
  publishOrUpdateRow,
  recordKaEvent,
} from './versioning.js';

export const FILES_TABLE = 'files';
export const FILES_NAMESPACE = 'https://descai.org/ontology/file';
export const FILES_PREDICATE_BASE = 'https://descai.org/ontology/';
export const FILES_IPNFT_PREDICATE = 'https://descai.org/ontology/ipnft';
export const FILES_LAB_PREDICATE = 'https://descai.org/ontology/lab';
/** Single edge for files that belong to a lab-represented IP-NFT. */
export const FILES_LAB_IPNFT_PREDICATE = 'https://descai.org/ontology/lab_ipnft';

/** Mirrors discovery/labs.ts — inlined to avoid a circular import. */
const LABS_TABLE = 'labs';
const LABS_NAMESPACE = 'https://descai.org/ontology/lab';
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const FILES_DIR = join(PACKAGE_ROOT, 'files');

/** Current Molecule Labs API exposes datarooms via lab shortname. */
const LAB_ROOM_QUERY = `query($shortname:String!){
  labWithDataRoomAndFiles(shortname:$shortname){
    shortname name oclId
    ipnft { id name organization }
    dataRoom {
      id alias
      files {
        path version contentType accessLevel description tags categories downloadUrl
      }
    }
  }
}`;

export interface RawDataRoomFile {
  path: string;
  version: number;
  contentType: string;
  accessLevel: string;
  description?: string | null;
  tags?: string[];
  categories?: string[];
  downloadUrl: string;
}

export interface DataRoomProject {
  labId: string;
  ipnftId: string | null;
  dataRoomAlias: string | null;
  files: RawDataRoomFile[];
}

/** One lab (+ optional linked IP-NFT) to pull a dataroom for. */
export interface LabFileSource {
  labId: string;
  ipnftId: string | null;
  ipnftName: string | null;
}

/** @deprecated Use LabFileSource — kept for call-site clarity aliases. */
export type IpnftFileSource = LabFileSource;

/** Lab + IP-NFT pair for a single lab_ipnft edge (no overlapping lab+ipnft edges). */
export interface LabIpnftPair {
  labId: string;
  ipnftName: string;
}

export interface FileRow {
  /** Sanitized dataroom file name — KA anchor / primary key. */
  filePath: string;
  /** Original dataroom path (literal only; never a local disk path). */
  path: string | null;
  /** Content SHA-256 (literal provenance; not the KA identity). */
  fileHash: string;
  contentType: string | null;
  accessLevel: string | null;
  isPublic: boolean;
  description: string | null;
  tags: string[];
  categories: string[];
  version: number | null;
  /** Token IDs that reference this content (table metadata only). */
  sourceIpnftIds: string[];
  /** Standalone IP-NFT KA anchors (no lab) for URI edges. */
  sourceIpnftNames: string[];
  /** Standalone lab shortnames (no IP-NFT) for URI edges. */
  sourceLabIds: string[];
  /** Lab-represented IP-NFTs — emit one lab_ipnft edge per pair. */
  sourceLabIpnftPairs: LabIpnftPair[];
  timestamp: Date;
}

function sanitizePathSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_|_$/g, '').slice(0, 120) || 'file';
}

/** Derive the KA file_path anchor from a dataroom path (file name, not local disk path). */
export function toFilePathAnchor(dataroomPath: string): string {
  const trimmed = dataroomPath.trim();
  const base = basename(trimmed) || trimmed.replace(/^\/+/, '');
  return sanitizePathSegment(base);
}

async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += limit) {
    const chunk = items.slice(i, i + limit);
    const results = await Promise.all(chunk.map((item, j) => fn(item, i + j)));
    out.push(...results);
  }
  return out;
}

/** Fetch dataroom files for one lab shortname via Molecule Labs API. */
export async function fetchDataRoomFiles(
  client: MoleculeAPIClient,
  labShortname: string
): Promise<DataRoomProject | null> {
  try {
    const data = await client.query<{
      labWithDataRoomAndFiles: {
        shortname?: string | null;
        ipnft?: { id?: string | null; name?: string | null } | null;
        dataRoom?: {
          id?: string | null;
          alias?: string | null;
          files?: RawDataRoomFile[] | null;
        } | null;
      } | null;
    }>(LAB_ROOM_QUERY, { shortname: labShortname });

    const lab = data.labWithDataRoomAndFiles;
    const files = lab?.dataRoom?.files ?? [];
    if (!lab || files.length === 0) return null;

    return {
      labId: lab.shortname ?? labShortname,
      ipnftId: lab.ipnft?.id ?? null,
      dataRoomAlias: lab.dataRoom?.alias ?? null,
      files: files.map((f) => ({
        path: f.path,
        downloadUrl: f.downloadUrl,
        contentType: f.contentType,
        accessLevel: f.accessLevel,
        description: f.description ?? null,
        tags: f.tags ?? [],
        categories: f.categories ?? [],
        version: f.version,
      })),
    };
  } catch {
    return null;
  }
}

/**
 * Download a temporary dataroom URL, write bytes under plugin-molecule/files/
 * (local cache only — never stored in the table or KA), and return the SHA-256.
 */
export async function downloadAndHash(
  url: string,
  options?: { pathHint?: string }
): Promise<{ fileHash: string; bytes: number }> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Download failed: ${res.status} ${res.statusText}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  const fileHash = createHash('sha256').update(buffer).digest('hex');

  const fileName = sanitizePathSegment(basename(options?.pathHint ?? 'file'));
  const dir = join(FILES_DIR, fileHash);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, fileName), buffer);

  // Intentionally omit localPath from the return value used by callers.
  return { fileHash, bytes: buffer.length };
}

function addSourceAssociations(
  row: FileRow,
  source: LabFileSource,
  ipnftId: string | null,
  ipnftName: string | null
): void {
  if (ipnftId && !row.sourceIpnftIds.includes(ipnftId)) {
    row.sourceIpnftIds.push(ipnftId);
  }

  // Lab-represented IP-NFT: one lab_ipnft pair, no overlapping lab + ipnft edges.
  if (ipnftName) {
    const exists = row.sourceLabIpnftPairs.some(
      (p) => p.labId === source.labId && p.ipnftName === ipnftName
    );
    if (!exists) {
      row.sourceLabIpnftPairs.push({ labId: source.labId, ipnftName });
    }
    return;
  }

  // Standalone lab (no IP-NFT).
  if (!row.sourceLabIds.includes(source.labId)) {
    row.sourceLabIds.push(source.labId);
  }
}

/**
 * For each lab source, fetch its dataroom, download+hash every file,
 * dedupe by file_path (file name), and collect lab/ipnft associations.
 */
export async function processFiles(
  client: MoleculeAPIClient,
  sources: LabFileSource[],
  options?: { concurrency?: number; onProgress?: (msg: string) => void }
): Promise<{ rows: FileRow[]; fetchedRooms: number; downloaded: number; failed: number }> {
  const concurrency = options?.concurrency ?? 3;
  const byPath = new Map<string, FileRow>();
  let fetchedRooms = 0;
  let downloaded = 0;
  let failed = 0;
  const now = new Date();

  await mkdir(FILES_DIR, { recursive: true });

  await mapWithLimit(sources, concurrency, async (source) => {
    const room = await fetchDataRoomFiles(client, source.labId);
    if (!room) {
      options?.onProgress?.(`No dataroom for lab ${source.labId}`);
      return;
    }
    fetchedRooms += 1;
    options?.onProgress?.(
      `Dataroom lab:${source.labId}` +
        (source.ipnftName ? ` ipnft:${source.ipnftName}` : '') +
        `: ${room.files.length} file(s)`
    );

    const ipnftId = source.ipnftId ?? room.ipnftId;
    const ipnftName = source.ipnftName;

    for (const file of room.files) {
      try {
        const { fileHash } = await downloadAndHash(file.downloadUrl, {
          pathHint: file.path,
        });
        downloaded += 1;

        const filePath = toFilePathAnchor(file.path || fileHash);
        const existing = byPath.get(filePath);
        if (existing) {
          // Keep the latest content hash when the same file name reappears.
          existing.fileHash = fileHash;
          existing.path = file.path ?? existing.path;
          addSourceAssociations(existing, source, ipnftId, ipnftName);
          continue;
        }

        const row: FileRow = {
          filePath,
          path: file.path ?? null,
          fileHash,
          contentType: file.contentType ?? null,
          accessLevel: file.accessLevel ?? null,
          isPublic: String(file.accessLevel ?? '').toUpperCase() === 'PUBLIC',
          description: file.description ?? null,
          tags: file.tags ?? [],
          categories: file.categories ?? [],
          version: file.version ?? null,
          sourceIpnftIds: [],
          sourceIpnftNames: [],
          sourceLabIds: [],
          sourceLabIpnftPairs: [],
          timestamp: now,
        };
        addSourceAssociations(row, source, ipnftId, ipnftName);
        byPath.set(filePath, row);
      } catch (err) {
        failed += 1;
        options?.onProgress?.(
          `Failed lab:${source.labId} ${file.path}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  });

  return {
    rows: [...byPath.values()],
    fetchedRooms,
    downloaded,
    failed,
  };
}

export async function ensureFilesTable(client: pg.PoolClient): Promise<void> {
  // Migrate away from the legacy file_hash primary key schema.
  await client.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = '${FILES_TABLE}'
          AND column_name = 'file_hash'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = '${FILES_TABLE}'
          AND column_name = 'file_path'
      ) THEN
        DROP TABLE ${FILES_TABLE};
      END IF;
    END $$
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS ${FILES_TABLE} (
      file_path TEXT NOT NULL PRIMARY KEY,
      path TEXT,
      file_hash TEXT,
      content_type TEXT,
      access_level TEXT,
      is_public BOOLEAN,
      description TEXT,
      tags JSONB,
      categories JSONB,
      version INTEGER,
      source_ipnft_ids JSONB,
      source_ipnft_names JSONB,
      source_lab_ids JSONB,
      source_lab_ipnft_pairs JSONB,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await client.query(`
    ALTER TABLE ${FILES_TABLE} ADD COLUMN IF NOT EXISTS source_ipnft_names JSONB
  `);
  await client.query(`
    ALTER TABLE ${FILES_TABLE} ADD COLUMN IF NOT EXISTS source_lab_ipnft_pairs JSONB
  `);
  await client.query(`
    ALTER TABLE ${FILES_TABLE} ADD COLUMN IF NOT EXISTS file_path TEXT
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${FILES_TABLE}_is_public ON ${FILES_TABLE} (is_public)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${FILES_TABLE}_file_hash ON ${FILES_TABLE} (file_hash)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${FILES_TABLE}_source_ipnft_ids
      ON ${FILES_TABLE} USING GIN (source_ipnft_ids)
  `);
  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_${FILES_TABLE}_source_lab_ids
      ON ${FILES_TABLE} USING GIN (source_lab_ids)
  `);
}

export async function truncateFilesTable(client: pg.PoolClient): Promise<void> {
  await client.query(`TRUNCATE ${FILES_TABLE}`);
}

export async function insertFiles(client: pg.PoolClient, rows: FileRow[]): Promise<number> {
  if (rows.length === 0) return 0;

  const columns = [
    'file_path',
    'path',
    'file_hash',
    'content_type',
    'access_level',
    'is_public',
    'description',
    'tags',
    'categories',
    'version',
    'source_ipnft_ids',
    'source_ipnft_names',
    'source_lab_ids',
    'source_lab_ipnft_pairs',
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
      row.filePath,
      row.path,
      row.fileHash,
      row.contentType,
      row.accessLevel,
      row.isPublic,
      row.description,
      JSON.stringify(row.tags),
      JSON.stringify(row.categories),
      row.version,
      JSON.stringify(row.sourceIpnftIds),
      JSON.stringify(row.sourceIpnftNames),
      JSON.stringify(row.sourceLabIds),
      JSON.stringify(row.sourceLabIpnftPairs),
      row.timestamp.toISOString()
    );
  });

  const result = await client.query(
    `INSERT INTO ${FILES_TABLE} (${columns.join(', ')})
     VALUES ${placeholders.join(', ')}
     ON CONFLICT (file_path) DO UPDATE SET
       path = EXCLUDED.path,
       file_hash = EXCLUDED.file_hash,
       content_type = EXCLUDED.content_type,
       access_level = EXCLUDED.access_level,
       is_public = EXCLUDED.is_public,
       description = EXCLUDED.description,
       tags = EXCLUDED.tags,
       categories = EXCLUDED.categories,
       version = EXCLUDED.version,
       source_ipnft_ids = EXCLUDED.source_ipnft_ids,
       source_ipnft_names = EXCLUDED.source_ipnft_names,
       source_lab_ids = EXCLUDED.source_lab_ids,
       source_lab_ipnft_pairs = EXCLUDED.source_lab_ipnft_pairs,
       timestamp = NOW()`,
    values
  );

  return result.rowCount ?? 0;
}

function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v)).filter(Boolean);
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v)).filter(Boolean);
      }
    } catch {
      // ignore
    }
  }
  return [];
}

function parseLabIpnftPairs(value: unknown): LabIpnftPair[] {
  let raw: unknown = value;
  if (typeof value === 'string') {
    try {
      raw = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const pairs: LabIpnftPair[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const labId = String((item as { labId?: unknown }).labId ?? '').trim();
    const ipnftName = String((item as { ipnftName?: unknown }).ipnftName ?? '').trim();
    if (labId && ipnftName) pairs.push({ labId, ipnftName });
  }
  return pairs;
}

function toUri(anchor: string, namespace: string): string {
  return `${namespace.replace(/\/$/, '')}/${encodeURIComponent(anchor)}`;
}

/**
 * Build N-Quads for a file row.
 * Anchor is file_path (dataroom file name). file_hash is a literal.
 * Lab-represented IP-NFTs get a single lab_ipnft edge (no overlapping lab+ipnft).
 * Temporary download URLs and local disk paths are never included.
 */
export function buildFileQuads(row: Record<string, unknown>): DkgQuad[] {
  const filePath = String(row.file_path ?? row.filePath ?? '').trim();
  if (!filePath) throw new Error('Missing file_path for file quads');

  const literalRow: Record<string, unknown> = {
    file_path: filePath,
    file_hash: row.file_hash ?? row.fileHash ?? null,
    path: row.path ?? null,
    content_type: row.content_type ?? row.contentType ?? null,
    access_level: row.access_level ?? row.accessLevel ?? null,
    is_public: row.is_public ?? row.isPublic ?? null,
    description: row.description ?? null,
    tags: row.tags ?? null,
    categories: row.categories ?? null,
    version: row.version ?? null,
  };

  const quads = buildRowQuads(
    literalRow,
    'file_path',
    FILES_NAMESPACE,
    FILES_PREDICATE_BASE
  );

  const subject = toUri(filePath, FILES_NAMESPACE);
  const pairs = parseLabIpnftPairs(
    row.source_lab_ipnft_pairs ?? row.sourceLabIpnftPairs
  );
  const ipnftNames = parseJsonArray(row.source_ipnft_names ?? row.sourceIpnftNames);
  const labIds = parseJsonArray(row.source_lab_ids ?? row.sourceLabIds);

  for (const pair of pairs) {
    quads.push({
      subject,
      predicate: FILES_LAB_IPNFT_PREDICATE,
      object: toUri(pair.labId, LABS_NAMESPACE),
      graph: '',
    });
  }
  for (const name of ipnftNames) {
    quads.push({
      subject,
      predicate: FILES_IPNFT_PREDICATE,
      object: toUri(name, graphBuilderConfig.ipnftsNamespace),
      graph: '',
    });
  }
  for (const labId of labIds) {
    quads.push({
      subject,
      predicate: FILES_LAB_PREDICATE,
      object: toUri(labId, LABS_NAMESPACE),
      graph: '',
    });
  }

  return quads;
}

function resolveAuthTokenPath(path: string): string {
  if (path.startsWith('~/')) return `${homedir()}/${path.slice(2)}`;
  if (path === '~') return homedir();
  return path;
}

function readDkgAuthToken(tokenPath: string): string | null {
  try {
    const text = readFileSync(tokenPath, 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      return trimmed;
    }
  } catch {
    // optional file
  }
  return null;
}

/** Publish each files row as its own KA via the DKG daemon API. */
export async function publishFiles(options?: {
  contextGraphId?: string;
  eventsClient?: pg.PoolClient;
  alsoPublishVm?: boolean;
}): Promise<PublishResult[]> {
  const token =
    readDkgAuthToken(resolveAuthTokenPath(graphBuilderConfig.dkgAuthTokenPath)) ?? '';
  if (!token) {
    throw new Error(`DKG auth token not found at ${graphBuilderConfig.dkgAuthTokenPath}`);
  }

  const pool = getPool();
  const dbClient = await pool.connect();
  let rows: Record<string, unknown>[] = [];
  try {
    const result = await dbClient.query<Record<string, unknown>>(
      `SELECT * FROM ${FILES_TABLE}`
    );
    rows = result.rows;
  } finally {
    dbClient.release();
  }

  const api = new DaemonApiClient(graphBuilderConfig.dkgApiUrl, token);
  const contextGraphId = options?.contextGraphId ?? graphBuilderConfig.dkgContextGraphId;
  const alsoPublishVm = options?.alsoPublishVm ?? graphBuilderConfig.publishVm;
  const results: PublishResult[] = [];

  for (const row of rows) {
    const filePath = String(row.file_path ?? '').trim();
    try {
      const quads = buildFileQuads(row);
      if (quads.length === 0) {
        results.push({
          rowId: filePath,
          ual: null,
          action: 'error',
          error: 'No quads produced for row',
        });
        continue;
      }

      const name = `file-${filePath}`;
      const quadsHash = hashQuads(quads, FILES_PREDICATE_BASE, [
        'timestamp',
        'source_ipnft_ids',
      ]);

      let lastPublishedHash: string | null = null;
      if (options?.eventsClient) {
        lastPublishedHash = await getLatestPublishedHash(
          options.eventsClient,
          contextGraphId,
          name
        );
      }

      if (lastPublishedHash && lastPublishedHash === quadsHash) {
        results.push({ rowId: filePath, ual: null, action: 'unchanged' });
        continue;
      }

      const versioned = await publishOrUpdateRow(
        api,
        contextGraphId,
        name,
        quads,
        quadsHash,
        lastPublishedHash,
        alsoPublishVm
      );

      if (
        options?.eventsClient &&
        (versioned.action === 'created' || versioned.action === 'updated')
      ) {
        await recordKaEvent(options.eventsClient, {
          contextGraphId,
          kaName: name,
          action: versioned.action,
          ual: versioned.ual,
          quadsHash,
          status: versioned.status,
        });
      }

      results.push({
        rowId: filePath,
        ual: versioned.ual,
        action: versioned.action,
        error: versioned.error,
      });
    } catch (err) {
      results.push({
        rowId: filePath,
        ual: null,
        action: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return results;
}

/** Load lab sources (with optional IP-NFT anchors) from the graph-builder tables. */
export async function loadFileSources(client: pg.PoolClient): Promise<LabFileSource[]> {
  const { rows } = await client.query<{
    shortname: string;
    ipnft_id: string | null;
    ipnft_name: string | null;
  }>(`
    SELECT
      l.shortname,
      l.ipnft_id,
      COALESCE(l.ipnft_name, i.ipnft_name) AS ipnft_name
    FROM ${LABS_TABLE} l
    LEFT JOIN "${graphBuilderConfig.ipnftsTable}" i ON i.ipnft_id = l.ipnft_id
    WHERE l.shortname IS NOT NULL
  `);

  return rows
    .filter((r) => r.shortname)
    .map((r) => ({
      labId: String(r.shortname),
      ipnftId: r.ipnft_id ? String(r.ipnft_id) : null,
      ipnftName: r.ipnft_name ? String(r.ipnft_name) : null,
    }));
}
