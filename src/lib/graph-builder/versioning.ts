import { createHash } from 'node:crypto';
import type pg from 'pg';
import { insertEvent } from '../discovery/db.js';
import { EventType } from '../events/types.js';
import type { DkgQuad } from './quads.js';

export type KaAction = 'created' | 'updated' | 'unchanged' | 'discarded' | 'error';

export interface KaVersionResult {
  ual: string | null;
  status?: string;
  action: KaAction;
  error?: string;
  recovered?: boolean;
}

export interface WaitForUalOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface DkgVersionClient {
  getStatus(
    contextGraphId: string,
    name: string
  ): Promise<{
    exists: boolean;
    status?: string;
    lifecycleStatus?: string;
    memoryLayer?: string;
    ual?: string;
  }>;
  publish(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[]
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }>;
  update(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[]
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }>;
  discard(contextGraphId: string, name: string): Promise<void>;
  promoteToVm(
    contextGraphId: string,
    name: string
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }>;
  updateVm(
    contextGraphId: string,
    name: string,
    quads: DkgQuad[]
  ): Promise<{ ual: string | null; status?: string; recovered?: boolean }>;
  waitForUal(
    contextGraphId: string,
    name: string,
    options?: WaitForUalOptions
  ): Promise<string | null>;
}

export interface KaEventRecord {
  contextGraphId: string;
  kaName: string;
  action: 'created' | 'updated' | 'discarded';
  ual: string | null;
  quadsHash: string;
  status?: string;
  error?: string;
}

/** Columns that are metadata-only and change every run; exclude from the stable hash. */
export const DEFAULT_VOLATILE_COLUMNS = ['id', 'timestamp', 'jsonld'];

/** Per-KA-type ignore lists. Must match snapshot hashing or skip/create/update will drift. */
export const VOLATILE_COLUMNS_BY_KA_TYPE: Record<string, string[]> = {
  Organization: DEFAULT_VOLATILE_COLUMNS,
  Lab: ['timestamp', 'lab_data'],
  IPNFT: ['timestamp', 'enriched_data_hash'],
  File: ['timestamp', 'source_ipnft_ids'],
  Unknown: DEFAULT_VOLATILE_COLUMNS,
};

export type GraphKaLayer = 'vm' | 'swm';

export interface GraphKaEntry {
  hash: string;
  layer: GraphKaLayer;
}

export type SnapshotKaDecision = 'create' | 'skip' | 'update' | 'promote';

/** Decide skip/create/update/promote from desired content vs the graph snapshot index. */
export function decideKaAction(
  desiredHash: string,
  graphEntry: GraphKaEntry | null | undefined
): SnapshotKaDecision {
  if (!graphEntry) return 'create';
  if (graphEntry.hash === desiredHash) {
    return graphEntry.layer === 'swm' ? 'promote' : 'skip';
  }
  return 'update';
}

/** Deterministic SHA-256 of canonicalized quads, optionally ignoring volatile predicates. */
export function hashQuads(
  quads: DkgQuad[],
  predicateBase?: string,
  ignoreColumns?: string[]
): string {
  const base = predicateBase?.replace(/\/$/, '') ?? '';
  const ignore = new Set(ignoreColumns ?? DEFAULT_VOLATILE_COLUMNS);

  const lines = quads
    .filter((q) => {
      if (!base || ignore.size === 0) return true;
      const column = q.predicate.startsWith(`${base}/`)
        ? q.predicate.slice(base.length + 1)
        : '';
      return !ignore.has(column);
    })
    .map((q) => `${q.subject}\t${q.predicate}\t${q.object}\t${q.graph ?? ''}`)
    .sort();

  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** Latest quads hash recorded for this KA in the events table, or null. */
export async function getLatestPublishedHash(
  client: pg.PoolClient,
  contextGraphId: string,
  kaName: string
): Promise<string | null> {
  const { rows } = await client.query<{ quads_hash: string | null }>(
    `SELECT metadata->>'quadsHash' AS quads_hash
     FROM events
     WHERE type IN ('ka_published', 'ka_updated')
       AND root = $1
       AND subject = $2
     ORDER BY created_at DESC
     LIMIT 1`,
    [contextGraphId, kaName]
  );
  const hash = rows[0]?.quads_hash;
  return hash && hash.trim() ? hash.trim() : null;
}

export async function kaExists(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string
): Promise<boolean> {
  const status = await apiClient.getStatus(contextGraphId, kaName);
  return status.exists;
}

async function resolveUal(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string,
  ual: string | null
): Promise<string | null> {
  if (ual && ual.trim()) return ual.trim();
  return apiClient.waitForUal(contextGraphId, kaName);
}

/**
 * Create a new KA in working memory, then promote it to verifiable memory.
 * When publish/update succeeds without a UAL, polls until a UAL appears.
 */
export async function writeWorkingMemory(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string,
  quads: DkgQuad[]
): Promise<KaVersionResult> {
  try {
    const published = await apiClient.publish(contextGraphId, kaName, quads);
    const ual = await resolveUal(apiClient, contextGraphId, kaName, published.ual);
    if (!ual) {
      return {
        ual: null,
        status: published.status,
        action: 'error',
        error: `DKG publish succeeded but UAL was not available for ${kaName}`,
      };
    }
    const promoted = await apiClient.promoteToVm(contextGraphId, kaName);
    return {
      ual: promoted.ual ?? ual,
      status: promoted.status ?? published.status,
      action: 'created',
      recovered: promoted.recovered ?? published.recovered,
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!/already exists|already minted|KaIdAlreadyMinted/i.test(message)) {
      return { ual: null, action: 'error', error: message };
    }
    try {
      const promoted = await apiClient.promoteToVm(contextGraphId, kaName);
      const ual = await resolveUal(apiClient, contextGraphId, kaName, promoted.ual);
      return {
        ual,
        status: promoted.status,
        action: promoted.ual ? 'created' : 'error',
        error: promoted.ual ? undefined : `DKG promote succeeded but UAL was not available for ${kaName}`,
        recovered: promoted.recovered,
      };
    } catch (promoteError) {
      return {
        ual: null,
        action: 'error',
        error: promoteError instanceof Error ? promoteError.message : String(promoteError),
      };
    }
  }
}

/** Skip, create, update, or finish-promote a KA from a graph snapshot index entry. */
export async function syncKaFromSnapshot(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string,
  quads: DkgQuad[],
  desiredHash: string,
  graphEntry: GraphKaEntry | null | undefined
): Promise<KaVersionResult> {
  const decision = decideKaAction(desiredHash, graphEntry);

  if (decision === 'skip') {
    return { ual: null, action: 'unchanged' };
  }

  if (decision === 'create') {
    return writeWorkingMemory(apiClient, contextGraphId, kaName, quads);
  }

  if (decision === 'promote') {
    try {
      const promoted = await apiClient.promoteToVm(contextGraphId, kaName);
      const ual = await resolveUal(apiClient, contextGraphId, kaName, promoted.ual);
      return {
        ual,
        status: promoted.status,
        action: promoted.ual ? 'created' : 'error',
        error: promoted.ual ? undefined : `DKG promote succeeded but UAL was not available for ${kaName}`,
        recovered: promoted.recovered,
      };
    } catch (e) {
      return {
        ual: null,
        action: 'error',
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  try {
    const updated = await apiClient.updateVm(contextGraphId, kaName, quads);
    const ual = await resolveUal(apiClient, contextGraphId, kaName, updated.ual);
    return {
      ual,
      status: updated.status,
      action: updated.ual ? 'updated' : 'error',
      error: updated.ual ? undefined : `DKG VM update succeeded but UAL was not available for ${kaName}`,
      recovered: updated.recovered,
    };
  } catch (e) {
    return {
      ual: null,
      action: 'error',
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Promote or discard a working-memory KA based on the VM snapshot comparison. */
export async function promoteOrDiscard(
  apiClient: DkgVersionClient,
  contextGraphId: string,
  kaName: string,
  quads: DkgQuad[],
  vmHash: string | null,
  wmHash: string
): Promise<KaVersionResult> {
  try {
    if (vmHash === null) {
      const promoted = await apiClient.promoteToVm(contextGraphId, kaName);
      const ual = await resolveUal(apiClient, contextGraphId, kaName, promoted.ual);
      return {
        ual,
        status: promoted.status,
        action: promoted.ual ? 'created' : 'error',
        error: promoted.ual ? undefined : `DKG promote succeeded but UAL was not available for ${kaName}`,
        recovered: promoted.recovered,
      };
    }

    if (vmHash === wmHash) {
      await apiClient.discard(contextGraphId, kaName);
      return { ual: null, action: 'discarded' };
    }

    const updated = await apiClient.updateVm(contextGraphId, kaName, quads);
    const ual = await resolveUal(apiClient, contextGraphId, kaName, updated.ual);
    return {
      ual,
      status: updated.status,
      action: updated.ual ? 'updated' : 'error',
      error: updated.ual ? undefined : `DKG VM update succeeded but UAL was not available for ${kaName}`,
      recovered: updated.recovered,
    };
  } catch (e) {
    return {
      ual: null,
      action: 'error',
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/** Record a successful create/update/discard in the events audit log. */
export async function recordKaEvent(
  client: pg.PoolClient,
  record: KaEventRecord
): Promise<number> {
  let type: string;
  if (record.action === 'created') {
    type = EventType.KA_PUBLISHED;
  } else if (record.action === 'updated') {
    type = EventType.KA_UPDATED;
  } else {
    type = EventType.KA_DISCARDED;
  }
  return insertEvent(client, {
    type,
    root: record.contextGraphId,
    subject: record.kaName,
    metadata: {
      ual: record.ual,
      quadsHash: record.quadsHash,
      status: record.status ?? null,
      error: record.error ?? null,
    },
  });
}
